package syncer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/library"
)

func TestWantedAssetsDefaultsToCoverOnly(t *testing.T) {
	p := &remotePlay{
		Slug:      "demo",
		Image:     "/api/media/plays/demo/cover.webp",
		Thumbnail: "/api/media/plays/demo/thumb.webp",
		Images: []string{
			"/api/media/plays/demo/gallery/0.webp",
			"/api/media/plays/demo/gallery/1.webp",
		},
	}
	coverOnly := wantedAssets(p, false)
	if len(coverOnly) != 1 {
		t.Fatalf("expected 1 cover asset by default, got %d: %v", len(coverOnly), coverOnly)
	}
	if _, ok := coverOnly["thumb.webp"]; !ok {
		t.Fatalf("expected thumb.webp in cover-only mode, got %v", coverOnly)
	}

	full := wantedAssets(p, true)
	if len(full) != 4 {
		t.Fatalf("expected 4 assets with gallery enabled, got %d: %v", len(full), full)
	}
}

func TestFetchOnlineIndexAndFirmwareURLWithoutOfflineSync(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"plays": []map[string]any{
				{
					"id":          42,
					"slug":        "demo-play",
					"source":      "community",
					"revisionId":  1,
					"title":       map[string]string{"zh": "测试玩法", "en": "Demo Play"},
					"description": map[string]string{"zh": "简介", "en": "Desc"},
					"categoryKey": "games",
					"image":       "/api/media/plays/demo-play/cover.webp",
					"thumbnail":   "/api/media/plays/demo-play/thumb.webp",
					"images":      []string{"/api/media/plays/demo-play/gallery/0.webp"},
					"author":      "Alice",
					"authorProfile": map[string]any{
						"name":      "Alice",
						"avatarUrl": "/api/media/avatars/alice.webp",
					},
					"downloads":    10,
					"hearts":       5,
					"commentCount": 2,
					"firmware": map[string]any{
						"available": true,
						"size":      1024,
						"sha256":    "deadbeef",
						"url":       "/api/download/community/demo-play",
					},
				},
			},
			"pagination": map[string]any{"total": 1, "hasMore": false},
		})
	}))
	defer srv.Close()

	dir := t.TempDir()
	mgr := New(NewClient(srv.URL, "0.10.0-test"))
	idx, err := mgr.FetchOnlineIndex(context.Background(), library.Library{Root: dir})
	if err != nil {
		t.Fatalf("FetchOnlineIndex failed: %v", err)
	}
	if len(idx.Plays) != 1 {
		t.Fatalf("expected 1 play, got %d", len(idx.Plays))
	}
	p := idx.Plays[0]
	if p.Thumb != srv.URL+"/api/media/plays/demo-play/thumb.webp" {
		t.Fatalf("unexpected remote thumb URL: %q", p.Thumb)
	}
	if p.Author.Avatar != srv.URL+"/api/media/avatars/alice.webp" {
		t.Fatalf("unexpected remote avatar URL: %q", p.Author.Avatar)
	}
	if len(p.Gallery) != 1 || p.Gallery[0] != srv.URL+"/api/media/plays/demo-play/gallery/0.webp" {
		t.Fatalf("unexpected remote gallery URLs: %v", p.Gallery)
	}
	// Verify zero files written to disk in online browsing mode
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("expected online mode to write 0 files, found %d in %s", len(entries), filepath.Base(dir))
	}
	// Verify FirmwareURL works without a prior offline sync
	fwURL, err := mgr.FirmwareURL(dir, "demo-play")
	if err != nil {
		t.Fatalf("FirmwareURL failed in online mode: %v", err)
	}
	if fwURL != srv.URL+"/api/download/community/demo-play" {
		t.Fatalf("unexpected firmware URL: %q", fwURL)
	}
}

func TestFetchOnlineIndexUsesBootstrapAndParallelPages(t *testing.T) {
	var bootstrapSeen bool
	var recsCalls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		q := r.URL.Query()
		if q.Get("bootstrap") == "true" && q.Get("limit") == "1" {
			recsCalls++
		}
		if q.Get("tag") == "must-play" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":         true,
				"plays":      []map[string]any{{"id": 1, "slug": "play-1"}},
				"pagination": map[string]any{"total": 1, "hasMore": false},
			})
			return
		}
		offset := q.Get("offset")
		if offset == "" || offset == "0" {
			if q.Get("bootstrap") == "true" {
				bootstrapSeen = true
			}
			plays := make([]map[string]any, 50)
			for i := 0; i < 50; i++ {
				plays[i] = map[string]any{
					"id": i + 1, "slug": "play-" + string(rune('a'+i%26)) + "-" + string(rune('0'+i/26)),
					"title": map[string]string{"zh": "玩法", "en": "Play"}, "categoryKey": "games",
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":            true,
				"plays":         plays,
				"pagination":    map[string]any{"total": 52, "hasMore": true},
				"discoveryTags": []map[string]any{{"key": "must-play", "name": map[string]string{"zh": "必玩", "en": "Must"}, "enabled": true}},
				"bootstrap":     map[string]any{"recommendations": []map[string]any{{"id": 1}}},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"plays": []map[string]any{
				{"id": 51, "slug": "play-51", "title": map[string]string{"zh": "玩法51", "en": "Play51"}, "categoryKey": "games"},
				{"id": 52, "slug": "play-52", "title": map[string]string{"zh": "玩法52", "en": "Play52"}, "categoryKey": "games"},
			},
			"pagination": map[string]any{"total": 52, "hasMore": false},
		})
	}))
	defer srv.Close()

	mgr := New(NewClient(srv.URL, "0.10.10-test"))
	idx, err := mgr.FetchOnlineIndex(context.Background(), library.Library{Root: t.TempDir()})
	if err != nil {
		t.Fatalf("FetchOnlineIndex failed: %v", err)
	}
	if !bootstrapSeen {
		t.Fatalf("expected page 0 to request bootstrap=true")
	}
	if recsCalls != 0 {
		t.Fatalf("expected 0 redundant recommendations calls when bootstrap payload is present, got %d", recsCalls)
	}
	if len(idx.Plays) != 52 {
		t.Fatalf("expected 52 plays across parallel pages, got %d", len(idx.Plays))
	}
	if len(idx.Recommendations) != 1 || idx.Recommendations[0] != 1 {
		t.Fatalf("expected recommendation [1], got %v", idx.Recommendations)
	}
	if len(idx.Topics) != 1 || idx.Topics[0].Key != "must-play" || len(idx.Topics[0].IDs) != 1 {
		t.Fatalf("unexpected topics: %+v", idx.Topics)
	}
}

func TestFetchOnePrefersLiveOnlineOverStaleMetaAndPersistsRemote(t *testing.T) {
	// Valid minimal ESP32-C3 header (magic 0xE9, chip_id 0x0005 at bytes 12..13).
	newFW := make([]byte, 256)
	newFW[0] = 0xE9
	newFW[12] = 0x05
	newFW[13] = 0x00
	sum := sha256.Sum256(newFW)
	newSHA := hex.EncodeToString(sum[:])

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/plays":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true,
				"plays": []map[string]any{{
					"id": 99, "slug": "updated-play", "revisionId": 200,
					"title": map[string]string{"zh": "已更新玩法", "en": "Updated"}, "categoryKey": "games",
					"firmware": map[string]any{
						"available": true,
						"size":      len(newFW),
						"sha256":    newSHA,
						"url":       "/api/download/community/updated-play",
						"format":    "esp-merged-0x0",
					},
				}},
				"pagination": map[string]any{"total": 1, "hasMore": false},
			})
		case "/api/download/community/updated-play":
			_, _ = w.Write(newFW)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dir := t.TempDir()
	lib := library.Library{Root: dir}
	// Seed a STALE meta.json from an older offline sync (different size & SHA-256).
	if err := os.MkdirAll(lib.PlayDir("updated-play"), 0o755); err != nil {
		t.Fatal(err)
	}
	staleMeta := `{"remote":{"id":99,"slug":"updated-play","revisionId":100,"firmware":{"available":true,"size":128,"sha256":"0000000000000000000000000000000000000000000000000000000000000000","url":"/api/download/community/updated-play","format":"esp-merged-0x0"}},"local":{"revisionId":100,"sha256":"0000000000000000000000000000000000000000000000000000000000000000","firmwareSize":128}}`
	if err := os.WriteFile(lib.MetaPath("updated-play"), []byte(staleMeta), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr := New(NewClient(srv.URL, "0.10.10-test"))
	idx, err := mgr.FetchOnlineIndex(context.Background(), lib)
	if err != nil {
		t.Fatalf("FetchOnlineIndex failed: %v", err)
	}
	if len(idx.Plays) != 1 || idx.Plays[0].Ready {
		t.Fatalf("expected stale cached play to not be marked Ready, got %+v", idx.Plays)
	}

	if err := mgr.FetchOne(dir, "updated-play"); err != nil {
		t.Fatalf("FetchOne failed: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		fs := mgr.Fetch()
		if !fs.Running {
			if !fs.Done {
				t.Fatalf("FetchOne did not succeed: code=%s err=%s", fs.ErrorCode, fs.Error)
			}
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Verify persisted meta.json has non-null remote so FirmwareURL works even after clearing online cache.
	mgr.ClearOnlineCache()
	fwURL, err := mgr.FirmwareURL(dir, "updated-play")
	if err != nil {
		t.Fatalf("FirmwareURL failed after clearing online cache: %v", err)
	}
	if fwURL != srv.URL+"/api/download/community/updated-play" {
		t.Fatalf("unexpected FirmwareURL: %s", fwURL)
	}
}

func TestClientAbsoluteAllowsTrustedCDNAndRefusesOffSite(t *testing.T) {
	cn := NewClient("https://ai-passport.folotoy.cn", "test")
	for _, ref := range []string{
		"/api/download/community/demo",
		"https://cdn-passport.folotoy.cn/api/media/plays/demo/thumb.webp",
		"https://s.folotoy.cn/firmwares/sha256/abc.bin",
	} {
		if _, err := cn.absolute(ref); err != nil {
			t.Fatalf("expected %q to be allowed for CN origin, got err: %v", ref, err)
		}
	}
	for _, bad := range []string{
		"https://evil.example.com/fw.bin",
		"http://s.folotoy.cn/fw.bin",
		"https://s.folotoy.com/fw.bin",
	} {
		if _, err := cn.absolute(bad); err == nil {
			t.Fatalf("expected %q to be refused for CN origin", bad)
		}
	}
}

func TestFetchOnlineBootstrapReturnsFastWithRecommendations(t *testing.T) {
	var pageCalls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pageCalls++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"plays": []map[string]any{
				{"id": 10, "slug": "latest-play", "title": map[string]string{"zh": "最新玩法", "en": "Latest"}, "categoryKey": "games"},
			},
			"pagination":     map[string]any{"total": 200, "hasMore": true},
			"categoryCounts": map[string]int{"games": 120, "productivity": 80, "must-play": 42},
			"discoveryTags":  []map[string]any{{"key": "must-play", "name": map[string]string{"zh": "必玩", "en": "Must"}, "enabled": true}},
			"discoveryTabs":  []map[string]any{{"key": "entry:multiplayer", "name": map[string]string{"zh": "多人", "en": "Multi"}, "count": 55, "enabled": true, "visible": true}},
			"bootstrap": map[string]any{
				"recommendations": []map[string]any{
					{"id": 99, "slug": "featured-pick", "title": map[string]string{"zh": "官方精选", "en": "Pick"}, "categoryKey": "productivity"},
				},
				"discovery": map[string]any{
					"ranking": []map[string]any{
						{"id": 88, "slug": "hot-rank", "title": map[string]string{"zh": "热门", "en": "Hot"}, "categoryKey": "games"},
					},
				},
			},
		})
	}))
	defer srv.Close()

	mgr := New(NewClient(srv.URL, "0.10.11-test"))
	idx, _, err := mgr.FetchOnlineBootstrap(context.Background(), library.Library{Root: t.TempDir()})
	if err != nil {
		t.Fatalf("FetchOnlineBootstrap failed: %v", err)
	}
	if pageCalls != 1 {
		t.Fatalf("expected exactly 1 HTTP request for bootstrap, got %d", pageCalls)
	}
	if !idx.Online || !idx.HasMore || idx.Total != 200 {
		t.Fatalf("expected online paginated metadata (total=200 hasMore=true), got online=%v total=%d hasMore=%v", idx.Online, idx.Total, idx.HasMore)
	}
	if len(idx.Plays) != 1 || len(idx.Featured) != 1 || len(idx.Ranking) != 1 {
		t.Fatalf("expected 1 play, 1 featured, 1 ranking; got %d/%d/%d", len(idx.Plays), len(idx.Featured), len(idx.Ranking))
	}
	if len(idx.Topics) != 2 || idx.Topics[0].Count != 42 || idx.Topics[1].Count != 55 {
		t.Fatalf("unexpected bootstrap topics: %+v", idx.Topics)
	}
	var gamesCount int
	for _, c := range idx.Categories {
		if c.Key == "games" {
			gamesCount = c.Count
		}
	}
	if gamesCount != 120 {
		t.Fatalf("expected bootstrap category count from server (120), got %d", gamesCount)
	}
}

func TestFetchOnlinePageAndDetail(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/plays/community-bc6850b5" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true,
				"play": map[string]any{
					"id": 777, "slug": "community-bc6850b5",
					"title": map[string]string{"zh": "无线安装器", "en": "Wireless Installer"}, "categoryKey": "productivity",
					"firmware": map[string]any{"available": true, "size": 512, "sha256": "abcd", "url": "/api/download/community/community-bc6850b5"},
				},
			})
			return
		}
		q := r.URL.Query()
		if q.Get("category") != "games" || q.Get("device") != "motion" || q.Get("sort") != "downloads" || q.Get("offset") != "30" || q.Get("limit") != "30" {
			t.Fatalf("unexpected query params: %v", q)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"plays": []map[string]any{
				{"id": 31, "slug": "motion-31", "title": map[string]string{"zh": "体感31", "en": "Motion31"}, "categoryKey": "games", "motionOnly": true},
			},
			"pagination": map[string]any{"total": 35, "hasMore": true},
		})
	}))
	defer srv.Close()

	dir := t.TempDir()
	mgr := New(NewClient(srv.URL, "0.10.11-test"))
	page, err := mgr.FetchOnlinePage(context.Background(), library.Library{Root: dir}, OnlineQuery{
		Limit: 30, Offset: 30, Category: "games", Device: "motion", Sort: "downloads",
	})
	if err != nil {
		t.Fatalf("FetchOnlinePage failed: %v", err)
	}
	if len(page.Plays) != 1 || page.Total != 35 || !page.HasMore || page.Offset != 30 {
		t.Fatalf("unexpected page: %+v", page)
	}
	detail, err := mgr.FetchOnlinePlay(context.Background(), library.Library{Root: dir}, "community-bc6850b5")
	if err != nil {
		t.Fatalf("FetchOnlinePlay failed: %v", err)
	}
	if detail.Slug != "community-bc6850b5" || !detail.Downloadable {
		t.Fatalf("unexpected detail: %+v", detail)
	}
	fwURL, err := mgr.FirmwareURL(dir, "community-bc6850b5")
	if err != nil || fwURL != srv.URL+"/api/download/community/community-bc6850b5" {
		t.Fatalf("FirmwareURL after FetchOnlinePlay: url=%q err=%v", fwURL, err)
	}
}
