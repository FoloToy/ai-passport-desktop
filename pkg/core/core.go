// Package core holds the app logic shared by every front end: the desktop app's
// local JSON API (internal/desktop) and the native Windows 7 client
// (FoloToy/ai-passport-desktop-windows7). It owns the settings, the play library
// index, the sync manager and the device job manager, and applies the same checks
// whichever front end calls it.
package core

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FoloToy/ai-passport-desktop/pkg/device"
	"github.com/FoloToy/ai-passport-desktop/pkg/factory"
	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/library"
	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
	"github.com/FoloToy/ai-passport-desktop/pkg/syncer"
	"github.com/FoloToy/ai-passport-desktop/pkg/telemetry"
)

// Error carries a stable code the UI translates (err_<code> in the desktop UI).
type Error struct {
	Code string
	Err  error
}

func (e *Error) Error() string { return e.Err.Error() }
func (e *Error) Unwrap() error { return e.Err }

func fail(code string, err error) error { return &Error{Code: code, Err: err} }

// Code returns the error's code, or "other".
func Code(err error) string {
	var e *Error
	if errors.As(err, &e) && e.Code != "" {
		return e.Code
	}
	return "other"
}

type Core struct {
	Version  string
	Settings *settings.Store
	Sync     *syncer.Manager
	Flash    *flasher.Manager
	Runner   device.Runner
	// Telemetry reports non-blocking firmware install & restore lifecycle events (optional).
	Telemetry *telemetry.Tracker
	// StateDir is the private app folder; the factory firmware is unpacked under it.
	StateDir string

	mu            sync.Mutex
	catalog       []byte
	index         *library.Index
	indexDir      string
	onlineCatalog []byte
	onlineIndex   *library.Index
	onlineOrigin  string
	onlineBySlug  map[string]*library.Play
	onIndex       []func()
}

// New wires the managers together. stateDir is the private settings folder.
func New(version, stateDir string, st *settings.Store, sm *syncer.Manager, fm *flasher.Manager, r device.Runner) *Core {
	c := &Core{Version: version, StateDir: stateDir, Settings: st, Sync: sm, Flash: fm, Runner: r}
	sm.OnIndex = c.Invalidate
	return c
}

// OnIndexChange registers f to run (on a background goroutine) whenever the
// library index is reloaded after a sync or a library change.
func (c *Core) OnIndexChange(f func()) {
	c.mu.Lock()
	c.onIndex = append(c.onIndex, f)
	c.mu.Unlock()
}

func (c *Core) Library() library.Library { return library.Library{Root: c.Settings.Get().LibraryDir} }

// EffectiveLibraryDir returns the configured library directory, falling back to
// the platform default so online-mode firmware caching and 1-click offline sync work out of the box.
func (c *Core) EffectiveLibraryDir() string {
	if dir := strings.TrimSpace(c.Settings.Get().LibraryDir); dir != "" {
		return dir
	}
	return settings.DefaultLibraryDir()
}

func (c *Core) EffectiveLibrary() library.Library {
	return library.Library{Root: c.EffectiveLibraryDir()}
}

// Invalidate drops cached offline and online indexes after a sync, origin switch, or library move.
func (c *Core) Invalidate() {
	c.mu.Lock()
	c.catalog, c.index, c.indexDir = nil, nil, ""
	c.onlineCatalog, c.onlineIndex, c.onlineOrigin, c.onlineBySlug = nil, nil, "", nil
	hooks := append([]func(){}, c.onIndex...)
	c.mu.Unlock()
	if c.Sync != nil {
		c.Sync.ClearOnlineCache()
	}
	for _, f := range hooks {
		f()
	}
}

func (c *Core) cacheOnlinePlays(plays ...library.Play) {
	c.mu.Lock()
	if c.onlineBySlug == nil {
		c.onlineBySlug = map[string]*library.Play{}
	}
	for i := range plays {
		p := plays[i]
		if p.Slug != "" {
			c.onlineBySlug[p.Slug] = &p
		}
	}
	c.mu.Unlock()
}

// Index returns the library index and its JSON encoding, cached until Invalidate.
// It returns os.ErrNotExist when no library folder is set.
func (c *Core) Index() (*library.Index, []byte, error) {
	lib := c.Library()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.index != nil && c.indexDir == lib.Root {
		return c.index, c.catalog, nil
	}
	if lib.Root == "" {
		return nil, nil, os.ErrNotExist
	}
	idx, err := lib.LoadIndex()
	if err != nil {
		return nil, nil, err
	}
	b, err := json.Marshal(idx)
	if err != nil {
		return nil, nil, err
	}
	c.index, c.catalog, c.indexDir = idx, b, lib.Root
	return idx, b, nil
}

// Catalog returns the live online bootstrap catalog (page 0 + featured picks +
// hot ranking + category/topic/device counts) in a single fast request, matching
// the mobile apps and website without crawling all 3,000+ plays.
// Falls back to any existing local offline index.json if offline.
func (c *Core) Catalog(ctx context.Context, forceRefresh bool) (*library.Index, []byte, error) {
	origin := syncer.DefaultOrigin
	if c.Sync != nil && c.Sync.Client != nil && c.Sync.Client.Origin != "" {
		origin = c.Sync.Client.Origin
	}
	if !forceRefresh {
		c.mu.Lock()
		if c.onlineIndex != nil && c.onlineOrigin == origin {
			idx, b := c.onlineIndex, c.onlineCatalog
			c.mu.Unlock()
			return idx, b, nil
		}
		c.mu.Unlock()
	}
	if c.Sync != nil {
		lib := c.EffectiveLibrary()
		idx, _, err := c.Sync.FetchOnlineBootstrap(ctx, lib)
		if err == nil {
			b, mErr := json.Marshal(idx)
			if mErr != nil {
				return nil, nil, mErr
			}
			c.mu.Lock()
			c.onlineIndex, c.onlineCatalog, c.onlineOrigin = idx, b, origin
			if c.onlineBySlug == nil {
				c.onlineBySlug = map[string]*library.Play{}
			}
			for i := range idx.Plays {
				p := idx.Plays[i]
				c.onlineBySlug[p.Slug] = &p
			}
			for i := range idx.Featured {
				p := idx.Featured[i]
				c.onlineBySlug[p.Slug] = &p
			}
			for i := range idx.Ranking {
				p := idx.Ranking[i]
				c.onlineBySlug[p.Slug] = &p
			}
			c.mu.Unlock()
			return idx, b, nil
		}
		// Online fetch failed (e.g. offline): gracefully fall back to any saved offline index.
		if offIdx, offBytes, offErr := c.Index(); offErr == nil {
			return offIdx, offBytes, nil
		}
		return nil, nil, err
	}
	return c.Index()
}

// QueryPlays fetches one server-paginated slice of online plays (matching filters, sort, and search).
func (c *Core) QueryPlays(ctx context.Context, q syncer.OnlineQuery) (*library.PlayPage, error) {
	if c.Sync == nil {
		return nil, errors.New("online catalog unavailable")
	}
	page, err := c.Sync.FetchOnlinePage(ctx, c.EffectiveLibrary(), q)
	if err != nil {
		return nil, err
	}
	c.cacheOnlinePlays(page.Plays...)
	return page, nil
}

// PlayDetail returns a play by slug from cache or fetches it on demand from /api/plays/<slug>.
func (c *Core) PlayDetail(ctx context.Context, slug string) (*library.Play, error) {
	if p, err := c.cachedPlay(slug); err == nil {
		return p, nil
	}
	if c.Sync == nil {
		return nil, errors.New("play not found")
	}
	p, err := c.Sync.FetchOnlinePlay(ctx, c.EffectiveLibrary(), slug)
	if err != nil {
		return nil, err
	}
	c.cacheOnlinePlays(*p)
	return p, nil
}

// CheckUpdatesInBackground is a no-op in online-first mode because the catalog
// is fetched live from the Web API rather than synced offline on startup.
func (c *Core) CheckUpdatesInBackground() {}

// LibraryInfo summarises the library for status displays.
type LibraryInfo struct {
	Dir        string    `json:"dir"`
	DefaultDir string    `json:"defaultDir"`
	Configured bool      `json:"configured"`
	HasIndex   bool      `json:"hasIndex"`
	SyncedAt   time.Time `json:"syncedAt,omitzero"`
	Complete   bool      `json:"complete"`
	Plays      int       `json:"plays"`
	Ready      int       `json:"ready"`
	Free       uint64    `json:"free,omitempty"`
}

func (c *Core) LibraryInfo() LibraryInfo {
	dir := c.Settings.Get().LibraryDir
	info := LibraryInfo{Dir: dir, DefaultDir: settings.DefaultLibraryDir(), Configured: dir != ""}
	if idx, _, err := c.Index(); err == nil {
		info.HasIndex, info.SyncedAt, info.Complete = true, idx.SyncedAt, idx.Complete
		for _, p := range idx.Plays {
			if !p.Removed {
				info.Plays++
				if p.Ready {
					info.Ready++
				}
			}
		}
	}
	target := dir
	if target == "" {
		target = settings.DefaultLibraryDir()
	}
	info.Free, _ = syncer.FreeSpace(target)
	return info
}

// StartSync downloads or updates the offline library (cover images only by default).
func (c *Core) StartSync() error {
	if c.Flash.Active() {
		return fail("busy", errors.New("flashing in progress"))
	}
	dir := strings.TrimSpace(c.Settings.Get().LibraryDir)
	if dir == "" {
		dir = settings.DefaultLibraryDir()
		if dir == "" {
			return fail("no_library", errors.New("choose a library folder first"))
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fail("path", err)
		}
		if _, err := c.Settings.Update(func(s *settings.Settings) { s.LibraryDir = dir }); err != nil {
			return fail("other", err)
		}
	}
	// Offline sync downloads cover images only by default; firmware downloads on demand.
	c.Sync.SetPrefetchFirmware(false)
	c.Sync.SetIncludeGallery(false)
	if err := c.Sync.Start(dir); err != nil {
		return fail(err.Error(), err)
	}
	return nil
}

// FetchFirmware downloads one play's firmware on demand (works in both online and offline mode).
func (c *Core) FetchFirmware(slug string) error {
	dir := c.EffectiveLibraryDir()
	if dir == "" {
		return fail("no_library", errors.New("choose a library folder first"))
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fail("path", err)
	}
	if err := c.Sync.FetchOne(dir, slug); err != nil {
		if errors.Is(err, syncer.ErrNoFirmware) {
			return fail("no_firmware", err)
		}
		return fail(err.Error(), err)
	}
	return nil
}

// SetLibrary switches to dir, or moves the current library there when mode is "move".
func (c *Core) SetLibrary(dir, mode string) error {
	if c.Sync.Running() || c.Flash.Active() {
		return fail("busy", errors.New("another task is running"))
	}
	dir = strings.TrimSpace(dir)
	if dir == "" || !filepath.IsAbs(dir) {
		return fail("path", errors.New("choose an absolute folder path"))
	}
	dir = filepath.Clean(dir)
	cur := c.Settings.Get().LibraryDir
	commit := func() error {
		_, err := c.Settings.Update(func(s *settings.Settings) { s.LibraryDir = dir })
		c.Invalidate()
		c.Sync.ResetReady()
		return err
	}
	curLib := library.Library{Root: cur}
	hasData := cur != "" && (curLib.HasIndex() || dirExists(filepath.Join(cur, "plays")))
	if mode == "move" && hasData && cur != dir {
		if err := c.Sync.Move(cur, dir, commit); err != nil {
			if errors.Is(err, syncer.ErrTargetNotEmpty) {
				return fail("not_empty", err)
			}
			return fail("path", err)
		}
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fail("path", err)
	}
	if err := commit(); err != nil {
		return fail("other", err)
	}
	return nil
}

// HasLibraryData reports whether the current library folder holds plays, so a
// front end can ask whether to move them when the folder changes.
func (c *Core) HasLibraryData() bool {
	cur := c.Settings.Get().LibraryDir
	return cur != "" && (library.Library{Root: cur}.HasIndex() || dirExists(filepath.Join(cur, "plays")))
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func (c *Core) cachedPlay(slug string) (*library.Play, error) {
	if !library.ValidSlug(slug) {
		return nil, errors.New("invalid play")
	}
	c.mu.Lock()
	if c.onlineBySlug != nil {
		if p := c.onlineBySlug[slug]; p != nil {
			cp := *p
			c.mu.Unlock()
			return &cp, nil
		}
	}
	online := c.onlineIndex
	c.mu.Unlock()
	if online != nil {
		for i := range online.Plays {
			if online.Plays[i].Slug == slug {
				return &online.Plays[i], nil
			}
		}
	}
	if idx, _, err := c.Index(); err == nil {
		for i := range idx.Plays {
			if idx.Plays[i].Slug == slug {
				return &idx.Plays[i], nil
			}
		}
	}
	return nil, errors.New("play not found")
}

// Play finds a play by slug in the cached online plays first, falling back to the
// offline index or a single on-demand /api/plays/<slug> lookup.
func (c *Core) Play(slug string) (*library.Play, error) {
	if p, err := c.cachedPlay(slug); err == nil {
		return p, nil
	}
	if c.Sync != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if p, err := c.Sync.FetchOnlinePlay(ctx, c.EffectiveLibrary(), slug); err == nil {
			c.cacheOnlinePlays(*p)
			return p, nil
		}
	}
	return nil, errors.New("play not found")
}

// FirmwareReady reports whether the play's firmware has been downloaded and checked.
func (c *Core) FirmwareReady(slug string) bool {
	_, _, ok := syncer.LocalFirmware(c.EffectiveLibrary(), slug)
	return ok
}

// StartFlash writes a downloaded play to the device on port.
func (c *Core) StartFlash(slug, port string) error {
	if c.Sync.Running() && c.Sync.Snapshot().Kind == "move" {
		return fail("busy", errors.New("library is being moved"))
	}
	play, err := c.Play(slug)
	if err != nil {
		return fail("not_found", err)
	}
	lib := c.EffectiveLibrary()
	sha, size, ok := syncer.LocalFirmware(lib, slug)
	if !ok {
		return fail("not_ready", errors.New("firmware not downloaded"))
	}
	if port == "" {
		return fail("port", errors.New("choose a serial port"))
	}
	job := flasher.Job{Slug: slug, Port: port, Image: lib.FirmwarePath(slug), SHA256: sha, Size: size, Baud: 460800,
		BackupDir: c.Settings.Get().Backups(), Observer: c.playFlashObserver(play)}
	if err := c.Flash.Start(job); err != nil {
		return fail("busy", err)
	}
	return nil
}

// StartRestore restores the official default firmware (auto-detecting edition online,
// with the bundled Standard CN firmware as offline fallback).
func (c *Core) StartRestore(fullBackup bool) error {
	return c.StartRestoreVariant(fullBackup, "")
}

// StartRestoreVariant restores the official default firmware for variant ("" or "auto"
// auto-detects edition via /api/devices/landing). The flow never writes an intact
// cardid identity area; see pkg/device and pkg/factory.
func (c *Core) StartRestoreVariant(fullBackup bool, variant string) error {
	if c.StateDir == "" {
		return fail("firmware", errors.New("no folder for the factory firmware"))
	}
	fw, err := factory.Extract(filepath.Join(c.StateDir, "factory-firmware"))
	if err != nil {
		return fail("firmware", err)
	}
	origin := syncer.DefaultOrigin
	if c.Sync != nil && c.Sync.Client != nil && c.Sync.Client.Origin != "" {
		origin = c.Sync.Client.Origin
	}
	job := flasher.RestoreJob{
		FirmwareDir:  fw,
		OnlineOrigin: origin,
		CacheDir:     filepath.Join(c.StateDir, "factory-cache"),
		Variant:      variant,
		BackupDir:    c.Settings.Get().Backups(),
		FullBackup:   fullBackup,
		Observer:     c.restoreObserver(),
	}
	if err := os.MkdirAll(job.BackupDir, 0o755); err != nil {
		return fail("backup_dir", err)
	}
	if err := c.Flash.StartRestore(job); err != nil {
		return fail("busy", err)
	}
	return nil
}

// StartBackup saves the whole flash of the connected device; it never writes to it.
func (c *Core) StartBackup() error {
	job := flasher.RestoreJob{BackupDir: c.Settings.Get().Backups(), Backup: true}
	if err := os.MkdirAll(job.BackupDir, 0o755); err != nil {
		return fail("backup_dir", err)
	}
	if err := c.Flash.StartRestore(job); err != nil {
		return fail("busy", err)
	}
	return nil
}

// CancelRestore stops a restore or backup; it fails once writing has started.
func (c *Core) CancelRestore() error {
	if !c.Flash.Cancel() {
		return fail("not_cancellable", errors.New("the restore can no longer be stopped"))
	}
	return nil
}

// SetBackupDir changes where backups go; the default folder is stored as "".
func (c *Core) SetBackupDir(dir string) error {
	if c.Flash.Active() {
		return fail("busy", errors.New("a device job is running"))
	}
	dir = strings.TrimSpace(dir)
	if dir == "" || !filepath.IsAbs(dir) {
		return fail("path", errors.New("choose an absolute folder path"))
	}
	dir = filepath.Clean(dir)
	if dir == filepath.Clean(settings.DefaultBackupDir()) {
		dir = ""
	}
	if _, err := c.Settings.Update(func(s *settings.Settings) { s.BackupDir = dir }); err != nil {
		return fail("other", err)
	}
	return nil
}

// SetLanguage stores "zh", "en" or "" (follow the system).
func (c *Core) SetLanguage(lang string) error {
	_, err := c.Settings.Update(func(s *settings.Settings) { s.Language = lang })
	return err
}

// SetOrigin switches the community region between CN (folotoy.cn) and Global (folotoy.com).
func (c *Core) SetOrigin(origin string) error {
	if c.Sync.Running() || c.Flash.Active() {
		return fail("busy", errors.New("another task is running"))
	}
	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin == "" || origin == settings.OriginCN {
		origin = settings.OriginCN
	} else if origin != settings.OriginGlobal {
		return fail("request", errors.New("invalid region origin"))
	}
	storeVal := origin
	if storeVal == settings.DefaultOrigin() {
		storeVal = ""
	}
	if _, err := c.Settings.Update(func(s *settings.Settings) { s.Origin = storeVal }); err != nil {
		return fail("other", err)
	}
	if c.Sync != nil && c.Sync.Client != nil {
		c.Sync.Client.Origin = origin
	}
	c.Invalidate()
	return nil
}

// RevealPath resolves a folder to show: "backup", "restore-session", "play" (with
// slug) or the library root. It never accepts a path from the caller.
func (c *Core) RevealPath(target, slug string) (string, error) {
	switch target {
	case "backup":
		dir := c.Settings.Get().Backups()
		return dir, os.MkdirAll(dir, 0o755)
	case "restore-session":
		// Only the folder the last restore reported.
		dir := c.Flash.Snapshot().Session
		if dir == "" {
			return "", errors.New("no restore backup yet")
		}
		return dir, nil
	}
	lib := c.Library()
	if lib.Root == "" {
		return "", errors.New("no library")
	}
	if target == "play" {
		if !library.ValidSlug(slug) {
			return "", errors.New("invalid play")
		}
		return lib.PlayDir(slug), nil
	}
	return lib.Root, nil
}

// PlayURL is the play's page on the community site.
func (c *Core) PlayURL(slug string) (string, error) {
	p, err := c.Play(slug)
	if err != nil {
		return "", err
	}
	return c.Sync.Client.Origin + "/plays/" + strconv.Itoa(p.ID) + "/", nil
}

// ReadyVersion changes whenever the set of downloaded firmware changes.
func (c *Core) ReadyVersion() int {
	_, v := c.Sync.Ready()
	return v
}
