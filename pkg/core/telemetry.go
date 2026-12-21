package core

import (
	"sync"

	"github.com/FoloToy/ai-passport-desktop/pkg/flasher"
	"github.com/FoloToy/ai-passport-desktop/pkg/library"
	"github.com/FoloToy/ai-passport-desktop/pkg/telemetry"
)

// InstallEventReport carries one frontend-initiated install lifecycle event
// (such as wireless OTA over BLE/Wi-Fi).
type InstallEventReport struct {
	AttemptID      string `json:"attemptId"`
	Slug           string `json:"slug,omitempty"`
	EntrySurface   string `json:"entrySurface"`
	ConnectionType string `json:"connectionType"`
	EventType      string `json:"eventType"`
	DeviceMac      string `json:"deviceMac,omitempty"`
	Stage          string `json:"stage,omitempty"`
	ErrorCode      string `json:"errorCode,omitempty"`
	DurationMs     *int64 `json:"durationMs,omitempty"`
}

// ReportInstallEvent records an install lifecycle event from the UI (for example
// wireless OTA installs managed by RecoveryClient). It never fails or blocks.
func (c *Core) ReportInstallEvent(in InstallEventReport) {
	if c == nil || c.Telemetry == nil {
		return
	}
	var target telemetry.Target
	surface := telemetry.NormalizeSurface(in.EntrySurface)
	if surface == telemetry.SurfaceDefaultRestore {
		target = telemetry.TargetForDefaultRestore(in.ConnectionType)
	} else {
		if in.Slug == "" {
			return
		}
		p, err := c.Play(in.Slug)
		if err != nil || p == nil {
			return
		}
		var ok bool
		target, ok = telemetry.TargetForPlay(surface, in.ConnectionType, int64(p.ID), p.Source, p.Slug)
		if !ok {
			return
		}
	}
	var opts []telemetry.EventOption
	if in.DeviceMac != "" {
		opts = append(opts, telemetry.WithDeviceMAC(in.DeviceMac))
	}
	if in.Stage != "" {
		opts = append(opts, telemetry.WithStage(in.Stage))
	}
	if in.ErrorCode != "" {
		opts = append(opts, telemetry.WithErrorCode(in.ErrorCode))
	}
	if in.DurationMs != nil {
		opts = append(opts, telemetry.WithDuration(*in.DurationMs))
	}
	c.Telemetry.EmitAttemptEvent(in.AttemptID, target, in.EventType, opts...)
}

func (c *Core) playFlashObserver(p *library.Play) func(flasher.ProgressEvent) {
	if c == nil || c.Telemetry == nil || p == nil {
		return nil
	}
	target, ok := telemetry.TargetForPlay(telemetry.SurfaceDesktopLibrary, telemetry.ConnSerial, int64(p.ID), p.Source, p.Slug)
	if !ok {
		return nil
	}
	att := c.Telemetry.NewAttempt(target)
	if att == nil {
		return nil
	}
	return newSerialObserver(att, false)
}

func (c *Core) restoreObserver() func(flasher.ProgressEvent) {
	if c == nil || c.Telemetry == nil {
		return nil
	}
	att := c.Telemetry.NewAttempt(telemetry.TargetForDefaultRestore(telemetry.ConnSerial))
	if att == nil {
		return nil
	}
	return newSerialObserver(att, true)
}

func newSerialObserver(att *telemetry.Attempt, isRestore bool) func(flasher.ProgressEvent) {
	var mu sync.Mutex
	verifiedPending := false

	return func(ev flasher.ProgressEvent) {
		mu.Lock()
		defer mu.Unlock()

		switch ev.Event {
		case "started":
			att.Emit(telemetry.EventInstallClicked)
			if !isRestore {
				// Serial port is already chosen when StartFlash begins.
				att.Emit(telemetry.EventDeviceSelected)
			}
		case "firmware_ready":
			att.Emit(telemetry.EventFirmwareReady)
		case "device_event":
			de := ev.Device
			if de.MAC != "" {
				att.SetDeviceMAC(de.MAC)
			}
			switch de.Type {
			case "identified":
				att.Emit(telemetry.EventBootloaderReady)
			case "stage":
				switch de.Stage {
				case "connecting":
					if isRestore {
						att.Emit(telemetry.EventDeviceSelected)
					}
				case "backup":
					if isRestore {
						// In restore.go, reaching backup means default firmware was resolved/verified.
						att.Emit(telemetry.EventFirmwareReady)
					}
				case "writing":
					att.MarkFlashStarted()
					att.Emit(telemetry.EventFlashStarted)
				case "verifying":
					verifiedPending = true
				case "resetting":
					if verifiedPending {
						verifiedPending = false
						att.Emit(telemetry.EventFlashVerified, telemetry.WithDuration(att.FlashDurationMs()))
					}
					att.Emit(telemetry.EventRestartRequested)
				}
			}
		case "done":
			att.Emit(telemetry.EventInstallSucceeded)
		case "cancelled":
			var opts []telemetry.EventOption
			if st := mapFailureStage(ev.Stage, isRestore); st != "" {
				opts = append(opts, telemetry.WithStage(st))
			}
			att.Emit(telemetry.EventInstallCancelled, opts...)
		case "failed":
			var opts []telemetry.EventOption
			if st := mapFailureStage(ev.Stage, isRestore); st != "" {
				opts = append(opts, telemetry.WithStage(st))
			}
			code := ev.ErrorCode
			if code == "" {
				code = "unknown"
			}
			opts = append(opts, telemetry.WithErrorCode(code))
			att.Emit(telemetry.EventInstallFailed, opts...)
		}
	}
}

func mapFailureStage(stage string, isRestore bool) string {
	switch stage {
	case "checking":
		if !isRestore {
			return "verify"
		}
		return "connect"
	case "preparing", "waiting", "connecting":
		return "connect"
	case "downloading":
		return "download"
	case "backup":
		return "verify"
	case "writing":
		return "write"
	case "verifying", "cardid":
		return "verify"
	case "resetting":
		return "restart"
	default:
		return telemetry.NormalizeStage(stage)
	}
}
