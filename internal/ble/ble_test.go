package ble

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

type fakeRadio struct {
	mu      sync.Mutex
	adverts []Advert
	p       *fakePeripheral
	periphs map[string]*fakePeripheral
	gone    func()
	gones   map[string]func()
}

func (f *fakeRadio) Enable() error { return nil }

func (f *fakeRadio) Scan(ctx context.Context, found func(Advert)) error {
	for _, a := range f.adverts {
		found(a)
	}
	<-ctx.Done()
	return nil
}

func (f *fakeRadio) Connect(_ context.Context, id string, gone func()) (Peripheral, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.periphs != nil {
		p, ok := f.periphs[id]
		if !ok {
			return nil, ErrUnknownDevice
		}
		if f.gones == nil {
			f.gones = map[string]func(){}
		}
		f.gones[id] = gone
		return p, nil
	}
	if id != "dev1" {
		return nil, ErrUnknownDevice
	}
	f.gone = gone
	return f.p, nil
}

type fakePeripheral struct {
	mu     sync.Mutex
	writes [][]byte
	notify func([]byte)
	closed bool
}

func (p *fakePeripheral) Services() []string { return []string{"0000fff0-0000-1000-8000-00805f9b34fb"} }
func (p *fakePeripheral) MTU() int           { return 185 }
func (p *fakePeripheral) Read(service, char string) ([]byte, error) {
	return []byte("AIPR"), nil
}
func (p *fakePeripheral) Write(service, char string, data []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.writes = append(p.writes, data)
	if p.notify != nil {
		go p.notify(append([]byte{0xAC}, data...))
	}
	return nil
}
func (p *fakePeripheral) Subscribe(service, char string, fn func([]byte)) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.notify = fn
	return nil
}
func (p *fakePeripheral) Close() error { p.closed = true; return nil }

func call(t *testing.T, b *Bridge, method, op string, body any, out any) int {
	t.Helper()
	var rd *bytes.Reader
	if body != nil {
		j, _ := json.Marshal(body)
		rd = bytes.NewReader(j)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, "/api/ble/"+op, rd)
	w := httptest.NewRecorder()
	b.ServeHTTP(w, req)
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatalf("%s: %v (%s)", op, err, w.Body.String())
		}
	}
	return w.Code
}

func TestScanConnectWriteNotify(t *testing.T) {
	radio := &fakeRadio{
		adverts: []Advert{
			{ID: "dev1", RSSI: -60, Services: []string{"0000FFF0-0000-1000-8000-00805F9B34FB"}},
			{ID: "dev1", Name: "AI-PASSPORT-OTA-A1B2C3D4E5F6"},
		},
		p: &fakePeripheral{},
	}
	b := New(radio)
	if code := call(t, b, "POST", "scan", map[string]any{"seconds": 5}, nil); code != 200 {
		t.Fatal("scan", code)
	}
	var devs struct {
		Scanning bool     `json:"scanning"`
		Devices  []Advert `json:"devices"`
	}
	deadline := time.Now().Add(2 * time.Second)
	for len(devs.Devices) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		call(t, b, "GET", "devices", nil, &devs)
	}
	if len(devs.Devices) != 1 || devs.Devices[0].Name != "AI-PASSPORT-OTA-A1B2C3D4E5F6" || devs.Devices[0].RSSI != -60 ||
		devs.Devices[0].Services[0] != "0000fff0-0000-1000-8000-00805f9b34fb" || !devs.Scanning {
		t.Fatalf("merged advert: %+v", devs)
	}

	var c struct {
		Conn     int      `json:"conn"`
		Name     string   `json:"name"`
		MTU      int      `json:"mtu"`
		Services []string `json:"services"`
	}
	if code := call(t, b, "POST", "connect", map[string]any{"id": "dev1"}, &c); code != 200 || c.Conn == 0 || c.MTU != 185 || c.Name == "" {
		t.Fatalf("connect %d %+v", code, c)
	}
	var rd struct{ Data string }
	call(t, b, "POST", "read", map[string]any{"conn": c.Conn, "service": "x", "char": "y"}, &rd)
	if got, _ := base64.StdEncoding.DecodeString(rd.Data); string(got) != "AIPR" {
		t.Fatalf("read %q", rd.Data)
	}
	if code := call(t, b, "POST", "subscribe", map[string]any{"conn": c.Conn, "service": "S", "char": "C"}, nil); code != 200 {
		t.Fatal("subscribe", code)
	}
	enc := base64.StdEncoding.EncodeToString
	if code := call(t, b, "POST", "write", map[string]any{"conn": c.Conn, "service": "s", "char": "c", "data": []string{enc([]byte{1}), enc([]byte{2})}}, nil); code != 200 {
		t.Fatal("write", code)
	}
	var ev struct {
		Events []struct {
			Seq     int    `json:"seq"`
			Service string `json:"service"`
			Data    []byte `json:"data"`
		} `json:"events"`
		Connected bool `json:"connected"`
	}
	after := 0
	got := [][]byte{}
	for len(got) < 2 {
		call(t, b, "POST", "events", map[string]any{"conn": c.Conn, "after": after, "wait": 2}, &ev)
		if !ev.Connected || len(ev.Events) == 0 {
			t.Fatalf("events %+v", ev)
		}
		for _, e := range ev.Events {
			after = e.Seq
			if e.Service != "s" {
				t.Fatalf("service %q", e.Service)
			}
			got = append(got, e.Data)
		}
	}
	if len(got) != 2 || got[0][0] != 0xAC {
		t.Fatalf("notifications %v", got)
	}

	// The device drops the link: waiting readers wake up and see it.
	go func() { time.Sleep(50 * time.Millisecond); radio.gone() }()
	call(t, b, "POST", "events", map[string]any{"conn": c.Conn, "after": after, "wait": 5}, &ev)
	if ev.Connected {
		t.Fatal("still connected after the link dropped")
	}
	var e struct{ Code string }
	if code := call(t, b, "POST", "write", map[string]any{"conn": c.Conn, "service": "s", "char": "c", "data": []string{enc([]byte{3})}}, &e); code != 400 || e.Code != CodeGone {
		t.Fatalf("write after drop: %d %+v", code, e)
	}
	call(t, b, "POST", "close", map[string]any{"conn": c.Conn}, nil)
	if !radio.p.closed {
		t.Fatal("peripheral not closed")
	}
}

func TestUnknownDeviceAndNoRadio(t *testing.T) {
	b := New(&fakeRadio{p: &fakePeripheral{}})
	var e struct{ Code string }
	if code := call(t, b, "POST", "connect", map[string]any{"id": "nope"}, &e); code != 400 || e.Code != CodeNotFound {
		t.Fatalf("%d %+v", code, e)
	}
	none := New(nil)
	if code := call(t, none, "POST", "scan", map[string]any{}, &e); code != 400 || e.Code != CodeUnavailable {
		t.Fatalf("%d %+v", code, e)
	}
	var st map[string]any
	call(t, none, "GET", "state", nil, &st)
	if st["supported"] != false {
		t.Fatalf("%v", st)
	}
}

func TestMultipleSimultaneousConnections(t *testing.T) {
	p1 := &fakePeripheral{}
	p2 := &fakePeripheral{}
	radio := &fakeRadio{
		adverts: []Advert{
			{ID: "pad-1", Name: "Passport-0001", RSSI: -50, Services: []string{"97c10001-46f9-4b71-b6df-0c6cde4117a0"}},
			{ID: "pad-2", Name: "Passport-0002", RSSI: -55, Services: []string{"97c10001-46f9-4b71-b6df-0c6cde4117a0"}},
		},
		periphs: map[string]*fakePeripheral{"pad-1": p1, "pad-2": p2},
	}
	b := New(radio)
	defer b.Close()
	if code := call(t, b, "POST", "scan", map[string]any{"seconds": 5}, nil); code != 200 {
		t.Fatal("scan", code)
	}
	time.Sleep(30 * time.Millisecond)

	var c1, c2 struct {
		Conn int    `json:"conn"`
		Name string `json:"name"`
	}
	if code := call(t, b, "POST", "connect", map[string]any{"id": "pad-1"}, &c1); code != 200 || c1.Conn == 0 {
		t.Fatalf("connect pad-1: %d %+v", code, c1)
	}
	if code := call(t, b, "POST", "connect", map[string]any{"id": "pad-2"}, &c2); code != 200 || c2.Conn == 0 || c2.Conn == c1.Conn {
		t.Fatalf("connect pad-2: %d %+v", code, c2)
	}
	if p1.closed || p2.closed {
		t.Fatal("connecting pad-2 must not close pad-1")
	}
	enc := base64.StdEncoding.EncodeToString
	if code := call(t, b, "POST", "write", map[string]any{"conn": c1.Conn, "service": "s", "char": "c", "data": []string{enc([]byte{1, 1, 1})}}, nil); code != 200 {
		t.Fatalf("write pad-1 failed: %d", code)
	}
	if code := call(t, b, "POST", "write", map[string]any{"conn": c2.Conn, "service": "s", "char": "c", "data": []string{enc([]byte{1, 1, 2})}}, nil); code != 200 {
		t.Fatalf("write pad-2 failed: %d", code)
	}
	if len(p1.writes) != 1 || len(p2.writes) != 1 {
		t.Fatalf("expected writes on both pads: p1=%d p2=%d", len(p1.writes), len(p2.writes))
	}
	call(t, b, "POST", "close", map[string]any{"conn": c1.Conn}, nil)
	if !p1.closed || p2.closed {
		t.Fatalf("closing pad-1 should leave pad-2 open: p1=%v p2=%v", p1.closed, p2.closed)
	}
}

type toggleRadio struct {
	mu          sync.Mutex
	btOn        bool
	enableCalls int
	resetCalls  int
	scanDrop    chan error
	adverts     []Advert
}

func (r *toggleRadio) Enable() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.enableCalls++
	if !r.btOn {
		return errors.New("bluetooth is powered off")
	}
	return nil
}

func (r *toggleRadio) Reset() {
	r.mu.Lock()
	r.resetCalls++
	r.mu.Unlock()
}

func (r *toggleRadio) Scan(ctx context.Context, found func(Advert)) error {
	r.mu.Lock()
	adverts := append([]Advert(nil), r.adverts...)
	drop := r.scanDrop
	r.mu.Unlock()
	for _, a := range adverts {
		found(a)
	}
	select {
	case <-ctx.Done():
		return nil
	case err := <-drop:
		return err
	}
}

func (r *toggleRadio) Connect(_ context.Context, _ string, _ func()) (Peripheral, error) {
	return nil, ErrUnknownDevice
}

func TestBluetoothMidSessionToggleRecovery(t *testing.T) {
	radio := &toggleRadio{
		btOn:     true,
		scanDrop: make(chan error, 1),
		adverts:  []Advert{{ID: "d1", Name: "AI-PASSPORT-OTA-a1b2c3d4e5f6", RSSI: -55, Services: []string{"0000fff0-0000-1000-8000-00805f9b34fb"}}},
	}
	b := New(radio)
	defer b.Close()

	// 1. Initial scan succeeds and finds a device.
	if code := call(t, b, "POST", "scan", map[string]any{"seconds": 10}, nil); code != 200 {
		t.Fatalf("initial scan: %d", code)
	}
	time.Sleep(30 * time.Millisecond)

	// 2. User turns Bluetooth OFF mid-session -> Scan returns an error while not cancelled.
	radio.mu.Lock()
	radio.btOn = false
	radio.mu.Unlock()
	radio.scanDrop <- errors.New("bluetooth adapter powered off")

	var devs struct {
		Scanning  bool     `json:"scanning"`
		ScanError string   `json:"scanError"`
		Devices   []Advert `json:"devices"`
	}
	deadline := time.Now().Add(2 * time.Second)
	for devs.ScanError == "" && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
		call(t, b, "GET", "devices", nil, &devs)
	}
	if devs.ScanError == "" || devs.Scanning || len(devs.Devices) != 0 {
		t.Fatalf("expected scanError & cleared devices after BT off, got %+v", devs)
	}
	var st map[string]any
	call(t, b, "GET", "state", nil, &st)
	if st["ready"] != false || st["scanError"] != "bluetooth adapter powered off" {
		t.Fatalf("unexpected state after BT off: %+v", st)
	}
	radio.mu.Lock()
	resets := radio.resetCalls
	radio.mu.Unlock()
	if resets != 1 {
		t.Fatalf("expected radio.Reset() once, got %d", resets)
	}

	// 3. Attempting to scan while still OFF returns ble_unavailable.
	var errResp struct{ Code string }
	if code := call(t, b, "POST", "scan", map[string]any{"seconds": 10}, &errResp); code != 400 || errResp.Code != CodeUnavailable {
		t.Fatalf("scan while BT off: %d %+v", code, errResp)
	}

	// 4. User turns Bluetooth back ON -> forced scan immediately re-enables adapter and clears scanError!
	radio.mu.Lock()
	radio.btOn = true
	radio.scanDrop = make(chan error, 1)
	radio.mu.Unlock()
	if code := call(t, b, "POST", "scan", map[string]any{"seconds": 10, "force": true}, nil); code != 200 {
		t.Fatalf("recovery scan after BT on: %d", code)
	}
	time.Sleep(30 * time.Millisecond)
	devs = struct {
		Scanning  bool     `json:"scanning"`
		ScanError string   `json:"scanError"`
		Devices   []Advert `json:"devices"`
	}{}
	call(t, b, "GET", "devices", nil, &devs)
	if devs.ScanError != "" || !devs.Scanning || len(devs.Devices) != 1 {
		t.Fatalf("expected clean recovery after BT on, got %+v", devs)
	}
}
