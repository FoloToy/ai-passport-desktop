package firmware

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
)

// Wireless install and installer-preserving USB flash layout planner.
// Aligned with recovery/main/install_layout.c (6-stage universal community relocator
// with id_vault @ 0x6B4000) and Android's RecoveryImage.kt:
//   - supports primary app at 0x10000 (factory/ota_0), 0x20000 (ota_0), or any 64 KiB-aligned slot
//   - drops post-EOF out-of-bounds (>8 MiB) empty partitions (16 MiB community partition tables)
//   - drops conflicting extra OTA slots (e.g. ota_1)
//   - Stages 1-4: preserves legacy_cardid in-place at 0x356000..0x35A000 for apps <= 3.27 MiB
//   - Stages 5-6: vaults legacy_cardid into id_vault (0x6B4000..0x6B7FFF) to fit apps up to 6.64 MiB
//   - safely trims empty SPIFFS/LittleFS/FATFS/custom (type>=0x40) runtime partitions when needed

const (
	// RecoveryAppOffset is where the installer writes the play's primary app.
	RecoveryAppOffset = 0x10000
	// RecoveryAltAppOffset is the common alternate OTA app offset.
	RecoveryAltAppOffset = 0x20000
	// PassportIDStart and PassportIDEnd locate legacy_cardid.
	PassportIDStart = 0x356000
	PassportIDEnd   = 0x35A000
	// IDVaultStart and IDVaultSize locate the safe id_vault slot below netcfg.
	IDVaultStart = 0x6B4000
	IDVaultSize  = 0x4000
	// RecoveryDataEnd is where id_vault / the installer's reserved region begins.
	RecoveryDataEnd = IDVaultStart
	// DirectAppLimit is the max app size keeping legacy_cardid in place (~3.27 MiB).
	DirectAppLimit = PassportIDStart - RecoveryAppOffset // 0x346000
	// VaultAppLimit is the max app size when vaulting legacy_cardid to id_vault (~6.64 MiB).
	VaultAppLimit = RecoveryDataEnd - RecoveryAppOffset // 0x6A4000
	// RecoveryAppLimit is the largest app the installer accepts (6.64 MiB).
	RecoveryAppLimit = VaultAppLimit
	// RecoveryNetcfgOffset and RecoveryNetcfgSize locate the installer's Wi-Fi config partition.
	RecoveryNetcfgOffset = 0x6BC000
	RecoveryNetcfgSize   = 0x4000
	// RecoveryOffset and RecoverySize locate the resident Passport-Play-Installer partition.
	RecoveryOffset = 0x6C0000
	RecoverySize   = 0x140000

	tableOffset = 0x8000
	tableSize   = 0xC00
)

// FitKind says why an image can't go through the Play Installer.
type FitKind string

const (
	FitAppTooBig FitKind = "app_too_big" // the app is over the installer limit (6.64 MiB / 3.27 MiB)
	FitNoSpace   FitKind = "no_space"    // partitions don't fit below the installer's data
	FitImage     FitKind = "image"       // anything else about the image
	FitChecksum  FitKind = "checksum"
)

// FitError explains why an image can't be installed wirelessly.
type FitError struct {
	Kind   FitKind
	Detail string
}

func (e *FitError) Error() string { return e.Detail }

func fit(kind FitKind, format string, a ...any) error {
	return &FitError{Kind: kind, Detail: fmt.Sprintf(format, a...)}
}

// Inspection is what the installer needs to fetch and write the image.
type Inspection struct {
	AppOffset     int    `json:"appOffset"`
	AppSize       int    `json:"appSize"`
	Merged        bool   `json:"merged"`
	SHA256        string `json:"sha256"`
	VaultIdentity bool   `json:"vaultIdentity,omitempty"`
	NonFfMask     uint32 `json:"nonFfMask,omitempty"`
	HasNonFfMask  bool   `json:"hasNonFfMask,omitempty"`
}

// USBSegment is one flash write segment in an installer-preserving USB flash plan.
type USBSegment struct {
	Offset int
	Data   []byte
}

// USBPlan describes how to flash a community play over USB without overwriting the
// resident Passport-Play-Installer at 0x6C0000.
type USBPlan struct {
	Segments      []USBSegment
	VaultIdentity bool
	AppSize       int
}

type partition struct {
	typ, subtype int
	offset, size int
	label        string
	flags        uint32
	index        int
	labelHasNul  bool
	empty        bool
}

type planEntry struct {
	p        partition
	source   int
	target   int
	size     int
	copy     bool
	preserve bool
}

type packResult struct {
	mainSize      int
	vaultIdentity bool
	parts         []planEntry
}

// InspectRecovery checks an image for the Play Installer with full v4.1+ capabilities
// (id_vault and Relocator v2 enabled). expectSHA256 may be empty.
func InspectRecovery(b []byte, expectSHA256 string) (Inspection, error) {
	return InspectRecoveryWithCaps(b, expectSHA256, true, true)
}

// InspectRecoveryWithCaps checks an image for the Play Installer honoring the connected
// installer's capability flags (FLAG_ID_VAULT and FLAG_RELOCATOR_V2).
func InspectRecoveryWithCaps(b []byte, expectSHA256 string, allowIDVault, allowRelocatorV2 bool) (Inspection, error) {
	if len(b) == 0 {
		return Inspection{}, fit(FitImage, "the firmware file is empty")
	}
	var table []partition
	if len(b) > RecoveryAppOffset {
		table = parseTable(b)
	}
	primary, hasPrimary := findPrimaryApp(table)
	merged := hasPrimary && primary.offset < len(b) && u8(b, primary.offset) == 0xE9
	appOffset := 0
	if merged {
		appOffset = primary.offset
	}
	if u8(b, appOffset) != 0xE9 {
		return Inspection{}, fit(FitImage, "no ESP32 app image found in the firmware")
	}
	if !merged && table != nil {
		return Inspection{}, fit(FitImage, "the merged firmware has no valid bootable app partition")
	}
	if u8(b, appOffset+12) != 5 || u8(b, appOffset+13) != 0 {
		return Inspection{}, fit(FitImage, "the firmware isn't an ESP32-C3 app image")
	}
	appSize, err := imageLength(b, appOffset)
	if err != nil {
		return Inspection{}, err
	}
	appHardLimit := DirectAppLimit
	if allowIDVault {
		appHardLimit = VaultAppLimit
	}
	if appSize > VaultAppLimit {
		return Inspection{}, fit(FitAppTooBig, "the play app is over the 6.64 MiB limit")
	}
	if !merged && appSize > appHardLimit {
		return Inspection{}, fit(FitAppTooBig, "the firmware app is larger than the partition it installs to")
	}
	limit := appHardLimit
	if merged {
		limit = MaxSize
	}
	if len(b) > limit {
		return Inspection{}, fit(FitNoSpace, "the firmware file is larger than the device's storage")
	}
	vaultIdentity := !merged && appSize > DirectAppLimit
	var nonFfMask uint32
	if merged {
		planned, err := planLayoutResult(b, table, appOffset, appSize, len(b), allowIDVault, allowRelocatorV2)
		if err != nil {
			return Inspection{}, err
		}
		if appSize > planned.mainSize {
			return Inspection{}, fit(FitNoSpace, "the firmware app is larger than the partition it installs to")
		}
		vaultIdentity = planned.vaultIdentity
		nonFfMask = computeNonFfMask(b, table)
	} else {
		for _, c := range b[appSize:] {
			if c != 0xFF && c != 0 {
				return Inspection{}, fit(FitImage, "please use a full firmware that includes a resource partition table")
			}
		}
	}
	sum := sha256.Sum256(b)
	sha := hex.EncodeToString(sum[:])
	if expectSHA256 != "" && !strings.EqualFold(sha, expectSHA256) {
		return Inspection{}, fit(FitChecksum, "firmware SHA-256 check failed")
	}
	return Inspection{
		AppOffset:     appOffset,
		AppSize:       appSize,
		Merged:        merged,
		SHA256:        sha,
		VaultIdentity: vaultIdentity,
		NonFfMask:     nonFfMask,
		HasNonFfMask:  merged,
	}, nil
}

// computeNonFfMask returns a bitmask of partition indices 0..29 whose slice in b has any non-0xFF byte.
func computeNonFfMask(b []byte, table []partition) uint32 {
	var mask uint32
	for _, p := range table {
		if p.index < 0 || p.index >= 30 {
			continue
		}
		if p.size <= 0 || p.offset < 0 || p.offset >= len(b) {
			continue
		}
		end := p.offset + p.size
		if end > len(b) {
			end = len(b)
		}
		for i := p.offset; i < end; i++ {
			if b[i] != 0xFF {
				mask |= 1 << uint(p.index)
				break
			}
		}
	}
	return mask
}

// BuildUSBPlan builds an installer-preserving USB flash plan for a community merged image
// (<= 6.64 MiB) when the connected device already has Passport-Play-Installer at 0x6C0000.
// Returns nil when the image itself contains a recovery partition (e.g. Play Installer or
// official default firmware, which should flash 0x0 normally) or cannot fit under 0x6B4000.
func BuildUSBPlan(b []byte) *USBPlan {
	if len(b) <= RecoveryAppOffset || len(b) > MaxSize {
		return nil
	}
	table := parseTable(b)
	if table == nil {
		return nil
	}
	for _, p := range table {
		if p.label == "recovery" {
			return nil
		}
	}
	primary, ok := findPrimaryApp(table)
	if !ok || primary.offset >= len(b) || u8(b, primary.offset) != 0xE9 {
		return nil
	}
	appSize, err := imageLength(b, primary.offset)
	if err != nil || appSize > VaultAppLimit {
		return nil
	}
	plan, err := planLayoutResult(b, table, primary.offset, appSize, len(b), true, true)
	if err != nil {
		return nil
	}

	// Defensive invariant check: never touch bootloader (<0x9000), id_vault (>=0x6B4000),
	// or legacy_cardid when !vaultIdentity, and never overlap segments.
	for i := range plan.parts {
		a := plan.parts[i]
		if !a.preserve {
			if a.target < 0x9000 || a.target+a.size > RecoveryDataEnd {
				return nil
			}
			if !plan.vaultIdentity && touchesIdentity(a.target, a.size) {
				return nil
			}
		}
		for j := i + 1; j < len(plan.parts); j++ {
			c := plan.parts[j]
			if overlaps(a.target, a.size, c.target, c.size) {
				return nil
			}
		}
	}

	encodedTable := encodeTableWithInstaller(plan.parts)
	segs := []USBSegment{{Offset: tableOffset, Data: encodedTable}}

	sorted := append([]planEntry(nil), plan.parts...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].target < sorted[j].target })
	for _, entry := range sorted {
		if entry.preserve {
			continue
		}
		if entry.p.typ == 1 && entry.p.subtype == 0 {
			// Blank otadata so the boot hook / bootloader always boots factory @ 0x10000.
			segs = append(segs, USBSegment{Offset: entry.target, Data: bytes.Repeat([]byte{0xFF}, entry.size)})
			continue
		}
		if entry.copy && entry.source < len(b) {
			copyLen := min(entry.size, len(b)-entry.source)
			if copyLen > 0 {
				buf := make([]byte, copyLen)
				copy(buf, b[entry.source:entry.source+copyLen])
				segs = append(segs, USBSegment{Offset: entry.target, Data: buf})
			}
		} else if entry.size >= 0x1000 {
			// Clear first 4 KiB sector of empty (all-0xFF or post-EOF) runtime partitions so stale FS headers never collide.
			segs = append(segs, USBSegment{Offset: entry.target, Data: bytes.Repeat([]byte{0xFF}, 0x1000)})
		}
	}

	return &USBPlan{
		Segments:      segs,
		VaultIdentity: plan.vaultIdentity,
		AppSize:       plan.mainSize,
	}
}

func encodeTableWithInstaller(parts []planEntry) []byte {
	out := bytes.Repeat([]byte{0xFF}, tableSize)
	idx := 0
	put := func(typ, subtype, offset, size int, label string, flags uint32) {
		base := idx * 32
		out[base] = 0xAA
		out[base+1] = 0x50
		out[base+2] = byte(typ)
		out[base+3] = byte(subtype)
		binary.LittleEndian.PutUint32(out[base+4:], uint32(offset))
		binary.LittleEndian.PutUint32(out[base+8:], uint32(size))
		for k := 12; k < 32; k++ {
			out[base+k] = 0
		}
		n := min(len(label), 15)
		copy(out[base+12:base+12+n], label[:n])
		binary.LittleEndian.PutUint32(out[base+28:], flags)
		idx++
	}
	for _, e := range parts {
		put(e.p.typ, e.p.subtype, e.target, e.size, e.p.label, e.p.flags)
	}
	put(1, 2, RecoveryNetcfgOffset, RecoveryNetcfgSize, "netcfg", 0)
	put(0, 0x20, RecoveryOffset, RecoverySize, "recovery", 0)

	md5Off := idx * 32
	out[md5Off] = 0xEB
	out[md5Off+1] = 0xEB
	for k := 2; k < 16; k++ {
		out[md5Off+k] = 0xFF
	}
	digest := md5.Sum(out[:md5Off])
	copy(out[md5Off+16:md5Off+32], digest[:])
	return out
}

func u8(b []byte, at int) int {
	if at < 0 || at >= len(b) {
		return -1
	}
	return int(b[at])
}

func u32(b []byte, at int) int { return int(binary.LittleEndian.Uint32(b[at : at+4])) }

func validPartType(typ int) bool { return typ <= 1 || typ >= 0x40 }

func findPrimaryApp(table []partition) (partition, bool) {
	for _, p := range table {
		if p.typ == 0 && p.offset == RecoveryAppOffset && (p.subtype == 0 || p.subtype == 0x10) {
			return p, true
		}
	}
	for _, p := range table {
		if p.typ == 0 && p.subtype == 0 && p.offset >= RecoveryAppOffset && p.offset%0x10000 == 0 {
			return p, true
		}
	}
	for _, p := range table {
		if p.typ == 0 && p.subtype == 0x10 && p.offset >= RecoveryAppOffset && p.offset%0x10000 == 0 {
			return p, true
		}
	}
	return partition{}, false
}

// parseTable reads the partition table at 0x8000; nil when there is none or it is malformed.
func parseTable(b []byte) []partition {
	if len(b) < tableOffset+32 || u8(b, tableOffset) != 0xAA || u8(b, tableOffset+1) != 0x50 {
		return nil
	}
	var out []partition
	for cursor, index := tableOffset, 0; cursor < tableOffset+tableSize; cursor, index = cursor+32, index+1 {
		if cursor+32 > len(b) {
			return nil
		}
		m0, m1 := u8(b, cursor), u8(b, cursor+1)
		if (m0 == 0xFF && m1 == 0xFF) || (m0 == 0xEB && m1 == 0xEB) {
			break
		}
		if m0 != 0xAA || m1 != 0x50 {
			return nil
		}
		raw := b[cursor+12 : cursor+28]
		label := raw
		if i := bytes.IndexAny(raw, "\x00\xff"); i >= 0 {
			label = raw[:i]
		}
		off := int(binary.LittleEndian.Uint32(b[cursor+4:]))
		sz := int(binary.LittleEndian.Uint32(b[cursor+8:]))
		p := partition{
			typ:         u8(b, cursor+2),
			subtype:     u8(b, cursor+3),
			offset:      off,
			size:        sz,
			label:       string(label),
			flags:       binary.LittleEndian.Uint32(b[cursor+28:]),
			index:       index,
			labelHasNul: bytes.IndexByte(raw, 0) >= 0,
		}
		if p.size <= 0 || p.offset < 0x9000 || int64(p.offset)+int64(p.size) > 0x1000000 {
			return nil
		}
		out = append(out, p)
	}
	if len(out) == 0 {
		return nil
	}
	hasApp := false
	for _, p := range out {
		hasApp = hasApp || p.typ == 0
	}
	if !hasApp {
		return nil
	}
	ordered := append([]partition(nil), out...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].offset < ordered[j].offset })
	for k := 1; k < len(ordered); k++ {
		if ordered[k].offset < ordered[k-1].offset+ordered[k-1].size {
			return nil
		}
	}
	return out
}

func overlaps(a, n, b, m int) bool { return a < b+m && b < a+n }

func touchesIdentity(start, size int) bool {
	return overlaps(start, size, PassportIDStart, PassportIDEnd-PassportIDStart)
}

func largestFreeGap(placed []planEntry) (int, int) {
	bestStart, bestLen := 0, 0
	cur := RecoveryAppOffset
	for cur < RecoveryDataEnd {
		blocked := false
		nextBlock := RecoveryDataEnd
		for _, q := range placed {
			if q.target+q.size <= cur {
				continue
			}
			if q.target <= cur {
				cur = q.target + q.size
				blocked = true
				break
			}
			if q.target < nextBlock {
				nextBlock = q.target
			}
		}
		if blocked {
			continue
		}
		if gap := nextBlock - cur; gap > bestLen {
			bestStart = cur
			bestLen = gap
		}
		cur = nextBlock
	}
	return bestStart, bestLen
}

func isTrimmableEmpty(p partition, allowRelocatorV2 bool) bool {
	if !p.empty {
		return false
	}
	if allowRelocatorV2 {
		return (p.typ == 1 && (p.subtype == 0x81 || p.subtype == 0x82 || p.subtype == 0x83 || (p.subtype >= 0x40 && p.subtype <= 0x4F))) ||
			p.typ >= 0x40
	}
	return (p.typ == 1 && (p.subtype == 0x82 || p.subtype == 0x83 || (p.subtype >= 0x40 && p.subtype <= 0x4F))) ||
		p.typ >= 0x40
}

func minKeepSize(origSize int) int { return min(origSize, 0x8000) }

func findSlot(placed []planEntry, size int) int {
	target := RecoveryAppOffset
	for {
		next := target
		for _, q := range placed {
			if overlaps(target, size, q.target, q.size) {
				next = max(next, q.target+q.size)
			}
		}
		if next == target {
			break
		}
		target = next
		if target > RecoveryDataEnd {
			return 0
		}
	}
	if size <= RecoveryDataEnd-target {
		return target
	}
	return 0
}

func totalUsableFree(placed []planEntry) int {
	total := 0
	cur := RecoveryAppOffset
	for cur < RecoveryDataEnd {
		blocked := false
		nextBlock := RecoveryDataEnd
		for _, q := range placed {
			if q.target+q.size <= cur {
				continue
			}
			if q.target <= cur {
				cur = q.target + q.size
				blocked = true
				break
			}
			if q.target < nextBlock {
				nextBlock = q.target
			}
		}
		if blocked {
			continue
		}
		length := (nextBlock - cur) &^ 0xFFF
		if length >= 0x8000 {
			total += length
		}
		cur = nextBlock
	}
	return total
}

func pack(
	table []partition,
	mainIndex int,
	appCap int,
	minAppBytes int,
	totalSize int,
	compactAll bool,
	trimEmptyTail bool,
	allowVault bool,
	allowRelocatorV2 bool,
) (*packResult, error) {
	mainEntry := table[mainIndex]
	hardCap := DirectAppLimit
	if allowVault {
		hardCap = VaultAppLimit
	}
	mainSize := min(mainEntry.size, min(appCap, hardCap))
	if minAppBytes > 0 && mainSize < minAppBytes {
		return nil, nil
	}

	var parts []planEntry
	var fixedReloc []planEntry
	var trimReloc []planEntry
	nvs, identity := false, false

	for i, e := range table {
		p := e
		if p.label == "recovery" {
			if p.typ != 0 || p.subtype != 0x20 {
				return nil, fit(FitImage, "the firmware's Recovery partition is invalid")
			}
			continue
		}
		if p.label == "netcfg" {
			if p.typ != 1 || p.subtype != 2 {
				return nil, fit(FitImage, "the firmware's Wi-Fi partition is invalid")
			}
			continue
		}
		if i == mainIndex {
			p.subtype = 0
			parts = append(parts, planEntry{p: p, source: e.offset, target: RecoveryAppOffset, size: mainSize, copy: true})
			continue
		}
		if p.typ == 0 {
			if !compactAll && p.subtype >= 0x10 && p.subtype <= 0x1F &&
				e.offset+e.size <= RecoveryDataEnd &&
				!overlaps(e.offset, e.size, RecoveryAppOffset, mainSize) &&
				(allowVault || !touchesIdentity(e.offset, e.size)) {
				parts = append(parts, planEntry{p: p, source: e.offset, target: e.offset, size: e.size, copy: true})
			}
			continue
		}
		if p.typ == 1 && p.subtype == 2 && p.label == "nvs" {
			nvs = true
		}
		if e.offset == PassportIDStart && e.size == PassportIDEnd-PassportIDStart && p.typ == 1 {
			if !allowVault {
				identity = true
				parts = append(parts, planEntry{p: p, source: e.offset, target: e.offset, size: e.size, copy: false, preserve: true})
				continue
			}
			if p.label == "legacy_cardid" || p.label == "cardid" {
				continue
			}
			fixedReloc = append(fixedReloc, planEntry{p: p, source: e.offset, target: 0, size: e.size, copy: false})
			continue
		}
		if p.label == "legacy_cardid" {
			return nil, fit(FitImage, "the firmware's legacy_cardid partition offset is invalid")
		}
		shouldCopy := !(p.typ == 1 && p.subtype == 0) && !p.empty
		if e.offset < RecoveryAppOffset && e.offset+e.size <= RecoveryAppOffset {
			parts = append(parts, planEntry{p: p, source: e.offset, target: e.offset, size: e.size, copy: shouldCopy})
			continue
		}
		if e.offset < RecoveryAppOffset && !allowRelocatorV2 {
			return nil, nil
		}

		collides := compactAll ||
			e.offset < RecoveryAppOffset ||
			e.offset+e.size > RecoveryDataEnd ||
			overlaps(e.offset, e.size, RecoveryAppOffset, mainSize) ||
			(!allowVault && touchesIdentity(e.offset, e.size))
		if collides {
			entry := planEntry{p: p, source: e.offset, target: 0, size: e.size, copy: shouldCopy}
			if trimEmptyTail && isTrimmableEmpty(p, allowRelocatorV2) {
				trimReloc = append(trimReloc, entry)
			} else {
				fixedReloc = append(fixedReloc, entry)
			}
		} else {
			parts = append(parts, planEntry{p: p, source: e.offset, target: e.offset, size: e.size, copy: shouldCopy})
		}
	}

	if !nvs {
		return nil, fit(FitImage, "the firmware is missing the standard app or NVS partition")
	}
	extra := 2
	if !allowVault && !identity {
		extra++
	}
	if len(parts)+len(fixedReloc)+len(trimReloc)+extra >= 30 {
		return nil, nil
	}
	if !allowVault && !identity {
		parts = append(parts, planEntry{
			p: partition{
				typ: 1, subtype: 2, offset: PassportIDStart, size: PassportIDEnd - PassportIDStart,
				label: "legacy_cardid", flags: 0, index: -1, labelHasNul: true,
			},
			source:   PassportIDStart,
			target:   PassportIDStart,
			size:     PassportIDEnd - PassportIDStart,
			copy:     false,
			preserve: true,
		})
	}

	sort.SliceStable(fixedReloc, func(i, j int) bool {
		if fixedReloc[i].p.empty != fixedReloc[j].p.empty {
			return !fixedReloc[i].p.empty
		}
		return fixedReloc[i].size > fixedReloc[j].size
	})
	for i := range fixedReloc {
		pl := fixedReloc[i]
		target := findSlot(parts, pl.size)
		if target == 0 {
			return nil, nil
		}
		pl.target = target
		parts = append(parts, pl)
	}

	if len(trimReloc) > 0 {
		baseSize := len(parts)
		allFitFull := true
		desc := append([]planEntry(nil), trimReloc...)
		sort.SliceStable(desc, func(i, j int) bool { return desc[i].size > desc[j].size })
		for _, pl := range desc {
			target := findSlot(parts, pl.size)
			if target == 0 {
				allFitFull = false
				break
			}
			pl.target = target
			pl.copy = false
			parts = append(parts, pl)
		}
		if !allFitFull {
			parts = parts[:baseSize]
			ordered := append([]planEntry(nil), trimReloc...)
			sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].size < ordered[j].size })
			if !allowRelocatorV2 {
				for _, pl := range ordered {
					target := findSlot(parts, pl.size)
					if target == 0 {
						gapStart, rawGapLen := largestFreeGap(parts)
						gapLen := rawGapLen &^ 0xFFF
						minKeep := max(0x8000, min(0x10000, pl.size/4))
						if gapStart != 0 && gapLen >= minKeep && gapLen < pl.size {
							pl.size = gapLen
							pl.copy = false
							target = gapStart
						} else {
							return nil, nil
						}
					}
					pl.target = target
					pl.copy = false
					parts = append(parts, pl)
				}
			} else {
				remFree := totalUsableFree(parts)
				var remReq int64
				minSum := 0
				for _, it := range ordered {
					remReq += int64(it.size)
					minSum += minKeepSize(it.size)
				}
				if remFree < minSum {
					return nil, nil
				}
				for i, pl := range ordered {
					origSz := pl.size
					mk := minKeepSize(origSz)
					remMinAfter := 0
					for j := i + 1; j < len(ordered); j++ {
						remMinAfter += minKeepSize(ordered[j].size)
					}
					if remFree < mk+remMinAfter {
						return nil, nil
					}
					maxAllowed := remFree - remMinAfter
					var budget int
					if i == len(ordered)-1 {
						budget = remFree
					} else {
						budget = int((int64(remFree) * int64(origSz)) / remReq)
					}
					budget = budget &^ 0xFFF
					capBudget := min(origSz, maxAllowed&^0xFFF)
					if budget < mk {
						budget = mk
					}
					if budget > capBudget {
						budget = capBudget
					}
					if budget < mk {
						return nil, nil
					}
					target := findSlot(parts, budget)
					if target == 0 {
						gapStart, rawGapLen := largestFreeGap(parts)
						gapLen := rawGapLen &^ 0xFFF
						if gapStart != 0 && gapLen >= mk {
							budget = min(budget, gapLen)
							target = gapStart
						}
					}
					if target == 0 {
						return nil, nil
					}
					pl.size = budget
					pl.target = target
					pl.copy = false
					parts = append(parts, pl)
					remFree = totalUsableFree(parts)
					remReq -= int64(origSz)
				}
			}
		}
	}

	return &packResult{mainSize: mainSize, vaultIdentity: allowVault, parts: parts}, nil
}

func isPartitionEmpty(b []byte, offset, size int, allowRelocatorV2 bool) bool {
	if offset >= len(b) {
		return true
	}
	if !allowRelocatorV2 {
		return false
	}
	end := min(len(b), offset+size)
	for i := offset; i < end; i++ {
		if b[i] != 0xFF {
			return false
		}
	}
	return true
}

func planLayoutResult(
	b []byte,
	table []partition,
	appOffset int,
	appBytes int,
	totalSize int,
	allowIDVault bool,
	allowRelocatorV2 bool,
) (*packResult, error) {
	if len(table) > 30 {
		return nil, fit(FitImage, "the firmware partition table is invalid")
	}
	marker := tableOffset + len(table)*32
	if marker+32 > len(b) {
		return nil, fit(FitImage, "firmware partition table check failed")
	}
	digest := md5.Sum(b[tableOffset:marker])
	if u8(b, marker) != 0xEB || u8(b, marker+1) != 0xEB || !bytes.Equal(digest[:], b[marker+16:marker+32]) {
		return nil, fit(FitImage, "firmware partition table check failed")
	}

	labels := map[string]bool{}
	filtered := make([]partition, 0, len(table))
	for _, e := range table {
		flagsOk := e.flags == 0
		if allowRelocatorV2 {
			flagsOk = (e.flags &^ 2) == 0
		}
		if e.label == "" || labels[e.label] || !e.labelHasNul || !flagsOk || !validPartType(e.typ) ||
			e.offset%0x1000 != 0 || e.size%0x1000 != 0 || (e.typ == 0 && e.offset%0x10000 != 0) {
			return nil, fit(FitImage, "the firmware's partition format isn't supported")
		}
		labels[e.label] = true
		empty := isPartitionEmpty(b, e.offset, e.size, allowRelocatorV2)
		if e.offset >= MaxSize || int64(e.offset)+int64(e.size) > MaxSize {
			if e.typ != 0 && empty {
				continue
			}
			return nil, fit(FitImage, "the firmware's partition format isn't supported")
		}
		e.empty = empty
		filtered = append(filtered, e)
	}

	mainIndex := -1
	for i, p := range filtered {
		if p.typ == 0 && p.offset == appOffset && (p.subtype == 0 || (p.subtype >= 0x10 && p.subtype <= 0x1F)) {
			mainIndex = i
			break
		}
	}
	if mainIndex < 0 {
		if primary, ok := findPrimaryApp(filtered); ok {
			for i, p := range filtered {
				if p.index == primary.index {
					mainIndex = i
					break
				}
			}
		}
	}
	if mainIndex < 0 {
		return nil, fit(FitImage, "the firmware is missing the standard app or NVS partition")
	}

	hardLimit := DirectAppLimit
	if allowIDVault {
		hardLimit = VaultAppLimit
	}
	if appBytes > hardLimit {
		return nil, fit(FitAppTooBig, "the firmware app is larger than the partition it installs to")
	}

	shrunk := 0
	if appBytes > 0 {
		shrunk = (appBytes + 0xFFF) &^ 0xFFF
	}

	tryPack := func(appCap int, compactAll, trimEmptyTail, allowVault bool) (*packResult, error) {
		return pack(filtered, mainIndex, appCap, appBytes, totalSize, compactAll, trimEmptyTail, allowVault, allowRelocatorV2)
	}

	// Stages 1-4: keep legacy_cardid in-place at 0x356000 whenever app <= 3.27 MiB.
	if appBytes <= DirectAppLimit {
		capDirect := DirectAppLimit
		if shrunk > 0 && shrunk <= DirectAppLimit {
			capDirect = shrunk
		}
		type attempt struct {
			cap     int
			compact bool
			trim    bool
			cond    bool
		}
		attempts := []attempt{
			{DirectAppLimit, false, false, true},
			{DirectAppLimit, true, false, true},
			{shrunk, true, false, shrunk > 0 && shrunk <= DirectAppLimit},
			{capDirect, true, true, totalSize > 0},
		}
		for _, a := range attempts {
			if !a.cond {
				continue
			}
			res, err := tryPack(a.cap, a.compact, a.trim, false)
			if err != nil {
				return nil, err
			}
			if res != nil {
				return res, nil
			}
		}
	}

	// Stages 5-6: vault legacy_cardid to 0x6B4000..0x6B7FFF to fit large apps up to 6.64 MiB.
	if allowIDVault {
		capVault := VaultAppLimit
		if shrunk > 0 && shrunk <= VaultAppLimit {
			capVault = shrunk
		}
		type attempt struct {
			cap  int
			trim bool
			cond bool
		}
		attempts := []attempt{
			{VaultAppLimit, false, true},
			{shrunk, false, shrunk > 0 && shrunk <= VaultAppLimit},
			{capVault, true, totalSize > 0},
		}
		for _, a := range attempts {
			if !a.cond {
				continue
			}
			res, err := tryPack(a.cap, true, a.trim, true)
			if err != nil {
				return nil, err
			}
			if res != nil {
				return res, nil
			}
		}
	}

	return nil, fit(FitNoSpace, "not enough space to install resource partitions")
}

// imageLength is the length of the ESP app image at start, with its checksum block and optional SHA-256.
func imageLength(raw []byte, start int) (int, error) {
	if start < 0 || start+33 > len(raw) || raw[start] != 0xE9 {
		return 0, fit(FitImage, "no ESP32 app image found in the firmware")
	}
	count := int(raw[start+1])
	if count < 1 || count > 16 {
		return 0, fit(FitImage, "the firmware app image's segment count is invalid")
	}
	cursor := start + 24
	checksum := byte(0xEF)
	for range count {
		if cursor+8 > len(raw) {
			return 0, fit(FitImage, "the firmware app image is incomplete")
		}
		size := int(binary.LittleEndian.Uint32(raw[cursor+4:]))
		begin := cursor + 8
		end := begin + size
		if size == 0 || end > len(raw) || end < begin {
			return 0, fit(FitImage, "the firmware app image's data is incomplete")
		}
		for _, c := range raw[begin:end] {
			checksum ^= c
		}
		cursor = end
	}
	checksumEnd := ((cursor-start)/16 + 1) * 16
	if start+checksumEnd > len(raw) || raw[start+checksumEnd-1] != checksum {
		return 0, fit(FitImage, "firmware app image check failed")
	}
	if raw[start+23] == 1 {
		if start+checksumEnd+32 > len(raw) {
			return 0, fit(FitImage, "firmware app SHA-256 check failed")
		}
		sum := sha256.Sum256(raw[start : start+checksumEnd])
		if !bytes.Equal(sum[:], raw[start+checksumEnd:start+checksumEnd+32]) {
			return 0, fit(FitImage, "firmware app SHA-256 check failed")
		}
		return checksumEnd + 32, nil
	}
	return checksumEnd, nil
}
