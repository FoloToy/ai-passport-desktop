package core

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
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

	"github.com/FoloToy/ai-passport-desktop/pkg/device"
	"github.com/FoloToy/ai-passport-desktop/pkg/esp"
	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/library"
	"github.com/FoloToy/ai-passport-desktop/pkg/settings"
	"github.com/FoloToy/ai-passport-desktop/pkg/syncer"
	"github.com/FoloToy/ai-passport-desktop/pkg/telemetry"
)

type mockDevice struct {
	mac    string
	macErr error
	size   int
	flash  []byte
}

func newMockDevice(mac string, macErr error) *mockDevice {
	buf := bytes.Repeat([]byte{0xFF}, 8<<20)
	copy(buf[device.CardIDOffset:], "ProductKey\x00DeviceKey\x00DeviceSecret\x00")
	return &mockDevice{mac: mac, macErr: macErr, size: 8 << 20, flash: buf}
}

func (d *mockDevice) Chip() (string, error)         { return "ESP32-C3", nil }
func (d *mockDevice) MAC() (string, error)          { return d.mac, d.macErr }
func (d *mockDevice) Security() (bool, bool, error) { return false, false, nil }
func (d *mockDevice) Prepare(int) (int, error)      { return d.size, nil }
func (d *mockDevice) Reset() error                  { return nil }
func (d *mockDevice) Close() error                  { return nil }
func (d *mockDevice) Read(off, n int, _ func(int, int)) ([]byte, error) {
	return append([]byte(nil), d.flash[off:off+n]...), nil
}
func (d *mockDevice) Write(segs []esp.Segment, progress func(int, int)) error {
	for _, s := range segs {
		copy(d.flash[s.Offset:], s.Data)
	}
	if progress != nil {
		progress(100, 100)
	}
	return nil
}
func (d *mockDevice) MD5(off, n int) (string, error) {
	sum := md5.Sum(d.flash[off : off+n])
	return hex.EncodeToString(sum[:]), nil
}

func buildValidESPImage(t *testing.T, dir string) (string, string, int64) {
	t.Helper()
	b := make([]byte, 0x1000)
	b[0] = 0xE9
	b[1] = 1                                        // 1 bootloader segment
	binary.LittleEndian.PutUint16(b[12:14], 0x0005) // ESP32-C3
	// Segment header at offset 24: load_addr=0, data_len=4
	binary.LittleEndian.PutUint32(b[28:32], 4)
	// Payload bytes at 32..36 = zeros, checksum byte at offset 47 = 0xEF
	b[47] = 0xEF
	p := filepath.Join(dir, "firmware.bin")
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(b)
	return p, hex.EncodeToString(sum[:]), int64(len(b))
}

type telemetryCollector struct {
	srv       *httptest.Server
	mu        sync.Mutex
	events    []map[string]any
	rawBodies []string
}

func wantDeviceFingerprint(lowerMac12 string) string {
	sum := sha256.Sum256([]byte("ai-passport-device:v1:" + lowerMac12))
	return hex.EncodeToString(sum[:])
}

func newTelemetryCollector(t *testing.T) *telemetryCollector {
	t.Helper()
	tc := &telemetryCollector{}
	tc.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/install-events/config":
			_, _ = w.Write([]byte(`{"ok":true,"enabled":true,"schemaVersion":1,"maxBatch":40,"deviceFingerprintSupported":true}`))
		case "/api/install-events":
			b, _ := io.ReadAll(r.Body)
			var payload struct {
				Events []map[string]any `json:"events"`
			}
			_ = json.Unmarshal(b, &payload)
			tc.mu.Lock()
			tc.rawBodies = append(tc.rawBodies, string(b))
			tc.events = append(tc.events, payload.Events...)
			tc.mu.Unlock()
			_, _ = w.Write([]byte(`{"ok":true,"accepted":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(tc.srv.Close)
	return tc
}

func (tc *telemetryCollector) list() []map[string]any {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]map[string]any(nil), tc.events...)
}

func (tc *telemetryCollector) assertNoRawMAC(t *testing.T, stateDir string, rawMACs ...string) {
	t.Helper()
	tc.mu.Lock()
	bodies := append([]string(nil), tc.rawBodies...)
	tc.mu.Unlock()
	for _, body := range bodies {
		lower := strings.ToLower(body)
		if strings.Contains(lower, "devicemac") {
			t.Fatalf("outbound JSON must never contain deviceMac: %s", body)
		}
		for _, mac := range rawMACs {
			if mac != "" && strings.Contains(lower, strings.ToLower(mac)) {
				t.Fatalf("outbound JSON must never contain raw MAC %q: %s", mac, body)
			}
		}
	}
	if stateDir != "" {
		if b, err := os.ReadFile(filepath.Join(stateDir, "install-events.json")); err == nil {
			lower := strings.ToLower(string(b))
			if strings.Contains(lower, "devicemac") {
				t.Fatalf("retry queue file must never contain deviceMac: %s", b)
			}
			for _, mac := range rawMACs {
				if mac != "" && strings.Contains(lower, strings.ToLower(mac)) {
					t.Fatalf("retry queue file must never contain raw MAC %q: %s", mac, b)
				}
			}
		}
	}
}

func waitFlashDone(t *testing.T, fm *flasher.Manager) flasher.State {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st := fm.Snapshot()
		if !st.Active {
			return st
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("flash job did not finish")
	return flasher.State{}
}

type directRestoreRunner struct {
	device.Runner
}

func (r directRestoreRunner) Restore(ctx context.Context, req device.Request, on func(device.Event), cancel <-chan struct{}) error {
	if req.Port == "" {
		req.Port = "/dev/cu.usbmodem1"
	}
	req.OnlineOrigin = ""
	return r.Runner.Restore(ctx, req, on, cancel)
}

func newCoreWithMock(t *testing.T, dev device.Device, tc *telemetryCollector) (*Core, string) {
	t.Helper()
	stateDir := t.TempDir()
	libDir := t.TempDir()
	backupDir := t.TempDir()
	st, err := settings.Open(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Update(func(s *settings.Settings) {
		s.LibraryDir = libDir
		s.BackupDir = backupDir
	}); err != nil {
		t.Fatal(err)
	}
	runner := device.Runner{
		List: func() ([]device.Candidate, error) {
			return []device.Candidate{{Device: "/dev/cu.usbmodem1", VID: device.EspressifVID, PID: device.USBJTAGPID}}, nil
		},
		Connect: func(string, string, int, func(string)) (device.Device, error) {
			return dev, nil
		},
		WaitTimeout: 100 * time.Millisecond,
	}
	sm := syncer.New(syncer.NewClient(tc.srv.URL, "0.10.9"))
	fm := flasher.New(directRestoreRunner{Runner: runner})
	c := New("0.10.9", stateDir, st, sm, fm, runner)
	c.Telemetry = telemetry.New(telemetry.Config{
		StateDir:      stateDir,
		AppVersion:    "0.10.9",
		Origin:        func() string { return tc.srv.URL },
		FlushInterval: 10 * time.Millisecond,
	})
	t.Cleanup(c.Telemetry.Close)
	return c, libDir
}

func seedPlay(t *testing.T, libDir string, id int, source, slug string) (string, string, int64) {
	t.Helper()
	lib := library.Library{Root: libDir}
	playDir := lib.PlayDir(slug)
	if err := os.MkdirAll(playDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fwPath, sha, size := buildValidESPImage(t, playDir)
	meta := map[string]any{
		"remote": map[string]any{"id": id, "slug": slug, "source": source},
		"local":  map[string]any{"sha256": sha, "firmwareSize": size},
	}
	mb, _ := json.Marshal(meta)
	if err := os.WriteFile(lib.MetaPath(slug), mb, 0o644); err != nil {
		t.Fatal(err)
	}
	idx := &library.Index{
		Version: library.IndexVersion,
		Plays: []library.Play{{
			ID:           id,
			Slug:         slug,
			Source:       source,
			Ready:        true,
			Downloadable: true,
			Firmware:     library.Firmware{Size: size, SHA256: sha},
		}},
	}
	if err := lib.SaveIndex(idx); err != nil {
		t.Fatal(err)
	}
	return fwPath, sha, size
}

func TestStartFlashEmitsFullPlayTelemetryWithMAC(t *testing.T) {
	tc := newTelemetryCollector(t)
	dev := newMockDevice("a1:b2:c3:d4:e5:f6", nil)
	c, libDir := newCoreWithMock(t, dev, tc)
	seedPlay(t, libDir, 42, "community", "snake-game")

	if err := c.StartFlash("snake-game", "/dev/cu.usbmodem1"); err != nil {
		t.Fatalf("StartFlash: %v", err)
	}
	st := waitFlashDone(t, c.Flash)
	if st.Stage != "done" {
		t.Fatalf("flash failed: %+v", st)
	}
	c.Telemetry.Flush(context.Background())

	evs := tc.list()
	wantTypes := []string{
		telemetry.EventInstallClicked,
		telemetry.EventDeviceSelected,
		telemetry.EventFirmwareReady,
		telemetry.EventBootloaderReady,
		telemetry.EventFlashStarted,
		telemetry.EventFlashVerified,
		telemetry.EventRestartRequested,
		telemetry.EventInstallSucceeded,
	}
	if len(evs) != len(wantTypes) {
		t.Fatalf("got %d events (%v), want %d (%v)", len(evs), evs, len(wantTypes), wantTypes)
	}
	attemptID := evs[0]["attemptId"].(string)
	for i, want := range wantTypes {
		ev := evs[i]
		if ev["eventType"] != want {
			t.Errorf("event[%d] = %v, want %s", i, ev["eventType"], want)
		}
		if ev["attemptId"] != attemptID {
			t.Errorf("event[%d] attemptId drifted", i)
		}
		if ev["entrySurface"] != telemetry.SurfaceDesktopLibrary || ev["connectionType"] != telemetry.ConnSerial {
			t.Errorf("event[%d] surface/conn = %v/%v", i, ev["entrySurface"], ev["connectionType"])
		}
		if ev["projectId"] != float64(42) || ev["targetKind"] != "community" || ev["targetSlug"] != "snake-game" {
			t.Errorf("event[%d] project target mismatch: %+v", i, ev)
		}
		if _, hasMac := ev["deviceMac"]; hasMac {
			t.Errorf("event[%d] (%s) must never contain deviceMac: %+v", i, want, ev)
		}
		if i >= 3 && ev["observedDeviceFingerprint"] != wantDeviceFingerprint("a1b2c3d4e5f6") {
			t.Errorf("event[%d] (%s) missing hashed observedDeviceFingerprint: %+v", i, want, ev)
		}
		if want == telemetry.EventFlashVerified {
			if _, ok := ev["durationMs"]; !ok {
				t.Errorf("flash_verified missing durationMs: %+v", ev)
			}
		}
	}
	tc.assertNoRawMAC(t, c.StateDir, "a1b2c3d4e5f6")
}

func TestStartFlashSucceedsWhenMACUnreadable(t *testing.T) {
	tc := newTelemetryCollector(t)
	dev := newMockDevice("", errors.New("efuse read error"))
	c, libDir := newCoreWithMock(t, dev, tc)
	seedPlay(t, libDir, 7, "official", "clock")

	if err := c.StartFlash("clock", "/dev/cu.usbmodem1"); err != nil {
		t.Fatalf("StartFlash: %v", err)
	}
	if st := waitFlashDone(t, c.Flash); st.Stage != "done" {
		t.Fatalf("flash must not fail when MAC read fails: %+v", st)
	}
	c.Telemetry.Flush(context.Background())

	evs := tc.list()
	if len(evs) == 0 || evs[len(evs)-1]["eventType"] != telemetry.EventInstallSucceeded {
		t.Fatalf("expected install_succeeded without MAC, got %+v", evs)
	}
	for _, ev := range evs {
		if _, has := ev["deviceMac"]; has {
			t.Fatalf("event must never contain deviceMac: %+v", ev)
		}
		if _, has := ev["observedDeviceFingerprint"]; has {
			t.Fatalf("event must omit observedDeviceFingerprint when unreadable: %+v", ev)
		}
	}
}

func TestStartRestoreEmitsDefaultRestoreWithoutPlayIDs(t *testing.T) {
	tc := newTelemetryCollector(t)
	dev := newMockDevice("4C:11:AE:32:62:34", nil)
	c, _ := newCoreWithMock(t, dev, tc)

	if err := c.StartRestoreVariant(false, ""); err != nil {
		t.Fatalf("StartRestoreVariant: %v", err)
	}
	st := waitFlashDone(t, c.Flash)
	if st.Stage != "done" {
		t.Fatalf("restore failed: %+v", st)
	}
	c.Telemetry.Flush(context.Background())

	evs := tc.list()
	if len(evs) < 5 {
		t.Fatalf("expected restore lifecycle events, got %+v", evs)
	}
	var hasVerified, hasSucceeded bool
	for _, ev := range evs {
		if ev["entrySurface"] != telemetry.SurfaceDefaultRestore {
			t.Fatalf("restore must use default_restore surface: %+v", ev)
		}
		if _, ok := ev["projectId"]; ok {
			t.Fatalf("default_restore must omit projectId: %+v", ev)
		}
		if _, ok := ev["targetKind"]; ok {
			t.Fatalf("default_restore must omit targetKind: %+v", ev)
		}
		if _, ok := ev["targetSlug"]; ok {
			t.Fatalf("default_restore must omit targetSlug: %+v", ev)
		}
		if ev["eventType"] == telemetry.EventFlashVerified {
			hasVerified = true
			if ev["observedDeviceFingerprint"] != wantDeviceFingerprint("4c11ae326234") {
				t.Fatalf("flash_verified missing observedDeviceFingerprint: %+v", ev)
			}
		}
		if ev["eventType"] == telemetry.EventInstallSucceeded {
			hasSucceeded = true
			if ev["observedDeviceFingerprint"] != wantDeviceFingerprint("4c11ae326234") {
				t.Fatalf("install_succeeded missing observedDeviceFingerprint: %+v", ev)
			}
		}
	}
	if !hasVerified || !hasSucceeded {
		t.Fatalf("missing flash_verified=%v or install_succeeded=%v in %+v", hasVerified, hasSucceeded, evs)
	}
	tc.assertNoRawMAC(t, c.StateDir, "4c11ae326234")
}

func TestStartRestoreFailureEmitsStageErrorAndMAC(t *testing.T) {
	tc := newTelemetryCollector(t)
	// Wrong flash size (4MB) fails during checking after MAC is read.
	dev := newMockDevice("11:22:33:44:55:66", nil)
	dev.size = 4 << 20
	c, _ := newCoreWithMock(t, dev, tc)
	c.Sync.Client.Origin = ""

	if err := c.StartRestoreVariant(false, ""); err != nil {
		t.Fatalf("StartRestoreVariant: %v", err)
	}
	st := waitFlashDone(t, c.Flash)
	if st.Stage != "failed" || st.ErrorCode != "flash_size" {
		t.Fatalf("expected flash_size failure, got %+v", st)
	}
	c.Telemetry.Flush(context.Background())

	evs := tc.list()
	if len(evs) == 0 {
		t.Fatal("expected failure telemetry events")
	}
	last := evs[len(evs)-1]
	if last["eventType"] != telemetry.EventInstallFailed || last["errorCode"] != "flash_size" || last["stage"] != "connect" || last["observedDeviceFingerprint"] != wantDeviceFingerprint("112233445566") {
		t.Fatalf("unexpected install_failed event: %+v", last)
	}
	tc.assertNoRawMAC(t, c.StateDir, "112233445566")
}

func TestStartRestoreCancelEmitsInstallCancelled(t *testing.T) {
	tc := newTelemetryCollector(t)
	stateDir := t.TempDir()
	st, err := settings.Open(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Update(func(s *settings.Settings) { s.BackupDir = t.TempDir() }); err != nil {
		t.Fatal(err)
	}
	waiting := make(chan struct{})
	cancelRunner := &stubCancelRunner{waiting: waiting}
	sm := syncer.New(syncer.NewClient("", "0.10.9"))
	fm := flasher.New(cancelRunner)
	c := New("0.10.9", stateDir, st, sm, fm, device.Runner{})
	c.Telemetry = telemetry.New(telemetry.Config{
		StateDir:      stateDir,
		AppVersion:    "0.10.9",
		Origin:        func() string { return tc.srv.URL },
		FlushInterval: 10 * time.Millisecond,
	})
	defer c.Telemetry.Close()

	if err := c.StartRestoreVariant(false, ""); err != nil {
		t.Fatalf("StartRestoreVariant: %v", err)
	}
	<-waiting
	if err := c.CancelRestore(); err != nil {
		t.Fatalf("CancelRestore: %v", err)
	}
	if got := waitFlashDone(t, c.Flash); got.Stage != "cancelled" {
		t.Fatalf("expected cancelled, got %+v", got)
	}
	c.Telemetry.Flush(context.Background())

	evs := tc.list()
	if len(evs) < 2 || evs[len(evs)-1]["eventType"] != telemetry.EventInstallCancelled {
		t.Fatalf("expected install_cancelled, got %+v", evs)
	}
}

type stubCancelRunner struct {
	waiting chan struct{}
}

func (r *stubCancelRunner) Flash(context.Context, device.Request, func(device.Event)) error {
	return nil
}

func (r *stubCancelRunner) Restore(_ context.Context, _ device.Request, on func(device.Event), cancel <-chan struct{}) error {
	on(device.Event{Type: "stage", Stage: "waiting"})
	close(r.waiting)
	<-cancel
	return &device.CodedError{Code: "cancelled", Message: "cancelled"}
}

func TestLocalFileAndBackupSkipReporting(t *testing.T) {
	tc := newTelemetryCollector(t)
	dev := newMockDevice("a1:b2:c3:d4:e5:f6", nil)
	c, _ := newCoreWithMock(t, dev, tc)
	fwPath, _, _ := buildValidESPImage(t, t.TempDir())

	// Arbitrary local .bin file flash -> must skip telemetry.
	if err := c.StartFlashFile(fwPath, "/dev/cu.usbmodem1"); err != nil {
		t.Fatalf("StartFlashFile: %v", err)
	}
	if st := waitFlashDone(t, c.Flash); st.Stage != "done" {
		t.Fatalf("local flash failed: %+v", st)
	}

	// Read-only firmware backup -> must skip telemetry.
	if err := c.StartBackup(); err != nil {
		t.Fatalf("StartBackup: %v", err)
	}
	if st := waitFlashDone(t, c.Flash); st.Stage != "done" {
		t.Fatalf("backup failed: %+v", st)
	}

	c.Telemetry.Flush(context.Background())
	if evs := tc.list(); len(evs) != 0 {
		t.Fatalf("local file flash and read-only backup must emit 0 events, got %+v", evs)
	}
}

func TestReportInstallEventForWirelessOTA(t *testing.T) {
	tc := newTelemetryCollector(t)
	dev := newMockDevice("a1:b2:c3:d4:e5:f6", nil)
	c, libDir := newCoreWithMock(t, dev, tc)
	seedPlay(t, libDir, 88, "community", "wireless-demo")

	dur := int64(9876)
	attID := "wireless_att_0000000000000001"
	c.ReportInstallEvent(InstallEventReport{
		AttemptID:      attID,
		Slug:           "wireless-demo",
		EntrySurface:   telemetry.SurfaceDesktopLibrary,
		ConnectionType: telemetry.ConnOTA,
		EventType:      telemetry.EventInstallClicked,
		DeviceMac:      "DE:AD:BE:EF:00:01",
	})
	c.ReportInstallEvent(InstallEventReport{
		AttemptID:      attID,
		Slug:           "wireless-demo",
		EntrySurface:   telemetry.SurfaceDesktopLibrary,
		ConnectionType: telemetry.ConnOTA,
		EventType:      telemetry.EventFlashVerified,
		DeviceMac:      "DE:AD:BE:EF:00:01",
		DurationMs:     &dur,
	})
	// Duplicate flash_verified for same attemptId -> ignored.
	c.ReportInstallEvent(InstallEventReport{
		AttemptID:      attID,
		Slug:           "wireless-demo",
		EntrySurface:   telemetry.SurfaceDesktopLibrary,
		ConnectionType: telemetry.ConnOTA,
		EventType:      telemetry.EventFlashVerified,
		DurationMs:     &dur,
	})
	c.ReportInstallEvent(InstallEventReport{
		AttemptID:      attID,
		Slug:           "wireless-demo",
		EntrySurface:   telemetry.SurfaceDesktopLibrary,
		ConnectionType: telemetry.ConnOTA,
		EventType:      telemetry.EventInstallSucceeded,
	})
	// Unknown slug -> skipped silently.
	c.ReportInstallEvent(InstallEventReport{
		AttemptID:      "wireless_att_0000000000000002",
		Slug:           "does-not-exist",
		EntrySurface:   telemetry.SurfaceDesktopLibrary,
		ConnectionType: telemetry.ConnOTA,
		EventType:      telemetry.EventInstallClicked,
	})

	c.Telemetry.Flush(context.Background())
	evs := tc.list()
	if len(evs) != 3 {
		t.Fatalf("got %d wireless events, want 3: %+v", len(evs), evs)
	}
	if evs[2]["eventType"] != telemetry.EventInstallSucceeded || evs[2]["observedDeviceFingerprint"] != wantDeviceFingerprint("deadbeef0001") || evs[2]["connectionType"] != telemetry.ConnOTA {
		t.Fatalf("install_succeeded should inherit sticky hashed observedDeviceFingerprint: %+v", evs[2])
	}
	tc.assertNoRawMAC(t, c.StateDir, "deadbeef0001")
}
