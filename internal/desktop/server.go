// Package desktop serves the embedded UI, library media and the local JSON API.
// In the app it is the Wails asset handler, so no network port is opened. The app
// logic itself lives in pkg/core, which the Windows 7 client shares.
package desktop

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FoloToy/ai-passport-desktop/frontend"
	"github.com/FoloToy/ai-passport-desktop/pkg/account"
	"github.com/FoloToy/ai-passport-desktop/pkg/core"
	"github.com/FoloToy/ai-passport-desktop/pkg/device"
	"github.com/FoloToy/ai-passport-desktop/pkg/factory"
	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
	"github.com/FoloToy/ai-passport-desktop/pkg/syncer"
	"github.com/FoloToy/ai-passport-desktop/pkg/telemetry"
)

type Server struct {
	*core.Core
	Token string

	// Native hooks; nil in headless development mode.
	ChooseDir func(title, current string) (string, error)
	// ChooseFile picks one firmware file (.bin).
	ChooseFile func(title string) (string, error)
	// ChooseImage picks one picture (Passport avatar and full-screen picture).
	ChooseImage func(title string) (string, error)
	Reveal      func(path string) error
	OpenURL     func(url string) error

	// Account forwards community requests (sign-in, likes, favorites, comments); nil disables them.
	Account *account.Client
	acctMu  sync.RWMutex

	// BLE serves /api/ble/* (internal/ble); nil means this build has no Bluetooth.
	BLE http.Handler

	systemLanguage string
}

// InitTelemetry configures the non-blocking install-events tracker using the
// server's active region origin, private state directory, and signed-in session.
func (s *Server) InitTelemetry() {
	if s.Telemetry != nil {
		return
	}
	s.Telemetry = telemetry.New(telemetry.Config{
		StateDir:   s.StateDir,
		AppVersion: s.Version,
		Origin:     s.origin,
		Token: func() string {
			if acct := s.account(); acct != nil {
				return acct.SessionToken()
			}
			return ""
		},
	})
}

// CloseTelemetry flushes ready install events briefly and stops the background worker.
func (s *Server) CloseTelemetry() {
	if s.Telemetry != nil {
		s.Telemetry.Close()
	}
}

func (s *Server) account() *account.Client {
	s.acctMu.RLock()
	defer s.acctMu.RUnlock()
	return s.Account
}

func New(version string, st *settings.Store, sm *syncer.Manager, fm *flasher.Manager, w device.Runner) *Server {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return &Server{Core: core.New(version, "", st, sm, fm, w), Token: hex.EncodeToString(b), systemLanguage: settings.SystemLanguage()}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob: https://ai-passport.folotoy.cn https://ai-passport.folotoy.com https://s.folotoy.cn https://cdn-passport.folotoy.cn https://cdn-passport.folotoy.com; media-src 'self' data: blob: https://ai-passport.folotoy.cn https://ai-passport.folotoy.com https://s.folotoy.cn https://cdn-passport.folotoy.cn https://cdn-passport.folotoy.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
	switch {
	case strings.HasPrefix(r.URL.Path, "/api/motion-games/play/") ||
		strings.HasPrefix(r.URL.Path, "/api/motion-games/preview/") ||
		strings.HasPrefix(r.URL.Path, "/api/motion-games/media/"):
		s.serveMotionAsset(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/"):
		w.Header().Set("Cache-Control", "no-store")
		if r.Header.Get("X-Plays-Token") != s.Token {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		s.api(w, r)
	case strings.HasPrefix(r.URL.Path, "/motion-games/"):
		s.serveMotionAsset(w, r)
	case strings.HasPrefix(r.URL.Path, "/media/"):
		s.media(w, r)
	case r.Method != http.MethodGet && r.Method != http.MethodHead:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	case r.URL.Path == "/" || r.URL.Path == "/index.html":
		b, _ := frontend.Files.ReadFile("index.html")
		page := strings.NewReplacer("__TOKEN__", s.Token, "__NATIVE__", strconv.FormatBool(s.ChooseDir != nil), "__VERSION__", s.Version).Replace(string(b))
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, page)
	default:
		w.Header().Set("Cache-Control", "no-cache")
		http.FileServer(http.FS(fs.FS(frontend.Files))).ServeHTTP(w, r)
	}
}

func (s *Server) media(w http.ResponseWriter, r *http.Request) {
	lib := s.Library()
	p, ok := lib.Resolve(strings.TrimPrefix(r.URL.Path, "/media/"))
	if !ok || lib.Root == "" {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"error"`
}

func fail(w http.ResponseWriter, code string, err error) {
	reply(w, http.StatusBadRequest, apiError{Code: code, Message: err.Error()})
}

func (s *Server) api(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/ble/") {
		if s.BLE == nil {
			if r.URL.Path == "/api/ble/state" {
				reply(w, 200, map[string]any{"supported": false})
				return
			}
			reply(w, http.StatusBadRequest, apiError{Code: "ble_unavailable", Message: "bluetooth is not available"})
			return
		}
		s.BLE.ServeHTTP(w, r)
		return
	}
	if r.Method == http.MethodGet {
		switch r.URL.Path {
		case "/api/state":
			reply(w, 200, s.state())
		case "/api/catalog":
			refresh := r.URL.Query().Get("refresh") == "1"
			ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
			defer cancel()
			_, b, err := s.Catalog(ctx, refresh)
			if err != nil {
				reply(w, http.StatusBadGateway, apiError{Code: "network", Message: err.Error()})
				return
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			_, _ = w.Write(b)
		case "/api/plays":
			q := r.URL.Query()
			limit, _ := strconv.Atoi(q.Get("limit"))
			offset, _ := strconv.Atoi(q.Get("offset"))
			ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
			defer cancel()
			page, err := s.QueryPlays(ctx, syncer.OnlineQuery{
				Limit:    limit,
				Offset:   offset,
				Category: q.Get("category"),
				Tag:      q.Get("tag"),
				Device:   q.Get("device"),
				Q:        q.Get("q"),
				Sort:     q.Get("sort"),
			})
			if err != nil {
				reply(w, http.StatusBadGateway, apiError{Code: "network", Message: err.Error()})
				return
			}
			reply(w, 200, page)
		case "/api/play":
			slug := r.URL.Query().Get("slug")
			ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
			defer cancel()
			play, err := s.PlayDetail(ctx, slug)
			if err != nil {
				reply(w, http.StatusNotFound, apiError{Code: "not_found", Message: err.Error()})
				return
			}
			reply(w, 200, play)
		case "/api/ports":
			ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
			defer cancel()
			ports, err := s.Runner.Ports(ctx)
			if err != nil {
				fail(w, "worker", err)
				return
			}
			reply(w, 200, ports)
		case "/api/ready":
			slugs, version := s.Sync.Ready()
			reply(w, 200, map[string]any{"slugs": slugs, "version": version})
		case "/api/backups":
			list, err := s.ListBackups()
			if err != nil {
				fail(w, core.Code(err), err)
				return
			}
			reply(w, 200, list)
		case "/api/library/usage":
			lib := s.Library()
			size, files := lib.Usage()
			free, _ := syncer.FreeSpace(lib.Root)
			reply(w, 200, map[string]any{"bytes": size, "files": files, "free": free})
		case "/api/app-update":
			up, err := s.CheckAppUpdate(r.Context())
			if err != nil {
				fail(w, core.Code(err), err)
				return
			}
			reply(w, 200, up)
		case "/api/motion-games":
			s.serveMotionGamesAPI(w, r)
		default:
			http.NotFound(w, r)
		}
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if r.URL.Path == "/api/community" {
		s.community(w, r)
		return
	}
	if r.URL.Path == "/api/passport/save" {
		var in passportSave
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			fail(w, "request", err)
			return
		}
		if err := s.savePassport(in); err != nil {
			fail(w, "other", err)
			return
		}
		reply(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.URL.Path == "/api/telemetry/install-event" {
		var in core.InstallEventReport
		if err := json.NewDecoder(r.Body).Decode(&in); err == nil {
			s.ReportInstallEvent(in)
		}
		reply(w, 200, map[string]bool{"ok": true})
		return
	}
	var body struct {
		Language string `json:"language"`
		Origin   string `json:"origin"`
		URL      string `json:"url"`
		Dir      string `json:"dir"`
		Mode     string `json:"mode"`
		Slug     string `json:"slug"`
		Port     string `json:"port"`
		Target   string `json:"target"`
		// FullBackup defaults to true when omitted.
		FullBackup *bool    `json:"fullBackup"`
		Variant    string   `json:"variant"`
		Path       string   `json:"path"`
		Slugs      []string `json:"slugs"`
		SN         string   `json:"sn"`
		// Wireless install device capability flags (default true when omitted).
		AllowIDVault     *bool `json:"allowIdVault"`
		AllowRelocatorV2 *bool `json:"allowRelocatorV2"`
	}
	// Always read the body: WebKit's custom-scheme requests carry no Content-Length,
	// so Wails reports ContentLength 0 even when a JSON body is present.
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			fail(w, "request", err)
			return
		}
	}
	var out any = map[string]bool{"ok": true}
	var err error
	switch r.URL.Path {
	case "/api/settings":
		if body.Language != "" {
			err = s.SetLanguage(body.Language)
		}
		if err == nil && body.Origin != "" {
			err = s.switchOrigin(body.Origin)
		}
	case "/api/open-update":
		if s.OpenURL == nil || !core.AllowedUpdateURL(body.URL) {
			err = errors.New("not available")
		} else {
			err = s.OpenURL(body.URL)
		}
	case "/api/file/choose":
		if s.ChooseFile == nil {
			fail(w, "no_picker", errors.New("native file picker unavailable"))
			return
		}
		var path string
		path, err = s.ChooseFile("选择固件文件 / Choose a firmware file")
		out = map[string]string{"path": path}
	case "/api/image/choose":
		if s.ChooseImage == nil {
			fail(w, "no_picker", errors.New("native file picker unavailable"))
			return
		}
		var path string
		if path, err = s.ChooseImage("选择图片 / Choose a picture"); err == nil {
			out, err = readImage(path)
		}
	case "/api/flash/file":
		err = s.StartFlashFile(body.Path, body.Port)
	case "/api/backups/restore":
		err = s.StartRestoreBackup(body.Path, body.Port)
	case "/api/backups/delete":
		err = s.DeleteBackup(body.Path)
	case "/api/backups/reveal":
		if s.Reveal == nil {
			err = errors.New("not available")
		} else {
			err = s.Reveal(filepath.Dir(filepath.Clean(body.Path)))
		}
	case "/api/batch/start":
		err = s.StartBatch(body.Slugs)
	case "/api/batch/cancel":
		s.Sync.CancelBatch()
	case "/api/library/choose":
		if s.ChooseDir == nil {
			fail(w, "no_picker", errors.New("native folder picker unavailable"))
			return
		}
		var dir string
		dir, err = s.ChooseDir("选择玩法存储目录 / Choose library folder", s.Settings.Get().LibraryDir)
		out = map[string]string{"dir": dir}
	case "/api/backup/choose":
		if s.ChooseDir == nil {
			fail(w, "no_picker", errors.New("native folder picker unavailable"))
			return
		}
		var dir string
		if dir, err = s.ChooseDir("选择备份目录 / Choose backup folder", s.Settings.Get().Backups()); err == nil && dir != "" {
			err = s.SetBackupDir(dir)
		}
	case "/api/backup/set":
		err = s.SetBackupDir(body.Dir)
	case "/api/restore/start":
		err = s.StartRestoreVariant(body.FullBackup == nil || *body.FullBackup, body.Variant)
	case "/api/firmware-backup/start":
		err = s.StartBackup()
	case "/api/restore/cancel":
		err = s.CancelRestore()
	case "/api/library/set":
		err = s.SetLibrary(body.Dir, body.Mode)
	case "/api/sync/start":
		err = s.StartSync()
	case "/api/sync/cancel":
		s.Sync.Cancel()
	case "/api/update/check":
		s.CheckUpdatesInBackground()
	case "/api/firmware/fetch":
		err = s.FetchFirmware(body.Slug)
	case "/api/flash/start":
		err = s.StartFlash(body.Slug, body.Port)
	case "/api/wireless/plan":
		allowVault := body.AllowIDVault == nil || *body.AllowIDVault
		allowV2 := body.AllowRelocatorV2 == nil || *body.AllowRelocatorV2
		out, err = s.PlanWirelessWithCaps(body.Slug, allowVault, allowV2)
	case "/api/passport/product":
		if !snPattern.MatchString(body.SN) {
			fail(w, "request", errors.New("invalid SN"))
			return
		}
		prod := lookupProduct(r.Context(), s.origin(), body.SN)
		out = map[string]string{
			"product": prod,
			"variant": string(factory.ResolveVariant(prod, factory.IsIntlOrigin(s.origin()))),
		}
	case "/api/passport/load":
		var rec *passportLoad
		if rec, err = s.loadPassport(body.SN); err == nil {
			out = map[string]any{"record": rec}
		}
	case "/api/flash/reset":
		s.Flash.Reset()
	case "/api/reveal":
		err = s.reveal(body.Target, body.Slug)
	case "/api/open-web":
		err = s.openWeb(body.Slug)
	case "/api/open-site":
		err = s.openSite(body.Target)
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil {
		fail(w, core.Code(err), err)
		return
	}
	reply(w, 200, out)
}

func (s *Server) state() map[string]any {
	cfg := s.Settings.Get()
	return map[string]any{
		"version":        s.Version,
		"edition":        settings.BuildEdition,
		"platform":       runtime.GOOS,
		"worker":         s.Runner.Available(),
		"native":         s.ChooseDir != nil,
		"language":       cfg.Language,
		"batch":          s.Sync.Batch(),
		"installer":      core.InstallerSlug,
		"origin":         s.origin(),
		"systemLanguage": s.systemLanguage,
		"library":        s.LibraryInfo(),
		"sync":           s.Sync.Snapshot(),
		"update":         s.Sync.Update(),
		"fetch":          s.Sync.Fetch(),
		"ready":          s.ReadyVersion(),
		"flash":          s.Flash.Snapshot(),
		"restore": map[string]any{
			"backupDir":        cfg.Backups(),
			"defaultBackupDir": settings.DefaultBackupDir(),
			"firmware":         factory.Version,
		},
		"ble": s.BLE != nil,
	}
}

func (s *Server) reveal(target, slug string) error {
	if s.Reveal == nil {
		return errors.New("not available")
	}
	dir, err := s.RevealPath(target, slug)
	if err != nil {
		return err
	}
	return s.Reveal(dir)
}

func (s *Server) openWeb(slug string) error {
	if s.OpenURL == nil {
		return errors.New("not available")
	}
	url, err := s.PlayURL(slug)
	if err != nil {
		return err
	}
	return s.OpenURL(url)
}

// community forwards one request to the community site through the signed-in account:
// {"method":"PUT","path":"/api/me/follows/play/42","query":"","body":{...}}. The reply is
// {"status":200,"data":<the site's JSON>}, so site errors reach the UI with their message.
func (s *Server) community(w http.ResponseWriter, r *http.Request) {
	acct := s.account()
	if acct == nil {
		fail(w, "network", errors.New("community account unavailable"))
		return
	}
	var req struct {
		Method string          `json:"method"`
		Path   string          `json:"path"`
		Query  string          `json:"query"`
		Body   json.RawMessage `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		fail(w, "request", err)
		return
	}
	if req.Method == "" {
		req.Method = http.MethodGet
	}
	if !account.Allowed(req.Method, req.Path) {
		reply(w, http.StatusForbidden, apiError{Code: "request", Message: "request not allowed"})
		return
	}
	var body []byte
	if len(req.Body) > 0 && string(req.Body) != "null" {
		body = req.Body
	} else if req.Method != http.MethodGet {
		body = []byte("{}")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	resp, err := acct.Do(ctx, req.Method, req.Path, req.Query, body)
	if err != nil {
		fail(w, "network", err)
		return
	}
	data := json.RawMessage(resp.Body)
	if !json.Valid(resp.Body) || len(resp.Body) == 0 {
		b, _ := json.Marshal(map[string]string{"detail": http.StatusText(resp.Status)})
		data = b
	}
	reply(w, 200, map[string]any{"status": resp.Status, "data": data})
}

func (s *Server) origin() string {
	if acct := s.account(); acct != nil && acct.Origin != "" {
		return acct.Origin
	}
	if s.Sync != nil && s.Sync.Client != nil && s.Sync.Client.Origin != "" {
		return s.Sync.Client.Origin
	}
	return s.Settings.Get().EffectiveOrigin()
}

func (s *Server) switchOrigin(origin string) error {
	if err := s.SetOrigin(origin); err != nil {
		return err
	}
	effective := s.Settings.Get().EffectiveOrigin()
	if s.StateDir != "" {
		acctDir := s.StateDir
		if effective == settings.OriginGlobal {
			acctDir = filepath.Join(s.StateDir, "global")
		}
		ua := "AIPassportPlays/" + s.Version + " (desktop)"
		if prev := s.account(); prev != nil && prev.UserAgent != "" {
			ua = prev.UserAgent
		}
		if acct, err := account.New(effective, ua, acctDir); err == nil {
			s.acctMu.Lock()
			s.Account = acct
			s.acctMu.Unlock()
		}
	}
	return nil
}

// sitePages are the only community pages the UI may open in the system browser by name.
var sitePages = map[string]string{
	"terms": "/legal/terms/", "privacy": "/legal/privacy/",
	"terms-en": "/en/legal/terms/", "privacy-en": "/en/legal/privacy/",
	"account": "/account/", "creator": "/creators/",
}

func (s *Server) openSite(target string) error {
	p, ok := sitePages[target]
	acct := s.account()
	if s.OpenURL == nil || !ok || acct == nil {
		return errors.New("not available")
	}
	return s.OpenURL(acct.Origin + p)
}

// readImage reads a picture the user picked; the page decodes and crops it.
func readImage(path string) (map[string]any, error) {
	if path == "" {
		return map[string]any{}, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > 40<<20 {
		return nil, errors.New("the picture is too large")
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	return map[string]any{"name": filepath.Base(path), "data": b}, nil
}
