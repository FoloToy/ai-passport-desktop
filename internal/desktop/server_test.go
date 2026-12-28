package desktop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/account"
	"github.com/FoloToy/ai-passport-desktop/pkg/device"
	"github.com/FoloToy/ai-passport-desktop/pkg/factory"
	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/library"
	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
	"github.com/FoloToy/ai-passport-desktop/pkg/syncer"
)

func newServer(t *testing.T) (*Server, string) {
	t.Helper()
	st, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	lib := t.TempDir()
	if _, err := st.Update(func(c *settings.Settings) { c.LibraryDir = lib }); err != nil {
		t.Fatal(err)
	}
	sm := syncer.New(syncer.NewClient("http://127.0.0.1:1", "test"))
	// No device is ever found, so device jobs fail quickly on their own.
	r := device.Runner{
		List:        func() ([]device.Candidate, error) { return nil, nil },
		Connect:     func(string, string, int, func(string)) (device.Device, error) { return nil, errors.New("no device") },
		WaitTimeout: 50 * time.Millisecond,
	}
	return New("test", st, sm, flasher.New(r), r), lib
}

func do(s *Server, method, path, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		r.Header.Set("X-Plays-Token", token)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}

func TestAPIRequiresToken(t *testing.T) {
	s, _ := newServer(t)
	if w := do(s, "GET", "/api/state", "", ""); w.Code != http.StatusForbidden {
		t.Fatalf("missing token: %d", w.Code)
	}
	if w := do(s, "GET", "/api/state", "wrong", ""); w.Code != http.StatusForbidden {
		t.Fatalf("wrong token: %d", w.Code)
	}
	if w := do(s, "GET", "/api/state", s.Token, ""); w.Code != 200 {
		t.Fatalf("valid token: %d", w.Code)
	}
}

func TestIndexPageCarriesToken(t *testing.T) {
	s, _ := newServer(t)
	w := do(s, "GET", "/", "", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), s.Token) {
		t.Fatal("index page must embed the session token")
	}
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'self'") {
		t.Fatal("CSP header missing")
	}
}

func TestMediaServesOnlyLibraryImages(t *testing.T) {
	s, lib := newServer(t)
	dir := filepath.Join(lib, "plays", "demo")
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(dir, "cover.webp"), []byte("img"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "firmware.bin"), []byte("fw"), 0o644)
	if w := do(s, "GET", "/media/plays/demo/cover.webp", "", ""); w.Code != 200 || w.Body.String() != "img" {
		t.Fatalf("cover: %d", w.Code)
	}
	for _, p := range []string{"/media/plays/demo/firmware.bin", "/media/../settings.json", "/media/plays/../../etc/passwd.webp"} {
		if w := do(s, "GET", p, "", ""); w.Code != 404 {
			t.Errorf("%s should be 404, got %d", p, w.Code)
		}
	}
}

func TestSetLibraryRequiresAbsolutePath(t *testing.T) {
	s, _ := newServer(t)
	w := do(s, "POST", "/api/library/set", s.Token, `{"dir":"relative/path","mode":"switch"}`)
	if w.Code != 400 || !strings.Contains(w.Body.String(), `"code":"path"`) {
		t.Fatalf("relative path accepted: %d %s", w.Code, w.Body)
	}
	target := filepath.Join(t.TempDir(), "new")
	w = do(s, "POST", "/api/library/set", s.Token, `{"dir":"`+filepath.ToSlash(target)+`","mode":"switch"}`)
	if w.Code != 200 || s.Settings.Get().LibraryDir != filepath.Clean(target) {
		t.Fatalf("switch failed: %d %s", w.Code, w.Body)
	}
}

func TestFlashRefusesMissingFirmware(t *testing.T) {
	s, _ := newServer(t)
	w := do(s, "POST", "/api/flash/start", s.Token, `{"slug":"nope","port":"/dev/cu.x"}`)
	if w.Code != 400 {
		t.Fatalf("flash without index should fail: %d", w.Code)
	}
}

// WebKit (via Wails) delivers POST bodies without Content-Length.
func TestBodyReadWithoutContentLength(t *testing.T) {
	s, _ := newServer(t)
	target := filepath.Join(t.TempDir(), "plays")
	r := httptest.NewRequest("POST", "/api/library/set", strings.NewReader(`{"dir":"`+filepath.ToSlash(target)+`","mode":"switch"}`))
	r.ContentLength = 0
	r.Header.Del("Content-Length")
	r.Header.Set("X-Plays-Token", s.Token)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 200 || s.Settings.Get().LibraryDir != filepath.Clean(target) {
		t.Fatalf("body ignored without Content-Length: %d %s", w.Code, w.Body)
	}
}

func TestRestoreUnpacksFirmwareAndRunsOneJob(t *testing.T) {
	s, _ := newServer(t)
	s.StateDir = t.TempDir()
	backups := t.TempDir()
	if w := do(s, "POST", "/api/backup/set", s.Token, `{"dir":"relative/path"}`); w.Code == 200 {
		t.Fatal("relative backup folder accepted")
	}
	if w := do(s, "POST", "/api/backup/set", s.Token, `{"dir":"`+filepath.ToSlash(backups)+`"}`); w.Code != 200 {
		t.Fatalf("set backup: %d %s", w.Code, w.Body)
	}
	if got := s.Settings.Get().Backups(); filepath.Clean(got) != filepath.Clean(backups) {
		t.Fatalf("backup dir %q", got)
	}
	if w := do(s, "POST", "/api/restore/start", s.Token, `{"fullBackup":false}`); w.Code != 200 {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	if _, err := os.Stat(filepath.Join(s.StateDir, "factory-firmware", factory.Version, "trae_card.bin")); err != nil {
		t.Fatal("factory firmware was not unpacked:", err)
	}
	// The test runner never finds a device, so the job fails on its own; it must report a restore.
	deadline := time.Now().Add(3 * time.Second)
	for s.Flash.Active() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if st := s.Flash.Snapshot(); st.Kind != "restore" || st.Stage != "failed" {
		t.Fatalf("unexpected state %+v", st)
	}
	if w := do(s, "POST", "/api/restore/cancel", s.Token, `{}`); w.Code == 200 {
		t.Fatal("cancel accepted with nothing running")
	}
}

func TestRestoreNeedsStateDir(t *testing.T) {
	s, _ := newServer(t)
	if w := do(s, "POST", "/api/restore/start", s.Token, `{}`); w.Code == 200 || !strings.Contains(w.Body.String(), "firmware") {
		t.Fatalf("want firmware error, got %d %s", w.Code, w.Body)
	}
}

func TestFirmwareBackupStartsReadOnlyJob(t *testing.T) {
	s, _ := newServer(t)
	dir := t.TempDir()
	if _, err := s.Settings.Update(func(c *settings.Settings) { c.BackupDir = dir }); err != nil {
		t.Fatal(err)
	}
	if w := do(s, "POST", "/api/firmware-backup/start", s.Token, `{}`); w.Code != 200 {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	if st := s.Flash.Snapshot(); st.Kind != "backup" {
		t.Fatalf("unexpected kind %q", st.Kind)
	}
	deadline := time.Now().Add(3 * time.Second)
	for s.Flash.Active() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
}

func TestCommunityForwardsOnlyAllowedRequests(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/plays/my-play/comments" && r.URL.RawQuery == "sort=default" {
			_, _ = w.Write([]byte(`{"ok":true,"comments":[]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"detail":"社区玩法不存在"}`))
	}))
	defer site.Close()
	s, _ := newServer(t)
	acct, err := account.New(site.URL, "test", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Account = acct
	w := do(s, "POST", "/api/community", s.Token, `{"method":"GET","path":"/api/plays/my-play/comments","query":"sort=default"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":200`) || !strings.Contains(w.Body.String(), `"comments":[]`) {
		t.Fatalf("comments: %d %s", w.Code, w.Body)
	}
	w = do(s, "POST", "/api/community", s.Token, `{"method":"GET","path":"/api/plays/other/comments"}`)
	if !strings.Contains(w.Body.String(), `"status":404`) || !strings.Contains(w.Body.String(), "社区玩法不存在") {
		t.Fatalf("site errors must reach the UI: %s", w.Body)
	}
	for _, path := range []string{"/api/download/community/x", "/api/admin/users"} {
		if w := do(s, "POST", "/api/community", s.Token, `{"method":"GET","path":"`+path+`"}`); w.Code != http.StatusForbidden {
			t.Fatalf("%s must be refused, got %d", path, w.Code)
		}
	}
	if w := do(s, "POST", "/api/community", "wrong", `{"method":"GET","path":"/api/me"}`); w.Code != http.StatusForbidden {
		t.Fatal("the local token is still required")
	}
}

func TestRegionSwitchAndCSP(t *testing.T) {
	s, _ := newServer(t)
	s.StateDir = t.TempDir()
	w := do(s, "GET", "/", "", "")
	csp := w.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "https://ai-passport.folotoy.cn") || !strings.Contains(csp, "https://ai-passport.folotoy.com") {
		t.Fatalf("CSP missing CN/Global origins: %s", csp)
	}
	w = do(s, "POST", "/api/settings", s.Token, `{"origin":"https://ai-passport.folotoy.com"}`)
	if w.Code != 200 || s.Settings.Get().EffectiveOrigin() != settings.OriginGlobal || s.Sync.Client.Origin != settings.OriginGlobal {
		t.Fatalf("switch to global failed: %d %s", w.Code, w.Body)
	}
	w = do(s, "POST", "/api/settings", s.Token, `{"origin":"https://evil.example"}`)
	if w.Code == 200 {
		t.Fatal("disallowed origin must be rejected")
	}
}

func TestTelemetryEndpointReportsWithAuthOrAnonymous(t *testing.T) {
	var mu sync.Mutex
	var gotAuth []string
	var gotClient []string
	var gotEvents []map[string]any
	var gotBodies []string

	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/session":
			_, _ = w.Write([]byte(`{"csrfToken":"tok"}`))
		case "/api/auth/login":
			http.SetCookie(w, &http.Cookie{Name: "passport_session", Value: "sess_abc", Path: "/"})
			_, _ = w.Write([]byte(`{"user":{"id":1}}`))
		case "/api/install-events/config":
			_, _ = w.Write([]byte(`{"ok":true,"enabled":true,"schemaVersion":1,"maxBatch":40,"deviceFingerprintSupported":true}`))
		case "/api/install-events":
			b, _ := io.ReadAll(r.Body)
			var payload struct {
				Events []map[string]any `json:"events"`
			}
			_ = json.Unmarshal(b, &payload)
			mu.Lock()
			gotAuth = append(gotAuth, r.Header.Get("Authorization"))
			gotClient = append(gotClient, r.Header.Get("X-AI-Passport-Client"))
			gotBodies = append(gotBodies, string(b))
			gotEvents = append(gotEvents, payload.Events...)
			mu.Unlock()
			_, _ = w.Write([]byte(`{"ok":true,"accepted":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer site.Close()

	s, libDir := newServer(t)
	s.Version = "0.10.9"
	s.StateDir = t.TempDir()
	lib := library.Library{Root: libDir}
	if err := lib.SaveIndex(&library.Index{
		Version: library.IndexVersion,
		Plays:   []library.Play{{ID: 55, Slug: "ota-play", Source: "community"}},
	}); err != nil {
		t.Fatal(err)
	}
	acct, err := account.New(site.URL, "test", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Account = acct
	s.InitTelemetry()
	defer s.CloseTelemetry()

	// Unauthenticated local request must be rejected by X-Plays-Token.
	if w := do(s, "POST", "/api/telemetry/install-event", "", `{}`); w.Code != http.StatusForbidden {
		t.Fatalf("missing token: %d", w.Code)
	}

	// Anonymous wireless install event -> Authorization header omitted.
	body1 := `{"attemptId":"att_desktop_ota_0001","slug":"ota-play","entrySurface":"desktop_library","connectionType":"ota","eventType":"flash_verified","deviceMac":"AA:BB:CC:11:22:33","durationMs":3210}`
	if w := do(s, "POST", "/api/telemetry/install-event", s.Token, body1); w.Code != 200 {
		t.Fatalf("telemetry post 1: %d %s", w.Code, w.Body.String())
	}
	s.Telemetry.Flush(context.Background())

	// Sign in, then report another event -> Authorization: Bearer sess_abc attached.
	if _, err := acct.Do(context.Background(), "POST", "/api/auth/login", "", []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	body2 := `{"attemptId":"att_desktop_ota_0001","slug":"ota-play","entrySurface":"desktop_library","connectionType":"ota","eventType":"install_succeeded","deviceMac":"AA:BB:CC:11:22:33"}`
	if w := do(s, "POST", "/api/telemetry/install-event", s.Token, body2); w.Code != 200 {
		t.Fatalf("telemetry post 2: %d %s", w.Code, w.Body.String())
	}
	s.Telemetry.Flush(context.Background())

	mu.Lock()
	defer mu.Unlock()
	if len(gotEvents) != 2 {
		t.Fatalf("got %d events, want 2: %+v", len(gotEvents), gotEvents)
	}
	if gotClient[0] != "desktop/0.10.9" || gotClient[1] != "desktop/0.10.9" {
		t.Fatalf("X-AI-Passport-Client = %v", gotClient)
	}
	if gotAuth[0] != "" || gotAuth[1] != "Bearer sess_abc" {
		t.Fatalf("Authorization headers = %v, want [\"\", \"Bearer sess_abc\"]", gotAuth)
	}
	sum := sha256.Sum256([]byte("ai-passport-device:v1:aabbcc112233"))
	wantFP := hex.EncodeToString(sum[:])
	if gotEvents[0]["observedDeviceFingerprint"] != wantFP || gotEvents[0]["projectId"] != float64(55) {
		t.Fatalf("event 0 mismatch: %+v", gotEvents[0])
	}
	if gotEvents[1]["observedDeviceFingerprint"] != wantFP {
		t.Fatalf("event 1 mismatch: %+v", gotEvents[1])
	}
	for _, body := range gotBodies {
		lower := strings.ToLower(body)
		if strings.Contains(lower, "devicemac") || strings.Contains(lower, "aabbcc112233") {
			t.Fatalf("outbound JSON must never contain deviceMac or raw MAC: %s", body)
		}
	}
	if rawState, err := os.ReadFile(filepath.Join(s.StateDir, "install-events.json")); err == nil {
		lower := strings.ToLower(string(rawState))
		if strings.Contains(lower, "devicemac") || strings.Contains(lower, "aabbcc112233") {
			t.Fatalf("retry queue file must never contain deviceMac or raw MAC: %s", rawState)
		}
	}
}

func TestServerPaginatedCatalogPlaysAndPlayDetail(t *testing.T) {
	var upstreamCalls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls++
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/plays/on-demand-play" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":   true,
				"play": map[string]any{"id": 999, "slug": "on-demand-play", "title": map[string]string{"zh": "详情玩法", "en": "Detail"}, "categoryKey": "games"},
			})
			return
		}
		q := r.URL.Query()
		if q.Get("offset") == "30" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true,
				"plays": []map[string]any{
					{"id": 31, "slug": "play-31", "title": map[string]string{"zh": "第31个", "en": "Play31"}, "categoryKey": "games"},
				},
				"pagination": map[string]any{"total": 31, "hasMore": false},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true,
			"plays": []map[string]any{
				{"id": 1, "slug": "play-1", "title": map[string]string{"zh": "第1个", "en": "Play1"}, "categoryKey": "games"},
			},
			"pagination": map[string]any{"total": 31, "hasMore": true},
			"bootstrap": map[string]any{
				"recommendations": []map[string]any{{"id": 10, "slug": "pick-10", "title": map[string]string{"zh": "精选", "en": "Pick"}, "categoryKey": "games"}},
			},
		})
	}))
	defer srv.Close()

	st, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sm := syncer.New(syncer.NewClient(srv.URL, "0.10.11-test"))
	r := device.Runner{List: func() ([]device.Candidate, error) { return nil, nil }}
	s := New("0.10.11-test", st, sm, flasher.New(r), r)

	// 1. /api/catalog makes exactly ONE upstream request (no 77-page crawl).
	w1 := do(s, "GET", "/api/catalog", s.Token, "")
	if w1.Code != 200 {
		t.Fatalf("catalog status=%d body=%s", w1.Code, w1.Body.String())
	}
	var idx library.Index
	if err := json.Unmarshal(w1.Body.Bytes(), &idx); err != nil {
		t.Fatal(err)
	}
	if !idx.Online || idx.Total != 31 || !idx.HasMore || len(idx.Plays) != 1 || len(idx.Featured) != 1 {
		t.Fatalf("unexpected catalog: %+v", idx)
	}
	if upstreamCalls != 1 {
		t.Fatalf("expected 1 upstream call for /api/catalog, got %d", upstreamCalls)
	}

	// 2. /api/plays fetches next page on demand.
	w2 := do(s, "GET", "/api/plays?limit=30&offset=30&category=games", s.Token, "")
	if w2.Code != 200 {
		t.Fatalf("plays status=%d body=%s", w2.Code, w2.Body.String())
	}
	var page library.PlayPage
	if err := json.Unmarshal(w2.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Plays) != 1 || page.Plays[0].Slug != "play-31" || page.HasMore {
		t.Fatalf("unexpected page: %+v", page)
	}

	// 3. /api/play fetches an arbitrary play slug on demand.
	w3 := do(s, "GET", "/api/play?slug=on-demand-play", s.Token, "")
	if w3.Code != 200 {
		t.Fatalf("play detail status=%d body=%s", w3.Code, w3.Body.String())
	}
	var play library.Play
	if err := json.Unmarshal(w3.Body.Bytes(), &play); err != nil {
		t.Fatal(err)
	}
	if play.Slug != "on-demand-play" || play.ID != 999 {
		t.Fatalf("unexpected play detail: %+v", play)
	}
}

func TestMotionGamesAPIAndAssetProxy(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/motion-games":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"games":[{"id":"community-dash","slug":"community-dash","entryUrl":"/motion-games/community-dash/index.html","title":{"zh":"星际冲刺","en":"Star Dash"}}]}`))
		case "/motion-games/index.html":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("X-Frame-Options", "DENY")
			_, _ = w.Write([]byte(`<!doctype html><html><head><title>Bay Run</title></head><body><h1>Race</h1></body></html>`))
		case "/motion-games/coast.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("JPEGDATA"))
		case "/api/motion-games/play/race/12/index.html":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("X-Frame-Options", "DENY")
			_, _ = w.Write([]byte(`<!doctype html><html><head><script>window.PassportGame={__bridgeV2:true};</script></head><body><h1>Packaged Race</h1></body></html>`))
		case "/api/motion-games/media/race/12/lesson-zh":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("MP4DATA"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	st, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sm := syncer.New(syncer.NewClient(upstream.URL, "test"))
	r := device.Runner{List: func() ([]device.Candidate, error) { return nil, nil }}
	s := New("test", st, sm, flasher.New(r), r)

	// 1. /api/motion-games requires X-Plays-Token and proxies upstream JSON.
	if w := do(s, "GET", "/api/motion-games", "", ""); w.Code != http.StatusForbidden {
		t.Fatalf("missing token: got %d, want 403", w.Code)
	}
	wAPI := do(s, "GET", "/api/motion-games", s.Token, "")
	if wAPI.Code != http.StatusOK || !strings.Contains(wAPI.Body.String(), `"community-dash"`) {
		t.Fatalf("motion-games API proxy failed: %d %s", wAPI.Code, wAPI.Body.String())
	}

	// 2. /motion-games/index.html injects polyfill script, sets iframe-friendly CSP, and strips X-Frame-Options.
	wHTML := do(s, "GET", "/motion-games/index.html?lang=zh", "", "")
	if wHTML.Code != http.StatusOK {
		t.Fatalf("html proxy failed: %d", wHTML.Code)
	}
	if !strings.Contains(wHTML.Body.String(), `<script src="/motion-pad-polyfill.js"></script>`) {
		t.Fatalf("polyfill script not injected: %s", wHTML.Body.String())
	}
	if csp := wHTML.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'self'") || !strings.Contains(csp, "'unsafe-eval'") {
		t.Fatalf("unexpected game CSP: %s", csp)
	}
	if xfo := wHTML.Header().Get("X-Frame-Options"); xfo != "" {
		t.Fatalf("X-Frame-Options should be cleared, got %q", xfo)
	}

	// 3. Static binary asset passes through untouched.
	wImg := do(s, "GET", "/motion-games/coast.jpg", "", "")
	if wImg.Code != http.StatusOK || wImg.Body.String() != "JPEGDATA" {
		t.Fatalf("asset proxy failed: %d %q", wImg.Code, wImg.Body.String())
	}

	// 3b. Packaged v2 game HTML & media under /api/motion-games/{play,media}/* proxy without X-Plays-Token,
	// strip X-Frame-Options, set frame-ancestors 'self', and do not inject legacy polyfill into __bridgeV2 HTML.
	wPkgHTML := do(s, "GET", "/api/motion-games/play/race/12/index.html?lang=zh-CN", "", "")
	if wPkgHTML.Code != http.StatusOK {
		t.Fatalf("packaged html proxy failed: %d", wPkgHTML.Code)
	}
	if strings.Contains(wPkgHTML.Body.String(), "/motion-pad-polyfill.js") {
		t.Fatalf("packaged v2 html should not inject legacy polyfill: %s", wPkgHTML.Body.String())
	}
	if xfo := wPkgHTML.Header().Get("X-Frame-Options"); xfo != "" {
		t.Fatalf("X-Frame-Options should be cleared on packaged html, got %q", xfo)
	}
	if csp := wPkgHTML.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'self'") {
		t.Fatalf("unexpected packaged game CSP: %s", csp)
	}
	wMedia := do(s, "GET", "/api/motion-games/media/race/12/lesson-zh", "", "")
	if wMedia.Code != http.StatusOK || wMedia.Body.String() != "MP4DATA" {
		t.Fatalf("packaged media proxy failed: %d %q", wMedia.Code, wMedia.Body.String())
	}

	// 4. Path traversal attempts are rejected with 400.
	for _, bad := range []string{
		"/motion-games/../api/state",
		"/motion-games/race/../../etc/passwd",
		"/motion-games/%2e%2e/secret",
		"/motion-games/foo\\bar",
		"/api/motion-games/play/../secret",
		"/api/motion-games/media/%2e%2e/secret",
	} {
		req := httptest.NewRequest("GET", "http://example.local"+bad, nil)
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("traversal %q: got %d, want 400", bad, rec.Code)
		}
	}

	// 5. Offline upstream returns 502 with structured JSON error.
	upstream.Close()
	wDown := do(s, "GET", "/api/motion-games", s.Token, "")
	if wDown.Code != http.StatusBadGateway || !strings.Contains(wDown.Body.String(), `"code":"network"`) {
		t.Fatalf("offline motion-games should return 502 structured JSON, got %d %s", wDown.Code, wDown.Body.String())
	}

	// 6. Main shell CSP allows same-origin iframe and motion media while keeping style-src 'self'.
	wMain := do(s, "GET", "/", "", "")
	mainCSP := wMain.Header().Get("Content-Security-Policy")
	if !strings.Contains(mainCSP, "frame-src 'self'") || !strings.Contains(mainCSP, "media-src 'self'") || strings.Contains(mainCSP, "style-src 'self' 'unsafe-inline'") {
		t.Fatalf("unexpected main shell CSP: %s", mainCSP)
	}
}

func TestMotionOwnerPreviewRoutingValidationAndSessionCookie(t *testing.T) {
	// 1. validateMotionPath accepts /api/motion-games/preview/* and rejects traversal / empty prefix.
	for _, good := range []string{
		"/api/motion-games/preview/tok_abc/my-game/7/index.html",
		"/api/motion-games/preview/tok_abc/my-game/7/cover.webp",
	} {
		req := httptest.NewRequest("GET", "http://example.local"+good, nil)
		got, ok := validateMotionPath(req)
		if !ok || got != good {
			t.Fatalf("validateMotionPath(%q) = (%q, %v), want (%q, true)", good, got, ok, good)
		}
	}
	for _, bad := range []string{
		"/api/motion-games/preview/",
		"/api/motion-games/preview/../secret",
		"/api/motion-games/preview/tok/slug/../../etc/passwd",
		"/api/motion-games/preview/%2e%2e/secret",
		"/api/motion-games/preview/tok\\evil",
	} {
		req := httptest.NewRequest("GET", "http://example.local"+bad, nil)
		if _, ok := validateMotionPath(req); ok {
			t.Errorf("validateMotionPath(%q) should reject traversal/invalid path", bad)
		}
	}

	// 2. Upstream verifies Cookie forwarding for both /api/motion-games and preview/media assets.
	var mu sync.Mutex
	var apiCookies []string
	var assetCookies []string
	var mediaQueries []string

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/session":
			_, _ = w.Write([]byte(`{"csrfToken":"tok"}`))
		case "/api/auth/login":
			http.SetCookie(w, &http.Cookie{Name: "passport_session", Value: "sess_owner_123", Path: "/"})
			_, _ = w.Write([]byte(`{"user":{"id":42}}`))
		case "/api/motion-games":
			mu.Lock()
			apiCookies = append(apiCookies, r.Header.Get("Cookie"))
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			if strings.Contains(r.Header.Get("Cookie"), "passport_session=sess_owner_123") {
				_, _ = w.Write([]byte(`{"authoritative":true,"games":[{"id":"draft-game","slug":"draft-game","isOwnerPreview":true,"reviewStatus":"pending","entryUrl":"/api/motion-games/preview/ptok1/draft-game/9/index.html","coverUrl":"/api/motion-games/preview/ptok1/draft-game/9/cover.png"}]}`))
			} else {
				_, _ = w.Write([]byte(`{"authoritative":true,"games":[]}`))
			}
		case "/api/motion-games/preview/ptok1/draft-game/9/index.html":
			mu.Lock()
			assetCookies = append(assetCookies, r.Header.Get("Cookie"))
			mu.Unlock()
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("X-Frame-Options", "DENY")
			_, _ = w.Write([]byte(`<!doctype html><html><head><title>Draft</title></head><body><h1>Preview</h1></body></html>`))
		case "/api/motion-games/media/draft-game/9/lesson-zh":
			mu.Lock()
			assetCookies = append(assetCookies, r.Header.Get("Cookie"))
			mediaQueries = append(mediaQueries, r.URL.RawQuery)
			mu.Unlock()
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("PREVIEWMP4"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	st, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sm := syncer.New(syncer.NewClient(upstream.URL, "test"))
	r := device.Runner{List: func() ([]device.Candidate, error) { return nil, nil }}
	s := New("test", st, sm, flasher.New(r), r)
	acct, err := account.New(upstream.URL, "test", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Account = acct

	// Anonymous request sends no Cookie header.
	wAnon := do(s, "GET", "/api/motion-games", s.Token, "")
	if wAnon.Code != http.StatusOK || strings.Contains(wAnon.Body.String(), "draft-game") {
		t.Fatalf("anonymous /api/motion-games: %d %s", wAnon.Code, wAnon.Body.String())
	}

	// Sign in -> /api/motion-games forwards Cookie: passport_session=sess_owner_123.
	if _, err := acct.Do(context.Background(), "POST", "/api/auth/login", "", []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	wSigned := do(s, "GET", "/api/motion-games", s.Token, "")
	if wSigned.Code != http.StatusOK || !strings.Contains(wSigned.Body.String(), `"isOwnerPreview":true`) {
		t.Fatalf("signed-in /api/motion-games: %d %s", wSigned.Code, wSigned.Body.String())
	}

	// Preview HTML under /api/motion-games/preview/* routes to serveMotionAsset without X-Plays-Token,
	// forwards session cookie, stays free of legacy polyfill, strips X-Frame-Options, and disables caching.
	wPrev := do(s, "GET", "/api/motion-games/preview/ptok1/draft-game/9/index.html?lang=zh-CN", "", "")
	if wPrev.Code != http.StatusOK {
		t.Fatalf("preview html proxy failed: %d %s", wPrev.Code, wPrev.Body.String())
	}
	if strings.Contains(wPrev.Body.String(), "/motion-pad-polyfill.js") {
		t.Fatalf("preview html must not inject legacy polyfill: %s", wPrev.Body.String())
	}
	if xfo := wPrev.Header().Get("X-Frame-Options"); xfo != "" {
		t.Fatalf("X-Frame-Options should be cleared on preview html, got %q", xfo)
	}
	if cc := wPrev.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("preview html Cache-Control should include no-store, got %q", cc)
	}

	// Signed media URL preserves ?pt=... query and forwards session cookie.
	wPrevMedia := do(s, "GET", "/api/motion-games/media/draft-game/9/lesson-zh?pt=ptok1", "", "")
	if wPrevMedia.Code != http.StatusOK || wPrevMedia.Body.String() != "PREVIEWMP4" {
		t.Fatalf("preview media proxy failed: %d %q", wPrevMedia.Code, wPrevMedia.Body.String())
	}

	// Sign out -> Cookie is no longer sent.
	acct.SignOut()
	wAfterOut := do(s, "GET", "/api/motion-games", s.Token, "")
	if wAfterOut.Code != http.StatusOK || strings.Contains(wAfterOut.Body.String(), "draft-game") {
		t.Fatalf("post-signout /api/motion-games: %d %s", wAfterOut.Code, wAfterOut.Body.String())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(apiCookies) != 3 || apiCookies[0] != "" || apiCookies[1] != "passport_session=sess_owner_123" || apiCookies[2] != "" {
		t.Fatalf("api Cookies = %#v, want [\"\", \"passport_session=sess_owner_123\", \"\"]", apiCookies)
	}
	if len(assetCookies) != 2 || assetCookies[0] != "passport_session=sess_owner_123" || assetCookies[1] != "passport_session=sess_owner_123" {
		t.Fatalf("asset Cookies = %#v", assetCookies)
	}
	if len(mediaQueries) != 1 || mediaQueries[0] != "pt=ptok1" {
		t.Fatalf("media queries = %#v, want [\"pt=ptok1\"]", mediaQueries)
	}
}

func TestMotionStartedPlayBeaconProxy(t *testing.T) {
	// 1. validateMotionPath allows /motion-games/started/<slug>.
	reqValid := httptest.NewRequest("GET", "http://example.local/motion-games/started/star-catch", nil)
	if got, ok := validateMotionPath(reqValid); !ok || got != "/motion-games/started/star-catch" {
		t.Fatalf("validateMotionPath(/motion-games/started/star-catch) = (%q, %v), want (/motion-games/started/star-catch, true)", got, ok)
	}

	var mu sync.Mutex
	type seenReq struct {
		path        string
		motionStart string
		cookie      string
	}
	var seen []seenReq

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/session":
			_, _ = w.Write([]byte(`{"csrfToken":"tok"}`))
		case "/api/auth/login":
			http.SetCookie(w, &http.Cookie{Name: "passport_session", Value: "sess_beacon_456", Path: "/"})
			_, _ = w.Write([]byte(`{"user":{"id":42}}`))
		case "/motion-games/started/star-catch":
			mu.Lock()
			seen = append(seen, seenReq{
				path:        r.URL.Path,
				motionStart: r.Header.Get("X-Motion-Start"),
				cookie:      r.Header.Get("Cookie"),
			})
			mu.Unlock()
			if r.Header.Get("X-Motion-Start") != "1" {
				http.Error(w, "missing header", http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/motion-games/started/race":
			mu.Lock()
			seen = append(seen, seenReq{
				path:        r.URL.Path,
				motionStart: r.Header.Get("X-Motion-Start"),
				cookie:      r.Header.Get("Cookie"),
			})
			mu.Unlock()
			w.Header().Set("Cache-Control", "public, max-age=3600")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	st, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sm := syncer.New(syncer.NewClient(upstream.URL, "test"))
	r := device.Runner{List: func() ([]device.Candidate, error) { return nil, nil }}
	s := New("test", st, sm, flasher.New(r), r)
	acct, err := account.New(upstream.URL, "test", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Account = acct

	// Sign in so s.Account holds a session cookie.
	if _, err := acct.Do(context.Background(), "POST", "/api/auth/login", "", []byte(`{}`)); err != nil {
		t.Fatal(err)
	}

	// 2. /motion-games/started/star-catch forwards X-Motion-Start: 1, omits Cookie, preserves 204, sets Cache-Control: no-store.
	req := httptest.NewRequest("GET", "http://example.local/motion-games/started/star-catch", nil)
	req.Header.Set("X-Motion-Start", "1")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("started beacon status = %d, want 204 (body=%q)", rec.Code, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("started beacon Cache-Control = %q, want %q", cc, "no-store")
	}

	// 3. Even if upstream sets a cacheable Cache-Control on 200 OK, proxy enforces no-store and omits Cookie.
	req2 := httptest.NewRequest("GET", "http://example.local/motion-games/started/race", nil)
	req2.Header.Set("X-Motion-Start", "1")
	rec2 := httptest.NewRecorder()
	s.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK || rec2.Body.String() != `{"ok":true}` {
		t.Fatalf("started beacon 200 status=%d body=%q", rec2.Code, rec2.Body.String())
	}
	if cc := rec2.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("started beacon 200 Cache-Control = %q, want %q", cc, "no-store")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seen) != 2 {
		t.Fatalf("expected 2 upstream requests, got %d", len(seen))
	}
	for i, got := range seen {
		if got.motionStart != "1" {
			t.Errorf("req[%d] X-Motion-Start = %q, want %q", i, got.motionStart, "1")
		}
		if got.cookie != "" {
			t.Errorf("req[%d] Cookie = %q, want empty (anonymous beacon)", i, got.cookie)
		}
	}
}
