package factory

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/esp"
)

// ProductAPI is the legacy fallback endpoint answering GET /v1/toys/sn/{sn}/product.
var ProductAPI = "https://api.folotoy.cn"

// Variant identifies an official default or event firmware in the restore picker.
type Variant string

const (
	VariantStandardCN   Variant = "ai-passport-default"
	VariantStandardIntl Variant = "ai-passport-default-intl"
	VariantMotion       Variant = "ai-passport-motion"
	// Existing download directories and explicit selections from older clients.
	VariantMotionCN   Variant = "ai-passport-motion-cn"
	VariantMotionIntl Variant = "ai-passport-motion-intl"
	VariantXiaozhi    Variant = "xiaozhi-passport"
	VariantTrae       Variant = "trae-default"
	VariantJD         Variant = "jd-default"
	VariantWatcha     Variant = "watcha-default"
)

// AllVariants lists selectable editions, independent of the download region.
var AllVariants = []Variant{
	VariantStandardCN,
	VariantStandardIntl,
	VariantMotion,
	VariantXiaozhi,
	VariantTrae,
	VariantJD,
	VariantWatcha,
}

// IsMotion reports whether the variant is a Motion Edition (P-20) firmware.
func (v Variant) IsMotion() bool {
	return v == VariantMotion || v == VariantMotionCN || v == VariantMotionIntl
}

// CardIDOffset returns the identity partition flash offset for v.
func (v Variant) CardIDOffset() int {
	if v == VariantXiaozhi {
		return XiaozhiCardIDOffset
	}
	return CardIDOffset
}

// ClearsInstallJournal reports whether v uses a resident wireless installer at 0x6C0000
// whose boot hook inspects 0x6B8000 (INSTALL_JOURNAL) and 0x6BA000 (PASSPORT_REQUEST_ADDR).
func (v Variant) ClearsInstallJournal() bool {
	return v == VariantStandardCN || v == VariantStandardIntl || v.IsMotion() || v == VariantXiaozhi
}

// BootMarkerCleanupSegments returns erased 4 KiB sectors clearing INSTALL_JOURNAL (0x6B8000)
// and PASSPORT_REQUEST_ADDR (0x6BA000) so stale interrupted-install flags never trap a device
// inside the wireless installer after USB restore or play flashing.
func BootMarkerCleanupSegments() []esp.Segment {
	return []esp.Segment{
		{Offset: InstallJournalOffset, Data: bytes.Repeat([]byte{0xFF}, BootMarkerSize)},
		{Offset: PassportRequestOffset, Data: bytes.Repeat([]byte{0xFF}, BootMarkerSize)},
	}
}

// CleanupSegments returns the boot-marker cleanup segments required for v.
func CleanupSegments(v Variant) []esp.Segment {
	if !v.ClearsInstallJournal() {
		return nil
	}
	return BootMarkerCleanupSegments()
}

// Valid reports whether v is one of the known variants.
func (v Variant) Valid() bool {
	if v == VariantMotionCN || v == VariantMotionIntl {
		return true
	}
	for _, x := range AllVariants {
		if x == v {
			return true
		}
	}
	return false
}

const (
	partTableOffset      = 0x8000
	factoryAppOffset     = 0x10000
	xiaozhiFactorySize   = 0x2CE000
	xiaozhiPetartOffset  = 0x2DE000
	xiaozhiPetartSize    = 0x0DD000
	xiaozhiCompOffset    = 0x3BB000
	xiaozhiCompSize      = 0x192000
	xiaozhiImgavaOffset  = 0x54D000
	xiaozhiImgavaSize    = 0x020000
	imgavaOffset         = 0x3FA000
	petartOffset     = 0x500000
	petartSize       = 0x100000
	netcfgOffset     = 0x6BC000
	netcfgSize       = 0x4000
	installerOffset  = 0x6C0000
	installerSize    = 0x140000
	traeRecOffset    = 0x700000
	traeRecSize      = 0x100000

	jdReleaseSubpath = "jd-default/2.0.58-r2"
	jdReleaseVersion = "2.0.58-jd-main"
	watchaBinSubpath = "watcha-default/watcha.bin"
	watchaSize       = 2298224
	watchaSHA256     = "67c0ec93a2afab24e1642119940f1faccd09874695100aca5e10ff73c21356e5"
	watchaVersion    = "watcha-v3h-1013-3-g1bc6f29-dirt"
)

var (
	snHexPattern  = regexp.MustCompile(`^[0-9a-f]{12}$`)
	sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// ErrNetwork indicates a transport or HTTP error while fetching online firmware.
var ErrNetwork = errors.New("network error fetching official firmware")

// NormalizeProduct normalizes a landing_kind / product_key / product_type string
// into one of "standard", "motion", "trae", "jd", or "unknown".
func NormalizeProduct(v string) string {
	t := strings.Join(strings.FieldsFunc(strings.ToLower(strings.TrimSpace(v)), func(r rune) bool {
		return r == ' ' || r == '_' || r == '\t'
	}), "-")
	switch {
	case t == "":
		return "unknown"
	case t == "ai-passport-motion" || t == "motion-passport":
		return "motion"
	case t == "xiaozhi-passport" || t == "xiaozhi":
		return "xiaozhi"
	case t == "jd-passport":
		return "jd"
	case t == "watcha-passport" || t == "watcha":
		return "watcha"
	case t == "trae" || t == "traecard" || strings.HasPrefix(t, "trae-") || strings.Contains(t, "trae-card"):
		return "trae"
	default:
		return "standard"
	}
}

// ReadProductValue extracts landing_kind / product_key (preferred) or legacy
// product fields from a JSON API response.
func ReadProductValue(raw []byte) string {
	var root map[string]any
	if json.Unmarshal(raw, &root) != nil {
		return ""
	}
	var src any = root
	switch d := root["data"].(type) {
	case map[string]any:
		src = d
		if x, ok := d["device"].(map[string]any); ok {
			src = x
		} else if x, ok := d["product"].(map[string]any); ok {
			src = x
		}
	case string:
		return d
	default:
		if x, ok := root["device"].(map[string]any); ok {
			src = x
		} else if x, ok := root["product"].(map[string]any); ok {
			src = x
		}
	}
	o, _ := src.(map[string]any)
	s := func(k string) string { v, _ := o[k].(string); return strings.TrimSpace(v) }
	for _, k := range []string{"product_key", "productKey"} {
		if v := s(k); v != "" && NormalizeProduct(v) == "xiaozhi" {
			return v
		}
	}
	for _, k := range []string{"landing_kind", "landingKind", "product_key", "productKey"} {
		if v := s(k); v != "" {
			return v
		}
	}
	for _, k := range []string{"is_trae", "isTrae"} {
		if v, ok := o[k].(bool); ok {
			if v {
				return "trae"
			}
			return "standard"
		}
	}
	for _, k := range []string{"product_type", "productType", "type", "product_code", "productCode"} {
		if v := s(k); v != "" {
			return v
		}
	}
	return ""
}

// LookupProduct asks POST <origin>/api/devices/landing first with {"sn": ...},
// falling back to GET <legacyAPI>/v1/toys/sn/{sn}/product.
// Returns one of "motion", "trae", "jd", "standard", or "unknown".
func LookupProduct(ctx context.Context, hc *http.Client, origin, legacyAPI, sn string) string {
	if hc == nil {
		hc = http.DefaultClient
	}
	normalized := strings.ToLower(strings.NewReplacer(":", "", "-", "").Replace(strings.TrimSpace(sn)))
	if normalized == "" {
		return "unknown"
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin != "" && snHexPattern.MatchString(normalized) {
		payload, _ := json.Marshal(map[string]string{"sn": normalized})
		if req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/api/devices/landing", bytes.NewReader(payload)); err == nil {
			req.Header.Set("Content-Type", "application/json; charset=utf-8")
			req.Header.Set("Accept", "application/json")
			if resp, err := hc.Do(req); err == nil {
				b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
				resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					if prod := NormalizeProduct(ReadProductValue(b)); prod != "unknown" {
						return prod
					}
				}
			}
		}
	}

	if legacyAPI == "" {
		legacyAPI = ProductAPI
	}
	legacyAPI = strings.TrimRight(strings.TrimSpace(legacyAPI), "/")
	if legacyAPI == "" {
		return "unknown"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, legacyAPI+"/v1/toys/sn/"+normalized+"/product", nil)
	if err != nil {
		return "unknown"
	}
	req.Header.Set("Accept", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return "unknown"
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "unknown"
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return "unknown"
	}
	return NormalizeProduct(ReadProductValue(b))
}

// IsIntlOrigin reports whether origin points to the international (.com) community site.
func IsIntlOrigin(origin string) bool {
	u, err := url.Parse(strings.TrimSpace(origin))
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return strings.HasSuffix(host, ".com") || strings.Contains(host, "intl") || strings.Contains(host, "global")
}

// ResolveVariant maps a normalized product type and region flag to a default firmware Variant.
func ResolveVariant(product string, isIntl bool) Variant {
	switch strings.ToLower(strings.TrimSpace(product)) {
	case "trae":
		return VariantTrae
	case "jd":
		return VariantJD
	case "watcha":
		return VariantWatcha
	case "motion":
		return VariantMotion
	case "xiaozhi":
		return VariantXiaozhi
	default:
		if isIntl {
			return VariantStandardIntl
		}
		return VariantStandardCN
	}
}

// Resolve the shared Motion selection only when choosing the URL and cache directory.
func (v Variant) downloadVariant(origin string) Variant {
	if v != VariantMotion {
		return v
	}
	if IsIntlOrigin(origin) {
		return VariantMotionIntl
	}
	return VariantMotionCN
}

// Addresses returns the expected filename -> flash offset map for variant.
func Addresses(variant Variant) map[string]int {
	if variant == VariantWatcha {
		return map[string]int{"watcha.bin": 0}
	}
	m := map[string]int{
		"bootloader.bin":      0,
		"partition-table.bin": partTableOffset,
	}
	if variant == VariantJD {
		m["trae_card.bin"] = factoryAppOffset
		m["imgava.bin"] = imgavaOffset
		m["petart.bin"] = petartOffset
		return m
	}
	if variant == VariantXiaozhi {
		m["trae_card.bin"] = factoryAppOffset
		m["petart.bin"] = xiaozhiPetartOffset
		m["companion.bin"] = xiaozhiCompOffset
		m["imgava.bin"] = xiaozhiImgavaOffset
		m["mobile-recovery.bin"] = installerOffset
		return m
	}
	if variant.IsMotion() {
		m["AI-PASSPORT-Offline.bin"] = factoryAppOffset
		m["Passport-Play-Installer.bin"] = installerOffset
		return m
	}
	m["trae_card.bin"] = factoryAppOffset
	m["imgava.bin"] = imgavaOffset
	if variant == VariantTrae {
		m["recovery.bin"] = traeRecOffset
	}
	if variant == VariantStandardCN || variant == VariantStandardIntl {
		m["Passport-Play-Installer.bin"] = installerOffset
	}
	return m
}

// acceptedAddresses returns the accepted filename -> flash offset map for variant,
// supporting both legacy and PR #19 renamed default/wireless-installer artifacts.
func acceptedAddresses(variant Variant) map[string]int {
	m := Addresses(variant)
	if variant.IsMotion() {
		m["AI-Passport-Default.bin"] = factoryAppOffset
		m["Passport-Wireless-Installer.bin"] = installerOffset
	} else if variant == VariantStandardCN || variant == VariantStandardIntl {
		m["Passport-Wireless-Installer.bin"] = installerOffset
	}
	return m
}

// OnlineImage is a verified default firmware downloaded from manifest.json.
type OnlineImage struct {
	Variant         Variant
	Version         string
	ProductKey      string
	HardwareVersion string
	Segments        []esp.Segment
}

type manifestFile struct {
	Name    string `json:"name"`
	Address int    `json:"address"`
	Size    int    `json:"size"`
	SHA256  string `json:"sha256"`
}

type manifestDoc struct {
	Version         string         `json:"version"`
	FirmwareCommit  string         `json:"firmwareCommit"`
	ProductKey      string         `json:"productKey"`
	HardwareVersion string         `json:"hardwareVersion"`
	Files           []manifestFile `json:"files"`
}

// Download fetches, verifies, caches (when cacheDir != ""), and structurally validates
// an official default firmware release from <origin>/assets/firmwares/<variant>/manifest.json.
func Download(
	ctx context.Context,
	hc *http.Client,
	origin string,
	variant Variant,
	cacheDir string,
	progress func(done, total int64),
) (*OnlineImage, error) {
	if !variant.Valid() {
		return nil, fmt.Errorf("%w: unsupported firmware variant %q", ErrCorrupt, variant)
	}
	if hc == nil {
		hc = &http.Client{Timeout: 120 * time.Second}
	}
	variant = variant.downloadVariant(origin)
	base := strings.TrimRight(strings.TrimSpace(origin), "/") + "/assets/firmwares/" + string(variant)

	getBytes := func(u string) ([]byte, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrNetwork, err)
		}
		req.Header.Set("Cache-Control", "no-cache")
		resp, err := hc.Do(req)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrNetwork, err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("%w: HTTP %d from %s", ErrNetwork, resp.StatusCode, u)
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, FlashSize+1))
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrNetwork, err)
		}
		return b, nil
	}

	trimmedOrigin := strings.TrimRight(strings.TrimSpace(origin), "/")
	if variant == VariantWatcha {
		var data []byte
		verCacheDir := ""
		if cacheDir != "" {
			verCacheDir = filepath.Join(cacheDir, string(variant), sanitizePathPart(watchaVersion))
			if b, err := os.ReadFile(filepath.Join(verCacheDir, "watcha.bin")); err == nil && len(b) == watchaSize {
				sum := sha256.Sum256(b)
				if hex.EncodeToString(sum[:]) == watchaSHA256 {
					data = b
				}
			}
		}
		if len(data) == 0 {
			var err error
			data, err = getBytes(trimmedOrigin + "/assets/firmwares/" + watchaBinSubpath + "?sha=" + watchaSHA256)
			if err != nil {
				return nil, err
			}
			sum := sha256.Sum256(data)
			if len(data) != watchaSize || hex.EncodeToString(sum[:]) != watchaSHA256 {
				return nil, fmt.Errorf("%w: watcha.bin checksum mismatch", ErrCorrupt)
			}
			if verCacheDir != "" && os.MkdirAll(verCacheDir, 0o755) == nil {
				dest := filepath.Join(verCacheDir, "watcha.bin")
				tmp := dest + ".tmp"
				if os.WriteFile(tmp, data, 0o644) == nil {
					_ = os.Rename(tmp, dest)
				}
			}
		}
		if progress != nil {
			progress(int64(len(data)), int64(len(data)))
		}
		segs := []esp.Segment{{Offset: 0, Data: data}}
		if err := CheckManifestSegments(segs, variant); err != nil {
			return nil, err
		}
		return &OnlineImage{Variant: variant, Version: watchaVersion, Segments: segs}, nil
	}
	if variant == VariantJD {
		jdBase := trimmedOrigin + "/assets/firmwares/" + jdReleaseSubpath
		rawManifest, err := getBytes(jdBase + "/firmware-manifest.json")
		if err != nil {
			return nil, err
		}
		var jm struct {
			Version  string `json:"version"`
			Segments []struct {
				File   string `json:"file"`
				Offset int    `json:"offset"`
				Size   int    `json:"size"`
				SHA256 string `json:"sha256"`
			} `json:"segments"`
		}
		if err := json.Unmarshal(rawManifest, &jm); err != nil {
			return nil, fmt.Errorf("%w: invalid JD manifest JSON: %v", ErrCorrupt, err)
		}
		want := Addresses(variant)
		if jm.Version != jdReleaseVersion || len(jm.Segments) != len(want) {
			return nil, fmt.Errorf("%w: unexpected JD manifest", ErrCorrupt)
		}
		var total int64
		for _, f := range jm.Segments {
			addr, ok := want[f.File]
			sha := strings.ToLower(strings.TrimSpace(f.SHA256))
			if !ok || f.Offset != addr || f.Size <= 0 || !sha256Pattern.MatchString(sha) {
				return nil, fmt.Errorf("%w: unexpected JD segment %q", ErrCorrupt, f.File)
			}
			total += int64(f.Size)
		}
		var done int64
		segs := make([]esp.Segment, 0, len(jm.Segments))
		verCacheDir := ""
		if cacheDir != "" {
			verCacheDir = filepath.Join(cacheDir, string(variant), sanitizePathPart(jm.Version))
		}
		for _, f := range jm.Segments {
			sha := strings.ToLower(strings.TrimSpace(f.SHA256))
			var data []byte
			if verCacheDir != "" {
				if b, err := os.ReadFile(filepath.Join(verCacheDir, f.File)); err == nil && len(b) == f.Size {
					sum := sha256.Sum256(b)
					if hex.EncodeToString(sum[:]) == sha {
						data = b
					}
				}
			}
			if len(data) == 0 {
				u := fmt.Sprintf("%s/%s?v=%s&sha=%s", jdBase, f.File, url.QueryEscape(jm.Version), sha[:12])
				data, err = getBytes(u)
				if err != nil {
					return nil, err
				}
				sum := sha256.Sum256(data)
				if len(data) != f.Size || hex.EncodeToString(sum[:]) != sha {
					return nil, fmt.Errorf("%w: %s checksum mismatch", ErrCorrupt, f.File)
				}
				if verCacheDir != "" && os.MkdirAll(verCacheDir, 0o755) == nil {
					dest := filepath.Join(verCacheDir, f.File)
					tmp := dest + ".tmp"
					if os.WriteFile(tmp, data, 0o644) == nil {
						_ = os.Rename(tmp, dest)
					}
				}
			}
			done += int64(f.Size)
			if progress != nil {
				progress(done, total)
			}
			segs = append(segs, esp.Segment{Offset: f.Offset, Data: data})
		}
		sort.Slice(segs, func(i, j int) bool { return segs[i].Offset < segs[j].Offset })
		if err := CheckManifestSegments(segs, variant); err != nil {
			return nil, err
		}
		return &OnlineImage{Variant: variant, Version: jm.Version, Segments: segs}, nil
	}
	rawManifest, err := getBytes(base + "/manifest.json")
	if err != nil {
		return nil, err
	}
	var m manifestDoc
	if err := json.Unmarshal(rawManifest, &m); err != nil {
		return nil, fmt.Errorf("%w: invalid manifest JSON: %v", ErrCorrupt, err)
	}
	if m.Version == "" || m.FirmwareCommit == "" || m.ProductKey == "" || m.HardwareVersion == "" {
		return nil, fmt.Errorf("%w: manifest missing required fields", ErrCorrupt)
	}
	want := Addresses(variant)
	expectedOffsets := make(map[int]bool, len(want))
	for _, off := range want {
		expectedOffsets[off] = true
	}
	accepted := acceptedAddresses(variant)
	if len(m.Files) != len(expectedOffsets) {
		return nil, fmt.Errorf("%w: manifest has %d files, want %d", ErrCorrupt, len(m.Files), len(expectedOffsets))
	}
	seenAddr := map[int]bool{}
	var total int64
	for _, f := range m.Files {
		addr, ok := accepted[f.Name]
		sha := strings.ToLower(strings.TrimSpace(f.SHA256))
		if !ok || !expectedOffsets[f.Address] || seenAddr[f.Address] || f.Address != addr || f.Size <= 0 || !sha256Pattern.MatchString(sha) {
			return nil, fmt.Errorf("%w: unexpected manifest entry %q", ErrCorrupt, f.Name)
		}
		seenAddr[f.Address] = true
		total += int64(f.Size)
	}

	var done int64
	segs := make([]esp.Segment, 0, len(m.Files))
	verCacheDir := ""
	if cacheDir != "" {
		verCacheDir = filepath.Join(cacheDir, string(variant), sanitizePathPart(m.Version))
	}

	for _, f := range m.Files {
		sha := strings.ToLower(strings.TrimSpace(f.SHA256))
		var data []byte
		cached := false
		if verCacheDir != "" {
			if b, err := os.ReadFile(filepath.Join(verCacheDir, f.Name)); err == nil && len(b) == f.Size {
				sum := sha256.Sum256(b)
				if hex.EncodeToString(sum[:]) == sha {
					data = b
					cached = true
				}
			}
		}
		if !cached {
			u := fmt.Sprintf("%s/%s?v=%s&sha=%s", base, f.Name, url.QueryEscape(m.Version), sha[:12])
			data, err = getBytes(u)
			if err != nil {
				return nil, err
			}
			sum := sha256.Sum256(data)
			if len(data) != f.Size || hex.EncodeToString(sum[:]) != sha {
				return nil, fmt.Errorf("%w: %s checksum mismatch", ErrCorrupt, f.Name)
			}
			if verCacheDir != "" && os.MkdirAll(verCacheDir, 0o755) == nil {
				dest := filepath.Join(verCacheDir, f.Name)
				tmp := dest + ".tmp"
				if os.WriteFile(tmp, data, 0o644) == nil {
					_ = os.Rename(tmp, dest)
				}
			}
		}
		done += int64(f.Size)
		if progress != nil {
			progress(done, total)
		}
		segs = append(segs, esp.Segment{Offset: f.Address, Data: data})
	}

	sort.Slice(segs, func(i, j int) bool { return segs[i].Offset < segs[j].Offset })
	if err := CheckManifestSegments(segs, variant); err != nil {
		return nil, err
	}
	return &OnlineImage{
		Variant:         variant,
		Version:         m.Version,
		ProductKey:      m.ProductKey,
		HardwareVersion: m.HardwareVersion,
		Segments:        segs,
	}, nil
}

func sanitizePathPart(s string) string {
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	if b.Len() == 0 {
		return "unknown"
	}
	return b.String()
}

// CheckManifestSegments runs the website & Android structural checks on downloaded
// segments before anything is written to the device.
func CheckManifestSegments(segs []esp.Segment, variant Variant) error {
	if variant == VariantWatcha {
		if len(segs) != 1 || segs[0].Offset != 0 || len(segs[0].Data) != watchaSize || segs[0].Data[0] != 0xE9 {
			return fmt.Errorf("%w: invalid watcha firmware image", ErrCorrupt)
		}
		return nil
	}
	by := map[int][]byte{}
	for _, s := range segs {
		by[s.Offset] = s.Data
	}
	appOffsets := []int{0, factoryAppOffset}
	if variant == VariantTrae {
		appOffsets = append(appOffsets, traeRecOffset)
	}
	if variant.IsMotion() || variant == VariantStandardCN || variant == VariantStandardIntl || variant == VariantXiaozhi {
		appOffsets = append(appOffsets, installerOffset)
	}
	for _, at := range appOffsets {
		d := by[at]
		if len(d) == 0 || d[0] != 0xE9 {
			return fmt.Errorf("%w: segment at 0x%x is not an ESP image", ErrCorrupt, at)
		}
	}

	table := by[partTableOffset]
	if len(table) != 3072 {
		return fmt.Errorf("%w: partition table size %d, want 3072", ErrCorrupt, len(table))
	}
	parts, err := parsePartitions(table)
	if err != nil {
		return err
	}
	need := func(name string, off, sz int) error {
		p, ok := parts[name]
		if !ok || p[0] != off || p[1] != sz {
			return fmt.Errorf("%w: partition %s mismatch", ErrCorrupt, name)
		}
		return nil
	}

	if variant == VariantXiaozhi {
		if err := need("factory", factoryAppOffset, xiaozhiFactorySize); err != nil {
			return err
		}
		if err := need("petart", xiaozhiPetartOffset, xiaozhiPetartSize); err != nil {
			return err
		}
		if err := need("companion", xiaozhiCompOffset, xiaozhiCompSize); err != nil {
			return err
		}
		if err := need("imgava", xiaozhiImgavaOffset, xiaozhiImgavaSize); err != nil {
			return err
		}
		if err := need("cardid", XiaozhiCardIDOffset, CardIDSize); err != nil {
			return err
		}
		if err := need("netcfg", netcfgOffset, netcfgSize); err != nil {
			return err
		}
		if err := need("recovery", installerOffset, installerSize); err != nil {
			return err
		}
		if app := by[factoryAppOffset]; len(app) == 0 || len(app) > xiaozhiFactorySize {
			return fmt.Errorf("%w: xiaozhi factory segment size invalid", ErrCorrupt)
		}
		if pet := by[xiaozhiPetartOffset]; len(pet) == 0 || len(pet) > xiaozhiPetartSize {
			return fmt.Errorf("%w: xiaozhi petart segment size invalid", ErrCorrupt)
		}
		if comp := by[xiaozhiCompOffset]; len(comp) == 0 || len(comp) > xiaozhiCompSize {
			return fmt.Errorf("%w: xiaozhi companion segment size invalid", ErrCorrupt)
		}
		if ava := by[xiaozhiImgavaOffset]; len(ava) == 0 || len(ava) > xiaozhiImgavaSize {
			return fmt.Errorf("%w: xiaozhi imgava segment size invalid", ErrCorrupt)
		}
		if rec := by[installerOffset]; len(rec) == 0 || len(rec) > installerSize {
			return fmt.Errorf("%w: xiaozhi recovery segment size invalid", ErrCorrupt)
		}
	} else {
		if err := need("factory", factoryAppOffset, 3145728); err != nil {
			return err
		}

		if variant == VariantJD {
			if err := need("cardid", CardIDOffset, CardIDSize); err != nil {
				return err
			}
			if err := need("imgava", imgavaOffset, 1048576); err != nil {
				return err
			}
			if err := need("petart", petartOffset, petartSize); err != nil {
				return err
			}
			if pet := by[petartOffset]; len(pet) == 0 || len(pet) > petartSize {
				return fmt.Errorf("%w: petart segment size invalid", ErrCorrupt)
			}
		} else if variant.IsMotion() {
			_, legacy := parts["legacy_cardid"]
			_, current := parts["cardid"]
			if legacy == current {
				return fmt.Errorf("%w: expected exactly one Motion identity partition", ErrCorrupt)
			}
			identity := "cardid"
			if legacy {
				identity = "legacy_cardid"
			}
			if err := need(identity, CardIDOffset, CardIDSize); err != nil {
				return err
			}
			if err := need("netcfg", netcfgOffset, netcfgSize); err != nil {
				return err
			}
			if err := need("recovery", installerOffset, installerSize); err != nil {
				return err
			}
			if inst := by[installerOffset]; len(inst) == 0 || len(inst) > installerSize {
				return fmt.Errorf("%w: installer segment size invalid", ErrCorrupt)
			}
		} else {
			ava := by[imgavaOffset]
			if len(ava) != 1048576 || string(ava[:4]) != "AVA1" {
				return fmt.Errorf("%w: imgava invalid", ErrCorrupt)
			}
			if err := need("cardid", CardIDOffset, CardIDSize); err != nil {
				return err
			}
			if err := need("imgava", imgavaOffset, 1048576); err != nil {
				return err
			}
			switch variant {
			case VariantTrae:
				if err := need("recovery", traeRecOffset, traeRecSize); err != nil {
					return err
				}
				if _, ok := parts["imguser"]; ok {
					return fmt.Errorf("%w: trae firmware must not have imguser", ErrCorrupt)
				}
				if rec := by[traeRecOffset]; len(rec) == 0 || len(rec) > traeRecSize {
					return fmt.Errorf("%w: trae recovery size invalid", ErrCorrupt)
				}
			case VariantStandardCN, VariantStandardIntl:
				if err := need("imguser", 3514368, 131072); err != nil {
					return err
				}
				if err := need("netcfg", netcfgOffset, netcfgSize); err != nil {
					return err
				}
				if err := need("recovery", installerOffset, installerSize); err != nil {
					return err
				}
				if inst := by[installerOffset]; len(inst) == 0 || len(inst) > installerSize {
					return fmt.Errorf("%w: installer segment size invalid", ErrCorrupt)
				}
			default:
				return fmt.Errorf("%w: unsupported variant %q", ErrCorrupt, variant)
			}
		}
	}

	cardOff := variant.CardIDOffset()
	for _, s := range segs {
		if s.Offset < cardOff+CardIDSize && s.Offset+len(s.Data) > cardOff {
			return fmt.Errorf("%w: segment at 0x%x overlaps cardid", ErrCorrupt, s.Offset)
		}
		if s.Offset < 0 || s.Offset+len(s.Data) > FlashSize {
			return fmt.Errorf("%w: segment at 0x%x exceeds 8 MB flash", ErrCorrupt, s.Offset)
		}
	}
	return nil
}

func parsePartitions(table []byte) (map[string][2]int, error) {
	out := map[string][2]int{}
	for i := 0; i+32 <= len(table) && table[i] == 0xAA && table[i+1] == 0x50; i += 32 {
		raw := table[i+12 : i+28]
		if nul := bytes.IndexByte(raw, 0); nul >= 0 {
			raw = raw[:nul]
		}
		off := int(binary.LittleEndian.Uint32(table[i+4 : i+8]))
		sz := int(binary.LittleEndian.Uint32(table[i+8 : i+12]))
		name := string(raw)
		if _, exists := out[name]; exists && (name == "cardid" || name == "legacy_cardid") {
			return nil, fmt.Errorf("%w: duplicate identity partition %s", ErrCorrupt, name)
		}
		out[name] = [2]int{off, sz}
	}
	return out, nil
}
