import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const bleSource = fs.readFileSync(new URL('../ble.js', import.meta.url), 'utf8');

test('ble.js surfaces mid-session scanError, speeds up retry interval, and recovers immediately on focus', async () => {
  const intervals = [];
  let nextTimerId = 1;
  const winListeners = {};
  const docListeners = {};
  let panelHtml = '';
  let scanCalls = [];
  let devicesResp = { scanning: true, devices: [] };
  let scanShouldFail = false;

  const doc = {
    hidden: false,
    activeElement: null,
    addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
    getElementById: () => null,
  };
  const win = {
    PB: {
      classify: () => null,
      snOf: () => null,
      displayName: n => n,
      setLanguage: () => {},
      bridge: {
        state: async () => ({ supported: true, ready: true, scanning: false }),
        scan: async (sec, force) => {
          scanCalls.push({ sec, force: !!force });
          if (scanShouldFail) throw new Error('bluetooth is powered off');
        },
        stopScan: async () => {},
        devices: async () => devicesResp,
      },
    },
    addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); },
  };

  const I18N = { zh: {}, en: {} };
  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: { hash: '#/device' },
    localStorage: { getItem: () => null, setItem() {} },
    I18N,
    lang: 'zh',
    t: (k, ...args) => {
      const v = I18N.zh[k];
      return typeof v === 'function' ? v(...args) : (v ?? k);
    },
    esc: v => String(v ?? ''),
    $: sel => (sel === '#ble-panel' ? { contains: () => false, set innerHTML(v) { panelHtml = v; }, get innerHTML() { return panelHtml; } } : null),
    applyWidths: () => {},
    parseRoute: () => ({ name: 'device', sub: '', params: new URLSearchParams() }),
    S: { server: { ble: true }, modal: null },
    actions: {},
    PB: win.PB,
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearInterval: (id) => {
      const item = intervals.find(x => x.id === id);
      if (item) item.cleared = true;
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    console,
  });

  vm.runInContext(bleSource, ctx);
  const BL = vm.runInContext('BL', ctx);

  // 1. Initial sync starts normal 20s scan timer.
  ctx.bleSyncScan();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(BL.scanIntervalMs, 20000);
  assert.equal(BL.stError, '');

  // 2. Mid-session Bluetooth turns OFF -> /api/ble/devices returns scanError.
  devicesResp = { scanning: false, scanError: 'bluetooth adapter powered off', devices: [] };
  scanShouldFail = true;
  await ctx.bleListTick();
  assert.equal(BL.stError, 'bluetooth adapter powered off');
  assert.equal(BL.scanIntervalMs, 3500, 'error state must switch scan timer to fast 3.5s retry');
  assert.match(panelHtml, /蓝牙不可用/);
  assert.match(panelHtml, /bluetooth adapter powered off/);

  // 3. User turns Bluetooth ON in system settings and returns focus to the app -> immediate forced retry clears error!
  scanShouldFail = false;
  devicesResp = { scanning: true, devices: [] };
  const beforeCalls = scanCalls.length;
  for (const fn of winListeners.focus || []) fn();
  await new Promise(r => setTimeout(r, 0));
  assert.ok(scanCalls.length > beforeCalls, 'focus event must trigger immediate scan retry');
  assert.equal(scanCalls.at(-1).force, true, 'focus retry must force re-enable');
  assert.equal(BL.stError, '', 'error banner must clear after BT recovers');
  assert.equal(BL.scanIntervalMs, 20000, 'scan interval must return to 20s once recovered');

  // 4. classifyWirelessError maps ble_disconnected_during_install cleanly.
  assert.deepEqual(
    { ...ctx.classifyWirelessError({ code: 'ble_disconnected_during_install' }, 'installing') },
    { stage: 'write', errorCode: 'ble_disconnected_during_install' },
  );
});
