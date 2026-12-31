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

// SafeCleanupSegments returns only the boot-marker cleanup sectors that do not overlap
// any firmware segment or the resolved target identity partition.
func SafeCleanupSegments(v Variant, segs []esp.Segment, cardIDOff int) []esp.Segment {
	hasResidentRecovery := false
	if table := ExtractPartitionTable(segs); table != nil {
		if entries, err := parsePartitionEntries(table); err == nil {
			for _, e := range entries {
				if e.Name == "recovery" && e.Offset == installerOffset {
					hasResidentRecovery = true
					break
				}
			}
		}
	}
	if !v.ClearsInstallJournal() && !hasResidentRecovery {
		return nil
	}
	cardEnd := cardIDOff + CardIDSize
	var out []esp.Segment
	for _, marker := range BootMarkerCleanupSegments() {
		mStart := marker.Offset
		mEnd := mStart + len(marker.Data)
		if mStart < cardEnd && mEnd > cardIDOff {
			continue
		}
		overlaps := false
		for _, s := range segs {
			sEnd := s.Offset + len(s.Data)
			if mStart < sEnd && mEnd > s.Offset {
				overlaps = true
				break
			}
		}
		if !overlaps {
			out = append(out, marker)
		}
	}
	return out
}

const (
	minMergedImageSize = 0x1000
)

var safeFilenamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

func isSafeFilename(name string) bool {
	return name != "" && !strings.Contains(name, "..") && safeFilenamePattern.MatchString(name)
}

type partitionEntry struct {
	Name    string
	Type    byte
	Subtype byte
	Offset  int
	Size    int
}

func (p partitionEntry) isApp() bool {
	return p.Type == 0x00 || p.Name == "factory" || p.Name == "recovery" || strings.HasPrefix(p.Name, "ota_")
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

// OnlineImage is a verified default firmware downloaded from manifest.json.
type OnlineImage struct {
	Variant         Variant
	Version         string
	ProductKey      string
	HardwareVersion string
	CardIDOffset    int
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

func validateManifestEntries(entries []manifestFile) (int64, error) {
	if len(entries) == 0 {
		return 0, fmt.Errorf("%w: manifest contains no files", ErrCorrupt)
	}
	ordered := append([]manifestFile(nil), entries...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Address < ordered[j].Address })
	var total int64
	var lastEnd int64
	for _, f := range ordered {
		name := strings.TrimSpace(f.Name)
		sha := strings.ToLower(strings.TrimSpace(f.SHA256))
		if !isSafeFilename(name) {
			return 0, fmt.Errorf("%w: unsafe filename %q", ErrCorrupt, f.Name)
		}
		if f.Address < 0 || f.Size <= 0 || int64(f.Address)+int64(f.Size) > FlashSize {
			return 0, fmt.Errorf("%w: segment %q (0x%x+%d) out of 8 MB bounds", ErrCorrupt, name, f.Address, f.Size)
		}
		if !sha256Pattern.MatchString(sha) {
			return 0, fmt.Errorf("%w: invalid sha256 for %q", ErrCorrupt, name)
		}
		if int64(f.Address) < lastEnd {
			return 0, fmt.Errorf("%w: overlapping segment %q at 0x%x", ErrCorrupt, name, f.Address)
		}
		lastEnd = int64(f.Address) + int64(f.Size)
		total += int64(f.Size)
	}
	return total, nil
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
		cardOff, hasCardOff, err := CheckAndResolveCardIDOffset(segs, variant)
		if err != nil {
			return nil, err
		}
		if !hasCardOff {
			cardOff = variant.CardIDOffset()
		}
		return &OnlineImage{Variant: variant, Version: watchaVersion, CardIDOffset: cardOff, Segments: segs}, nil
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
		jm.Version = strings.TrimSpace(jm.Version)
		if jm.Version == "" || len(jm.Segments) == 0 {
			return nil, fmt.Errorf("%w: JD manifest missing version or segments", ErrCorrupt)
		}
		entries := make([]manifestFile, 0, len(jm.Segments))
		for _, f := range jm.Segments {
			entries = append(entries, manifestFile{
				Name:    strings.TrimSpace(f.File),
				Address: f.Offset,
				Size:    f.Size,
				SHA256:  strings.ToLower(strings.TrimSpace(f.SHA256)),
			})
		}
		total, err := validateManifestEntries(entries)
		if err != nil {
			return nil, err
		}
		var done int64
		segs := make([]esp.Segment, 0, len(entries))
		verCacheDir := ""
		if cacheDir != "" {
			verCacheDir = filepath.Join(cacheDir, string(variant), sanitizePathPart(jm.Version))
		}
		for _, f := range entries {
			var data []byte
			if verCacheDir != "" {
				if b, err := os.ReadFile(filepath.Join(verCacheDir, f.Name)); err == nil && len(b) == f.Size {
					sum := sha256.Sum256(b)
					if hex.EncodeToString(sum[:]) == f.SHA256 {
						data = b
					}
				}
			}
			if len(data) == 0 {
				u := fmt.Sprintf("%s/%s?v=%s&sha=%s", jdBase, f.Name, url.QueryEscape(jm.Version), f.SHA256[:12])
				data, err = getBytes(u)
				if err != nil {
					return nil, err
				}
				sum := sha256.Sum256(data)
				if len(data) != f.Size || hex.EncodeToString(sum[:]) != f.SHA256 {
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
		cardOff, hasCardOff, err := CheckAndResolveCardIDOffset(segs, variant)
		if err != nil {
			return nil, err
		}
		if !hasCardOff {
			cardOff = variant.CardIDOffset()
		}
		return &OnlineImage{Variant: variant, Version: jm.Version, CardIDOffset: cardOff, Segments: segs}, nil
	}
	rawManifest, err := getBytes(base + "/manifest.json")
	if err != nil {
		return nil, err
	}
	var m manifestDoc
	if err := json.Unmarshal(rawManifest, &m); err != nil {
		return nil, fmt.Errorf("%w: invalid manifest JSON: %v", ErrCorrupt, err)
	}
	m.Version = strings.TrimSpace(m.Version)
	m.ProductKey = strings.TrimSpace(m.ProductKey)
	m.HardwareVersion = strings.TrimSpace(m.HardwareVersion)
	if m.Version == "" {
		return nil, fmt.Errorf("%w: manifest missing version", ErrCorrupt)
	}
	entries := make([]manifestFile, 0, len(m.Files))
	for _, f := range m.Files {
		entries = append(entries, manifestFile{
			Name:    strings.TrimSpace(f.Name),
			Address: f.Address,
			Size:    f.Size,
			SHA256:  strings.ToLower(strings.TrimSpace(f.SHA256)),
		})
	}
	total, err := validateManifestEntries(entries)
	if err != nil {
		return nil, err
	}

	var done int64
	segs := make([]esp.Segment, 0, len(entries))
	verCacheDir := ""
	if cacheDir != "" {
		verCacheDir = filepath.Join(cacheDir, string(variant), sanitizePathPart(m.Version))
	}

	for _, f := range entries {
		var data []byte
		cached := false
		if verCacheDir != "" {
			if b, err := os.ReadFile(filepath.Join(verCacheDir, f.Name)); err == nil && len(b) == f.Size {
				sum := sha256.Sum256(b)
				if hex.EncodeToString(sum[:]) == f.SHA256 {
					data = b
					cached = true
				}
			}
		}
		if !cached {
			u := fmt.Sprintf("%s/%s?v=%s&sha=%s", base, f.Name, url.QueryEscape(m.Version), f.SHA256[:12])
			data, err = getBytes(u)
			if err != nil {
				return nil, err
			}
			sum := sha256.Sum256(data)
			if len(data) != f.Size || hex.EncodeToString(sum[:]) != f.SHA256 {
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
	cardOff, hasCardOff, err := CheckAndResolveCardIDOffset(segs, variant)
	if err != nil {
		return nil, err
	}
	if !hasCardOff {
		cardOff = variant.CardIDOffset()
	}
	return &OnlineImage{
		Variant:         variant,
		Version:         m.Version,
		ProductKey:      m.ProductKey,
		HardwareVersion: m.HardwareVersion,
		CardIDOffset:    cardOff,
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

// CheckManifestSegments runs manifest-driven structural checks on downloaded
// segments before anything is written to the device.
func CheckManifestSegments(segs []esp.Segment, variant Variant) error {
	_, _, err := CheckAndResolveCardIDOffset(segs, variant)
	return err
}

// CheckAndResolveCardIDOffset validates firmware segment structure against the downloaded
// partition table (or single-file 0x0 merged layout) and returns the dynamically discovered
// cardid / legacy_cardid partition offset when present.
func CheckAndResolveCardIDOffset(segs []esp.Segment, variant Variant) (int, bool, error) {
	if len(segs) == 0 {
		return 0, false, fmt.Errorf("%w: no firmware segments", ErrCorrupt)
	}
	ordered := append([]esp.Segment(nil), segs...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Offset < ordered[j].Offset })
	var lastEnd int64
	for _, s := range ordered {
		if s.Offset < 0 || len(s.Data) == 0 || int64(s.Offset)+int64(len(s.Data)) > FlashSize {
			return 0, false, fmt.Errorf("%w: segment at 0x%x (%d B) exceeds 8 MB flash", ErrCorrupt, s.Offset, len(s.Data))
		}
		if int64(s.Offset) < lastEnd {
			return 0, false, fmt.Errorf("%w: overlapping segment at 0x%x", ErrCorrupt, s.Offset)
		}
		lastEnd = int64(s.Offset) + int64(len(s.Data))
	}

	// Single-file full-flash / merged image starting at 0x0.
	if len(ordered) == 1 && ordered[0].Offset == 0 {
		img := ordered[0].Data
		if len(img) < minMergedImageSize {
			return 0, false, fmt.Errorf("%w: merged image too small (%d B)", ErrCorrupt, len(img))
		}
		if img[0] != 0xE9 {
			return 0, false, fmt.Errorf("%w: merged image at 0x0 missing ESP32 magic 0xE9", ErrCorrupt)
		}
		embedded := ExtractPartitionTable(ordered)
		if embedded == nil {
			return 0, false, nil
		}
		entries, err := parsePartitionEntries(embedded)
		if err != nil {
			return 0, false, err
		}
		id, err := findIdentityPartition(entries)
		if err != nil {
			return 0, false, err
		}
		if id != nil {
			return id.Offset, true, nil
		}
		return 0, false, nil
	}

	by := map[int][]byte{}
	for _, s := range ordered {
		by[s.Offset] = s.Data
	}
	boot := by[0]
	if len(boot) == 0 || boot[0] != 0xE9 {
		return 0, false, fmt.Errorf("%w: missing or invalid bootloader at 0x0", ErrCorrupt)
	}
	if len(boot) > partTableOffset {
		return 0, false, fmt.Errorf("%w: bootloader overlaps partition table", ErrCorrupt)
	}

	table := by[partTableOffset]
	if len(table) != 3072 {
		return 0, false, fmt.Errorf("%w: partition table size %d, want 3072", ErrCorrupt, len(table))
	}
	entries, err := parsePartitionEntries(table)
	if err != nil {
		return 0, false, err
	}
	if len(entries) == 0 {
		return 0, false, fmt.Errorf("%w: partition table has no valid entries", ErrCorrupt)
	}

	byOffset := make(map[int]partitionEntry, len(entries))
	for _, e := range entries {
		byOffset[e.Offset] = e
	}
	hasAppSegment := false
	for _, s := range ordered {
		if s.Offset == 0 || s.Offset == partTableOffset {
			continue
		}
		part, ok := byOffset[s.Offset]
		if !ok {
			return 0, false, fmt.Errorf("%w: segment at 0x%x not declared in partition table", ErrCorrupt, s.Offset)
		}
		if len(s.Data) > part.Size {
			return 0, false, fmt.Errorf("%w: segment at 0x%x (%d B) exceeds partition %q (%d B)", ErrCorrupt, s.Offset, len(s.Data), part.Name, part.Size)
		}
		if part.isApp() {
			if s.Data[0] != 0xE9 {
				return 0, false, fmt.Errorf("%w: app segment %q at 0x%x is not an ESP image", ErrCorrupt, part.Name, s.Offset)
			}
			hasAppSegment = true
		}
	}
	if !hasAppSegment {
		return 0, false, fmt.Errorf("%w: no app segment included in firmware", ErrCorrupt)
	}

	identity, err := findIdentityPartition(entries)
	if err != nil {
		return 0, false, err
	}
	if identity != nil {
		cardStart := identity.Offset
		cardEnd := cardStart + CardIDSize
		for _, s := range ordered {
			if s.Offset < cardEnd && s.Offset+len(s.Data) > cardStart {
				return 0, false, fmt.Errorf("%w: segment at 0x%x overlaps identity partition %q (0x%x..0x%x)", ErrCorrupt, s.Offset, identity.Name, cardStart, cardEnd)
			}
		}
		return cardStart, true, nil
	}
	if variant != VariantWatcha {
		return 0, false, fmt.Errorf("%w: partition table missing cardid / legacy_cardid partition", ErrCorrupt)
	}
	return 0, false, nil
}

// ExtractPartitionTable extracts the 3072-byte partition table from either the 0x8000
// segment or an embedded 0x0 merged image.
func ExtractPartitionTable(segs []esp.Segment) []byte {
	for _, s := range segs {
		if s.Offset == partTableOffset && len(s.Data) == 3072 {
			return s.Data
		}
	}
	for _, s := range segs {
		if s.Offset == 0 && len(s.Data) >= partTableOffset+3072 &&
			s.Data[partTableOffset] == 0xAA && s.Data[partTableOffset+1] == 0x50 {
			return s.Data[partTableOffset : partTableOffset+3072]
		}
	}
	return nil
}

// CardIDOffsetFromTable dynamically discovers the cardid or legacy_cardid offset
// from raw ESP-IDF partition table bytes.
func CardIDOffsetFromTable(table []byte) (int, bool) {
	entries, err := parsePartitionEntries(table)
	if err != nil {
		return 0, false
	}
	id, err := findIdentityPartition(entries)
	if err != nil || id == nil {
		return 0, false
	}
	return id.Offset, true
}

func findIdentityPartition(entries []partitionEntry) (*partitionEntry, error) {
	var found *partitionEntry
	for i := range entries {
		e := &entries[i]
		if e.Name == "cardid" || e.Name == "legacy_cardid" {
			if found != nil {
				return nil, fmt.Errorf("%w: ambiguous identity partitions %q and %q", ErrCorrupt, found.Name, e.Name)
			}
			found = e
		}
	}
	if found == nil {
		return nil, nil
	}
	if found.Size != CardIDSize {
		return nil, fmt.Errorf("%w: identity partition %q size %d, want %d", ErrCorrupt, found.Name, found.Size, CardIDSize)
	}
	return found, nil
}

func parsePartitionEntries(table []byte) ([]partitionEntry, error) {
	var out []partitionEntry
	seenIdentity := map[string]bool{}
	for i := 0; i+32 <= len(table) && table[i] == 0xAA && table[i+1] == 0x50; i += 32 {
		raw := table[i+12 : i+28]
		if nul := bytes.IndexByte(raw, 0); nul >= 0 {
			raw = raw[:nul]
		}
		off := int(binary.LittleEndian.Uint32(table[i+4 : i+8]))
		sz := int(binary.LittleEndian.Uint32(table[i+8 : i+12]))
		name := string(raw)
		if off < 0 || sz <= 0 || int64(off)+int64(sz) > FlashSize {
			return nil, fmt.Errorf("%w: partition %q out of 8 MB bounds", ErrCorrupt, name)
		}
		if name == "cardid" || name == "legacy_cardid" {
			if seenIdentity[name] {
				return nil, fmt.Errorf("%w: duplicate identity partition %s", ErrCorrupt, name)
			}
			seenIdentity[name] = true
		}
		out = append(out, partitionEntry{
			Name:    name,
			Type:    table[i+2],
			Subtype: table[i+3],
			Offset:  off,
			Size:    sz,
		})
	}
	return out, nil
}
