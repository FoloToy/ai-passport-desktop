package factory

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/FoloToy/ai-passport-desktop/pkg/esp"
)

func TestNormalizeAndReadProduct(t *testing.T) {
	cases := map[string]string{
		"ai-passport-motion": "motion",
		"motion_passport":    "motion",
		"xiaozhi-passport":   "xiaozhi",
		"XiaoZhi":            "xiaozhi",
		"jd-passport":        "jd",
		"watcha-passport":    "watcha",
		"trae-card":          "trae",
		"TRAE":               "trae",
		"ai-passport":        "standard",
		"":                   "unknown",
	}
	for in, want := range cases {
		if got := NormalizeProduct(in); got != want {
			t.Errorf("NormalizeProduct(%q) = %q, want %q", in, got, want)
		}
	}
	if got := NormalizeProduct(ReadProductValue([]byte(`{"landing_kind":"ai-passport-motion","product_type":"plush"}`))); got != "motion" {
		t.Fatalf("landing_kind priority failed: %q", got)
	}
	if got := NormalizeProduct(ReadProductValue([]byte(`{"matched":true,"product_key":"xiaozhi-passport","landing_kind":"ai-passport","hardware_series":"p20"}`))); got != "xiaozhi" {
		t.Fatalf("xiaozhi product_key priority failed: %q", got)
	}
	if got := NormalizeProduct(ReadProductValue([]byte(`{"data":{"device":{"product_key":"trae-card"}}}`))); got != "trae" {
		t.Fatalf("nested product_key failed: %q", got)
	}
}

func TestLookupProductLandingFirstThenFallback(t *testing.T) {
	landingHit := false
	landingSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/devices/landing" {
			landingHit = true
			_, _ = w.Write([]byte(`{"landing_kind":"ai-passport-motion"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer landingSrv.Close()

	got := LookupProduct(context.Background(), landingSrv.Client(), landingSrv.URL, "http://127.0.0.1:1", "4C:11:AE:32:62:34")
	if !landingHit || got != "motion" {
		t.Fatalf("landingHit=%v got=%q", landingHit, got)
	}

	// Fallback to legacy API when landing returns 404.
	legacySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/toys/sn/4c11ae326234/product" {
			_, _ = w.Write([]byte(`{"data":{"is_trae":true}}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer legacySrv.Close()
	failLanding := httptest.NewServer(http.NotFoundHandler())
	defer failLanding.Close()

	got = LookupProduct(context.Background(), legacySrv.Client(), failLanding.URL, legacySrv.URL, "4c11ae326234")
	if got != "trae" {
		t.Fatalf("fallback got=%q, want trae", got)
	}
}

func TestResolveVariantAndIntlOrigin(t *testing.T) {
	if !IsIntlOrigin("https://ai-passport.folotoy.com") || IsIntlOrigin("https://ai-passport.folotoy.cn") {
		t.Fatal("IsIntlOrigin mismatch")
	}
	if ResolveVariant("motion", false) != VariantMotion || ResolveVariant("motion", true) != VariantMotion {
		t.Fatal("motion resolve mismatch")
	}
	if ResolveVariant("xiaozhi", false) != VariantXiaozhi || ResolveVariant("xiaozhi", true) != VariantXiaozhi {
		t.Fatal("xiaozhi resolve mismatch")
	}
	if ResolveVariant("standard", false) != VariantStandardCN || ResolveVariant("standard", true) != VariantStandardIntl {
		t.Fatal("standard resolve mismatch")
	}
	if ResolveVariant("trae", true) != VariantTrae {
		t.Fatal("trae resolve mismatch")
	}
	if ResolveVariant("jd", false) != VariantJD || ResolveVariant("watcha", false) != VariantWatcha {
		t.Fatal("jd/watcha resolve mismatch")
	}
	if VariantMotion.downloadVariant("https://ai-passport.folotoy.cn") != VariantMotionCN ||
		VariantMotion.downloadVariant("https://ai-passport.folotoy.com") != VariantMotionIntl {
		t.Fatal("Motion download must follow the selected site")
	}
	for _, alias := range []Variant{VariantMotionCN, VariantMotionIntl} {
		if !alias.Valid() || alias.downloadVariant("https://ai-passport.folotoy.com") != alias {
			t.Fatal("legacy explicit selection no longer supported", alias)
		}
	}
	motionCount := 0
	for _, v := range AllVariants {
		if v.IsMotion() {
			motionCount++
		}
	}
	if len(AllVariants) != 7 || motionCount != 1 {
		t.Fatalf("unexpected restore options %v", AllVariants)
	}
	watcha := append([]byte{0xE9}, make([]byte, watchaSize-1)...)
	if err := CheckManifestSegments([]esp.Segment{{Offset: 0, Data: watcha}}, VariantWatcha); err != nil {
		t.Fatalf("watcha check failed: %v", err)
	}
	if err := CheckManifestSegments([]esp.Segment{{Offset: 0, Data: []byte{0xE9, 0x00}}}, VariantWatcha); err == nil {
		t.Fatal("expected short watcha image to fail")
	}
}

func makePartitionTable(entries [][3]any) []byte {
	out := bytes.Repeat([]byte{0xFF}, 3072)
	for i, e := range entries {
		base := i * 32
		out[base], out[base+1] = 0xAA, 0x50
		binary.LittleEndian.PutUint32(out[base+4:], uint32(e[1].(int)))
		binary.LittleEndian.PutUint32(out[base+8:], uint32(e[2].(int)))
		for k := 12; k < 32; k++ {
			out[base+k] = 0
		}
		copy(out[base+12:base+28], e[0].(string))
	}
	return out
}

func TestDownloadMotionManifestAndCache(t *testing.T) {
	boot := append([]byte{0xE9}, make([]byte, 255)...)
	table := makePartitionTable([][3]any{
		{"factory", factoryAppOffset, 3145728},
		{"legacy_cardid", CardIDOffset, CardIDSize},
		{"netcfg", netcfgOffset, netcfgSize},
		{"recovery", installerOffset, installerSize},
	})
	app := append([]byte{0xE9}, make([]byte, 1023)...)
	inst := append([]byte{0xE9}, make([]byte, 511)...)
	blobs := map[string][]byte{
		"bootloader.bin":              boot,
		"partition-table.bin":         table,
		"AI-PASSPORT-Offline.bin":     app,
		"Passport-Play-Installer.bin": inst,
	}
	addrs := Addresses(VariantMotionCN)
	var files []manifestFile
	for name, b := range blobs {
		sum := sha256.Sum256(b)
		files = append(files, manifestFile{
			Name: name, Address: addrs[name], Size: len(b), SHA256: hex.EncodeToString(sum[:]),
		})
	}
	manBytes, _ := json.Marshal(manifestDoc{
		Version:         "0.9.0",
		FirmwareCommit:  "abc1234",
		ProductKey:      "folotoy",
		HardwareVersion: "v1.0.0",
		Files:           files,
	})
	fetches := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/assets/firmwares/ai-passport-motion-cn/manifest.json" {
			_, _ = w.Write(manBytes)
			return
		}
		for name, b := range blobs {
			if r.URL.Path == "/assets/firmwares/ai-passport-motion-cn/"+name {
				fetches++
				_, _ = w.Write(b)
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	cacheDir := t.TempDir()
	img, err := Download(context.Background(), srv.Client(), srv.URL, VariantMotion, cacheDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if img.Version != "0.9.0" || len(img.Segments) != 4 || fetches != 4 {
		t.Fatalf("unexpected download: ver=%s segs=%d fetches=%d", img.Version, len(img.Segments), fetches)
	}

	// Second call hits cache for all 4 binaries!
	if _, err := Download(context.Background(), srv.Client(), srv.URL, VariantMotionCN, cacheDir, nil); err != nil {
		t.Fatal(err)
	}
	if fetches != 4 {
		t.Fatalf("expected cache hit (4 fetches), got %d", fetches)
	}
}

func TestMotionIdentityPartition(t *testing.T) {
	for _, name := range []string{"legacy_cardid", "cardid"} {
		t.Run(name, func(t *testing.T) {
			check := func(ids ...[3]any) (int, bool, error) {
				entries := [][3]any{{"factory", factoryAppOffset, 3145728}, {"netcfg", netcfgOffset, netcfgSize}, {"recovery", installerOffset, installerSize}}
				boot := []byte{0xe9}
				return CheckAndResolveCardIDOffset([]esp.Segment{
					{Offset: 0, Data: boot}, {Offset: partTableOffset, Data: makePartitionTable(append(entries, ids...))},
					{Offset: factoryAppOffset, Data: boot}, {Offset: installerOffset, Data: boot},
				}, VariantMotion)
			}
			valid := [3]any{name, CardIDOffset, CardIDSize}
			if off, ok, err := check(valid); err != nil || !ok || off != CardIDOffset {
				t.Fatalf("got off=0x%x ok=%v err=%v", off, ok, err)
			}
			// Relocated identity partition with valid 16KB size is dynamically discovered!
			if off, ok, err := check([3]any{name, CardIDOffset + 0x10000, CardIDSize}); err != nil || !ok || off != CardIDOffset+0x10000 {
				t.Fatalf("expected relocated identity to succeed: off=0x%x ok=%v err=%v", off, ok, err)
			}
			// Missing identity or wrong identity size must fail.
			if _, _, err := check(); err == nil {
				t.Fatal("accepted missing identity")
			}
			if _, _, err := check([3]any{name, CardIDOffset, CardIDSize - 4096}); err == nil {
				t.Fatal("accepted wrong identity size")
			}
			for _, other := range []string{"legacy_cardid", "cardid"} {
				if _, _, err := check(valid, [3]any{other, CardIDOffset, CardIDSize}); err == nil {
					t.Fatal("accepted ambiguous identity", name, other)
				}
			}
		})
	}
}

func TestDownloadStandardCNManifestAndCheck(t *testing.T) {
	boot := append([]byte{0xE9}, make([]byte, 255)...)
	table := makePartitionTable([][3]any{
		{"factory", factoryAppOffset, 3145728},
		{"cardid", CardIDOffset, CardIDSize},
		{"imguser", 3514368, 131072},
		{"imgava", imgavaOffset, 1048576},
		{"netcfg", netcfgOffset, netcfgSize},
		{"recovery", installerOffset, installerSize},
	})
	legacyTable := makePartitionTable([][3]any{
		{"factory", factoryAppOffset, 3145728},
		{"cardid", CardIDOffset, CardIDSize},
		{"imguser", 3514368, 131072},
		{"imgava", imgavaOffset, 1048576},
	})
	app := append([]byte{0xE9}, make([]byte, 1023)...)
	ava := append([]byte("AVA1"), make([]byte, 1048576-4)...)
	inst := append([]byte{0xE9}, make([]byte, 511)...)
	blobs := map[string][]byte{
		"bootloader.bin":              boot,
		"partition-table.bin":         table,
		"trae_card.bin":               app,
		"imgava.bin":                  ava,
		"Passport-Play-Installer.bin": inst,
	}
	addrs := Addresses(VariantStandardCN)
	if len(addrs) != 5 || addrs["Passport-Play-Installer.bin"] != installerOffset {
		t.Fatalf("unexpected Standard CN addresses: %v", addrs)
	}
	var files []manifestFile
	for name, b := range blobs {
		sum := sha256.Sum256(b)
		files = append(files, manifestFile{
			Name: name, Address: addrs[name], Size: len(b), SHA256: hex.EncodeToString(sum[:]),
		})
	}
	manBytes, _ := json.Marshal(manifestDoc{
		Version:         "1.2.6-preview.1",
		FirmwareCommit:  "4876d30430964e1d8d454aeb878b3db3a3846316",
		ProductKey:      "folotoy",
		HardwareVersion: "v1.0.0",
		Files:           files,
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/assets/firmwares/ai-passport-default/manifest.json" {
			_, _ = w.Write(manBytes)
			return
		}
		for name, b := range blobs {
			if r.URL.Path == "/assets/firmwares/ai-passport-default/"+name {
				_, _ = w.Write(b)
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	img, err := Download(context.Background(), srv.Client(), srv.URL, VariantStandardCN, t.TempDir(), nil)
	if err != nil {
		t.Fatalf("Download(VariantStandardCN) failed: %v", err)
	}
	if img.Version != "1.2.6-preview.1" || len(img.Segments) != 5 || img.CardIDOffset != CardIDOffset {
		t.Fatalf("unexpected Standard CN download: ver=%s segs=%d cardid=0x%x", img.Version, len(img.Segments), img.CardIDOffset)
	}

	// Self-consistent 4-file legacy table passes (forward/backward compatible), while
	// undeclared segment, oversized segment, or non-0xE9 app segment must fail.
	legacySegs := []esp.Segment{
		{Offset: 0, Data: boot},
		{Offset: partTableOffset, Data: legacyTable},
		{Offset: factoryAppOffset, Data: app},
		{Offset: imgavaOffset, Data: ava},
	}
	if err := CheckManifestSegments(legacySegs, VariantStandardCN); err != nil {
		t.Fatalf("expected self-consistent 4-file Standard CN table to pass, got %v", err)
	}
	if err := CheckManifestSegments(append(legacySegs, esp.Segment{Offset: installerOffset, Data: inst}), VariantStandardCN); err == nil {
		t.Fatal("expected segment not declared in partition table to fail")
	}
	badAppSegs := []esp.Segment{
		{Offset: 0, Data: boot},
		{Offset: partTableOffset, Data: table},
		{Offset: factoryAppOffset, Data: app},
		{Offset: imgavaOffset, Data: ava},
		{Offset: installerOffset, Data: []byte{0x00, 0x01}},
	}
	if err := CheckManifestSegments(badAppSegs, VariantStandardCN); err == nil {
		t.Fatal("expected non-0xE9 installer app segment to fail")
	}
	// Single-file 0x0 merged image with embedded partition table dynamically resolves cardid.
	merged := bytes.Repeat([]byte{0xFF}, 0x20000)
	copy(merged[0:], boot)
	copy(merged[partTableOffset:], table)
	copy(merged[factoryAppOffset:], app)
	if off, ok, err := CheckAndResolveCardIDOffset([]esp.Segment{{Offset: 0, Data: merged}}, VariantStandardCN); err != nil || !ok || off != CardIDOffset {
		t.Fatalf("merged 0x0 check failed: off=0x%x ok=%v err=%v", off, ok, err)
	}
	// SafeCleanupSegments skips markers overlapped by firmware segments.
	blocked := SafeCleanupSegments(VariantStandardCN, []esp.Segment{{Offset: InstallJournalOffset, Data: make([]byte, BootMarkerSize)}}, CardIDOffset)
	if len(blocked) != 1 || blocked[0].Offset != PassportRequestOffset {
		t.Fatalf("expected SafeCleanupSegments to skip 0x6B8000, got %+v", blocked)
	}
}

func TestDownloadXiaozhiManifestAndBootMarkerCleanup(t *testing.T) {
	boot := append([]byte{0xE9}, make([]byte, 255)...)
	table := makePartitionTable([][3]any{
		{"factory", factoryAppOffset, xiaozhiFactorySize},
		{"petart", xiaozhiPetartOffset, xiaozhiPetartSize},
		{"companion", xiaozhiCompOffset, xiaozhiCompSize},
		{"imgava", xiaozhiImgavaOffset, xiaozhiImgavaSize},
		{"cardid", XiaozhiCardIDOffset, CardIDSize},
		{"netcfg", netcfgOffset, netcfgSize},
		{"recovery", installerOffset, installerSize},
	})
	app := append([]byte{0xE9}, make([]byte, 1023)...)
	petart := make([]byte, 0x0A0000) // spans 0x356000; allowed because XiaoZhi cardid is at 0x66A000
	companion := make([]byte, 512)
	imgava := make([]byte, 512)
	rec := append([]byte{0xE9}, make([]byte, 511)...)
	blobs := map[string][]byte{
		"bootloader.bin":      boot,
		"partition-table.bin": table,
		"trae_card.bin":       app,
		"petart.bin":          petart,
		"companion.bin":       companion,
		"imgava.bin":          imgava,
		"mobile-recovery.bin": rec,
	}
	addrs := Addresses(VariantXiaozhi)
	if len(addrs) != 7 || addrs["mobile-recovery.bin"] != installerOffset {
		t.Fatalf("unexpected XiaoZhi addresses: %v", addrs)
	}
	var files []manifestFile
	for name, b := range blobs {
		sum := sha256.Sum256(b)
		files = append(files, manifestFile{
			Name: name, Address: addrs[name], Size: len(b), SHA256: hex.EncodeToString(sum[:]),
		})
	}
	manBytes, _ := json.Marshal(manifestDoc{
		Version:         "2.1.0-xiaozhi.52",
		FirmwareCommit:  "v2.1.0-xiaozhi.52",
		ProductKey:      "xiaozhi-passport",
		HardwareVersion: "v1.0.0",
		Files:           files,
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/assets/firmwares/xiaozhi-passport/manifest.json" {
			_, _ = w.Write(manBytes)
			return
		}
		for name, b := range blobs {
			if r.URL.Path == "/assets/firmwares/xiaozhi-passport/"+name {
				_, _ = w.Write(b)
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	img, err := Download(context.Background(), srv.Client(), srv.URL, VariantXiaozhi, t.TempDir(), nil)
	if err != nil {
		t.Fatalf("Download(VariantXiaozhi) failed: %v", err)
	}
	if img.Version != "2.1.0-xiaozhi.52" || len(img.Segments) != 7 {
		t.Fatalf("unexpected XiaoZhi download: ver=%s segs=%d", img.Version, len(img.Segments))
	}
	if err := CheckManifestSegments(append(img.Segments, esp.Segment{Offset: XiaozhiCardIDOffset - 1, Data: []byte{1, 2}}), VariantXiaozhi); err == nil {
		t.Fatal("expected segment overlapping XiaoZhi cardid @ 0x66A000 to fail")
	}

	for _, v := range []Variant{VariantStandardCN, VariantStandardIntl, VariantMotion, VariantMotionCN, VariantMotionIntl, VariantXiaozhi} {
		cleanup := CleanupSegments(v)
		if len(cleanup) != 2 || cleanup[0].Offset != InstallJournalOffset || cleanup[1].Offset != PassportRequestOffset {
			t.Fatalf("unexpected cleanup segments for %s: %+v", v, cleanup)
		}
		for _, seg := range cleanup {
			if len(seg.Data) != BootMarkerSize || bytes.Count(seg.Data, []byte{0xFF}) != BootMarkerSize {
				t.Fatalf("cleanup segment at 0x%x not 4 KiB of 0xFF", seg.Offset)
			}
		}
	}
	for _, v := range []Variant{VariantTrae, VariantJD, VariantWatcha} {
		if got := CleanupSegments(v); len(got) != 0 {
			t.Fatalf("expected no cleanup segments for %s, got %d", v, len(got))
		}
	}
}
