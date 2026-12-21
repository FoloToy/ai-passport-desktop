// Package telemetry reports firmware installation and flashing lifecycle events
// to the AI Passport community backend (GET /api/install-events/config and
// POST /api/install-events).
//
// All reporting is asynchronous, non-blocking, and best-effort: network errors,
// timeouts, or server rejections are swallowed silently and never interrupt or
// fail firmware flashing.
package telemetry

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// SupportedSchemaVersion is the backend install-events schema version supported by this client.
	SupportedSchemaVersion = 1

	// DefaultMaxBatch is the maximum number of events sent in one POST /api/install-events request.
	DefaultMaxBatch = 40

	// MaxQueueSize caps locally retained pending events across retries and offline sessions.
	MaxQueueSize = 100

	// MaxQueueAge caps how long unsent events are retained before being pruned.
	MaxQueueAge = 24 * time.Hour

	deviceFingerprintPrefix = "ai-passport-device:v1:"

	maxAttemptCache = 64
)

const (
	EventInstallClicked   = "install_clicked"
	EventInstallBlocked   = "install_blocked"
	EventDeviceSelected   = "device_selected"
	EventBootloaderReady  = "bootloader_ready"
	EventFirmwareReady    = "firmware_ready"
	EventFlashStarted     = "flash_started"
	EventFlashVerified    = "flash_verified"
	EventRestartRequested = "restart_requested"
	EventInstallSucceeded = "install_succeeded"
	EventInstallFailed    = "install_failed"
	EventInstallCancelled = "install_cancelled"
)

const (
	SurfaceDesktopLibrary = "desktop_library"
	SurfaceDefaultRestore = "default_restore"
)

const (
	ConnSerial      = "serial"
	ConnOTA         = "ota"
	ConnBLE         = "ble"
	ConnUSBOTG      = "usb_otg"
	ConnWebUSB      = "webusb"
	ConnUnsupported = "unsupported"
)

var (
	validIDPattern          = regexp.MustCompile(`^[a-zA-Z0-9_-]{16,80}$`)
	validSlugPattern        = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,120}$`)
	validSurfacePattern     = regexp.MustCompile(`^[a-z0-9_-]{1,50}$`)
	validStagePattern       = regexp.MustCompile(`^[a-z0-9_-]{1,30}$`)
	validCodePattern        = regexp.MustCompile(`^[a-z0-9_-]{1,60}$`)
	validMACPattern         = regexp.MustCompile(`^[a-f0-9]{12}$`)
	validFingerprintPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
	validVersionPattern     = regexp.MustCompile(`^[A-Za-z0-9._+-]{1,32}$`)
	invalidCodeChars        = regexp.MustCompile(`[^a-z0-9_-]+`)
	invalidVersionChars     = regexp.MustCompile(`[^A-Za-z0-9._+-]+`)

	allowedEventTypes = map[string]bool{
		EventInstallClicked:   true,
		EventInstallBlocked:   true,
		EventDeviceSelected:   true,
		EventBootloaderReady:  true,
		EventFirmwareReady:    true,
		EventFlashStarted:     true,
		EventFlashVerified:    true,
		EventRestartRequested: true,
		EventInstallSucceeded: true,
		EventInstallFailed:    true,
		EventInstallCancelled: true,
	}

	terminalEventTypes = map[string]bool{
		EventInstallSucceeded: true,
		EventInstallFailed:    true,
		EventInstallCancelled: true,
		EventInstallBlocked:   true,
	}

	allowedConnections = map[string]bool{
		ConnSerial:      true,
		ConnOTA:         true,
		ConnBLE:         true,
		ConnUSBOTG:      true,
		ConnWebUSB:      true,
		ConnUnsupported: true,
	}
)

// Event matches the exact strict JSON contract of POST /api/install-events.
// Never add extra JSON fields: the backend rejects unknown keys.
type Event struct {
	EventID                   string `json:"eventId"`
	AttemptID                 string `json:"attemptId"`
	EventType                 string `json:"eventType"`
	OccurredAt                string `json:"occurredAt,omitempty"`
	EntrySurface              string `json:"entrySurface"`
	ProjectID                 *int64 `json:"projectId,omitempty"`
	TargetKind                string `json:"targetKind,omitempty"`
	TargetSlug                string `json:"targetSlug,omitempty"`
	ConnectionType            string `json:"connectionType,omitempty"`
	ObservedDeviceFingerprint string `json:"observedDeviceFingerprint,omitempty"`
	Stage                     string `json:"stage,omitempty"`
	ErrorCode                 string `json:"errorCode,omitempty"`
	DurationMs                *int64 `json:"durationMs,omitempty"`
}

type batchPayload struct {
	InstallationID string  `json:"installationId"`
	Events         []Event `json:"events"`
}

type configResponse struct {
	OK                         bool  `json:"ok"`
	Enabled                    bool  `json:"enabled"`
	SchemaVersion              int   `json:"schemaVersion"`
	MaxBatch                   int   `json:"maxBatch"`
	DeviceFingerprintSupported *bool `json:"deviceFingerprintSupported,omitempty"`
}

// Target identifies what is being installed for an attempt.
type Target struct {
	EntrySurface   string
	ProjectID      int64
	TargetKind     string
	TargetSlug     string
	ConnectionType string
}

// TargetForPlay builds a validated Target for a public community or official play.
// Returns false when neither a valid projectId nor a valid (targetKind, targetSlug)
// pair is available (for example, arbitrary local .bin files), signaling callers
// to skip reporting.
func TargetForPlay(entrySurface, connectionType string, projectID int64, source, slug string) (Target, bool) {
	surface := NormalizeSurface(entrySurface)
	if surface == "" || surface == SurfaceDefaultRestore {
		surface = SurfaceDesktopLibrary
	}
	t := Target{
		EntrySurface:   surface,
		ConnectionType: NormalizeConnectionType(connectionType),
	}
	if projectID > 0 {
		t.ProjectID = projectID
	}
	kind := strings.ToLower(strings.TrimSpace(source))
	slug = strings.TrimSpace(slug)
	if (kind == "community" || kind == "official") && validSlugPattern.MatchString(slug) {
		t.TargetKind = kind
		t.TargetSlug = slug
	}
	if t.ProjectID <= 0 && t.TargetKind == "" {
		return Target{}, false
	}
	return t, true
}

// TargetForDefaultRestore builds a Target for factory default firmware restoration.
// Per backend contract, entrySurface is always "default_restore" and
// projectId/targetKind/targetSlug are omitted.
func TargetForDefaultRestore(connectionType string) Target {
	return Target{
		EntrySurface:   SurfaceDefaultRestore,
		ConnectionType: NormalizeConnectionType(connectionType),
	}
}

// Config configures a Tracker instance.
type Config struct {
	// StateDir persists installationId and the bounded retry queue in
	// <StateDir>/install-events.json (mode 0600). Empty keeps state in memory.
	StateDir string
	// AppVersion is formatted into X-AI-Passport-Client: desktop/<AppVersion>.
	AppVersion string
	// Origin returns the active community API origin (e.g. https://ai-passport.folotoy.cn
	// or https://ai-passport.folotoy.com).
	Origin func() string
	// Token returns the active signed-in session token, or "" when anonymous.
	Token func() string
	// HTTP overrides the outbound HTTP client (optional; defaults to a 10s-timeout client with no CookieJar).
	HTTP *http.Client
	// Now overrides the clock (optional; for tests).
	Now func() time.Time
	// FlushInterval controls batching debounce when events arrive (optional; default 250ms).
	FlushInterval time.Duration
	// RetryBase controls the initial retry backoff after 429/5xx/network errors (optional; default 2s).
	RetryBase time.Duration
}

type queuedEvent struct {
	Origin   string    `json:"origin"`
	QueuedAt time.Time `json:"queuedAt"`
	Event    Event     `json:"event"`
}

type persistedState struct {
	InstallationID string        `json:"installationId"`
	Queue          []queuedEvent `json:"queue,omitempty"`
}

type originConfigState struct {
	checked                    bool
	enabled                    bool
	maxBatch                   int
	deviceFingerprintSupported bool
	nextCheck                  time.Time
	failures                   int
}

// Tracker buffers, validates, and delivers install-events in the background.
type Tracker struct {
	statePath     string
	clientHeader  string
	userAgent     string
	originFn      func() string
	tokenFn       func() string
	httpClient    *http.Client
	nowFn         func() time.Time
	flushInterval time.Duration
	retryBase     time.Duration

	mu             sync.Mutex
	installationID string
	queue          []queuedEvent
	configs        map[string]*originConfigState
	nextAttemptAt  map[string]time.Time
	retryCounts    map[string]int
	attempts       map[string]*Attempt
	attemptOrder   []string
	closed         bool

	wakeCh  chan struct{}
	flushCh chan chan struct{}
	stopCh  chan struct{}
	doneCh  chan struct{}
}

// New starts a background install-events tracker.
func New(cfg Config) *Tracker {
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	httpClient := cfg.HTTP
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 10 * time.Second}
	}
	flushInterval := cfg.FlushInterval
	if flushInterval <= 0 {
		flushInterval = 250 * time.Millisecond
	}
	retryBase := cfg.RetryBase
	if retryBase <= 0 {
		retryBase = 2 * time.Second
	}
	ver := SanitizeClientVersion(cfg.AppVersion)
	t := &Tracker{
		clientHeader:  "desktop/" + ver,
		userAgent:     "AIPassportPlays/" + ver + " (desktop)",
		originFn:      cfg.Origin,
		tokenFn:       cfg.Token,
		httpClient:    httpClient,
		nowFn:         nowFn,
		flushInterval: flushInterval,
		retryBase:     retryBase,
		configs:       map[string]*originConfigState{},
		nextAttemptAt: map[string]time.Time{},
		retryCounts:   map[string]int{},
		attempts:      map[string]*Attempt{},
		wakeCh:        make(chan struct{}, 1),
		flushCh:       make(chan chan struct{}, 8),
		stopCh:        make(chan struct{}),
		doneCh:        make(chan struct{}),
	}
	if strings.TrimSpace(cfg.StateDir) != "" {
		t.statePath = filepath.Join(cfg.StateDir, "install-events.json")
	}
	t.loadState()
	go t.loop()
	return t
}

// InstallationID returns the persisted random installation identifier.
func (t *Tracker) InstallationID() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.installationID
}

// ClientHeader returns the X-AI-Passport-Client header value used by this tracker.
func (t *Tracker) ClientHeader() string {
	if t == nil {
		return ""
	}
	return t.clientHeader
}

// Close flushes briefly and stops the background worker.
func (t *Tracker) Close() {
	if t == nil {
		return
	}
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	t.mu.Unlock()

	close(t.stopCh)
	<-t.doneCh
}

// Flush attempts an immediate delivery pass and waits for it to complete or ctx to expire.
func (t *Tracker) Flush(ctx context.Context) {
	if t == nil {
		return
	}
	t.mu.Lock()
	closed := t.closed
	t.mu.Unlock()
	if closed {
		return
	}
	ack := make(chan struct{})
	select {
	case t.flushCh <- ack:
	case <-t.doneCh:
		return
	case <-ctx.Done():
		return
	}
	select {
	case <-ack:
	case <-t.doneCh:
	case <-ctx.Done():
	}
}

// EventOption customizes an emitted event.
type EventOption func(*eventFields)

type eventFields struct {
	deviceFingerprint string
	stage             string
	errorCode         string
	durationMs        *int64
}

// WithDeviceMAC hashes a device MAC locally into observedDeviceFingerprint.
// Raw MACs are never stored in queued events or transmitted.
func WithDeviceMAC(raw string) EventOption {
	return func(f *eventFields) {
		if fp := DeviceFingerprint(raw); fp != "" {
			f.deviceFingerprint = fp
		}
	}
}

// WithStage attaches a normalized short lowercase stage name.
func WithStage(stage string) EventOption {
	return func(f *eventFields) {
		if s := NormalizeStage(stage); s != "" {
			f.stage = s
		}
	}
}

// WithErrorCode attaches a normalized short lowercase error code.
func WithErrorCode(code string) EventOption {
	return func(f *eventFields) {
		if c := NormalizeErrorCode(code); c != "" {
			f.errorCode = c
		}
	}
}

// WithDuration attaches a non-negative duration in milliseconds (clamped to backend max).
func WithDuration(ms int64) EventOption {
	return func(f *eventFields) {
		if ms < 0 {
			ms = 0
		}
		if ms > 86400000 {
			ms = 86400000
		}
		v := ms
		f.durationMs = &v
	}
}

// Attempt tracks one firmware install or factory restore attempt.
type Attempt struct {
	tracker   *Tracker
	origin    string
	attemptID string
	target    Target

	mu                sync.Mutex
	deviceFingerprint string
	emitted           map[string]bool
	closed            bool
	flashStartedAt    time.Time
}

// NewAttempt starts a new install attempt with a fresh random attemptId.
func (t *Tracker) NewAttempt(target Target) *Attempt {
	return t.newAttempt("", target)
}

func (t *Tracker) newAttempt(attemptID string, target Target) *Attempt {
	if t == nil {
		return nil
	}
	sanitized, ok := sanitizeTarget(target)
	if !ok {
		return nil
	}
	if !validIDPattern.MatchString(attemptID) {
		attemptID = randomHexID()
	}
	return &Attempt{
		tracker:   t,
		origin:    t.currentOrigin(),
		attemptID: attemptID,
		target:    sanitized,
		emitted:   map[string]bool{},
	}
}

// EmitAttemptEvent emits one event for an externally keyed attemptId (such as
// wireless OTA events reported from the embedded frontend). Repeated calls with
// the same attemptId share deduplication, MAC stickiness, and target consistency.
func (t *Tracker) EmitAttemptEvent(attemptID string, target Target, eventType string, opts ...EventOption) {
	if t == nil {
		return
	}
	attemptID = strings.TrimSpace(attemptID)
	if !validIDPattern.MatchString(attemptID) {
		attemptID = randomHexID()
	}
	t.mu.Lock()
	att := t.attempts[attemptID]
	if att == nil {
		att = t.newAttempt(attemptID, target)
		if att == nil {
			t.mu.Unlock()
			return
		}
		if len(t.attemptOrder) >= maxAttemptCache {
			evict := t.attemptOrder[0]
			t.attemptOrder = t.attemptOrder[1:]
			delete(t.attempts, evict)
		}
		t.attempts[attemptID] = att
		t.attemptOrder = append(t.attemptOrder, attemptID)
	}
	t.mu.Unlock()
	att.Emit(eventType, opts...)
}

// AttemptID returns this attempt's unique identifier.
func (a *Attempt) AttemptID() string {
	if a == nil {
		return ""
	}
	return a.attemptID
}

// SetDeviceMAC hashes the device's 12-hex MAC locally into observedDeviceFingerprint
// on this attempt so all subsequent events automatically carry the hashed fingerprint.
// Invalid values are ignored silently; the raw MAC is never stored or transmitted.
func (a *Attempt) SetDeviceMAC(raw string) {
	if a == nil {
		return
	}
	fp := DeviceFingerprint(raw)
	if fp == "" {
		return
	}
	a.mu.Lock()
	a.deviceFingerprint = fp
	a.mu.Unlock()
}

// MarkFlashStarted records the start timestamp used to compute flash_verified durationMs.
func (a *Attempt) MarkFlashStarted() {
	if a == nil {
		return
	}
	a.mu.Lock()
	if a.flashStartedAt.IsZero() {
		a.flashStartedAt = a.tracker.nowFn()
	}
	a.mu.Unlock()
}

// FlashDurationMs returns the elapsed milliseconds since MarkFlashStarted (or 0 if unset).
func (a *Attempt) FlashDurationMs() int64 {
	if a == nil {
		return 0
	}
	a.mu.Lock()
	start := a.flashStartedAt
	a.mu.Unlock()
	if start.IsZero() {
		return 0
	}
	ms := a.tracker.nowFn().Sub(start).Milliseconds()
	if ms < 0 {
		return 0
	}
	return ms
}

// Emit queues one lifecycle event for this attempt. It never blocks on network
// I/O, never emits duplicate eventTypes for the same attemptId, and never emits
// events after a terminal event.
func (a *Attempt) Emit(eventType string, opts ...EventOption) {
	if a == nil || a.tracker == nil {
		return
	}
	if !allowedEventTypes[eventType] {
		return
	}
	var fields eventFields
	for _, opt := range opts {
		if opt != nil {
			opt(&fields)
		}
	}

	a.mu.Lock()
	if a.closed || a.emitted[eventType] {
		a.mu.Unlock()
		return
	}
	if fields.deviceFingerprint != "" {
		a.deviceFingerprint = fields.deviceFingerprint
	}
	fp := a.deviceFingerprint
	a.emitted[eventType] = true
	if terminalEventTypes[eventType] {
		a.closed = true
	}
	a.mu.Unlock()

	ev := Event{
		EventID:                   randomHexID(),
		AttemptID:                 a.attemptID,
		EventType:                 eventType,
		OccurredAt:                a.tracker.nowFn().UTC().Format(time.RFC3339),
		EntrySurface:              a.target.EntrySurface,
		ConnectionType:            a.target.ConnectionType,
		ObservedDeviceFingerprint: fp,
		Stage:                     fields.stage,
		ErrorCode:                 fields.errorCode,
		DurationMs:                fields.durationMs,
	}
	if a.target.EntrySurface != SurfaceDefaultRestore {
		if a.target.ProjectID > 0 {
			id := a.target.ProjectID
			ev.ProjectID = &id
		}
		if a.target.TargetKind != "" && a.target.TargetSlug != "" {
			ev.TargetKind = a.target.TargetKind
			ev.TargetSlug = a.target.TargetSlug
		}
	}
	sanitized, ok := SanitizeEvent(ev)
	if !ok {
		return
	}
	a.tracker.enqueue(a.origin, sanitized)
}

// SanitizeEvent enforces every backend validation rule on an Event before enqueueing.
// Returns (event, false) if the event cannot satisfy the backend contract.
func SanitizeEvent(ev Event) (Event, bool) {
	if !validIDPattern.MatchString(ev.EventID) || !validIDPattern.MatchString(ev.AttemptID) {
		return Event{}, false
	}
	if !allowedEventTypes[ev.EventType] {
		return Event{}, false
	}
	ev.EntrySurface = NormalizeSurface(ev.EntrySurface)
	if ev.EntrySurface == "" {
		return Event{}, false
	}
	if ev.EntrySurface == SurfaceDefaultRestore {
		ev.ProjectID = nil
		ev.TargetKind = ""
		ev.TargetSlug = ""
	} else {
		if ev.ProjectID != nil && *ev.ProjectID <= 0 {
			ev.ProjectID = nil
		}
		kind := strings.ToLower(strings.TrimSpace(ev.TargetKind))
		slug := strings.TrimSpace(ev.TargetSlug)
		if (kind == "official" || kind == "community") && validSlugPattern.MatchString(slug) {
			ev.TargetKind = kind
			ev.TargetSlug = slug
		} else {
			ev.TargetKind = ""
			ev.TargetSlug = ""
		}
		if ev.ProjectID == nil && ev.TargetKind == "" {
			return Event{}, false
		}
	}
	ev.ConnectionType = NormalizeConnectionType(ev.ConnectionType)
	ev.ObservedDeviceFingerprint = NormalizeFingerprint(ev.ObservedDeviceFingerprint)
	if ev.Stage != "" {
		ev.Stage = NormalizeStage(ev.Stage)
	}
	if ev.ErrorCode != "" {
		ev.ErrorCode = NormalizeErrorCode(ev.ErrorCode)
	}
	if ev.DurationMs != nil {
		v := *ev.DurationMs
		if v < 0 {
			v = 0
		}
		if v > 86400000 {
			v = 86400000
		}
		ev.DurationMs = &v
	}
	return ev, true
}

func sanitizeTarget(t Target) (Target, bool) {
	t.EntrySurface = NormalizeSurface(t.EntrySurface)
	if t.EntrySurface == "" {
		return Target{}, false
	}
	t.ConnectionType = NormalizeConnectionType(t.ConnectionType)
	if t.EntrySurface == SurfaceDefaultRestore {
		t.ProjectID = 0
		t.TargetKind = ""
		t.TargetSlug = ""
		return t, true
	}
	if t.ProjectID < 0 {
		t.ProjectID = 0
	}
	kind := strings.ToLower(strings.TrimSpace(t.TargetKind))
	slug := strings.TrimSpace(t.TargetSlug)
	if (kind == "official" || kind == "community") && validSlugPattern.MatchString(slug) {
		t.TargetKind = kind
		t.TargetSlug = slug
	} else {
		t.TargetKind = ""
		t.TargetSlug = ""
	}
	if t.ProjectID <= 0 && t.TargetKind == "" {
		return Target{}, false
	}
	return t, true
}

// NormalizeMAC strips colons, hyphens, and whitespace, lowercases, and returns
// the MAC only when it matches ^[a-f0-9]{12}$. Raw MACs are never logged.
func NormalizeMAC(raw string) string {
	var b strings.Builder
	b.Grow(12)
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == ':' || c == '-' || c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			continue
		}
		if c >= 'A' && c <= 'F' {
			c += 'a' - 'A'
		}
		b.WriteByte(c)
	}
	s := b.String()
	if !validMACPattern.MatchString(s) {
		return ""
	}
	return s
}

// DeviceFingerprint returns the privacy-preserving SHA-256 hex digest for a
// device MAC ("ai-passport-device:v1:" + normalized 12-hex lowercase MAC).
// Returns "" if raw is not a valid 12-hex MAC.
func DeviceFingerprint(raw string) string {
	mac := NormalizeMAC(raw)
	if mac == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(deviceFingerprintPrefix + mac))
	return hex.EncodeToString(sum[:])
}

// NormalizeFingerprint validates and lowercases a 64-char hex device fingerprint.
// Raw MACs are rejected so unhashed hardware identifiers are never stored or sent.
func NormalizeFingerprint(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !validFingerprintPattern.MatchString(s) {
		return ""
	}
	return s
}

// NormalizeSurface validates and lowercases an entrySurface string.
func NormalizeSurface(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !validSurfacePattern.MatchString(s) {
		return ""
	}
	return s
}

// NormalizeConnectionType validates connectionType against the backend allowlist.
func NormalizeConnectionType(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !allowedConnections[s] {
		return ""
	}
	return s
}

// NormalizeStage maps internal desktop stage names to short lowercase backend codes.
func NormalizeStage(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch s {
	case "":
		return ""
	case "preparing", "waiting", "connecting", "checking":
		return "connect"
	case "downloading":
		return "download"
	case "verifying", "cardid":
		return "verify"
	case "writing":
		return "write"
	case "resetting":
		return "restart"
	case "connect", "download", "verify", "write", "restart", "backup":
		return s
	}
	s = invalidCodeChars.ReplaceAllString(s, "_")
	s = strings.Trim(s, "_")
	if len(s) > 30 {
		s = s[:30]
	}
	if !validStagePattern.MatchString(s) {
		return ""
	}
	return s
}

// NormalizeErrorCode normalizes an error code into a short lowercase backend code.
func NormalizeErrorCode(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	s = invalidCodeChars.ReplaceAllString(s, "_")
	s = strings.Trim(s, "_")
	if len(s) > 60 {
		s = s[:60]
	}
	if !validCodePattern.MatchString(s) {
		return "unknown"
	}
	return s
}

// SanitizeClientVersion ensures X-AI-Passport-Client always matches ^desktop/[A-Za-z0-9._+-]{1,32}$.
func SanitizeClientVersion(version string) string {
	s := strings.TrimSpace(version)
	s = invalidVersionChars.ReplaceAllString(s, "")
	if len(s) > 32 {
		s = s[:32]
	}
	if !validVersionPattern.MatchString(s) {
		return "0.0.0"
	}
	return s
}

func randomHexID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		// Fallback should never happen on supported OSes, still produce a valid 32-char ID.
		ts := strconv.FormatInt(time.Now().UnixNano(), 16)
		return strings.Repeat("0", max(0, 32-len(ts))) + ts
	}
	return hex.EncodeToString(b[:])
}

func (t *Tracker) currentOrigin() string {
	if t.originFn == nil {
		return ""
	}
	return strings.TrimRight(strings.TrimSpace(t.originFn()), "/")
}

func (t *Tracker) currentToken() string {
	if t.tokenFn == nil {
		return ""
	}
	return strings.TrimSpace(t.tokenFn())
}

func (t *Tracker) enqueue(origin string, ev Event) {
	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin == "" {
		return
	}
	now := t.nowFn().UTC()

	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	if cfg := t.configs[origin]; cfg != nil && cfg.checked && !cfg.enabled {
		t.mu.Unlock()
		return
	}
	t.pruneLocked(now)
	t.queue = append(t.queue, queuedEvent{Origin: origin, QueuedAt: now, Event: ev})
	if len(t.queue) > MaxQueueSize {
		t.queue = append([]queuedEvent(nil), t.queue[len(t.queue)-MaxQueueSize:]...)
	}
	t.saveStateLocked()
	t.mu.Unlock()

	select {
	case t.wakeCh <- struct{}{}:
	default:
	}
}

func (t *Tracker) pruneLocked(now time.Time) {
	if len(t.queue) == 0 {
		return
	}
	cutoff := now.Add(-MaxQueueAge)
	kept := t.queue[:0]
	for _, item := range t.queue {
		if !item.QueuedAt.IsZero() && item.QueuedAt.Before(cutoff) {
			continue
		}
		if _, ok := SanitizeEvent(item.Event); !ok {
			continue
		}
		kept = append(kept, item)
	}
	if len(kept) > MaxQueueSize {
		kept = kept[len(kept)-MaxQueueSize:]
	}
	t.queue = append([]queuedEvent(nil), kept...)
}

func (t *Tracker) loadState() {
	t.mu.Lock()
	defer t.mu.Unlock()

	var loaded persistedState
	if t.statePath != "" {
		if b, err := os.ReadFile(t.statePath); err == nil {
			_ = json.Unmarshal(b, &loaded)
		}
	}
	if validIDPattern.MatchString(loaded.InstallationID) {
		t.installationID = loaded.InstallationID
	} else {
		t.installationID = randomHexID()
	}
	t.queue = loaded.Queue
	t.pruneLocked(t.nowFn().UTC())
	t.saveStateLocked()
}

func (t *Tracker) saveStateLocked() {
	if t.statePath == "" {
		return
	}
	st := persistedState{
		InstallationID: t.installationID,
		Queue:          t.queue,
	}
	b, err := json.Marshal(st)
	if err != nil {
		return
	}
	dir := filepath.Dir(t.statePath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, ".install-events-*.tmp")
	if err != nil {
		return
	}
	name := tmp.Name()
	_ = tmp.Chmod(0o600)
	_, werr := tmp.Write(b)
	cerr := tmp.Close()
	if werr != nil || cerr != nil {
		_ = os.Remove(name)
		return
	}
	_ = os.Rename(name, t.statePath)
}

func (t *Tracker) loop() {
	defer close(t.doneCh)

	var timer *time.Timer
	var timerCh <-chan time.Time
	resetTimer := func(d time.Duration) {
		if d < 0 {
			d = 0
		}
		if timer == nil {
			timer = time.NewTimer(d)
			timerCh = timer.C
			return
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(d)
		timerCh = timer.C
	}
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()

	// If persisted events exist from a previous session, schedule an early flush.
	if t.hasQueued() {
		resetTimer(t.flushInterval)
	}

	for {
		select {
		case <-t.wakeCh:
			resetTimer(t.flushInterval)
		case <-timerCh:
			timerCh = nil
			t.flushOnce(context.Background(), false)
			if next := t.nextRetryDelay(); next > 0 {
				resetTimer(next)
			}
		case ack := <-t.flushCh:
			t.flushOnce(context.Background(), true)
			close(ack)
			if next := t.nextRetryDelay(); next > 0 {
				resetTimer(next)
			}
		case <-t.stopCh:
			// Best-effort quick flush of ready events before exit (bounded so shutdown never hangs).
			ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			t.flushOnce(ctx, false)
			cancel()
			return
		}
	}
}

func (t *Tracker) hasQueued() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.queue) > 0
}

func (t *Tracker) nextRetryDelay() time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.queue) == 0 {
		return 0
	}
	now := t.nowFn()
	var earliest time.Time
	origins := map[string]bool{}
	for _, item := range t.queue {
		origins[item.Origin] = true
	}
	for origin := range origins {
		if cfg := t.configs[origin]; cfg != nil && cfg.checked && !cfg.enabled {
			continue
		}
		at := t.nextAttemptAt[origin]
		if cfg := t.configs[origin]; cfg != nil && !cfg.checked && cfg.nextCheck.After(at) {
			at = cfg.nextCheck
		}
		if at.IsZero() {
			return t.flushInterval
		}
		if earliest.IsZero() || at.Before(earliest) {
			earliest = at
		}
	}
	if earliest.IsZero() {
		return 0
	}
	if d := earliest.Sub(now); d > 0 {
		return d
	}
	return 10 * time.Millisecond
}

func (t *Tracker) flushOnce(ctx context.Context, force bool) {
	now := t.nowFn().UTC()
	t.mu.Lock()
	t.pruneLocked(now)
	origins := make([]string, 0, 2)
	seen := map[string]bool{}
	for _, item := range t.queue {
		if !seen[item.Origin] {
			seen[item.Origin] = true
			origins = append(origins, item.Origin)
		}
	}
	t.mu.Unlock()

	for _, origin := range origins {
		if ctx.Err() != nil {
			return
		}
		t.flushOrigin(ctx, origin, force)
	}
}

func (t *Tracker) flushOrigin(ctx context.Context, origin string, force bool) {
	now := t.nowFn()
	t.mu.Lock()
	if !force {
		if nextAt := t.nextAttemptAt[origin]; !nextAt.IsZero() && now.Before(nextAt) {
			t.mu.Unlock()
			return
		}
	}
	cfg := t.configs[origin]
	needCheck := cfg == nil || !cfg.checked
	if needCheck && cfg != nil && !force && !cfg.nextCheck.IsZero() && now.Before(cfg.nextCheck) {
		t.mu.Unlock()
		return
	}
	t.mu.Unlock()

	if needCheck {
		cfg = t.fetchConfig(ctx, origin)
	}
	if cfg == nil || !cfg.checked {
		return
	}
	if !cfg.enabled {
		t.dropOrigin(origin)
		return
	}

	maxBatch := cfg.maxBatch
	if maxBatch <= 0 || maxBatch > DefaultMaxBatch {
		maxBatch = DefaultMaxBatch
	}

	for {
		if ctx.Err() != nil {
			return
		}
		batch, ids, installID := t.peekOriginBatch(origin, maxBatch)
		if len(batch) == 0 {
			return
		}
		if !cfg.deviceFingerprintSupported {
			stripped := make([]Event, len(batch))
			for i, ev := range batch {
				ev.ObservedDeviceFingerprint = ""
				stripped[i] = ev
			}
			batch = stripped
		}
		outcome, retryAfter := t.postBatch(ctx, origin, installID, batch)
		switch outcome {
		case postSuccess:
			t.removeEventIDs(ids)
			t.resetOriginBackoff(origin)
		case postDrop:
			t.removeEventIDs(ids)
			t.resetOriginBackoff(origin)
		case postRetry:
			t.recordOriginRetry(origin, retryAfter)
			return
		}
	}
}

func (t *Tracker) fetchConfig(parent context.Context, origin string) *originConfigState {
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/api/install-events/config", nil)
	if err != nil {
		return t.recordConfigDisabled(origin)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-AI-Passport-Client", t.clientHeader)
	req.Header.Set("User-Agent", t.userAgent)

	resp, err := t.httpClient.Do(req)
	if err != nil {
		return t.recordConfigTransientFailure(origin)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return t.recordConfigTransientFailure(origin)
	}

	if resp.StatusCode >= 400 && resp.StatusCode < 500 {
		// 404 or any 4xx disables reporting for this origin for the rest of the session (no retry).
		return t.recordConfigDisabled(origin)
	}
	if resp.StatusCode != http.StatusOK {
		return t.recordConfigTransientFailure(origin)
	}

	var parsed configResponse
	if json.Unmarshal(body, &parsed) != nil {
		return t.recordConfigDisabled(origin)
	}
	enabled := parsed.Enabled && parsed.SchemaVersion == SupportedSchemaVersion
	maxBatch := parsed.MaxBatch
	if maxBatch <= 0 || maxBatch > DefaultMaxBatch {
		maxBatch = DefaultMaxBatch
	}
	fpSupported := true
	if parsed.DeviceFingerprintSupported != nil {
		fpSupported = *parsed.DeviceFingerprintSupported
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	st := &originConfigState{
		checked:                    true,
		enabled:                    enabled,
		maxBatch:                   maxBatch,
		deviceFingerprintSupported: fpSupported,
	}
	t.configs[origin] = st
	return st
}

func (t *Tracker) recordConfigDisabled(origin string) *originConfigState {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := &originConfigState{checked: true, enabled: false}
	t.configs[origin] = st
	return st
}

func (t *Tracker) recordConfigTransientFailure(origin string) *originConfigState {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.configs[origin]
	if st == nil {
		st = &originConfigState{}
		t.configs[origin] = st
	}
	st.failures++
	delay := backoffDuration(t.retryBase, st.failures)
	st.nextCheck = t.nowFn().Add(delay)
	return st
}

type postOutcome int

const (
	postSuccess postOutcome = iota
	postRetry
	postDrop
)

func (t *Tracker) postBatch(parent context.Context, origin, installationID string, events []Event) (postOutcome, time.Duration) {
	payload, err := json.Marshal(batchPayload{
		InstallationID: installationID,
		Events:         events,
	})
	if err != nil {
		return postDrop, 0
	}

	token := ""
	if origin == t.currentOrigin() {
		token = t.currentToken()
	}

	status, retryAfter, netErr := t.sendPost(parent, origin, payload, token)
	if netErr != nil {
		return postRetry, 0
	}
	if status == http.StatusUnauthorized && token != "" {
		// Stale/revoked local session token: retry once anonymously so events are not lost.
		status, retryAfter, netErr = t.sendPost(parent, origin, payload, "")
		if netErr != nil {
			return postRetry, 0
		}
	}

	switch {
	case status >= 200 && status < 300:
		return postSuccess, 0
	case status == http.StatusTooManyRequests || status >= 500:
		return postRetry, retryAfter
	default:
		// 4xx (other than 429 and retried 401): drop batch, do not retry.
		return postDrop, 0
	}
}

func (t *Tracker) sendPost(parent context.Context, origin string, payload []byte, token string) (int, time.Duration, error) {
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/api/install-events", bytes.NewReader(payload))
	if err != nil {
		return 0, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-AI-Passport-Client", t.clientHeader)
	req.Header.Set("User-Agent", t.userAgent)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := t.httpClient.Do(req)
	if err != nil {
		return 0, 0, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
	return resp.StatusCode, parseRetryAfter(resp.Header.Get("Retry-After")), nil
}

func (t *Tracker) peekOriginBatch(origin string, limit int) ([]Event, map[string]bool, string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	var events []Event
	ids := map[string]bool{}
	for _, item := range t.queue {
		if item.Origin != origin {
			continue
		}
		events = append(events, item.Event)
		ids[item.Event.EventID] = true
		if len(events) >= limit {
			break
		}
	}
	return events, ids, t.installationID
}

func (t *Tracker) removeEventIDs(ids map[string]bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	kept := t.queue[:0]
	for _, item := range t.queue {
		if !ids[item.Event.EventID] {
			kept = append(kept, item)
		}
	}
	t.queue = append([]queuedEvent(nil), kept...)
	t.saveStateLocked()
}

func (t *Tracker) dropOrigin(origin string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	kept := t.queue[:0]
	for _, item := range t.queue {
		if item.Origin != origin {
			kept = append(kept, item)
		}
	}
	t.queue = append([]queuedEvent(nil), kept...)
	delete(t.nextAttemptAt, origin)
	delete(t.retryCounts, origin)
	t.saveStateLocked()
}

func (t *Tracker) resetOriginBackoff(origin string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.nextAttemptAt, origin)
	delete(t.retryCounts, origin)
}

func (t *Tracker) recordOriginRetry(origin string, retryAfter time.Duration) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.retryCounts[origin]++
	delay := backoffDuration(t.retryBase, t.retryCounts[origin])
	if retryAfter > delay {
		delay = retryAfter
	}
	t.nextAttemptAt[origin] = t.nowFn().Add(delay)
}

func backoffDuration(base time.Duration, attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	if attempt > 8 {
		attempt = 8
	}
	d := base << (attempt - 1)
	if d > 5*time.Minute {
		return 5 * time.Minute
	}
	return d
}

func parseRetryAfter(v string) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	if secs, err := strconv.Atoi(v); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	if when, err := http.ParseTime(v); err == nil {
		if d := time.Until(when); d > 0 {
			return d
		}
	}
	return 0
}
