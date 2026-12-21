package telemetry

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var (
	strictTopKeys = map[string]bool{
		"installationId": true,
		"events":         true,
	}
	strictEventKeys = map[string]bool{
		"eventId":        true,
		"attemptId":      true,
		"eventType":      true,
		"occurredAt":     true,
		"entrySurface":   true,
		"projectId":      true,
		"targetKind":     true,
		"targetSlug":     true,
		"connectionType": true,
		"deviceMac":      true,
		"stage":          true,
		"errorCode":      true,
		"durationMs":     true,
	}
	clientHeaderRe = regexp.MustCompile(`^desktop/[A-Za-z0-9._+-]{1,32}$`)
	occurredAtRe   = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$`)
)

func assertStrictBatchJSON(t *testing.T, raw []byte) (string, []map[string]any) {
	t.Helper()
	var top map[string]any
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatalf("invalid batch json: %v (%s)", err, raw)
	}
	for k := range top {
		if !strictTopKeys[k] {
			t.Fatalf("forbidden top-level key %q in %s", k, raw)
		}
	}
	instID, _ := top["installationId"].(string)
	if !validIDPattern.MatchString(instID) {
		t.Fatalf("invalid installationId %q", instID)
	}
	list, ok := top["events"].([]any)
	if !ok || len(list) == 0 || len(list) > 40 {
		t.Fatalf("invalid events list in %s", raw)
	}
	out := make([]map[string]any, 0, len(list))
	for _, item := range list {
		ev, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("event is not object: %#v", item)
		}
		for k := range ev {
			if !strictEventKeys[k] {
				t.Fatalf("forbidden event key %q in %s", k, raw)
			}
		}
		if occ, ok := ev["occurredAt"].(string); ok && !occurredAtRe.MatchString(occ) {
			t.Fatalf("invalid occurredAt %q", occ)
		}
		if mac, ok := ev["deviceMac"].(string); ok && !validMACPattern.MatchString(mac) {
			t.Fatalf("invalid deviceMac %q", mac)
		}
		_, hasKind := ev["targetKind"]
		_, hasSlug := ev["targetSlug"]
		if hasKind != hasSlug {
			t.Fatalf("targetKind and targetSlug must be paired: %v", ev)
		}
		if ev["entrySurface"] == "default_restore" {
			if _, ok := ev["projectId"]; ok {
				t.Fatalf("default_restore must omit projectId: %v", ev)
			}
			if hasKind || hasSlug {
				t.Fatalf("default_restore must omit targetKind/targetSlug: %v", ev)
			}
		}
		out = append(out, ev)
	}
	return instID, out
}

func TestNormalizeMAC(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"a1:b2:c3:d4:e5:f6", "a1b2c3d4e5f6"},
		{"A1-B2-C3-D4-E5-F6", "a1b2c3d4e5f6"},
		{"  A1B2 C3D4 E5F6 \n", "a1b2c3d4e5f6"},
		{"ffffffff0001", "ffffffff0001"},
		{"aa:bb:cc", ""},
		{"a1b2c3d4e5g6", ""},
		{"a1b2c3d4e5f600", ""},
		{"", ""},
	}
	for _, tc := range cases {
		if got := NormalizeMAC(tc.in); got != tc.want {
			t.Errorf("NormalizeMAC(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestTargetAndSanitizeRules(t *testing.T) {
	// Default restore strips projectId/targetKind/targetSlug.
	id := int64(42)
	ev, ok := SanitizeEvent(Event{
		EventID:        "evt_0000000000000001",
		AttemptID:      "att_0000000000000001",
		EventType:      EventFlashVerified,
		EntrySurface:   SurfaceDefaultRestore,
		ProjectID:      &id,
		TargetKind:     "community",
		TargetSlug:     "demo",
		ConnectionType: ConnSerial,
		DeviceMac:      "AA:BB:CC:11:22:33",
	})
	if !ok {
		t.Fatal("default_restore event should be valid")
	}
	if ev.ProjectID != nil || ev.TargetKind != "" || ev.TargetSlug != "" {
		t.Fatalf("default_restore must clear play fields: %+v", ev)
	}
	if ev.DeviceMac != "aabbcc112233" {
		t.Fatalf("deviceMac = %q", ev.DeviceMac)
	}

	// Paired targetKind / targetSlug rule: unpaired is dropped; projectId alone still valid.
	ev2, ok := SanitizeEvent(Event{
		EventID:      "evt_0000000000000002",
		AttemptID:    "att_0000000000000002",
		EventType:    EventInstallClicked,
		EntrySurface: SurfaceDesktopLibrary,
		ProjectID:    &id,
		TargetKind:   "community",
		TargetSlug:   "", // missing slug
	})
	if !ok || ev2.TargetKind != "" || ev2.TargetSlug != "" || ev2.ProjectID == nil || *ev2.ProjectID != 42 {
		t.Fatalf("unpaired targetKind should clear both while keeping projectId: ok=%v %+v", ok, ev2)
	}

	// Local .bin (no projectId, no targetKind/targetSlug, not default_restore) MUST be skipped.
	if _, ok := TargetForPlay(SurfaceDesktopLibrary, ConnSerial, 0, "", ""); ok {
		t.Fatal("arbitrary local .bin must not produce a valid target")
	}
	if _, ok := TargetForPlay(SurfaceDesktopLibrary, ConnSerial, 0, "community", "bad.slug.with.dot"); ok {
		t.Fatal("invalid slug with no projectId must be skipped")
	}
	if tgt, ok := TargetForPlay(SurfaceDesktopLibrary, ConnSerial, 99, "community", "bad.slug.with.dot"); !ok || tgt.ProjectID != 99 || tgt.TargetKind != "" || tgt.TargetSlug != "" {
		t.Fatalf("invalid slug with valid projectId should keep projectId and omit targetKind/Slug: ok=%v %+v", ok, tgt)
	}

	// Client version sanitization always matches backend regex.
	for _, v := range []string{"0.10.9", "0.10.9-dev+abc", "", "v 1.2.3 / weird!", strings.Repeat("a", 50)} {
		hdr := "desktop/" + SanitizeClientVersion(v)
		if !clientHeaderRe.MatchString(hdr) {
			t.Errorf("version %q -> header %q does not match backend regex", v, hdr)
		}
	}
}

func TestConfigGatingHeadersDedupeAndAnonymousVsAuth(t *testing.T) {
	var mu sync.Mutex
	var configCalls int
	var batches [][]byte
	var headers []http.Header

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.URL.Path {
		case "/api/install-events/config":
			configCalls++
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"enabled":true,"schemaVersion":1,"maxBatch":40}`))
		case "/api/install-events":
			b, _ := io.ReadAll(r.Body)
			batches = append(batches, b)
			headers = append(headers, r.Header.Clone())
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"accepted":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	var token atomic.Value
	token.Store("")

	tr := New(Config{
		StateDir:      stateDir,
		AppVersion:    "0.10.9",
		Origin:        func() string { return srv.URL },
		Token:         func() string { return token.Load().(string) },
		FlushInterval: 20 * time.Millisecond,
	})
	instID := tr.InstallationID()
	if !validIDPattern.MatchString(instID) {
		t.Fatalf("bad installationId: %q", instID)
	}
	st, err := os.Stat(filepath.Join(stateDir, "install-events.json"))
	if err != nil {
		t.Fatalf("state file missing: %v", err)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("state file mode = %v, want 0600", st.Mode().Perm())
	}

	// Attempt 1: anonymous public play install + duplicate eventType suppression + post-terminal ignore.
	tgt, ok := TargetForPlay(SurfaceDesktopLibrary, ConnSerial, 42, "community", "demo-play")
	if !ok {
		t.Fatal("expected valid play target")
	}
	att := tr.NewAttempt(tgt)
	att.Emit(EventInstallClicked)
	att.Emit(EventInstallClicked) // duplicate -> must be ignored
	att.SetDeviceMAC("AA:BB:CC:DD:EE:FF")
	att.Emit(EventBootloaderReady)
	att.Emit(EventFlashStarted)
	att.Emit(EventFlashVerified, WithDuration(1234))
	att.Emit(EventInstallSucceeded)
	att.Emit(EventInstallFailed, WithStage("write"), WithErrorCode("write")) // post-terminal -> ignored

	tr.Flush(context.Background())

	// Attempt 2: signed-in default_restore.
	token.Store("session_secret_tok")
	att2 := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
	att2.Emit(EventInstallClicked)
	att2.SetDeviceMAC("11-22-33-44-55-66")
	att2.Emit(EventFlashVerified, WithDuration(5000))
	att2.Emit(EventInstallSucceeded)

	tr.Flush(context.Background())
	tr.Close()

	// Reopening tracker from same StateDir preserves installationId.
	tr2 := New(Config{StateDir: stateDir, AppVersion: "0.10.9", Origin: func() string { return srv.URL }})
	if tr2.InstallationID() != instID {
		t.Fatalf("installationId changed across restart: %q != %q", tr2.InstallationID(), instID)
	}
	tr2.Close()

	mu.Lock()
	defer mu.Unlock()
	if configCalls != 1 {
		t.Fatalf("config should be cached per session/origin, got %d calls", configCalls)
	}
	if len(batches) != 2 {
		t.Fatalf("expected 2 batches, got %d", len(batches))
	}

	// Check batch 1 headers (anonymous: NO Authorization header!).
	if got := headers[0].Get("X-AI-Passport-Client"); got != "desktop/0.10.9" {
		t.Fatalf("X-AI-Passport-Client = %q", got)
	}
	if got := headers[0].Get("Authorization"); got != "" {
		t.Fatalf("anonymous batch must omit Authorization header, got %q", got)
	}
	gotInst, evs1 := assertStrictBatchJSON(t, batches[0])
	if gotInst != instID || len(evs1) != 5 {
		t.Fatalf("batch 1 unexpected: inst=%q len=%d evs=%+v", gotInst, len(evs1), evs1)
	}
	if _, hasMac := evs1[0]["deviceMac"]; hasMac {
		t.Fatalf("install_clicked before MAC read should omit deviceMac: %+v", evs1[0])
	}
	for _, ev := range evs1[1:] {
		if ev["deviceMac"] != "aabbccddeeff" {
			t.Fatalf("expected normalized deviceMac on %v: %+v", ev["eventType"], ev)
		}
		if ev["projectId"] != float64(42) || ev["targetKind"] != "community" || ev["targetSlug"] != "demo-play" {
			t.Fatalf("play target mismatch: %+v", ev)
		}
	}

	// Check batch 2 headers (signed-in: Bearer token present!).
	if got := headers[1].Get("Authorization"); got != "Bearer session_secret_tok" {
		t.Fatalf("signed-in batch Authorization = %q", got)
	}
	_, evs2 := assertStrictBatchJSON(t, batches[1])
	if len(evs2) != 3 || evs2[0]["entrySurface"] != SurfaceDefaultRestore || evs2[1]["deviceMac"] != "112233445566" {
		t.Fatalf("batch 2 unexpected: %+v", evs2)
	}
}

func TestConfigDisabledAnd404NoRetry(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"404", http.StatusNotFound, `{"detail":"not found"}`},
		{"403", http.StatusForbidden, `{"detail":"forbidden"}`},
		{"disabled", http.StatusOK, `{"ok":true,"enabled":false,"schemaVersion":1,"maxBatch":40}`},
		{"unsupported_schema", http.StatusOK, `{"ok":true,"enabled":true,"schemaVersion":2,"maxBatch":40}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var cfgHits, postHits atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/install-events/config" {
					cfgHits.Add(1)
					w.WriteHeader(tc.status)
					_, _ = w.Write([]byte(tc.body))
					return
				}
				postHits.Add(1)
				w.WriteHeader(http.StatusOK)
			}))
			defer srv.Close()

			tr := New(Config{AppVersion: "0.10.9", Origin: func() string { return srv.URL }, FlushInterval: 10 * time.Millisecond})
			defer tr.Close()

			att1 := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
			att1.Emit(EventInstallClicked)
			tr.Flush(context.Background())

			// Second attempt must NOT re-query config or POST.
			att2 := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
			att2.Emit(EventInstallClicked)
			tr.Flush(context.Background())

			if cfgHits.Load() != 1 {
				t.Fatalf("config hits = %d, want 1 (cached disable, no retry)", cfgHits.Load())
			}
			if postHits.Load() != 0 {
				t.Fatalf("post hits = %d, want 0", postHits.Load())
			}
		})
	}
}

func TestRetryPreservesEventIDAnd401FallsBackAnonymously(t *testing.T) {
	var mu sync.Mutex
	var postCount int
	var seenEventIDs []string
	var authHeaders []string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/install-events/config" {
			_, _ = w.Write([]byte(`{"ok":true,"enabled":true,"schemaVersion":1,"maxBatch":40}`))
			return
		}
		b, _ := io.ReadAll(r.Body)
		_, evs := assertStrictBatchJSON(t, b)
		mu.Lock()
		postCount++
		n := postCount
		seenEventIDs = append(seenEventIDs, evs[0]["eventId"].(string))
		authHeaders = append(authHeaders, r.Header.Get("Authorization"))
		mu.Unlock()

		switch n {
		case 1:
			// First attempt: 500 server error -> must retry keeping same eventId.
			w.WriteHeader(http.StatusInternalServerError)
		case 2:
			// Second attempt: 401 stale session token -> must retry immediately anonymously.
			w.WriteHeader(http.StatusUnauthorized)
		default:
			// Anonymous fallback succeeds.
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true,"accepted":1}`))
		}
	}))
	defer srv.Close()

	tr := New(Config{
		AppVersion:    "0.10.9",
		Origin:        func() string { return srv.URL },
		Token:         func() string { return "expired_tok" },
		FlushInterval: 10 * time.Millisecond,
		RetryBase:     10 * time.Millisecond,
	})
	defer tr.Close()

	att := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
	att.Emit(EventInstallClicked)

	// Flush 1 hits 500 -> retained in queue.
	tr.Flush(context.Background())
	// Flush 2 hits 401 with Bearer -> immediately retries anonymously -> 200!
	tr.Flush(context.Background())

	mu.Lock()
	defer mu.Unlock()
	if postCount != 3 {
		t.Fatalf("postCount = %d, want 3", postCount)
	}
	if seenEventIDs[0] != seenEventIDs[1] || seenEventIDs[1] != seenEventIDs[2] {
		t.Fatalf("eventId changed across retries: %v", seenEventIDs)
	}
	if authHeaders[0] != "Bearer expired_tok" || authHeaders[1] != "Bearer expired_tok" || authHeaders[2] != "" {
		t.Fatalf("unexpected Authorization sequence: %v", authHeaders)
	}
}

func TestQueueBounds24hAnd100And422Drop(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	clock := func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}

	var postCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/install-events/config" {
			_, _ = w.Write([]byte(`{"ok":true,"enabled":true,"schemaVersion":1,"maxBatch":40}`))
			return
		}
		postCalls.Add(1)
		w.WriteHeader(http.StatusUnprocessableEntity)
	}))
	defer srv.Close()

	stateDir := t.TempDir()
	// Pre-seed a state file with 1 expired event (>24h) and 1 fresh event.
	seed := persistedState{
		InstallationID: "inst_0000000000000001",
		Queue: []queuedEvent{
			{
				Origin:   srv.URL,
				QueuedAt: now.Add(-25 * time.Hour),
				Event: Event{
					EventID:      "old_evt_0000000000000001",
					AttemptID:    "old_att_0000000000000001",
					EventType:    EventInstallClicked,
					EntrySurface: SurfaceDefaultRestore,
				},
			},
			{
				Origin:   srv.URL,
				QueuedAt: now.Add(-1 * time.Hour),
				Event: Event{
					EventID:      "new_evt_0000000000000001",
					AttemptID:    "new_att_0000000000000001",
					EventType:    EventInstallClicked,
					EntrySurface: SurfaceDefaultRestore,
				},
			},
		},
	}
	b, _ := json.Marshal(seed)
	if err := os.WriteFile(filepath.Join(stateDir, "install-events.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}

	tr := New(Config{
		StateDir:      stateDir,
		AppVersion:    "0.10.9",
		Origin:        func() string { return srv.URL },
		Now:           clock,
		FlushInterval: 10 * time.Second,
	})
	// Expired event must already be pruned on load; only 1 event remains.
	tr.mu.Lock()
	if len(tr.queue) != 1 || tr.queue[0].Event.EventID != "new_evt_0000000000000001" {
		t.Fatalf("unexpected pruned queue: %+v", tr.queue)
	}
	tr.mu.Unlock()

	// 422 drops the batch without retrying.
	tr.Flush(context.Background())
	tr.Flush(context.Background())
	if postCalls.Load() != 1 {
		t.Fatalf("422 must drop batch without retry, got %d posts", postCalls.Load())
	}

	// Enqueue 120 events while offline -> capped at MaxQueueSize (100).
	for i := 0; i < 120; i++ {
		att := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
		att.Emit(EventInstallClicked)
	}
	tr.mu.Lock()
	qlen := len(tr.queue)
	tr.mu.Unlock()
	if qlen != MaxQueueSize {
		t.Fatalf("queue length = %d, want %d", qlen, MaxQueueSize)
	}
	tr.Close()
}

func TestNonBlockingOnHangingServer(t *testing.T) {
	unblock := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-unblock:
		case <-r.Context().Done():
		}
	}))
	defer func() {
		close(unblock)
		srv.Close()
	}()

	tr := New(Config{
		AppVersion:    "0.10.9",
		Origin:        func() string { return srv.URL },
		HTTP:          &http.Client{Timeout: 5 * time.Second},
		FlushInterval: 10 * time.Millisecond,
	})

	start := time.Now()
	att := tr.NewAttempt(TargetForDefaultRestore(ConnSerial))
	att.Emit(EventInstallClicked)
	att.Emit(EventFlashStarted)
	att.Emit(EventInstallSucceeded)
	if elapsed := time.Since(start); elapsed > 200*time.Millisecond {
		t.Fatalf("Emit blocked for %v", elapsed)
	}

	closeStart := time.Now()
	tr.Close()
	if elapsed := time.Since(closeStart); elapsed > 3*time.Second {
		t.Fatalf("Close hung for %v", elapsed)
	}
}
