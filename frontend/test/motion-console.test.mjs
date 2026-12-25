import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as MI from '../motion-input.js';

function makeRawPacket(mask, accel = [0, 0, 1000], gyro = [0, 0, 0], valid = 1) {
  const buf = new ArrayBuffer(15);
  const v = new DataView(buf);
  v.setUint8(0, 6);
  v.setInt16(1, accel[0], true);
  v.setInt16(3, accel[1], true);
  v.setInt16(5, accel[2], true);
  v.setInt16(7, gyro[0], true);
  v.setInt16(9, gyro[1], true);
  v.setInt16(11, gyro[2], true);
  v.setUint8(13, mask & 7);
  v.setUint8(14, valid);
  return v;
}

test('readPad parses key release, angle, and raw IMU packets', () => {
  const rel = new DataView(Uint8Array.of(3, 1).buffer);
  assert.deepEqual(MI.readPad(rel), { mask: null, key: 'middle', accel: null, gyro: null });

  const angle1 = new DataView(Uint8Array.of(4, 0, 0, 5, 1).buffer);
  assert.deepEqual(MI.readPad(angle1), { mask: 5, key: null, accel: null, gyro: null });

  const angle2 = new DataView(Uint8Array.of(5, 0, 0, 0, 0, 2, 1).buffer);
  assert.deepEqual(MI.readPad(angle2), { mask: 2, key: null, accel: null, gyro: null });

  const raw = makeRawPacket(MI.KEY_BIT.up | MI.KEY_BIT.down, [500, -250, 800], [10, -20, 30], 1);
  assert.deepEqual(MI.readPad(raw), {
    mask: 5,
    key: null,
    accel: [0.5, -0.25, 0.8],
    gyro: [10, -20, 30],
  });

  const invalidRaw = makeRawPacket(2, [0, 0, 1000], [1, 2, 3], 0);
  assert.deepEqual(MI.readPad(invalidRaw), { mask: 2, key: null, accel: null, gyro: null });
  assert.equal(MI.readPad(new DataView(new ArrayBuffer(0))), null);
});

test('KeyReader enforces firmware-aligned key semantics (up=prev, mid tap=next, mid hold=back, down<600ms=ok)', () => {
  const r = new MI.KeyReader();

  // Must see clean release (mask 0) before arming
  assert.deepEqual(r.feed(MI.KEY_BIT.up, 0), []);
  assert.deepEqual(r.feed(0, 10), []);

  // Up fires prev immediately on press
  assert.deepEqual(r.feed(MI.KEY_BIT.up, 100), [{ type: 'down', key: 'up' }, { type: 'prev' }]);
  assert.deepEqual(r.feed(0, 200), [{ type: 'up', key: 'up' }]);

  // Middle tap (<= 480ms) fires next on release without flashing hold
  assert.deepEqual(r.feed(MI.KEY_BIT.middle, 300), [{ type: 'down', key: 'middle' }]);
  assert.deepEqual(r.feed(MI.KEY_BIT.middle, 450), []);
  assert.deepEqual(r.feed(0, 500), [{ type: 'up', key: 'middle' }, { type: 'next' }]);

  // Middle hold (>= 800ms) emits hold progress from 240ms and fires back at 800ms
  assert.deepEqual(r.feed(MI.KEY_BIT.middle, 1000), [{ type: 'down', key: 'middle' }]);
  const midEv = r.feed(MI.KEY_BIT.middle, 1520);
  assert.equal(midEv.length, 1);
  assert.equal(midEv[0].type, 'hold');
  assert.ok(midEv[0].progress > 0.4 && midEv[0].progress < 0.6);
  const backEv = r.feed(MI.KEY_BIT.middle, 1800);
  assert.deepEqual(backEv, [{ type: 'hold', progress: 1 }, { type: 'hold', progress: 0 }, { type: 'back' }]);
  // Release after back fired must NOT emit next
  assert.deepEqual(r.feed(0, 1900), [{ type: 'up', key: 'middle' }]);

  // Down quick tap (< 600ms) fires ok
  assert.deepEqual(r.feed(MI.KEY_BIT.down, 2000), [{ type: 'down', key: 'down' }]);
  assert.deepEqual(r.feed(0, 2300), [{ type: 'up', key: 'down' }, { type: 'ok' }]);

  // Down long press (>= 600ms) is ignored so firmware 3s disconnect is never polluted
  assert.deepEqual(r.feed(MI.KEY_BIT.down, 3000), [{ type: 'down', key: 'down' }]);
  assert.deepEqual(r.feed(0, 3650), [{ type: 'up', key: 'down' }]);
});

test('HoldWatcher detects middle hold >= 800ms in game without consuming quick taps', () => {
  const w = new MI.HoldWatcher();
  // Initially spent until mask === 0
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 100), { progress: 0, fired: false });
  assert.deepEqual(w.feed(0, 150), { progress: 0, fired: false });

  // Quick tap (< 240ms) never shows progress or fires
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 200), { progress: 0, fired: false });
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 400), { progress: 0, fired: false });
  assert.deepEqual(w.feed(0, 420), { progress: 0, fired: false });

  // Full hold fills progress after 240ms and fires at 800ms
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 1000), { progress: 0, fired: false });
  const half = w.feed(MI.KEY_BIT.middle, 1520);
  assert.equal(half.fired, false);
  assert.ok(half.progress > 0.45 && half.progress < 0.55);
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 1800), { progress: 0, fired: true });
  // Must stay spent until released
  assert.deepEqual(w.feed(MI.KEY_BIT.middle, 2700), { progress: 0, fired: false });
});

test('AirPointer handles freeze window, wake/rest, and regrip > 52 degrees', () => {
  const ptr = new MI.AirPointer();
  // Settle upright (gravity along +Y) so stance initializes
  for (let t = 0; t <= 240; t += 20) {
    ptr.feed([0, 1, 0], [0, 0, 0], t, 'portrait');
  }
  const settled = ptr.feed([0, 1, 0], [0, 0, 0], 260, 'portrait');
  assert.equal(settled.turned, undefined);
  assert.equal(settled.active, false);

  // Move wrist fast -> wakes pointer and emits delta
  const moved = ptr.feed([0, 1, 0], [0, -40, 0], 280, 'portrait');
  assert.equal(moved.active, true);
  assert.ok(Math.abs(moved.x) > 0.1);

  // Key press freeze suppresses motion for 160ms
  ptr.freeze(280, 160);
  const frozen = ptr.feed([0, 1, 0], [0, -50, 0], 350, 'portrait');
  assert.equal(frozen.active, false);
  assert.equal(frozen.x, 0);
  assert.equal(frozen.y, 0);

  // Rotate pad by 90 degrees (portrait -> landscape, gravity along +X) -> regrip detected
  const regrip = ptr.feed([1, 0, 0], [0, 0, 90], 500, 'portrait');
  for (let t = 520; t <= 900; t += 20) {
    ptr.feed([1, 0, 0], [0, 0, 60], t, 'portrait');
  }
  const afterTurn = ptr.feed([1, 0, 0], [0, 0, 5], 920, 'portrait');
  assert.equal(afterTurn.turned, true);
  assert.equal(afterTurn.active, false);
  assert.ok(regrip);
});

test('aimAt bubble cursor snaps inside box, snaps nearest within reach, and keeps hysteresis', () => {
  const boxes = [
    { left: 100, top: 100, right: 200, bottom: 160 },
    { left: 260, top: 100, right: 360, bottom: 160 },
  ];
  // Directly inside box 0 and box 1
  assert.equal(MI.aimAt(boxes, 150, 130, 1, 90), 0);
  assert.equal(MI.aimAt(boxes, 300, 130, 0, 90), 1);

  // In the gap slightly closer to box 1 (gap to 0 = 32, gap to 1 = 28): hysteresis keeps current=0
  assert.equal(MI.aimAt(boxes, 232, 130, 0, 90), 0);
  // Clearly nearer to box 1 (gap to 0 = 55, gap to 1 = 5): switches to 1
  assert.equal(MI.aimAt(boxes, 255, 130, 0, 90), 1);
  // Outside reach of all boxes: keeps current
  assert.equal(MI.aimAt(boxes, 900, 900, 1, 90), 1);
});

test('gameGuides, officialMotionGames, normalizeCommunityGames, and fitBytes match website parity', () => {
  for (const id of ['race', 'badminton', 'fishing', 'magic', 'gold-trail']) {
    const g = MI.guideFor(id);
    assert.ok(g, `missing guide for ${id}`);
    assert.ok(g.short.zh && g.short.en);
    assert.ok(g.pitch.zh && g.pitch.en);
    assert.ok(g.pose === 'portrait' || g.pose === 'landscape');
    assert.ok(g.moves.length >= 3);
  }
  assert.equal(MI.officialMotionGames.length, 5);
  assert.equal(MI.guideFor('race').pose, 'landscape');
  assert.equal(MI.guideFor('badminton').pose, 'portrait');

  // normalizeCommunityGames filters duplicates of built-in games and normalizes community entries
  const normalized = MI.normalizeCommunityGames({
    games: [
      { id: 'race', entryUrl: '/motion-games/race/index.html' },
      {
        slug: 'star-catch',
        entryUrl: '/motion-games/star-catch/index.html',
        title: { zh: '捕星手', en: 'Star Catcher' },
        grip: 'wand',
        playCount: 42,
      },
    ],
  });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].id, 'star-catch');
  assert.equal(normalized[0].isCommunity, true);
  assert.equal(normalized[0].playCount, 42);
  assert.equal(normalized[0].title.zh, '捕星手');

  // fitBytes cuts cleanly at UTF-8 character boundaries (<= 18 bytes = 6 Chinese chars)
  const fitted = MI.fitBytes('体感游戏专区测试', 18);
  assert.equal(fitted.length, 18);
  assert.equal(new TextDecoder().decode(Uint8Array.from(fitted)), '体感游戏专区');

  // keepKeys masks only key byte in type 6 frame
  const pkt = makeRawPacket(7);
  const masked = MI.keepKeys(pkt, 0);
  assert.equal(masked.getUint8(13), 0);
  assert.equal(pkt.getUint8(13), 7);
});

test('Motion Zone Hall and Big Screen Console render parity views and navigation flows', () => {
  const zoneSource = fs.readFileSync(new URL('../motion-zone.js', import.meta.url), 'utf8');
  const polyfillSource = fs.readFileSync(new URL('../motion-pad-polyfill.js', import.meta.url), 'utf8');

  // Minimal DOM stub for rendering Motion Zone & Big Screen Console
  let consoleHtml = '';
  const bodyClasses = new Set();
  const makeEl = (id) => ({
    id,
    dataset: {},
    style: { setProperty() {} },
    classList: { toggle() {}, add() {}, remove() {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    set innerHTML(v) { if (id === 'motion-console-root') consoleHtml = v; },
    get innerHTML() { return id === 'motion-console-root' ? consoleHtml : ''; },
    remove() {},
    appendChild() {},
  });
  const consoleRoot = makeEl('motion-console-root');
  const appRoot = makeEl('app');
  const doc = {
    documentElement: {},
    body: {
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
      },
      appendChild() {},
    },
    fullscreenEnabled: true,
    fullscreenElement: null,
    getElementById: (id) => (id === 'motion-console-root' ? consoleRoot : id === 'app' ? appRoot : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: (tag) => makeEl(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 860,
    MotionInput: MI,
    PB: { bridge: { scan: async () => {}, stopScan: async () => {}, devices: async () => ({ scanning: false, devices: [] }) } },
    addEventListener() {},
    dispatchEvent() {},
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ paddingLeft: '0' }),
  };

  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: { hash: '#/motion' },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: {},
    EventTarget,
    Event,
    DOMException,
    performance: { now: () => 1000 },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    queueMicrotask: () => {},
    lang: 'zh',
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    S: { server: { ble: true } },
    parseRoute: () => ({ name: 'motion', game: '' }),
    api: async () => ({ games: [] }),
    fetch: async () => ({ ok: false }),
    console,
  });

  vm.runInContext(zoneSource, ctx);
  const ui = win.MotionZoneUI;
  assert.ok(ui, 'MotionZoneUI should mount on window');
  assert.ok(win.PassportZone, 'window.PassportZone should be installed');
  assert.ok(win.__apMotionBleBridge, 'window.__apMotionBleBridge should be installed');

  // 1. Render Motion Zone Hall Home
  const hallHtml = ui.render({ name: 'motion', game: '' });
  assert.match(hallHtml, /class="mh"/);
  assert.match(hallHtml, /体感游戏专区/);
  assert.match(hallHtml, /大屏模式/);
  assert.match(hallHtml, /开始游戏/);
  assert.match(hallHtml, /看看怎么玩/);
  assert.match(hallHtml, /游戏列表/);
  assert.match(hallHtml, /最近更新/);
  assert.match(hallHtml, /玩的最多/);
  assert.match(hallHtml, /第一次玩，三步连上手柄/);
  assert.match(hallHtml, /data-seat-card="1"/);
  assert.match(hallHtml, /data-seat-card="4"/);
  assert.doesNotMatch(hallHtml, /\bstyle="/, 'Motion Hall HTML must have zero inline style attributes');

  // 2. Render Motion Zone Game Detail ("看看怎么玩")
  const detailHtml = ui.render({ name: 'motion', game: 'race' });
  assert.match(detailHtml, /data-view="game"/);
  assert.match(detailHtml, /海湾竞速/);
  assert.match(detailHtml, /这个游戏/);
  assert.match(detailHtml, /怎么玩/);
  assert.match(detailHtml, /class="mc-game-keys"/);
  assert.match(detailHtml, /用道具/);
  assert.match(detailHtml, /其他游戏/);
  assert.doesNotMatch(detailHtml, /\bstyle="/, 'Motion Detail HTML must have zero inline style attributes');

  // 3. Enter Big Screen Console from Game Detail -> opens on Hub, then back -> Home
  ui.enterBigScreen(false);
  assert.equal(ui.isBigScreen(), true);
  assert.ok(bodyClasses.has('motion-zone-bigscreen'));
  assert.match(consoleHtml, /class="mc"/);
  assert.match(consoleHtml, /data-view="hub"/);
  assert.match(consoleHtml, /开始游戏/);
  assert.match(consoleHtml, /class="mc-game-keys"/);

  ui.consoleGoBack();
  assert.match(consoleHtml, /data-view="home"/);
  assert.match(consoleHtml, /class="mc-play-btn"/);
  assert.match(consoleHtml, /开玩/);
  assert.match(consoleHtml, /class="mc-ring"/);
  assert.match(consoleHtml, /class="mc-foot"/);
  assert.match(consoleHtml, /data-seat="1".*data-seat="4"/s);
  assert.doesNotMatch(consoleHtml, /\bstyle="/, 'Big Screen Console HTML must have zero inline style attributes');

  // Navigate to Settings
  ui.consoleActivate('settings');
  assert.match(consoleHtml, /data-view="settings"/);
  assert.match(consoleHtml, /陀螺仪鼠标/);
  assert.match(consoleHtml, /移动快慢/);
  assert.match(consoleHtml, /界面声音/);
  assert.match(consoleHtml, /游戏排序/);

  // Back -> Pads (4 seats P1-P4)
  ui.consoleGoBack();
  ui.consoleActivate('pads');
  assert.match(consoleHtml, /data-view="pads"/);
  assert.match(consoleHtml, /class="mc-seat-cards"/);
  assert.match(consoleHtml, /P1.*P2.*P3.*P4/s);

  // Back -> Leave confirmation (action verbs, never Yes/No)
  ui.consoleGoBack();
  ui.consoleActivate('leave');
  assert.match(consoleHtml, /data-view="leave"/);
  assert.match(consoleHtml, /要退出大屏吗？/);
  assert.match(consoleHtml, /留在大屏/);
  assert.match(consoleHtml, /退出大屏/);

  // Confirm leave exits Big Screen
  ui.consoleSelect('leave', true);
  ui.consoleActivate('leave');
  assert.equal(ui.isBigScreen(), false);
  assert.equal(consoleHtml, '');

  // 4. Polyfill attaches navigator.bluetooth in same-origin game iframe
  const childNav = {};
  const childWin = { parent: win };
  const childCtx = vm.createContext({ window: childWin, navigator: childNav });
  vm.runInContext(polyfillSource, childCtx);
  assert.ok(childNav.bluetooth, 'polyfill must install navigator.bluetooth');
  assert.equal(typeof childNav.bluetooth.requestDevice, 'function');
  assert.equal(childWin.PassportZone, win.PassportZone);
});
