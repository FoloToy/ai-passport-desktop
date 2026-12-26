package device

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/FoloToy/ai-passport-desktop/pkg/esp"
	"github.com/FoloToy/ai-passport-desktop/pkg/factory"
	"github.com/FoloToy/ai-passport-desktop/pkg/firmware"
)

const (
	chipIDESP32C3 = 0x0005 // ESP image extended header chip_id for ESP32-C3
	maxImage      = 8 << 20
	defaultBaud   = 460800
	imageHeader   = 24 // 8-byte image header + 16-byte extended header
)

// flashSizesOK are the flash sizes a play image may be written to.
var flashSizesOK = map[int]bool{8 << 20: true, 16 << 20: true, 32 << 20: true}

// validateImage checks the image before the serial port is touched.
func validateImage(req Request) ([]byte, error) {
	f, err := os.Open(req.Image)
	if err != nil {
		return nil, coded("image", "%v", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxImage+1))
	if err != nil {
		return nil, coded("image", "%v", err)
	}
	if len(data) == 0 {
		return nil, coded("image", "Firmware file is empty")
	}
	if len(data) > maxImage {
		return nil, coded("image", "Firmware is larger than the 8 MB AI Passport flash")
	}
	if req.Size != 0 && int64(len(data)) != req.Size {
		return nil, coded("checksum", "Firmware size does not match the catalog")
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != strings.ToLower(req.SHA256) {
		return nil, coded("checksum", "Firmware SHA-256 mismatch")
	}
	if len(data) < 16 || data[0] != 0xE9 {
		return nil, coded("image", "Not an ESP firmware image")
	}
	if chip := binary.LittleEndian.Uint16(data[12:14]); chip != chipIDESP32C3 {
		return nil, coded("image_chip", "Firmware is not built for ESP32-C3 (chip id 0x%04x)", chip)
	}
	if err := checkBootloader(data[:min(len(data), 0x8000)]); err != nil {
		return nil, coded("image", "%v", err)
	}
	return data, nil
}

// checkBootloader verifies the checksum of the bootloader image at the start of a
// merged image, as esptool's LoadFirmwareImage does.
func checkBootloader(b []byte) error {
	if len(b) < imageHeader {
		return fmt.Errorf("bootloader image is truncated")
	}
	pos, sum := imageHeader, byte(0xEF)
	for i := range int(b[1]) {
		if pos+8 > len(b) {
			return fmt.Errorf("bootloader segment %d is truncated", i)
		}
		n := int(binary.LittleEndian.Uint32(b[pos+4:]))
		pos += 8
		if n > len(b)-pos {
			return fmt.Errorf("bootloader segment %d is truncated", i)
		}
		for _, c := range b[pos : pos+n] {
			sum ^= c
		}
		pos += n
	}
	pos += 15 - pos%16 // the checksum is the last byte of a 16-byte aligned block
	if pos >= len(b) {
		return fmt.Errorf("bootloader checksum is missing")
	}
	if b[pos] != sum {
		return fmt.Errorf("bootloader checksum mismatch")
	}
	return nil
}

func flashImage(ctx context.Context, connect Connector, req Request, on func(Event)) error {
	var data []byte
	var multiSegs []esp.Segment
	var zipLog string
	if req.ExpectMAC == "" && firmware.IsZipPathOrMagic(req.Image) {
		pkg, err := firmware.ReadZipFile(req.Image, firmware.Expect{Size: req.Size, SHA256: req.SHA256})
		if err != nil {
			code := "image"
			if errors.Is(err, firmware.ErrChecksum) || errors.Is(err, firmware.ErrSize) {
				code = "checksum"
			} else if errors.Is(err, firmware.ErrWrongChip) {
				code = "image_chip"
			}
			return coded(code, "%v", err)
		}
		if pkg.IsSingleMerged() {
			data = pkg.Segments[0].Data
			zipLog = fmt.Sprintf("Unpacked ZIP firmware: %s (merged image @ 0x0)", pkg.Segments[0].Name)
		} else {
			parts := make([]string, 0, len(pkg.Segments))
			for _, seg := range pkg.Segments {
				multiSegs = append(multiSegs, esp.Segment{Offset: seg.Address, Data: seg.Data})
				parts = append(parts, fmt.Sprintf("0x%x %s", seg.Address, seg.Name))
			}
			zipLog = fmt.Sprintf("Unpacked ZIP firmware (%d segments): %s", len(multiSegs), strings.Join(parts, ", "))
		}
	} else {
		var err error
		data, err = validateImage(req)
		if err != nil {
			return err
		}
	}
	log := func(s string) { on(Event{Type: "log", Message: clip(s)}) }
	if zipLog != "" {
		log(zipLog)
	}
	on(Event{Type: "stage", Stage: "connecting"})
	d, err := connect(req.Port, "default-reset", 4, log)
	if permissionDenied(err) {
		return permissionError(req.Port)
	}
	if err != nil {
		return coded("connect", "%v", err)
	}
	defer d.Close()
	defer closeOnDone(ctx, d)()

	chip, err := d.Chip()
	if err != nil {
		return coded("connect", "%v", err)
	}
	if !isESP32C3(chip) {
		return coded("wrong_chip", "Detected %s; AI Passport uses ESP32-C3", chip)
	}
	secureBoot, encryption, err := d.Security()
	if err != nil {
		return coded("secure", "Could not confirm the security settings: %v", err)
	}
	if secureBoot || encryption {
		return coded("secure", "Secure Boot or Flash Encryption is enabled on this device")
	}
	mac, err := d.MAC()
	if err != nil {
		if req.ExpectMAC != "" {
			return coded("connect", "%v", err)
		}
		mac = ""
	}
	baud := req.Baud
	if baud == 0 {
		baud = defaultBaud
	}
	size, err := d.Prepare(baud)
	if err != nil {
		return coded("connect", "%v", err)
	}
	if !flashSizesOK[size] {
		return coded("flash_size", "Flash size %s is smaller than the 8 MB AI Passport flash", orUnknown(esp.SizeName(size)))
	}
	on(Event{Type: "identified", Chip: chip, MAC: mac, Flash: esp.SizeName(size)})
	if req.ExpectMAC != "" {
		if compactMAC(mac) != compactMAC(req.ExpectMAC) {
			return coded("wrong_device", "This backup belongs to %s, but the connected device is %s", req.ExpectMAC, mac)
		}
		if len(data) != size {
			return coded("image", "The backup is %d bytes but the device flash is %d bytes", len(data), size)
		}
	}
	if len(multiSegs) > 0 {
		for _, seg := range multiSegs {
			if seg.Offset+len(seg.Data) > size {
				return coded("image", "Firmware segment at 0x%x exceeds the %s device flash", seg.Offset, orUnknown(esp.SizeName(size)))
			}
		}
		backupCardIDSegments(d, multiSegs, mac, req.BackupDir, on)
		on(Event{Type: "stage", Stage: "writing"})
		if err = d.Write(multiSegs, percent(on)); err != nil {
			return coded("write", "Write failed: %v", err)
		}
		on(Event{Type: "stage", Stage: "verifying"})
		if err = verify(d, multiSegs); err != nil {
			return coded("write", "%v", err)
		}
	} else {
		if len(data) > size {
			return coded("image", "Firmware is %d bytes but the device flash is %d bytes", len(data), size)
		}
		// When flashing a community play (not a full-flash backup) onto a device that already
		// has Passport-Play-Installer resident at 0x6C0000, preserve the bootloader hook and
		// resident Play Installer and vault/restore legacy_cardid via 0x6B4000 automatically.
		var usbPlan *firmware.USBPlan
		if req.ExpectMAC == "" {
			if candidate := firmware.BuildUSBPlan(data); candidate != nil && hasResidentInstaller(d) {
				usbPlan = candidate
			}
		}

		if usbPlan != nil {
			curCardID, _ := d.Read(CardIDOffset, CardIDSize, nil)
			if usbPlan.VaultIdentity && len(curCardID) == CardIDSize && firmware.ReadCardID(curCardID) != nil {
				log("Vaulting device identity to 0x6B4000…")
				vaultSeg := []esp.Segment{{Offset: firmware.IDVaultStart, Data: curCardID}}
				if err = d.Write(vaultSeg, nil); err != nil {
					return coded("write", "Vault write failed: %v", err)
				}
				if err = verify(d, vaultSeg); err != nil {
					return coded("write", "%v", err)
				}
			}
			segs := make([]esp.Segment, 0, len(usbPlan.Segments)+2)
			for _, s := range usbPlan.Segments {
				segs = append(segs, esp.Segment{Offset: s.Offset, Data: s.Data})
			}
			segs = append(segs, factory.BootMarkerCleanupSegments()...)
			sort.Slice(segs, func(i, k int) bool { return segs[i].Offset < segs[k].Offset })
			log(fmt.Sprintf("Resident wireless installer detected — preserving installer while writing play (%d segments, clearing boot markers)", len(segs)))
			on(Event{Type: "stage", Stage: "writing"})
			if err = d.Write(segs, percent(on)); err != nil {
				return coded("write", "Write failed: %v", err)
			}
			on(Event{Type: "stage", Stage: "verifying"})
			if err = verify(d, segs); err != nil {
				return coded("write", "%v", err)
			}
			if !usbPlan.VaultIdentity && (len(curCardID) != CardIDSize || firmware.ReadCardID(curCardID) == nil) {
				if vaultBytes, rerr := d.Read(firmware.IDVaultStart, firmware.IDVaultSize, nil); rerr == nil && len(vaultBytes) == firmware.IDVaultSize && firmware.ReadCardID(vaultBytes) != nil {
					log("Restoring device identity from 0x6B4000 to 0x356000…")
					restoreSeg := []esp.Segment{{Offset: CardIDOffset, Data: vaultBytes}}
					if err = d.Write(restoreSeg, nil); err != nil {
						return coded("write", "Identity restore failed: %v", err)
					}
					if err = verify(d, restoreSeg); err != nil {
						return coded("write", "%v", err)
					}
				}
			}
		} else {
			backupCardID(d, data, mac, req.BackupDir, on)

			on(Event{Type: "stage", Stage: "writing"})
			if err = d.Write([]esp.Segment{{Offset: 0, Data: data}}, percent(on)); err != nil {
				return coded("write", "Write failed: %v", err)
			}
			on(Event{Type: "stage", Stage: "verifying"})
			if err = verify(d, []esp.Segment{{Offset: 0, Data: data}}); err != nil {
				return coded("write", "%v", err)
			}
		}
	}
	on(Event{Type: "progress", Percent: 100})
	on(Event{Type: "stage", Stage: "resetting"})
	restarted := d.Reset() == nil
	if !restarted {
		log("The device did not restart by itself; unplug and replug USB")
	}
	on(Event{Type: "complete", MAC: mac, Restarted: restarted})
	return nil
}

// hasResidentInstaller reports whether the Wireless Installer is already resident at 0x6C0000.
func hasResidentInstaller(d Device) bool {
	head, err := d.Read(firmware.RecoveryOffset, 512, nil)
	if err != nil || len(head) < 128 || head[0] != 0xE9 {
		return false
	}
	return bytes.Contains(head, []byte("Passport-Wireless-Installer")) ||
		bytes.Contains(head, []byte("Passport-Play-Installer")) ||
		bytes.Contains(head, []byte("AI-Passport-Recovery"))
}

// verify compares each segment with an MD5 the chip computes.
func verify(d Device, segs []esp.Segment) error {
	for _, s := range segs {
		got, err := d.MD5(s.Offset, len(s.Data))
		if err != nil {
			return fmt.Errorf("verify at 0x%x: %v", s.Offset, err)
		}
		want := md5.Sum(s.Data)
		if !strings.EqualFold(got, hex.EncodeToString(want[:])) {
			return fmt.Errorf("verify at 0x%x failed: the flash does not match", s.Offset)
		}
	}
	return nil
}

// backupCardID keeps a copy of the device identity area before a play image overwrites
// it. Community images are merged from 0x0; ones longer than 0x356000 overwrite cardid
// (the device's SN and keys). The copy lets FoloToy recover the identity later.
func backupCardID(d Device, data []byte, mac, dir string, on func(Event)) {
	backupCardIDSegments(d, []esp.Segment{{Offset: 0, Data: data}}, mac, dir, on)
}

func backupCardIDSegments(d Device, segs []esp.Segment, mac, dir string, on func(Event)) {
	if dir == "" {
		return
	}
	cardStart := CardIDOffset
	cardEnd := CardIDOffset + CardIDSize
	var overlapping []esp.Segment
	for _, seg := range segs {
		if seg.Offset < cardEnd && seg.Offset+len(seg.Data) > cardStart {
			overlapping = append(overlapping, seg)
		}
	}
	if len(overlapping) == 0 {
		return
	}
	current, err := d.Read(CardIDOffset, CardIDSize, nil)
	if err != nil {
		on(Event{Type: "log", Message: clip("Could not back up cardid: " + err.Error())})
		return
	}
	status := cardIDStatus(current)
	unchanged := false
	if len(overlapping) == 1 {
		seg := overlapping[0]
		if seg.Offset <= cardStart && seg.Offset+len(seg.Data) >= cardEnd {
			unchanged = bytes.Equal(seg.Data[cardStart-seg.Offset:cardEnd-seg.Offset], current)
		}
	}
	on(Event{Type: "cardid", Status: status, Overwrite: !unchanged})
	if status == "blank_ff" || status == "blank_00" || unchanged {
		return
	}
	macFolder := strings.ReplaceAll(mac, ":", "")
	if macFolder == "" {
		macFolder = "unknown"
	}
	folder := filepath.Join(dir, "cardid", macFolder)
	if err = os.MkdirAll(folder, 0o755); err != nil {
		on(Event{Type: "log", Message: clip("Could not back up cardid: " + err.Error())})
		return
	}
	sum := sha256.Sum256(current)
	target := filepath.Join(folder, hex.EncodeToString(sum[:])[:16]+".bin")
	if _, err = os.Stat(target); err != nil {
		tmp := strings.TrimSuffix(target, ".bin") + ".tmp"
		if err = os.WriteFile(tmp, current, 0o644); err == nil {
			err = os.Rename(tmp, target)
		}
		if err != nil {
			on(Event{Type: "log", Message: clip("Could not back up cardid: " + err.Error())})
			return
		}
	}
	on(Event{Type: "log", Message: clip("cardid backed up to " + target)})
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 2000 {
		return s[:2000]
	}
	return s
}

// compactMAC lowercases a MAC and drops separators.
func compactMAC(mac string) string {
	return strings.ToLower(strings.NewReplacer(":", "", "-", "").Replace(mac))
}
