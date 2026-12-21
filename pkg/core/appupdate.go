package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
)

// DefaultReleasesURL is the public Volcengine TOS CDN release manifest for desktop & mobile apps.
var DefaultReleasesURL = "https://s.folotoy.cn/tools/ai-passport-desktop/releases.json"

// AppUpdate describes the result of checking releases.json against the running version.
type AppUpdate struct {
	Available      bool   `json:"available"`
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion,omitempty"`
	Date           string `json:"date,omitempty"`
	SummaryZh      string `json:"summaryZh,omitempty"`
	SummaryEn      string `json:"summaryEn,omitempty"`
	NotesURL       string `json:"notesUrl,omitempty"`
	DownloadURL    string `json:"downloadUrl,omitempty"`
	FileName       string `json:"fileName,omitempty"`
	FileSize       int64  `json:"fileSize,omitempty"`
	SHA256         string `json:"sha256,omitempty"`
	Platform       string `json:"platform,omitempty"`
}

type releasesManifest struct {
	Products map[string]struct {
		Releases []desktopRelease `json:"releases"`
	} `json:"products"`
}

type desktopRelease struct {
	Version string          `json:"version"`
	Date    string          `json:"date"`
	Summary json.RawMessage `json:"summary"`
	Notes   string          `json:"notes"`
	Files   []releaseFile   `json:"files"`
}

type releaseFile struct {
	Platform string `json:"platform"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
	URL      string `json:"url"`
}

// CheckAppUpdate fetches DefaultReleasesURL and checks whether a newer desktop release
// exists for the current build edition ("desktop" or "desktop-global"), OS, and architecture.
func (c *Core) CheckAppUpdate(ctx context.Context) (AppUpdate, error) {
	product := "desktop"
	if settings.IsGlobalBuild() {
		product = "desktop-global"
	}
	return CheckAppUpdateForProduct(ctx, nil, DefaultReleasesURL, product, c.Version, runtime.GOOS, runtime.GOARCH)
}

// CheckAppUpdateFrom fetches releasesURL using hc and compares against currentVersion for goos/goarch ("desktop" product).
func CheckAppUpdateFrom(ctx context.Context, hc *http.Client, releasesURL, currentVersion, goos, goarch string) (AppUpdate, error) {
	return CheckAppUpdateForProduct(ctx, hc, releasesURL, "desktop", currentVersion, goos, goarch)
}

// CheckAppUpdateForProduct fetches releasesURL using hc and compares against currentVersion for product, goos, and goarch.
func CheckAppUpdateForProduct(ctx context.Context, hc *http.Client, releasesURL, product, currentVersion, goos, goarch string) (AppUpdate, error) {
	if hc == nil {
		hc = &http.Client{Timeout: 12 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releasesURL, nil)
	if err != nil {
		return AppUpdate{}, fail("network", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("User-Agent", "AI-Passport-Desktop/"+currentVersion)
	resp, err := hc.Do(req)
	if err != nil {
		return AppUpdate{}, fail("network", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return AppUpdate{}, fail("network", fmt.Errorf("release check returned HTTP %d", resp.StatusCode))
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return AppUpdate{}, fail("network", err)
	}
	up, err := ParseDesktopReleaseForProduct(b, product, currentVersion, goos, goarch)
	if err != nil {
		return AppUpdate{}, fail("other", err)
	}
	return up, nil
}

// ParseDesktopRelease inspects releases.json bytes for the CN "desktop" product.
func ParseDesktopRelease(raw []byte, currentVersion, goos, goarch string) (AppUpdate, error) {
	return ParseDesktopReleaseForProduct(raw, "desktop", currentVersion, goos, goarch)
}

// ParseDesktopReleaseForProduct inspects releases.json bytes for product ("desktop" or "desktop-global")
// and picks the highest version newer than currentVersion that provides an installer for goos/goarch.
func ParseDesktopReleaseForProduct(raw []byte, product, currentVersion, goos, goarch string) (AppUpdate, error) {
	var m releasesManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return AppUpdate{}, fmt.Errorf("invalid releases.json: %w", err)
	}
	out := AppUpdate{CurrentVersion: NormalizeVersion(currentVersion)}
	if out.CurrentVersion == "" {
		out.CurrentVersion = currentVersion
	}
	prefs := desktopPlatforms(goos, goarch)
	var bestVer string
	for _, rel := range m.Products[product].Releases {
		ver := NormalizeVersion(rel.Version)
		if ver == "" || !IsNewerVersion(ver, currentVersion) {
			continue
		}
		file, ok := pickPlatformFile(rel.Files, prefs)
		if !ok {
			continue
		}
		if bestVer == "" || IsNewerVersion(ver, bestVer) {
			bestVer = ver
			zh, en := parseSummary(rel.Summary)
			notes := ""
			if strings.HasPrefix(rel.Notes, "https://") {
				notes = rel.Notes
			}
			out = AppUpdate{
				Available:      true,
				CurrentVersion: out.CurrentVersion,
				LatestVersion:  ver,
				Date:           rel.Date,
				SummaryZh:      zh,
				SummaryEn:      en,
				NotesURL:       notes,
				DownloadURL:    file.URL,
				FileName:       file.Name,
				FileSize:       file.Size,
				SHA256:         file.SHA256,
				Platform:       file.Platform,
			}
		}
	}
	return out, nil
}

func desktopPlatforms(goos, goarch string) []string {
	switch goos {
	case "darwin":
		if goarch == "arm64" {
			return []string{"macos-arm64", "macos-universal"}
		}
		return []string{"macos-x86_64", "macos-universal"}
	case "windows":
		if goarch == "amd64" {
			return []string{"windows-x64-setup", "windows-x64-zip"}
		}
		return []string{"windows-x64-setup", "windows-x64-zip"}
	case "linux":
		if goarch == "arm64" {
			return []string{"linux-arm64-deb", "linux-arm64-tar"}
		}
		return []string{"linux-amd64-deb", "linux-amd64-tar"}
	default:
		return nil
	}
}

func pickPlatformFile(files []releaseFile, prefs []string) (releaseFile, bool) {
	for _, want := range prefs {
		for _, f := range files {
			if strings.EqualFold(f.Platform, want) && strings.HasPrefix(f.URL, "https://") {
				return f, true
			}
		}
	}
	return releaseFile{}, false
}

func parseSummary(raw json.RawMessage) (zh, en string) {
	if len(raw) == 0 {
		return "", ""
	}
	var obj struct {
		Zh string `json:"zh"`
		En string `json:"en"`
	}
	if json.Unmarshal(raw, &obj) == nil && (obj.Zh != "" || obj.En != "") {
		return strings.TrimSpace(obj.Zh), strings.TrimSpace(obj.En)
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		s = strings.TrimSpace(s)
		return s, s
	}
	return "", ""
}

// NormalizeVersion strips leading v/V and prerelease/build suffixes (-dev, +meta).
func NormalizeVersion(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if i := strings.IndexAny(s, "+-"); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// IsNewerVersion returns true when candidate has a strictly higher numeric semver than current.
func IsNewerVersion(candidate, current string) bool {
	a := parseSemver(candidate)
	b := parseSemver(current)
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	n := max(len(a), len(b))
	for i := range n {
		av, bv := 0, 0
		if i < len(a) {
			av = a[i]
		}
		if i < len(b) {
			bv = b[i]
		}
		if av != bv {
			return av > bv
		}
	}
	return false
}

func parseSemver(raw string) []int {
	norm := NormalizeVersion(raw)
	if norm == "" {
		return nil
	}
	parts := strings.Split(norm, ".")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return nil
		}
		out = append(out, n)
	}
	return out
}

// AllowedUpdateURL checks that u is a trusted desktop release download or notes URL.
func AllowedUpdateURL(u string) bool {
	return strings.HasPrefix(u, "https://s.folotoy.cn/tools/ai-passport-desktop/") ||
		strings.HasPrefix(u, "https://github.com/FoloToy/ai-passport-desktop/releases/")
}

var ErrDisallowedURL = errors.New("disallowed update URL")
