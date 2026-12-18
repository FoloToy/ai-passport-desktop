package firmware

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func makeValidBootloader(chipID uint16) []byte {
	seg := []byte{0x11, 0x22, 0x33, 0x44}
	out := make([]byte, 0x100)
	out[0] = 0xE9
	out[1] = 1
	binary.LittleEndian.PutUint16(out[12:14], chipID)
	binary.LittleEndian.PutUint32(out[24:28], 0x3FC80000)
	binary.LittleEndian.PutUint32(out[28:32], uint32(len(seg)))
	copy(out[32:], seg)
	sum := byte(0xEF)
	for _, b := range seg {
		sum ^= b
	}
	pos := 32 + len(seg)
	out[pos+15-pos%16] = sum
	return out
}

func makeMerged(chipID uint16) []byte {
	out := bytes.Repeat([]byte{0xFF}, 0x10000)
	copy(out, makeValidBootloader(chipID))
	out[0x8000] = 0xAA
	out[0x8001] = 0x50
	return out
}

func makeTestZip(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, data := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func shaHex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func TestReadZipFlasherArgsWithManifest(t *testing.T) {
	bl := makeValidBootloader(ChipESP32C3)
	pt := bytes.Repeat([]byte{0xFF}, 0x1000)
	pt[0], pt[1] = 0xAA, 0x50
	app := bytes.Repeat([]byte{0x42}, 0x2000)

	args := `{"extra_esptool_args":{"chip":"esp32c3"},"flash_files":{"0x10000":"app.bin","0x0":"bootloader/bootloader.bin","0x8000":"partition-table.bin"}}`
	manifest := fmt.Sprintf(`{"segments":[{"address":"0x0","file":"bootloader/bootloader.bin","size":%d,"sha256":"%s"},{"address":"0x8000","file":"partition-table.bin","size":%d,"sha256":"%s"},{"address":"0x10000","file":"app.bin","size":%d,"sha256":"%s"}]}`,
		len(bl), shaHex(bl), len(pt), shaHex(pt), len(app), shaHex(app))

	raw := makeTestZip(t, map[string][]byte{
		"__MACOSX/._flasher_args.json": []byte{1, 2, 3},
		"pkg/._app.bin":                []byte{4, 5, 6},
		"pkg/flasher_args.json":        []byte(args),
		"pkg/firmware-manifest.json":   []byte(manifest),
		"pkg/bootloader/bootloader.bin": bl,
		"pkg/partition-table.bin":      pt,
		"pkg/app.bin":                  app,
	})

	pkg, err := ReadZipForPassport(raw)
	if err != nil {
		t.Fatalf("ReadZipForPassport failed: %v", err)
	}
	if pkg.Chip != "esp32c3" || pkg.IsSingleMerged() || len(pkg.Segments) != 3 {
		t.Fatalf("unexpected pkg: chip=%q merged=%v len=%d", pkg.Chip, pkg.IsSingleMerged(), len(pkg.Segments))
	}
	if pkg.Segments[0].Address != 0 || pkg.Segments[1].Address != 0x8000 || pkg.Segments[2].Address != 0x10000 {
		t.Fatalf("unexpected addresses: %+v", pkg.Segments)
	}
	if !bytes.Equal(pkg.Segments[2].Data, app) {
		t.Fatal("app payload mismatch")
	}
}

func TestReadZipFlashArgsMergedManifestAndBareMerged(t *testing.T) {
	bl := makeValidBootloader(ChipESP32C3)
	app := bytes.Repeat([]byte{0x55}, 0x1000)
	pkg1, err := ReadZipForPassport(makeTestZip(t, map[string][]byte{
		"flash_args":     []byte("--flash_mode dio\n0x0 bootloader.bin\n0x10000 app.bin\n"),
		"bootloader.bin": bl,
		"app.bin":        app,
	}))
	if err != nil || len(pkg1.Segments) != 2 || pkg1.Segments[1].Address != 0x10000 {
		t.Fatalf("flash_args failed: pkg=%+v err=%v", pkg1, err)
	}

	merged := makeMerged(ChipESP32C3)
	mf := fmt.Sprintf(`{"chip":"esp32c3","full_image":{"kind":"merged-installation","file":"passport.bin","write_offset":"0x0","size_bytes":%d,"sha256":"%s"}}`, len(merged), shaHex(merged))
	pkg2, err := ReadZipForPassport(makeTestZip(t, map[string][]byte{
		"dir/manifest.json": []byte(mf),
		"dir/passport.bin":  merged,
	}))
	if err != nil || !pkg2.IsSingleMerged() || !bytes.Equal(pkg2.Segments[0].Data, merged) {
		t.Fatalf("merged manifest failed: err=%v", err)
	}

	bareRaw := makeTestZip(t, map[string][]byte{"release/play.bin": merged})
	p := filepath.Join(t.TempDir(), "fw.zip")
	if err := os.WriteFile(p, bareRaw, 0o644); err != nil {
		t.Fatal(err)
	}
	if !IsZipPathOrMagic(p) {
		t.Fatal("expected IsZipPathOrMagic true")
	}
	if err := VerifyZip(p, Expect{Size: int64(len(bareRaw)), SHA256: shaHex(bareRaw)}); err != nil {
		t.Fatalf("VerifyZip failed: %v", err)
	}
}

func TestReadZipRejectsErrors(t *testing.T) {
	// Wrong chip (ESP32-S3 = 9)
	if _, err := ReadZipForPassport(makeTestZip(t, map[string][]byte{"s3.bin": makeMerged(9)})); !errors.Is(err, ErrWrongChip) {
		t.Fatalf("expected ErrWrongChip, got %v", err)
	}
	// Checksum mismatch
	bl := makeValidBootloader(ChipESP32C3)
	badSha := makeTestZip(t, map[string][]byte{
		"flasher_args.json":      []byte(`{"flash_files":{"0x0":"bl.bin"}}`),
		"firmware-manifest.json": []byte(fmt.Sprintf(`{"segments":[{"address":"0x0","file":"bl.bin","size":%d,"sha256":"%s"}]}`, len(bl), "0000000000000000000000000000000000000000000000000000000000000000")),
		"bl.bin":                 bl,
	})
	if _, err := ReadZipForPassport(badSha); !errors.Is(err, ErrChecksum) {
		t.Fatalf("expected ErrChecksum, got %v", err)
	}
	// Overlap
	overlap := makeTestZip(t, map[string][]byte{
		"flash_args": []byte("0x0 a.bin\n0x1000 b.bin\n"),
		"a.bin":      bytes.Repeat([]byte{1}, 0x1500),
		"b.bin":      bytes.Repeat([]byte{2}, 0x1000),
	})
	if _, err := ReadZip(overlap); err == nil {
		t.Fatal("expected overlap error")
	}
	// Unknown address
	if _, err := ReadZipForPassport(makeTestZip(t, map[string][]byte{"app.bin": bytes.Repeat([]byte{3}, 0x2000)})); err == nil {
		t.Fatal("expected unknown address error")
	}
}
