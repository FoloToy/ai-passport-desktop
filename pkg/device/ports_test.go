package device

import (
	"context"
	"testing"
)

func TestPortsMergeDuplicatesAndBlockConflictingIdentities(t *testing.T) {
	tests := []struct {
		name     string
		rows     []Candidate
		count    int
		conflict bool
	}{
		{"same identity", []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "abc"}, {Device: "com3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "ABC"}}, 1, false},
		{"different USB device", []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID}, {Device: "COM3", VID: 0xc019, PID: 0xb300}}, 1, true},
		{"different serial", []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "abc"}, {Device: "COM3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "def"}}, 1, true},
		{"distinct ports", []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID}, {Device: "COM4", VID: EspressifVID, PID: USBJTAGPID}}, 2, false},
		{"missing serial then conflict", []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID}, {Device: "COM3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "abc"}, {Device: "COM3", VID: EspressifVID, PID: USBJTAGPID, SerialNumber: "def"}}, 1, true},
		{"Unix case sensitive", []Candidate{{Device: "/dev/cu.A", VID: EspressifVID, PID: USBJTAGPID}, {Device: "/dev/cu.a", VID: EspressifVID, PID: USBJTAGPID}}, 2, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, reverse := range []bool{false, true} {
				rows := append([]Candidate(nil), tt.rows...)
				if reverse {
					for i, j := 0, len(rows)-1; i < j; i, j = i+1, j-1 {
						rows[i], rows[j] = rows[j], rows[i]
					}
				}
				r := Runner{List: func() ([]Candidate, error) { return rows, nil }}
				ports, err := r.Ports(t.Context())
				if err != nil || len(ports) != tt.count || ports[0].Conflict != tt.conflict {
					t.Fatalf("ports=%+v error=%v", ports, err)
				}
				if tt.conflict && ports[0].Recommended {
					t.Fatal("conflict must not be recommended")
				}
			}
		})
	}
}

func TestFlashRechecksConflictBeforeOpeningPort(t *testing.T) {
	rows := []Candidate{{Device: "COM3", VID: EspressifVID, PID: USBJTAGPID}}
	connected := false
	r := Runner{List: func() ([]Candidate, error) { return rows, nil }, Connect: func(string, string, int, func(string)) (Device, error) { connected = true; return newFake(), nil }}
	ports, err := r.Ports(t.Context())
	if err != nil || ports[0].Conflict {
		t.Fatal("initial selection should be available")
	}
	rows = append(rows, Candidate{Device: "com3", VID: 0xc019, PID: 0xb300})
	err = r.Flash(context.Background(), Request{Port: "COM3"}, func(Event) {})
	if codeOf(err) != "port_conflict" || connected {
		t.Fatalf("must reject before connecting: %v connected=%v", err, connected)
	}
	rows = rows[:1]
	if err = r.checkPort("com3"); err != nil {
		t.Fatalf("reconnect cleared conflict: %v", err)
	}
}
