package core

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

const sampleReleases = `{
  "schema": 1,
  "products": {
    "desktop": {
      "releases": [
        {
          "version": "0.10.0",
          "date": "2026-12-11",
          "summary": {"zh": "支持体感版与 6.64 MB 无线安装", "en": "Motion Edition & 6.64 MB wireless install"},
          "notes": "https://github.com/FoloToy/ai-passport-desktop/releases/tag/v0.10.0",
          "files": [
            {"platform": "macos-arm64", "name": "AI-Passport-0.10.0-macOS-arm64.dmg", "size": 7000000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/AI-Passport-0.10.0-macOS-arm64.dmg"},
            {"platform": "macos-universal", "name": "AI-Passport-0.10.0-macOS-universal.dmg", "size": 14000000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/AI-Passport-0.10.0-macOS-universal.dmg"},
            {"platform": "windows-x64-setup", "name": "AI-Passport-0.10.0-Windows-x64-Setup.exe", "size": 9000000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/AI-Passport-0.10.0-Windows-x64-Setup.exe"},
            {"platform": "linux-amd64-deb", "name": "AI-Passport-0.10.0-Linux-amd64.deb", "size": 5000000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/AI-Passport-0.10.0-Linux-amd64.deb"},
            {"platform": "linux-arm64-tar", "name": "AI-Passport-0.10.0-Linux-arm64.tar.gz", "size": 6000000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/AI-Passport-0.10.0-Linux-arm64.tar.gz"}
          ]
        },
        {
          "version": "0.9.1",
          "date": "2026-12-06",
          "summary": {"zh": "旧版", "en": "Old"},
          "files": [
            {"platform": "macos-arm64", "name": "old.dmg", "size": 1, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.9.1/old.dmg"}
          ]
        }
      ]
    }
  }
}`

func TestParseDesktopReleasePlatforms(t *testing.T) {
	cases := []struct {
		goos, goarch, wantPlatform string
	}{
		{"darwin", "arm64", "macos-arm64"},
		{"darwin", "amd64", "macos-universal"}, // falls back to universal when x86_64 absent
		{"windows", "amd64", "windows-x64-setup"},
		{"linux", "amd64", "linux-amd64-deb"},
		{"linux", "arm64", "linux-arm64-tar"}, // falls back to tar when deb absent
	}
	for _, c := range cases {
		up, err := ParseDesktopRelease([]byte(sampleReleases), "0.9.1", c.goos, c.goarch)
		if err != nil {
			t.Fatalf("%s/%s: %v", c.goos, c.goarch, err)
		}
		if !up.Available || up.LatestVersion != "0.10.0" || up.Platform != c.wantPlatform {
			t.Fatalf("%s/%s: got %+v, want platform %s", c.goos, c.goarch, up, c.wantPlatform)
		}
		if up.SummaryEn != "Motion Edition & 6.64 MB wireless install" {
			t.Fatalf("summary mismatch: %+v", up)
		}
	}

	// Same or newer running version reports Available=false.
	up, err := ParseDesktopRelease([]byte(sampleReleases), "0.10.0-dev", "darwin", "arm64")
	if err != nil || up.Available {
		t.Fatalf("expected up to date, got %+v %v", up, err)
	}
}

func TestCheckAppUpdateHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(sampleReleases))
	}))
	defer srv.Close()

	up, err := CheckAppUpdateFrom(context.Background(), srv.Client(), srv.URL, "0.9.1", "windows", "amd64")
	if err != nil || !up.Available || up.Platform != "windows-x64-setup" {
		t.Fatalf("got %+v %v", up, err)
	}
}

func TestIsNewerVersion(t *testing.T) {
	if !IsNewerVersion("0.10.0", "0.9.1") || !IsNewerVersion("v1.0.0", "0.10.0") {
		t.Fatal("expected newer")
	}
	if IsNewerVersion("0.9.1", "0.9.1") || IsNewerVersion("0.9.0", "0.9.1") || IsNewerVersion("0.10.0", "0.10.0-dev") {
		t.Fatal("expected not newer")
	}
}

func TestParseDesktopGlobalRelease(t *testing.T) {
	raw := `{
		"schema": 1,
		"products": {
			"desktop": {"releases": [{"version": "0.10.0", "files": [{"platform": "macos-arm64", "name": "cn.dmg", "size": 1, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop/v0.10.0/cn.dmg"}]}]},
			"desktop-global": {"releases": [{"version": "0.10.1", "date": "2026-12-11", "summary": {"zh": "国际版", "en": "Global edition"}, "files": [{"platform": "macos-arm64", "name": "AI-Passport-Global-0.10.1-macOS-arm64.dmg", "size": 7500000, "url": "https://s.folotoy.cn/tools/ai-passport-desktop/desktop-global/v0.10.1/AI-Passport-Global-0.10.1-macOS-arm64.dmg"}]}]}
		}
	}`
	up, err := ParseDesktopReleaseForProduct([]byte(raw), "desktop-global", "0.10.0", "darwin", "arm64")
	if err != nil {
		t.Fatalf("ParseDesktopReleaseForProduct: %v", err)
	}
	if !up.Available || up.LatestVersion != "0.10.1" || up.FileName != "AI-Passport-Global-0.10.1-macOS-arm64.dmg" {
		t.Fatalf("unexpected global update: %+v", up)
	}
}
