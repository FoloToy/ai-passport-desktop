package syncer

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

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
