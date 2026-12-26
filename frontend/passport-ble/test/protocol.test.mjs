// Run with: node --test frontend/passport-ble/test/
import assert from 'node:assert/strict';
import test from 'node:test';
import nodeCrypto from 'node:crypto';
import { md5, sha256, aesCfb, crc32, crc16 } from '../crypto.js';
import * as blufi from '../blufi.js';
import * as rec from '../recovery.js';
import * as wc from '../workcard.js';
import { Mode, classify, setLanguage } from '../index.js';
import { hex, utf8 } from '../util.js';

const sizes = [0, 1, 55, 56, 63, 64, 65, 1000, 4096 + 7];

test('md5 and sha256 match node', () => {
  for (const n of sizes) {
    const b = nodeCrypto.randomBytes(n);
    assert.equal(hex(md5(b)), nodeCrypto.createHash('md5').update(b).digest('hex'));
    assert.equal(hex(sha256(b)), nodeCrypto.createHash('sha256').update(b).digest('hex'));
  }
});

test('aes-128-cfb matches node both ways', () => {
  for (const n of [1, 15, 16, 17, 100]) {
    const key = nodeCrypto.randomBytes(16), iv = nodeCrypto.randomBytes(16), data = nodeCrypto.randomBytes(n);
    const c = nodeCrypto.createCipheriv('aes-128-cfb', key, iv);
    const expect = Buffer.concat([c.update(data), c.final()]);
    assert.equal(hex(aesCfb(data, key, iv, false)), expect.toString('hex'));
    assert.equal(hex(aesCfb(expect, key, iv, true)), data.toString('hex'));
  }
});

test('crc32 matches zlib and crc16 matches the ESP-IDF check value', () => {
  assert.equal(crc32(utf8('123456789')), 0xcbf43926);
  // CRC-16/GENIBUS (CCITT poly, init FFFF, final NOT) check value
  assert.equal(crc16(utf8('123456789')), 0xd64e);
});

test('blufi frames round-trip through a second framer with the same key', () => {
  const a = new blufi.BlufiFramer(30), b = new blufi.BlufiFramer(30);
  const key = nodeCrypto.randomBytes(16);
  a.key = key; b.key = key;
  const payload = utf8('a fairly long wi-fi password that will need fragments');
  let got = null;
  for (const f of a.frames(blufi.TYPE_DATA, blufi.DATA_STA_PASSWORD, payload, true)) got = b.receive(f) || got;
  assert.equal(new TextDecoder().decode(got.data), new TextDecoder().decode(payload));
  assert.equal(got.subtype, blufi.DATA_STA_PASSWORD);
});

test('blufi dh agrees with a node DH peer', () => {
  const keys = blufi.newDhKeys();
  const peer = nodeCrypto.createDiffieHellman(Buffer.from(blufi.DH_P.toString(16), 'hex'), Buffer.from([2]));
  peer.generateKeys();
  const ours = blufi.sharedKey(keys, peer.getPublicKey());
  const theirs = nodeCrypto.createHash('md5').update(peer.computeSecret(Buffer.from(keys.public)).toString('hex').replace(/^(00)+/, ''), 'hex').digest();
  assert.equal(hex(ours), theirs.toString('hex'));
});

test('recovery transfer writes stay within 48 bytes and carry the payload', () => {
  const payload = rec.installPayload(0x10000, 123456, 'ab'.repeat(32), 'https://example.com/fw.bin');
  const writes = rec.transferWrites(rec.TRANSFER_INSTALL, payload);
  assert.deepEqual([...writes[0]], [0x0a, 2, payload.length & 0xff, payload.length >> 8]);
  assert.ok(writes.every(w => w.length <= 48));
  assert.equal(writes.at(-1)[0], 0x0c);
  assert.equal(rec.snFromName('AI-PASSPORT-OTA-A1B2C3D4E5F6'), 'a1b2c3d4e5f6');
  assert.equal(rec.snFromName('000000000000'), null);
  const st = rec.parseStatus(Uint8Array.of(7, 0, 0, 0, 40, 0, 0, 0, 100, 0, 0, 0));
  assert.equal(st.percent, 40);
});

test('workcard frames and names', () => {
  const frames = wc.streamFrames(wc.TYPE_IMAGE, new Uint8Array(500));
  assert.equal(frames.length, 1 + 3 + 1);
  assert.deepEqual([...frames[0]], [1, 2, 5, 0, 0, 0xf4, 1, 0, 0]);
  assert.equal(wc.snFromName('TRAE-CARD-a1b2c3d4e5f6'), 'A1B2C3D4E5F6');
  assert.equal(wc.snFromName('SN-A1B2C3D4E5F6'), 'A1B2C3D4E5F6');
  assert.equal(wc.chunkSize(247), 240);
  const ctrl = wc.frame(wc.TYPE_CONTROL, Uint8Array.of(wc.CONTROL_ENTER_INSTALLER));
  assert.deepEqual([...ctrl], [0x01, 0x07, 0x01, 0x00, 0x01]);
  assert.match(wc.message(wc.TYPE_CONTROL, 0x18), /设备控制|Device control/);
});

test('recovery v4.1 capability flags and arbitrary 64 KiB appOffset', () => {
  const raw = new Uint8Array(40);
  raw.set([0x41, 0x49, 0x50, 0x52]); // "AIPR"
  raw[4] = 4; // protocol
  raw[5] = rec.FLAG_LAYOUT_OK | rec.FLAG_VERIFIED | rec.FLAG_ID_VAULT | rec.FLAG_RELOCATOR_V2;
  raw[6] = 1; raw[7] = 4; // v4.1
  // flashSize = 8 MiB (0x00800000), netcfg = 0x6BC000, recovery = 0x6C0000
  const dv = new DataView(raw.buffer);
  dv.setUint32(8, 0x800000, true);
  dv.setUint32(12, 0x6bc000, true);
  dv.setUint32(16, 0x6c0000, true);
  raw.set(utf8('a1b2c3d4e5f6'), 24);
  const info = rec.parseInfo(raw);
  assert.equal(info.supportsIdVault, true);
  assert.equal(info.supportsRelocatorV2, true);
  assert.equal(info.sn, 'a1b2c3d4e5f6');
  assert.doesNotThrow(() => rec.requireUsable(info));

  // Arbitrary 64 KiB-aligned offsets are accepted; misaligned offsets rejected.
  assert.doesNotThrow(() => rec.installPayload(0x20000, 1024, 'ab'.repeat(32), 'https://example.com/a.bin'));
  assert.doesNotThrow(() => rec.installPayload(0x390000, 1024, 'ab'.repeat(32), 'https://example.com/b.bin'));
  assert.throws(() => rec.installPayload(0x18000, 1024, 'ab'.repeat(32), 'https://example.com/c.bin'));
});

test('recovery v4.2 single-pass capability flag and Plan B type=3 payload', () => {
  const raw = new Uint8Array(40);
  raw.set([0x41, 0x49, 0x50, 0x52]);
  raw[4] = 4;
  raw[5] = rec.FLAG_LAYOUT_OK | rec.FLAG_VERIFIED | rec.FLAG_ID_VAULT | rec.FLAG_RELOCATOR_V2 | rec.FLAG_SINGLE_PASS;
  raw[6] = 2; raw[7] = 4; // v4.2
  const dv = new DataView(raw.buffer);
  dv.setUint32(8, 0x800000, true);
  dv.setUint32(12, 0x6bc000, true);
  dv.setUint32(16, 0x6c0000, true);
  raw.set(utf8('a1b2c3d4e5f6'), 24);
  const info = rec.parseInfo(raw);
  assert.equal(info.supportsSinglePass, true);
  assert.equal(info.versionLabel, '4.2');

  const flags = rec.HINT_APP_BYTES | rec.HINT_NON_FF_MASK;
  const p2 = rec.installPayloadV2(0x10000, 0x800000, 'cd'.repeat(32), 'https://example.com/fw.bin', 0x1e8400, 0x05, flags);
  assert.equal(p2.length, 52 + 'https://example.com/fw.bin'.length);
  const view = new DataView(p2.buffer, p2.byteOffset, p2.byteLength);
  assert.equal(view.getUint32(40, true), 0x1e8400);
  assert.equal(view.getUint32(44, true), 0x05);
  assert.equal(view.getUint32(48, true), flags);
  const writes = rec.transferWrites(rec.TRANSFER_INSTALL_V2, p2);
  assert.deepEqual([...writes[0]], [0x0a, 3, p2.length & 0xff, p2.length >> 8]);
  assert.ok(writes.every(w => w.length <= 48));
});

test('BLE classify rejects third-party 0xFFF0/0xFFFF devices while preserving valid AI Passport modes', () => {
  // Valid AI Passport advertisements
  assert.equal(classify('BLUFI_FoloPassport', []), Mode.BLUFI);
  assert.equal(classify('BLUFI_FoloPassport', [blufi.SERVICE]), Mode.BLUFI);
  assert.equal(classify('FoloToy-Setup', [blufi.SERVICE]), Mode.BLUFI);
  assert.equal(classify('AI Passport', [blufi.SERVICE]), Mode.BLUFI);
  assert.equal(classify('AI-PASSPORT-a1b2c3d4e5f6', []), Mode.WORK_CARD);
  assert.equal(classify('', [wc.SERVICE]), Mode.WORK_CARD);
  assert.equal(classify('A1B2C3D4E5F6', []), Mode.WORK_CARD);
  assert.equal(classify('SN-a1b2c3d4e5f6', []), Mode.WORK_CARD);
  assert.equal(classify('AI-PASSPORT-OTA-a1b2c3d4e5f6', []), Mode.INSTALLER);
  assert.equal(classify('a1b2c3d4e5f6', [rec.SERVICE]), Mode.INSTALLER);
  assert.equal(classify('AI-PASSPORT-OTA-a1b2c3d4e5f6', [rec.SERVICE]), Mode.INSTALLER);

  // Third-party generic 16-bit 0xFFF0 / 0xFFFF devices must be rejected (#68 parity)
  assert.equal(classify('Headphones', []), null);
  assert.equal(classify('@26B90200', [rec.SERVICE]), null);
  assert.equal(classify('', [rec.SERVICE]), null);
  assert.equal(classify('SmartLock', [rec.SERVICE]), null);
  assert.equal(classify('Mi Scale', [blufi.SERVICE]), null);
  assert.equal(classify('', [blufi.SERVICE]), null);
});

test('RecoveryClient.install never treats BLE disconnect without READY as success', async () => {
  assert.equal(rec.disconnectOutcome(false), rec.OUTCOME_DISCONNECTED_BEFORE_START);
  assert.equal(rec.disconnectOutcome(true), rec.OUTCOME_DISCONNECTED_DURING_INSTALL);

  // Build valid WIFI_READY and DOWNLOADING status frames
  const statusFrame = (state, err = 0, received = 0, total = 100) => {
    const b = new Uint8Array(12);
    b[0] = state; b[1] = err;
    const dv = new DataView(b.buffer);
    dv.setUint32(4, received, true);
    dv.setUint32(8, total, true);
    return b;
  };

  // Case 1: Disconnect during DOWNLOADING without READY -> must reject with ble_disconnected_during_install
  let statusCb = null;
  const conn1 = {
    connected: true,
    hasService: s => s === rec.SERVICE,
    read: async (_s, c) => (c === rec.STATUS ? statusFrame(rec.State.WIFI_READY) : new Uint8Array(40)),
    subscribe: async (_s, c, fn) => { if (c === rec.STATUS) statusCb = fn; },
    write: async (_s, _c, data) => {
      if (data[0] === rec.CMD_TRANSFER_COMMIT) {
        setTimeout(() => {
          statusCb(statusFrame(rec.State.DOWNLOADING, 0, 50, 100));
          conn1.connected = false;
        }, 10);
      }
    },
  };
  const client1 = new rec.RecoveryClient(conn1);
  client1.onStatus(() => {});
  await conn1.subscribe(rec.SERVICE, rec.STATUS, v => client1.setStatus(rec.parseStatus(v)));
  setLanguage('zh');
  await assert.rejects(
    () => client1.install('https://example.com/fw.bin', 1024, 'ab'.repeat(32), 0x10000),
    err => err.code === 'ble_disconnected_during_install' && /未能确认设备是否完成安装并重启/.test(err.message),
  );

  // Case 2: In-flight READY arrives within 300ms window after disconnect -> succeeds
  let statusCb2 = null;
  const conn2 = {
    connected: true,
    hasService: s => s === rec.SERVICE,
    read: async (_s, c) => (c === rec.STATUS ? statusFrame(rec.State.WIFI_READY) : new Uint8Array(40)),
    subscribe: async (_s, c, fn) => { if (c === rec.STATUS) statusCb2 = fn; },
    write: async (_s, _c, data) => {
      if (data[0] === rec.CMD_TRANSFER_COMMIT) {
        setTimeout(() => {
          statusCb2(statusFrame(rec.State.DOWNLOADING, 0, 80, 100));
          conn2.connected = false;
          setTimeout(() => statusCb2(statusFrame(rec.State.READY, 0, 100, 100)), 50);
        }, 10);
      }
    },
  };
  const client2 = new rec.RecoveryClient(conn2);
  await conn2.subscribe(rec.SERVICE, rec.STATUS, v => client2.setStatus(rec.parseStatus(v)));
  const seenPct = [];
  await client2.install('https://example.com/fw.bin', 1024, 'ab'.repeat(32), 0x10000, pct => seenPct.push(pct));
  assert.equal(seenPct.at(-1), 100);
});
