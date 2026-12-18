package firmware

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const (
	ZipSector      = 0x1000
	ZipMaxFlash    = 32 << 20
	ZipMaxSize     = 64 << 20
	ZipMaxManifest = 256 << 10
	ZipMaxEntries  = 256
)

var (
	chipIDNames = map[uint16]string{
		2:  "esp32s2",
		5:  "esp32c3",
		9:  "esp32s3",
		12: "esp32c2",
		13: "esp32c6",
		16: "esp32h2",
		18: "esp32p4",
		23: "esp32c5",
	}
	flashArgLineRe = regexp.MustCompile(`(?i)^\s*(0x[0-9a-f]+)\s+(\S.*?)\s*$`)
	offsetRe       = regexp.MustCompile(`(?i)^(0x[0-9a-f]+|\d+)$`)
	nonAlnumRe     = regexp.MustCompile(`[^a-z0-9]`)
)

// ZipSegment is one firmware binary extracted from a ZIP package with its flash offset.
type ZipSegment struct {
	Name    string
	Address int
	Data    []byte
}

// ZipPackage is a parsed and validated local firmware ZIP package.
type ZipPackage struct {
	Segments []ZipSegment
	Chip     string
}

// IsSingleMerged reports whether the ZIP resolves to a single complete merged image at 0x0.
func (p *ZipPackage) IsSingleMerged() bool {
	return len(p.Segments) == 1 && p.Segments[0].Address == 0 && IsMergedImage(p.Segments[0].Data)
}

// IsZipPathOrMagic reports whether path ends with .zip or starts with ZIP PK magic bytes.
func IsZipPathOrMagic(filePath string) bool {
	if strings.HasSuffix(strings.ToLower(strings.TrimSpace(filePath)), ".zip") {
		return true
	}
	f, err := os.Open(filePath)
	if err != nil {
		return false
	}
	defer f.Close()
	var head [4]byte
	if _, err := io.ReadFull(f, head[:]); err != nil {
		return false
	}
	return head[0] == 0x50 && head[1] == 0x4B && ((head[2] == 0x03 && head[3] == 0x04) || (head[2] == 0x05 && head[3] == 0x06))
}

// IsMergedImage matches apps/web/lib/firmware-zip.ts: partition table AA 50 at 0x8000 and
// an ESP bootloader magic 0xE9 at 0x0, 0x1000, or 0x2000.
func IsMergedImage(data []byte) bool {
	if len(data) <= 0x9000 || data[0x8000] != 0xAA || data[0x8001] != 0x50 {
		return false
	}
	return data[0] == 0xE9 || data[0x1000] == 0xE9 || data[0x2000] == 0xE9
}

type zipExpected struct {
	hasSize bool
	size    int64
	sha256  string
}

// ReadZipFile reads, optionally checks outer Size/SHA256, and validates a firmware ZIP for ESP32-C3.
func ReadZipFile(filePath string, want Expect) (*ZipPackage, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if st.Size() == 0 {
		return nil, ErrEmpty
	}
	if st.Size() > ZipMaxSize {
		return nil, fmt.Errorf("%w: ZIP exceeds 64 MB", ErrTooLarge)
	}
	if want.Size > 0 && st.Size() != want.Size {
		return nil, fmt.Errorf("%w: expected %d bytes, got %d", ErrSize, want.Size, st.Size())
	}
	raw, err := io.ReadAll(io.LimitReader(f, ZipMaxSize+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > ZipMaxSize {
		return nil, fmt.Errorf("%w: ZIP exceeds 64 MB", ErrTooLarge)
	}
	if want.SHA256 != "" {
		sum := sha256.Sum256(raw)
		if !strings.EqualFold(hex.EncodeToString(sum[:]), want.SHA256) {
			return nil, ErrChecksum
		}
	}
	return ReadZipForPassport(raw)
}

// VerifyZip validates a firmware ZIP file without keeping its unpacked contents.
func VerifyZip(filePath string, want Expect) error {
	_, err := ReadZipFile(filePath, want)
	return err
}

// ReadZipForPassport parses a firmware ZIP and enforces ESP32-C3 chip + bootloader checks.
func ReadZipForPassport(raw []byte) (*ZipPackage, error) {
	pkg, err := ReadZip(raw)
	if err != nil {
		return nil, err
	}
	if err := AssertFirmwareChip(pkg.Chip, "ESP32-C3"); err != nil {
		return nil, err
	}
	for _, seg := range pkg.Segments {
		if seg.Address == 0 && len(seg.Data) >= 24 && seg.Data[0] == 0xE9 {
			if err := CheckHeader(seg.Data); err != nil {
				return nil, err
			}
			if err := CheckBootloader(seg.Data[:min(len(seg.Data), 0x8000)]); err != nil {
				return nil, err
			}
		}
	}
	return pkg, nil
}

// AssertFirmwareChip verifies that an expected chip (if present) matches connected chip.
func AssertFirmwareChip(expected, connected string) error {
	if strings.TrimSpace(expected) == "" {
		return nil
	}
	norm := func(s string) string { return nonAlnumRe.ReplaceAllString(strings.ToLower(s), "") }
	if norm(expected) != norm(connected) {
		return fmt.Errorf("%w: package targets %s, connected %s", ErrWrongChip, expected, connected)
	}
	return nil
}

// CheckBootloader verifies the ESP bootloader segment checksum (mirrors pkg/device/flash.go).
func CheckBootloader(b []byte) error {
	const imageHeader = 24
	if len(b) < imageHeader {
		return errors.New("bootloader image is truncated")
	}
	pos, sum := imageHeader, byte(0xEF)
	for i := range int(b[1]) {
		if pos+8 > len(b) {
			return fmt.Errorf("bootloader segment %d is truncated", i)
		}
		n := int(binary.LittleEndian.Uint32(b[pos+4:]))
		pos += 8
		if n > len(b)-pos {
			return fmt.Errorf("bootloader segment %d is truncated", i)
		}
		for _, c := range b[pos : pos+n] {
			sum ^= c
		}
		pos += n
	}
	pos += 15 - pos%16
	if pos >= len(b) {
		return errors.New("bootloader checksum is missing")
	}
	if b[pos] != sum {
		return errors.New("bootloader checksum mismatch")
	}
	return nil
}

// ReadZip parses a local firmware ZIP archive matching apps/web/lib/firmware-zip.ts.
func ReadZip(raw []byte) (*ZipPackage, error) {
	if len(raw) == 0 {
		return nil, ErrEmpty
	}
	if len(raw) > ZipMaxSize {
		return nil, fmt.Errorf("%w: ZIP exceeds 64 MB", ErrTooLarge)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, fmt.Errorf("invalid firmware ZIP: %w", err)
	}
	if len(zr.File) > ZipMaxEntries {
		return nil, fmt.Errorf("%w: ZIP has too many entries (%d)", ErrTooLarge, len(zr.File))
	}

	entries := make([]*zip.File, 0, len(zr.File))
	byName := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		name := f.Name
		if strings.HasSuffix(name, "/") || strings.HasPrefix(name, "__MACOSX/") || strings.HasPrefix(zipBase(name), "._") {
			continue
		}
		if _, dup := byName[name]; dup {
			return nil, fmt.Errorf("invalid firmware ZIP: duplicate entry %s", name)
		}
		byName[name] = f
		entries = append(entries, f)
	}

	readEntry := func(f *zip.File, limit int64) ([]byte, error) {
		if f.Flags&1 != 0 {
			return nil, fmt.Errorf("password-protected ZIP entry is not supported: %s", f.Name)
		}
		if f.Method != zip.Store && f.Method != zip.Deflate {
			return nil, fmt.Errorf("unsupported ZIP compression method (%d): %s", f.Method, f.Name)
		}
		if int64(f.UncompressedSize64) > limit {
			return nil, fmt.Errorf("%w: %s", ErrTooLarge, f.Name)
		}
		rc, err := f.Open()
		if err != nil {
			return nil, fmt.Errorf("cannot read ZIP entry %s: %w", f.Name, err)
		}
		defer rc.Close()
		data, err := io.ReadAll(io.LimitReader(rc, limit+1))
		if err != nil {
			return nil, fmt.Errorf("invalid ZIP entry %s: %w", f.Name, err)
		}
		if int64(len(data)) > limit {
			return nil, fmt.Errorf("%w: %s", ErrTooLarge, f.Name)
		}
		if uint64(len(data)) != f.UncompressedSize64 {
			return nil, fmt.Errorf("invalid ZIP entry size: %s", f.Name)
		}
		return data, nil
	}

	readJSON := func(f *zip.File) (map[string]any, error) {
		data, err := readEntry(f, ZipMaxManifest)
		if err != nil {
			return nil, err
		}
		var m map[string]any
		if err := json.Unmarshal(data, &m); err != nil || m == nil {
			return nil, fmt.Errorf("invalid firmware manifest: %s", f.Name)
		}
		return m, nil
	}

	only := func(base string) (*zip.File, error) {
		var found []*zip.File
		for _, e := range entries {
			if zipBase(e.Name) == base {
				found = append(found, e)
			}
		}
		if len(found) > 1 {
			return nil, fmt.Errorf("invalid firmware manifest: multiple %s files", base)
		}
		if len(found) == 1 {
			return found[0], nil
		}
		return nil, nil
	}

	readImage := func(imgPath string, exp *zipExpected) ([]byte, error) {
		f, ok := byName[imgPath]
		if !ok {
			return nil, fmt.Errorf("missing firmware file in ZIP: %s", imgPath)
		}
		data, err := readEntry(f, ZipMaxFlash)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 {
			return nil, fmt.Errorf("empty firmware file in ZIP: %s", imgPath)
		}
		if exp != nil {
			if exp.hasSize && int64(len(data)) != exp.size {
				return nil, fmt.Errorf("%w: %s size mismatch", ErrChecksum, imgPath)
			}
			if exp.sha256 != "" {
				sum := sha256.Sum256(data)
				if !strings.EqualFold(hex.EncodeToString(sum[:]), exp.sha256) {
					return nil, fmt.Errorf("%w: %s SHA-256 mismatch", ErrChecksum, imgPath)
				}
			}
		}
		return data, nil
	}

	var chip string
	var segments []ZipSegment

	jsonArgs, err := only("flasher_args.json")
	if err != nil {
		return nil, err
	}
	var textArgs *zip.File
	if jsonArgs == nil {
		textArgs, err = only("flash_args")
		if err != nil {
			return nil, err
		}
	}
	args := jsonArgs
	if args == nil {
		args = textArgs
	}

	if args != nil {
		type fileEntry struct {
			offset string
			file   any
		}
		var files []fileEntry
		if jsonArgs != nil {
			val, err := readJSON(jsonArgs)
			if err != nil {
				return nil, err
			}
			if extra, ok := val["extra_esptool_args"].(map[string]any); ok {
				if c, ok := extra["chip"].(string); ok {
					chip = c
				}
			}
			if ff, ok := val["flash_files"].(map[string]any); ok {
				for k, v := range ff {
					files = append(files, fileEntry{offset: k, file: v})
				}
			}
		} else {
			rawArgs, err := readEntry(args, ZipMaxManifest)
			if err != nil {
				return nil, err
			}
			for _, line := range strings.Split(string(rawArgs), "\n") {
				if m := flashArgLineRe.FindStringSubmatch(strings.TrimSuffix(line, "\r")); m != nil {
					files = append(files, fileEntry{offset: m[1], file: m[2]})
				}
			}
		}
		if len(files) == 0 {
			return nil, fmt.Errorf("empty flash manifest: %s", args.Name)
		}
		folder := zipFolder(args.Name)
		type checkItem struct {
			file any
			exp  zipExpected
		}
		checks := map[int]checkItem{}
		if mf, ok := byName[folder+"firmware-manifest.json"]; ok {
			val, err := readJSON(mf)
			if err != nil {
				return nil, err
			}
			if arr, ok := val["segments"].([]any); ok {
				for _, rawItem := range arr {
					item, ok := rawItem.(map[string]any)
					if !ok {
						continue
					}
					offRaw := item["address"]
					if offRaw == nil {
						offRaw = item["offset"]
					}
					off, err := parseZipOffset(offRaw)
					if err != nil {
						return nil, err
					}
					checks[off] = checkItem{file: item["file"], exp: zipExpectedFrom(item, "size")}
				}
			}
			if len(checks) > 0 && len(checks) != len(files) {
				return nil, fmt.Errorf("invalid firmware manifest: segment count mismatch in %s", mf.Name)
			}
		}
		for _, fe := range files {
			addr, err := parseZipOffset(fe.offset)
			if err != nil {
				return nil, err
			}
			fileStr, ok := fe.file.(string)
			check, hasCheck := checks[addr]
			if !ok || (len(checks) > 0 && (!hasCheck || check.file != fileStr)) {
				return nil, fmt.Errorf("invalid manifest file entry: %v", fe.file)
			}
			var exp *zipExpected
			if hasCheck {
				e := check.exp
				exp = &e
			}
			data, err := readImage(folder+fileStr, exp)
			if err != nil {
				return nil, err
			}
			segments = append(segments, ZipSegment{Name: zipBase(fileStr), Address: addr, Data: data})
		}
	} else {
		type mergedRef struct {
			imgPath string
			exp     zipExpected
			chip    string
		}
		var merged []mergedRef
		for _, e := range entries {
			if !strings.HasSuffix(strings.ToLower(e.Name), "manifest.json") || int64(e.UncompressedSize64) > ZipMaxManifest {
				continue
			}
			val, err := readJSON(e)
			if err != nil {
				return nil, err
			}
			imgObj := val
			if fi, ok := val["full_image"].(map[string]any); ok {
				imgObj = fi
			}
			if imgObj["kind"] != "merged-installation" {
				continue
			}
			fileStr, ok := imgObj["file"].(string)
			if !ok {
				continue
			}
			off, err := parseZipOffset(imgObj["write_offset"])
			if err != nil || off != 0 {
				return nil, fmt.Errorf("invalid merged manifest write_offset: %s", e.Name)
			}
			c, _ := val["chip"].(string)
			merged = append(merged, mergedRef{imgPath: zipFolder(e.Name) + fileStr, exp: zipExpectedFrom(imgObj, "size_bytes"), chip: c})
		}
		if len(merged) > 1 {
			return nil, errors.New("ZIP contains multiple merged firmware manifests")
		}
		if len(merged) == 1 {
			m := merged[0]
			chip = m.chip
			exp := m.exp
			data, err := readImage(m.imgPath, &exp)
			if err != nil {
				return nil, err
			}
			segments = append(segments, ZipSegment{Name: zipBase(m.imgPath), Address: 0, Data: data})
		} else {
			var bins []*zip.File
			for _, e := range entries {
				if strings.HasSuffix(strings.ToLower(e.Name), ".bin") {
					bins = append(bins, e)
				}
			}
			if len(bins) == 0 {
				return nil, errors.New("no .bin firmware file found in ZIP")
			}
			for _, bin := range bins {
				data, err := readEntry(bin, ZipMaxFlash)
				if err != nil {
					return nil, err
				}
				if IsMergedImage(data) {
					segments = append(segments, ZipSegment{Name: zipBase(bin.Name), Address: 0, Data: data})
				}
			}
			if len(segments) != 1 {
				return nil, errors.New("cannot determine write address: ZIP has no flasher_args.json manifest and is not a single merged image")
			}
		}
	}

	sort.Slice(segments, func(i, j int) bool { return segments[i].Address < segments[j].Address })
	prevEnd := 0
	for _, seg := range segments {
		end := seg.Address + len(seg.Data)
		if seg.Address < 0 || seg.Address%ZipSector != 0 || end > ZipMaxFlash {
			return nil, fmt.Errorf("invalid segment address or size: %s @ 0x%x", seg.Name, seg.Address)
		}
		if seg.Address < prevEnd {
			return nil, fmt.Errorf("firmware segments overlap at %s", seg.Name)
		}
		prevEnd = ((end + ZipSector - 1) / ZipSector) * ZipSector
	}
	if detected := detectChipFromSegments(segments); detected != "" {
		chip = detected
	}
	return &ZipPackage{Segments: segments, Chip: chip}, nil
}

func detectChipFromSegments(segments []ZipSegment) string {
	for _, seg := range segments {
		for _, at := range []int{0, 0x1000, 0x2000} {
			if len(seg.Data) > at+24 && seg.Data[at] == 0xE9 {
				return chipIDNames[binary.LittleEndian.Uint16(seg.Data[at+12:at+14])]
			}
		}
	}
	return ""
}

func zipExpectedFrom(item map[string]any, sizeKey string) zipExpected {
	var exp zipExpected
	if f, ok := item[sizeKey].(float64); ok {
		exp.hasSize = true
		exp.size = int64(f)
	}
	if s, ok := item["sha256"].(string); ok {
		exp.sha256 = s
	}
	return exp
}

func parseZipOffset(v any) (int, error) {
	text := strings.TrimSpace(fmt.Sprint(v))
	if v == nil || !offsetRe.MatchString(text) {
		return 0, fmt.Errorf("invalid write offset: %v", v)
	}
	n, err := strconv.ParseInt(text, 0, 64)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("invalid write offset: %v", v)
	}
	return int(n), nil
}

func zipBase(p string) string {
	if idx := strings.LastIndexByte(p, '/'); idx >= 0 {
		return p[idx+1:]
	}
	return p
}

func zipFolder(p string) string {
	if idx := strings.LastIndexByte(p, '/'); idx >= 0 {
		return p[:idx+1]
	}
	return ""
}

var _ = path.Base // keep path semantics clear (ZIP always uses '/')
