package device

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func buildBootloaderForTest() []byte {
	seg := []byte{0x10, 0x20, 0x30, 0x40}
	out := make([]byte, 0x100)
	out[0] = 0xE9
	out[1] = 1
	binary.LittleEndian.PutUint16(out[12:14], chipIDESP32C3)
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

func writeZipFile(t *testing.T, files map[string][]byte) (string, string, int64) {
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
	raw := buf.Bytes()
	p := filepath.Join(t.TempDir(), "firmware.zip")
	if err := os.WriteFile(p, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	return p, hex.EncodeToString(sum[:]), int64(len(raw))
}

func TestFlashZipMultiSegmentAndCardIDProtection(t *testing.T) {
	d := newFake()
	conn := func(_, _ string, _ int, _ func(string)) (Device, error) { return d, nil }

	bl := buildBootloaderForTest()
	pt := bytes.Repeat([]byte{0xFF}, 0x1000)
	pt[0], pt[1] = 0xAA, 0x50
	app := bytes.Repeat([]byte{0xAB}, 0x2000)
	ov := bytes.Repeat([]byte{0xCD}, 0x4000)

	zipPath, sha, size := writeZipFile(t, map[string][]byte{
		"flasher_args.json":   []byte(`{"extra_esptool_args":{"chip":"esp32c3"},"flash_files":{"0x0":"bl.bin","0x8000":"pt.bin","0x10000":"app.bin","0x356000":"ov.bin"}}`),
		"bl.bin":              bl,
		"pt.bin":              pt,
		"app.bin":             app,
		"ov.bin":              ov,
	})
	backupDir := t.TempDir()

	var cardidBackedUp bool
	err := flashImage(context.Background(), conn, Request{
		Port:      "/dev/fake",
		Image:     zipPath,
		SHA256:    sha,
		Size:      size,
		BackupDir: backupDir,
	}, func(ev Event) {
		if ev.Type == "cardid" && ev.Overwrite {
			cardidBackedUp = true
		}
	})
	if err != nil {
		t.Fatalf("flashImage ZIP failed: %v", err)
	}
	wantOffsets := []int{0x0, 0x8000, 0x10000, 0x356000}
	if len(d.writes) != 1 || !reflect.DeepEqual(d.writes[0], wantOffsets) {
		t.Fatalf("writes = %v, want [%v]", d.writes, wantOffsets)
	}
	if !bytes.Equal(d.flash[0x10000:0x10000+len(app)], app) {
		t.Fatal("app segment not written at 0x10000")
	}
	if !cardidBackedUp {
		t.Fatal("expected cardid backup event when ZIP segment overlaps 0x356000")
	}
	matches, _ := filepath.Glob(filepath.Join(backupDir, "cardid", "*", "*.bin"))
	if len(matches) != 1 {
		t.Fatalf("expected 1 backed up cardid file, got %v", matches)
	}
}
