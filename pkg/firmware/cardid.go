package firmware

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"regexp"
	"strings"
)

// CardIDNamespace is the ESP-IDF NVS namespace holding device identity strings.
const CardIDNamespace = "folotoy-key"

const (
	nvsPage       = 4096
	nvsEntry      = 32
	nvsFirstEntry = 64
	nvsEntries    = 126
	nvsPageActive = 0xFFFFFFFE
	nvsPageFull   = 0xFFFFFFFC
	nvsVersion    = 0xFE
	nvsTypeU8     = 0x01
	nvsTypeStr    = 0x21
	cardIDSize    = 0x4000
)

var (
	cardIDSNPattern = regexp.MustCompile(`^[0-9a-f]{12}$`)
	nvsCRCTable     [256]uint32
)

func init() {
	for n := range 256 {
		c := uint32(n)
		for range 8 {
			if c&1 != 0 {
				c = 0xEDB88320 ^ (c >> 1)
			} else {
				c >>= 1
			}
		}
		nvsCRCTable[n] = c
	}
}

// nvsCRC computes ESP-IDF's NVS CRC32 (esp_rom_crc32_le(0xFFFFFFFF, ...)):
// register starts at 0, result inverted.
func nvsCRC(b []byte) uint32 {
	var c uint32
	for _, v := range b {
		c = nvsCRCTable[(c^uint32(v))&0xFF] ^ (c >> 8)
	}
	return c ^ 0xFFFFFFFF
}

func nvsEntryCRC(e []byte) uint32 {
	var buf [28]byte
	copy(buf[:4], e[:4])
	copy(buf[4:], e[8:32])
	return nvsCRC(buf[:])
}

func nvsEntryState(page []byte, i int) byte {
	return (page[32+(i>>2)] >> ((i % 4) * 2)) & 3
}

// ReadCardID parses the `folotoy-key` string entries from a 16 KiB cardid / id_vault
// ESP-IDF NVS partition, returning nil when the partition is blank or damaged.
func ReadCardID(part []byte) map[string]string {
	if len(part) != cardIDSize {
		return nil
	}
	type item struct {
		ns    byte
		key   string
		u8val byte
		str   string
		isStr bool
	}
	var entries []item
	for p := 0; p < len(part); p += nvsPage {
		page := part[p : p+nvsPage]
		state := binary.LittleEndian.Uint32(page[0:4])
		if state != nvsPageActive && state != nvsPageFull {
			continue
		}
		if binary.LittleEndian.Uint32(page[28:32]) != nvsCRC(page[4:28]) {
			continue
		}
		for i := 0; i < nvsEntries; {
			if nvsEntryState(page, i) != 2 {
				i++
				continue
			}
			e := page[nvsFirstEntry+i*nvsEntry : nvsFirstEntry+(i+1)*nvsEntry]
			span := int(e[2])
			if span == 0 || i+span > nvsEntries || binary.LittleEndian.Uint32(e[4:8]) != nvsEntryCRC(e) {
				return nil
			}
			rawKey := e[8:24]
			if nul := bytes.IndexByte(rawKey, 0); nul >= 0 {
				rawKey = rawKey[:nul]
			}
			key := string(rawKey)
			switch e[1] {
			case nvsTypeU8:
				entries = append(entries, item{ns: e[0], key: key, u8val: e[24]})
			case nvsTypeStr:
				length := int(e[24]) | (int(e[25]) << 8)
				start := nvsFirstEntry + (i+1)*nvsEntry
				if length == 0 || length > (span-1)*nvsEntry || start+length > len(page) {
					return nil
				}
				v := page[start : start+length]
				if binary.LittleEndian.Uint32(e[28:32]) != nvsCRC(v) || v[len(v)-1] != 0 {
					return nil
				}
				entries = append(entries, item{ns: e[0], key: key, str: string(v[:length-1]), isStr: true})
			}
			i += span
		}
	}
	var ns byte
	foundNS := false
	for _, it := range entries {
		if it.ns == 0 && !it.isStr && it.key == CardIDNamespace {
			ns = it.u8val
			foundNS = true
			break
		}
	}
	if !foundNS {
		return nil
	}
	out := map[string]string{}
	for _, it := range entries {
		if it.ns == ns && it.isStr {
			out[it.key] = it.str
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// BuildCardID builds a fresh 16 KiB ESP-IDF NVS `cardid` partition containing
// namespace `folotoy-key` and DeviceKey, DeviceSecret, ProductKey, HardwareVersion.
func BuildCardID(sn, deviceSecret, productKey, hardwareVersion string) ([]byte, error) {
	sn = strings.ToLower(strings.TrimSpace(sn))
	if !cardIDSNPattern.MatchString(sn) {
		return nil, fmt.Errorf("invalid device SN %q", sn)
	}
	for _, f := range []struct {
		name, val string
		maxLen    int
	}{
		{"DeviceSecret", deviceSecret, 64},
		{"ProductKey", productKey, 16},
		{"HardwareVersion", hardwareVersion, 8},
	} {
		if f.val == "" || len(f.val) > f.maxLen || strings.ContainsRune(f.val, 0) {
			return nil, fmt.Errorf("invalid %s", f.name)
		}
	}

	page := bytes.Repeat([]byte{0xFF}, nvsPage)
	binary.LittleEndian.PutUint32(page[0:4], nvsPageActive)
	binary.LittleEndian.PutUint32(page[4:8], 0)
	page[8] = nvsVersion
	binary.LittleEndian.PutUint32(page[28:32], nvsCRC(page[4:28]))

	count := 0
	appendEntries := func(raw []byte, n int) {
		copy(page[nvsFirstEntry+count*nvsEntry:], raw)
		for range n {
			bit := count * 2 // 11 (empty) -> 10 (written)
			page[32+(bit>>3)] &^= 1 << (bit & 7)
			count++
		}
	}
	baseEntry := func(ns, typ, span byte, key string) []byte {
		e := bytes.Repeat([]byte{0xFF}, nvsEntry)
		e[0], e[1], e[2], e[3] = ns, typ, span, 0xFF
		for i := 8; i < 24; i++ {
			e[i] = 0
		}
		copy(e[8:24], key)
		return e
	}
	putNamespace := func(name string, id byte) {
		e := baseEntry(0, nvsTypeU8, 1, name)
		e[24] = id
		binary.LittleEndian.PutUint32(e[4:8], nvsEntryCRC(e))
		appendEntries(e, 1)
	}
	putString := func(ns byte, key, val string) {
		v := append([]byte(val), 0)
		n := (len(v) + nvsEntry - 1) / nvsEntry
		e := baseEntry(ns, nvsTypeStr, byte(n+1), key)
		e[24] = byte(len(v) & 0xFF)
		e[25] = byte((len(v) >> 8) & 0xFF)
		binary.LittleEndian.PutUint32(e[28:32], nvsCRC(v))
		binary.LittleEndian.PutUint32(e[4:8], nvsEntryCRC(e))
		appendEntries(e, 1)
		data := bytes.Repeat([]byte{0xFF}, n*nvsEntry)
		copy(data, v)
		appendEntries(data, n)
	}

	putNamespace(CardIDNamespace, 1)
	putString(1, "DeviceKey", sn)
	putString(1, "DeviceSecret", deviceSecret)
	putString(1, "ProductKey", productKey)
	putString(1, "HardwareVersion", hardwareVersion)

	out := bytes.Repeat([]byte{0xFF}, cardIDSize)
	copy(out, page)
	return out, nil
}
