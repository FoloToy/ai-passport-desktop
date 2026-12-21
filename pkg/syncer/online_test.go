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
