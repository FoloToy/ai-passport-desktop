package firmware

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"testing"
)

// appImage is a one-segment ESP32-C3 app image with a valid checksum and appended SHA-256.
func appImage(dataLen int) []byte {
	b := make([]byte, 24+8+dataLen)
	b[0], b[1] = 0xE9, 1
	b[12] = 5
	b[23] = 1
	binary.LittleEndian.PutUint32(b[24+4:], uint32(dataLen))
	sum := byte(0xEF)
	for i := 0; i < dataLen; i++ {
		b[32+i] = byte(i * 7)
		sum ^= b[32+i]
	}
	end := (len(b)/16 + 1) * 16
	out := make([]byte, end, end+32)
	copy(out, b)
	out[end-1] = sum
	h := sha256.Sum256(out)
	return append(out, h[:]...)
}

type part struct {
	typ, sub     byte
	offset, size uint32
	label        string
	flags        uint32
}

func mergedAt(parts []part, appOffset int, app []byte, totalLen int) []byte {
	if totalLen < appOffset+len(app) {
		totalLen = appOffset + len(app)
	}
	b := bytes.Repeat([]byte{0xFF}, totalLen)
	at := 0x8000
	for _, p := range parts {
		e := b[at : at+32]
		for i := range e {
			e[i] = 0
		}
		e[0], e[1], e[2], e[3] = 0xAA, 0x50, p.typ, p.sub
		binary.LittleEndian.PutUint32(e[4:], p.offset)
		binary.LittleEndian.PutUint32(e[8:], p.size)
		copy(e[12:28], p.label)
		binary.LittleEndian.PutUint32(e[28:], p.flags)
		at += 32
	}
	sum := md5.Sum(b[0x8000:at])
	b[at], b[at+1] = 0xEB, 0xEB
	copy(b[at+16:at+32], sum[:])
	copy(b[appOffset:], app)
	return b
}

func merged(parts []part, app []byte) []byte {
	return mergedAt(parts, 0x10000, app, 0x10000+len(app))
}

var standard = []part{
	{1, 2, 0x9000, 0x6000, "nvs", 0},
	{1, 1, 0xF000, 0x1000, "phy_init", 0},
	{0, 0, 0x10000, 0x200000, "factory", 0},
	{1, 0x82, 0x210000, 0x100000, "storage", 0},
}

func TestInspectRecoveryMerged(t *testing.T) {
	img := merged(standard, appImage(1000))
	got, err := InspectRecovery(img, "")
	if err != nil {
		t.Fatal(err)
	}
	if !got.Merged || got.AppOffset != 0x10000 || got.AppSize != 1040+32 || got.VaultIdentity {
		t.Fatalf("%+v", got)
	}
	sum := sha256.Sum256(img)
	if got.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatal("sha")
	}
	if _, err := InspectRecovery(img, "00"); !isKind(err, FitChecksum) {
		t.Fatalf("checksum: %v", err)
	}
}

func TestInspectRecoveryPlainApp(t *testing.T) {
	got, err := InspectRecovery(appImage(100), "")
	if err != nil || got.Merged || got.AppOffset != 0 || got.VaultIdentity {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestInspectRecoveryRelocatorV2Features(t *testing.T) {
	// 1. Primary app at 0x20000 (ota_0) + conflicting extra ota_1 + post-EOF >8 MiB empty partition.
	parts := []part{
		{1, 2, 0x9000, 0x6000, "nvs", 0},
		{1, 0, 0x10000, 0x2000, "otadata", 0},
		{0, 0x10, 0x20000, 0x300000, "ota_0", 0},
		{0, 0x11, 0x320000, 0x400000, "ota_1", 0},         // overlaps cardid & recovery -> dropped
		{1, 0x82, 0x800000, 0x400000, "big_spiffs", 0},    // >8 MiB and post-EOF empty -> dropped
		{1, 0x83, 0x720000, 0xE0000, "littlefs", 0},       // empty runtime FS -> relocated & trimmed
	}
	img := mergedAt(parts, 0x20000, appImage(1000), 0x20000+2000)
	got, err := InspectRecovery(img, "")
	if err != nil {
		t.Fatalf("expected relocator v2 layout to pass: %v", err)
	}
	if !got.Merged || got.AppOffset != 0x20000 {
		t.Fatalf("unexpected inspection: %+v", got)
	}

	// 2. Large app (>3.27 MiB, <=6.64 MiB) succeeds with id_vault enabled, fails when disabled.
	bigApp := appImage(0x360000) // ~3.38 MiB
	bigParts := []part{
		{1, 2, 0x9000, 0x6000, "nvs", 0},
		{1, 1, 0xF000, 0x1000, "phy_init", 0},
		{0, 0, 0x10000, 0x500000, "factory", 0},
		{1, 0x82, 0x510000, 0x100000, "storage", 0},
	}
	bigImg := merged(bigParts, bigApp)
	got, err = InspectRecoveryWithCaps(bigImg, "", true, true)
	if err != nil {
		t.Fatalf("expected vaulted large app to succeed: %v", err)
	}
	if !got.VaultIdentity {
		t.Fatalf("expected VaultIdentity=true, got %+v", got)
	}
	if _, err := InspectRecoveryWithCaps(bigImg, "", false, true); !isKind(err, FitAppTooBig) {
		t.Fatalf("expected FitAppTooBig without id_vault, got %v", err)
	}

	// 3. App > 6.64 MiB fails with FitAppTooBig.
	tooBig := appImage(VaultAppLimit + 0x1000)
	if _, err := InspectRecovery(tooBig, ""); !isKind(err, FitAppTooBig) {
		t.Fatalf("expected FitAppTooBig for >6.64 MiB app, got %v", err)
	}
}

func TestInspectRecoveryRejects(t *testing.T) {
	// Non-empty resource partition too big to fit alongside app.
	hugeDataParts := []part{
		{1, 2, 0x9000, 0x6000, "nvs", 0},
		{0, 0, 0x10000, 0x300000, "factory", 0},
		{1, 0x82, 0x310000, 0x480000, "assets", 0},
	}
	hugeImg := mergedAt(hugeDataParts, 0x10000, appImage(0x280000), 0x790000)
	hugeImg[0x310000] = 0x42 // mark non-empty so it cannot be trimmed
	if _, err := InspectRecovery(hugeImg, ""); !isKind(err, FitNoSpace) {
		t.Fatalf("huge non-empty assets: want FitNoSpace, got %v", err)
	}

	noNVS := []part{standard[1], standard[2]}
	if _, err := InspectRecovery(merged(noNVS, appImage(100)), ""); !isKind(err, FitImage) {
		t.Fatalf("no nvs: %v", err)
	}
	wrongChip := appImage(100)
	wrongChip[12] = 9
	if _, err := InspectRecovery(wrongChip, ""); !isKind(err, FitImage) {
		t.Fatalf("chip: %v", err)
	}
	broken := appImage(100)
	broken[40] ^= 1
	if _, err := InspectRecovery(broken, ""); !isKind(err, FitImage) {
		t.Fatalf("checksum byte: %v", err)
	}
	if _, err := InspectRecovery(nil, ""); !isKind(err, FitImage) {
		t.Fatalf("empty: %v", err)
	}
}

func TestBuildUSBPlan(t *testing.T) {
	// Standard community play keeps cardid in place and appends netcfg + recovery.
	img := merged(standard, appImage(2048))
	plan := BuildUSBPlan(img)
	if plan == nil {
		t.Fatal("expected non-nil USBPlan")
	}
	if plan.VaultIdentity {
		t.Fatal("small play should not vault identity")
	}
	if len(plan.Segments) == 0 || plan.Segments[0].Offset != tableOffset || len(plan.Segments[0].Data) != tableSize {
		t.Fatalf("first segment should be partition table, got %+v", plan.Segments[0].Offset)
	}
	// Verify encoded table contains netcfg & recovery and never writes >= 0x6B4000 or cardid.
	for _, s := range plan.Segments {
		if s.Offset == tableOffset {
			continue
		}
		if s.Offset+len(s.Data) > RecoveryDataEnd {
			t.Fatalf("segment 0x%x+%d exceeds RecoveryDataEnd", s.Offset, len(s.Data))
		}
		if overlaps(s.Offset, len(s.Data), PassportIDStart, PassportIDEnd-PassportIDStart) {
			t.Fatalf("segment 0x%x+%d touches cardid", s.Offset, len(s.Data))
		}
	}
	// Verify partition table in segment 0 parses with recovery & netcfg.
	fake := bytes.Repeat([]byte{0xFF}, 0x9000)
	copy(fake[tableOffset:], plan.Segments[0].Data)
	parsed := parseTable(fake)
	if parsed == nil {
		t.Fatal("encoded table failed to parse")
	}
	hasRec, hasNetcfg, hasCardID := false, false, false
	for _, p := range parsed {
		switch p.label {
		case "recovery":
			hasRec = p.offset == RecoveryOffset && p.size == RecoverySize
		case "netcfg":
			hasNetcfg = p.offset == RecoveryNetcfgOffset && p.size == RecoveryNetcfgSize
		case "legacy_cardid":
			hasCardID = p.offset == PassportIDStart && p.size == PassportIDEnd-PassportIDStart
		}
	}
	if !hasRec || !hasNetcfg || !hasCardID {
		t.Fatalf("missing required partitions: rec=%v netcfg=%v cardid=%v", hasRec, hasNetcfg, hasCardID)
	}

	// Image that already has a recovery partition returns nil (flash normally from 0x0).
	withRec := append(append([]part{}, standard...), part{0, 0x20, RecoveryOffset, RecoverySize, "recovery", 0})
	if BuildUSBPlan(merged(withRec, appImage(1024))) != nil {
		t.Fatal("image containing recovery partition must return nil USBPlan")
	}

	// Large play (>3.27 MiB) vaults identity.
	bigParts := []part{
		{1, 2, 0x9000, 0x6000, "nvs", 0},
		{0, 0, 0x10000, 0x500000, "factory", 0},
	}
	bigPlan := BuildUSBPlan(merged(bigParts, appImage(0x360000)))
	if bigPlan == nil || !bigPlan.VaultIdentity {
		t.Fatalf("expected vaulted USBPlan, got %+v", bigPlan)
	}
}

func TestCardIDBuildAndReadRoundTrip(t *testing.T) {
	part, err := BuildCardID("4c11ae326234", "secret-key-123", "pk_passport", "1.0")
	if err != nil {
		t.Fatal(err)
	}
	if len(part) != 0x4000 {
		t.Fatalf("len=%d", len(part))
	}
	got := ReadCardID(part)
	if got == nil {
		t.Fatal("ReadCardID returned nil")
	}
	if got["DeviceKey"] != "4c11ae326234" || got["DeviceSecret"] != "secret-key-123" ||
		got["ProductKey"] != "pk_passport" || got["HardwareVersion"] != "1.0" {
		t.Fatalf("unexpected values: %+v", got)
	}
	// Blank or corrupted partition returns nil.
	if ReadCardID(bytes.Repeat([]byte{0xFF}, 0x4000)) != nil {
		t.Fatal("blank partition should return nil")
	}
	corrupt := append([]byte(nil), part...)
	corrupt[64+4] ^= 1
	if ReadCardID(corrupt) != nil {
		t.Fatal("corrupted entry should return nil")
	}
}

func isKind(err error, k FitKind) bool {
	var fe *FitError
	return errors.As(err, &fe) && fe.Kind == k
}
