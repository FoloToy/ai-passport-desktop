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

  // 4. Polyfill attaches navigator.bluetooth and touch selection guard in same-origin game iframe
  const childNav = {};
  const injectedStyles = [];
  const childDoc = {
    head: { appendChild: (el) => injectedStyles.push(el) },
    documentElement: { appendChild: (el) => injectedStyles.push(el) },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    addEventListener() {},
  };
  const childWin = { parent: win };
  const childCtx = vm.createContext({ window: childWin, document: childDoc, navigator: childNav });
  vm.runInContext(polyfillSource, childCtx);
  assert.ok(childNav.bluetooth, 'polyfill must install navigator.bluetooth');
  assert.equal(typeof childNav.bluetooth.requestDevice, 'function');
  assert.equal(childWin.PassportZone, win.PassportZone);
  assert.ok(injectedStyles.some((s) => s.id === 'ap-game-touch-guard' && /user-select:none/.test(s.textContent)), 'polyfill must disable text selection in game view');
});

test('Authoritative motion catalog, PassportGame v2 raw bridge (0xFB + milli-g), and docked Big Screen key bar', async () => {
  // 1. Authoritative catalog keeps official packaged games with v2 URLs, sortOrder, and localized hints
  const cat = MI.normalizeMotionCatalog({
    authoritative: true,
    games: [
      {
        id: 'race',
        isOfficial: true,
        sortOrder: 50,
        entryUrl: '/api/motion-games/play/race/12/index.html',
        coverUrl: '/api/motion-games/play/race/12/cover.jpg',
        coverEnUrl: '/api/motion-games/media/race/12/cover-en',
        lessonZhUrl: '/api/motion-games/media/race/12/lesson-zh',
        lessonEnUrl: '/api/motion-games/media/race/12/lesson-en',
        title: { zh: '海湾竞速', en: 'Bay Run' },
        hint: { zh: '横握 · 倾斜转向', en: 'Hold sideways · tilt to steer' },
      },
      {
        id: 'star-catch',
        isOfficial: false,
        sortOrder: 10,
        entryUrl: '/api/motion-games/play/star-catch/3/index.html',
        coverUrl: '/api/motion-games/play/star-catch/3/cover.png',
        title: { zh: '捕星手', en: 'Star Catcher' },
      },
    ],
  });
  assert.equal(cat.authoritative, true);
  assert.equal(cat.games.length, 2);
  assert.equal(cat.games[0].isPackaged, true);
  assert.equal(cat.games[0].isOfficial, true);
  assert.equal(cat.games[0].isCommunity, false);
  assert.equal(MI.motionGameUrl(cat.games[0], 'en'), '/api/motion-games/play/race/12/index.html?lang=en');
  assert.equal(MI.motionGameArt(cat.games[0], 'en'), '/api/motion-games/media/race/12/cover-en');
  assert.equal(MI.motionGameLesson(cat.games[0], 'zh'), '/api/motion-games/media/race/12/lesson-zh');

  // 2. PassportGame v2 bridge: hello -> init, 0xFB ACK -> raw claim, 0x06 IMU milli-g (1g=1000) & pilot.*
  const posted = [];
  const writes = [];
  const msgListeners = new Set();
  const fakeWin = {
    addEventListener: (t, fn) => { if (t === 'message') msgListeners.add(fn); },
    removeEventListener: (t, fn) => { if (t === 'message') msgListeners.delete(fn); },
  };
  const fakeIframeWin = { postMessage: (data) => posted.push(data) };
  const fakeIframe = { contentWindow: fakeIframeWin };
  const input = new EventTarget();
  const device = Object.assign(new EventTarget(), { name: 'Passport-7A2C', gatt: { connected: true, disconnect() {} } });
  const output = { writeValueWithResponse: async (buf) => { writes.push(Array.from(buf)); } };
  const channel = { device, input, output, motionZero: '' };
  const zone = { device, channels: channel, seats: [channel, undefined, undefined, undefined] };

  let pilotSnap = null;
  const handle = MI.attachMotionSandboxBridge({
    iframe: fakeIframe,
    zone,
    gameId: 'race',
    lang: 'zh-CN',
    region: 'cn',
    bigScreen: true,
    lessonZhUrl: '/api/motion-games/media/race/12/lesson-zh',
    hostWindow: fakeWin,
    onPilotState: (snap) => { pilotSnap = snap; },
  });

  const emitFromGame = (data) => {
    for (const fn of msgListeners) fn({ source: fakeIframeWin, data: { __pm: 1, dir: 'g2h', ...data } });
  };

  emitFromGame({ type: 'hello' });
  await Promise.resolve();
  const initMsg = posted.find((m) => m.type === 'init');
  assert.ok(initMsg, 'bridge must reply with init on hello');
  assert.equal(initMsg.env.bigScreen, true);
  assert.equal(initMsg.env.platform, 'desktop');
  assert.ok(posted.some((m) => m.type === 'pilot.bigScreen' && m.bigScreen === true));
  assert.ok(posted.some((m) => m.type === 'pilot.sync'));

  // Real hardware 0x01 ACK with flags 0xFB (IMU + ready + widgets + raw 0x06) triggers raw claim [1, 1, 1, 3]
  input.value = new DataView(Uint8Array.of(0x01, 0x01, 0x01, 0xfb).buffer);
  input.dispatchEvent(new Event('characteristicvaluechanged'));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(writes.some((w) => w.length === 4 && w[0] === 1 && w[1] === 1 && w[2] === 1 && w[3] === 3), '0xFB ACK must enable 0x06 raw stream');
  const changeMsg = posted.findLast((m) => m.type === 'pads.change');
  assert.equal(changeMsg?.seats?.[0]?.canWidgets, true);

  // Real hardware 0x06 packet with milli-g (1g = 1000) -> emits pads.raw and pads.imu with ax=0, ay=0, az=1000
  input.value = makeRawPacket(MI.KEY_BIT.up, [0, 0, 1000], [5, -10, 15], 1);
  input.dispatchEvent(new Event('characteristicvaluechanged'));
  const imuMsg = posted.findLast((m) => m.type === 'pads.imu');
  assert.ok(imuMsg, 'bridge must emit pads.imu on 0x06 frame');
  assert.equal(imuMsg.frame.az, 1000);
  assert.equal(imuMsg.frame.buttons, MI.KEY_BIT.up);
  assert.ok(posted.some((m) => m.type === 'pads.raw' && m.bytes[0] === 6));

  // Pilot state snapshot & commands
  emitFromGame({ type: 'pilot.state', state: 'menu', hasOptions: true, activeIndex: 0, activeName: 'Start', spots: [{ left: 10, top: 20, right: 110, bottom: 60, away: false, radius: 12, mouseOnly: false, name: 'Start' }] });
  assert.equal(pilotSnap?.state, 'menu');
  assert.equal(handle.getPilotSnapshot().hasOptions, true);
  handle.pilotPress();
  assert.ok(posted.some((m) => m.type === 'pilot.press'));

  // Detach releases seat claim [1, 1, 0] cleanly without disconnecting BLE
  handle.detach();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(writes.some((w) => w.length === 3 && w[0] === 1 && w[1] === 1 && w[2] === 0), 'detach must release seat claim');
  assert.equal(device.gatt.connected, true);

  // 3. Docked bottom key bar displays active game button usage + global menu/back hint, and lobby keeps portrait pose
  const zoneSource = fs.readFileSync(new URL('../motion-zone.js', import.meta.url), 'utf8');
  let consoleHtml = '';
  const makeEl = (id) => ({
    id, dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} },
    querySelector: () => null, querySelectorAll: () => [],
    set innerHTML(v) { if (id === 'motion-console-root') consoleHtml = v; },
    get innerHTML() { return id === 'motion-console-root' ? consoleHtml : ''; },
    remove() {}, appendChild() {}, addEventListener() {},
  });
  const consoleRoot = makeEl('motion-console-root');
  const doc = {
    documentElement: {}, body: { classList: { add() {}, remove() {} }, appendChild() {} },
    fullscreenEnabled: false, fullscreenElement: null,
    getElementById: (id) => (id === 'motion-console-root' ? consoleRoot : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: (t) => makeEl(t),
  };
  const win = {
    innerWidth: 1280, innerHeight: 860, MotionInput: MI,
    PB: { bridge: { scan: async () => {}, stopScan: async () => {}, devices: async () => ({ scanning: false, devices: [] }) } },
    addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: true }), getComputedStyle: () => ({ paddingLeft: '0' }),
  };
  const ctx = vm.createContext({
    window: win, document: doc, location: { hash: '#/motion' },
    localStorage: { getItem: () => null, setItem() {} }, navigator: {}, EventTarget, Event, DOMException,
    performance: { now: () => 1000 }, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, queueMicrotask: () => {},
    lang: 'zh', esc: (v) => String(v ?? ''), S: { server: { ble: true } }, parseRoute: () => ({ name: 'motion', game: '' }),
    api: async () => ({ games: [] }), fetch: async () => ({ ok: false }), console,
  });
  vm.runInContext(zoneSource, ctx);
  const ui = win.MotionZoneUI;
  // Lobby stays portrait even when Bay Run (landscape game) is focused
  ui.enterBigScreen(false);
  assert.equal(ui.state.console.pose, 'portrait');
  // Starting Bay Run switches to landscape pose & renders active game keys ("用道具") + menu hint in docked bottom bar
  ui.play('race', true);
  assert.equal(ui.state.console.pose, 'landscape');
  assert.match(consoleHtml, /class="mc-foot mc-night" data-playing=""/);
  assert.match(consoleHtml, /class="mc-foot-active-keys"/);
  assert.match(consoleHtml, /用道具/);
  assert.match(consoleHtml, /菜单/);
  assert.doesNotMatch(consoleHtml, /\bstyle="/);
});

test('Owner preview normalization, sorting, newestGameId exclusion, amber badges (Hall + Big Screen), and sign-out refresh', async () => {
  // 1. normalizeMotionCatalog preserves isOwnerPreview, reviewStatus, and signed preview URLs
  const payload = {
    authoritative: true,
    games: [
      {
        id: 'pub-old',
        isOfficial: true,
        sortOrder: 50,
        updatedAt: '2026-12-20T00:00:00Z',
        entryUrl: '/api/motion-games/play/pub-old/1/index.html',
        coverUrl: '/api/motion-games/play/pub-old/1/cover.png',
        title: { zh: '正式旧游', en: 'Published Old' },
      },
      {
        id: 'pub-new',
        isOfficial: false,
        sortOrder: 40,
        updatedAt: '2026-12-27T00:00:00Z',
        entryUrl: '/api/motion-games/play/pub-new/2/index.html',
        coverUrl: '/api/motion-games/play/pub-new/2/cover.png',
        title: { zh: '正式新游', en: 'Published New' },
      },
      {
        id: 'draft-pending',
        isOfficial: false,
        isOwnerPreview: true,
        reviewStatus: 'pending',
        sortOrder: 1,
        updatedAt: '2026-12-28T12:00:00Z',
        entryUrl: '/api/motion-games/preview/ptok/draft-pending/9/index.html',
        coverUrl: '/api/motion-games/preview/ptok/draft-pending/9/cover.png',
        title: { zh: '我的待审游戏', en: 'My Pending Game' },
      },
      {
        id: 'draft-update',
        isOfficial: false,
        isOwnerPreview: true,
        reviewStatus: 'needs_update',
        sortOrder: 0,
        updatedAt: '2026-12-28T11:00:00Z',
        entryUrl: '/api/motion-games/preview/ptok/draft-update/4/index.html',
        coverUrl: '/api/motion-games/preview/ptok/draft-update/4/cover.png',
        title: { zh: '需改游戏', en: 'Needs Update Game' },
      },
      {
        id: 'draft-rejected',
        isOfficial: false,
        isOwnerPreview: true,
        reviewStatus: 'rejected',
        sortOrder: 0,
        updatedAt: '2026-12-28T10:00:00Z',
        entryUrl: '/api/motion-games/preview/ptok/draft-rejected/3/index.html',
        coverUrl: '/api/motion-games/preview/ptok/draft-rejected/3/cover.png',
        title: { zh: '被拒游戏', en: 'Rejected Game' },
      },
    ],
  };

  const parsed = MI.normalizeMotionCatalog(payload);
  assert.equal(parsed.authoritative, true);
  assert.equal(parsed.games.length, 5);
  const pending = parsed.games.find((g) => g.id === 'draft-pending');
  assert.equal(pending.isOwnerPreview, true);
  assert.equal(pending.reviewStatus, 'pending');
  assert.equal(MI.motionGameUrl(pending, 'zh'), '/api/motion-games/preview/ptok/draft-pending/9/index.html?lang=zh-CN');
  assert.equal(MI.motionGameArt(pending, 'zh'), '/api/motion-games/preview/ptok/draft-pending/9/cover.png');
  assert.equal(parsed.games.find((g) => g.id === 'pub-new').isOwnerPreview, false);

  // 2. Mount MotionZoneUI with a simulated signed-in account and test Hall + Big Screen rendering & sign-out refresh
  const zoneSource = fs.readFileSync(new URL('../motion-zone.js', import.meta.url), 'utf8');
  const cssSource = fs.readFileSync(new URL('../motion.css', import.meta.url), 'utf8');

  // Verify crisp amber badge contrast (#b45309 bg + #ffffff text) in CSS
  assert.match(cssSource, /\.mh \.mz-preview-badge[\s\S]*?background:\s*#b45309;[\s\S]*?color:\s*#ffffff;/);
  assert.match(cssSource, /\.mh-tile > b\.is-preview[\s\S]*?background:\s*#b45309;[\s\S]*?color:\s*#ffffff;/);
  assert.match(cssSource, /\.mc \.mc-preview-badge[\s\S]*?background:\s*#b45309;[\s\S]*?color:\s*#ffffff;/);
  assert.match(cssSource, /\.mc-badge\.is-preview[\s\S]*?background:\s*#b45309;[\s\S]*?color:\s*#ffffff;/);

  let consoleHtml = '';
  let appHtml = '';
  let apiCalls = 0;
  let signedIn = true;
  const makeEl = (id) => ({
    id,
    dataset: {},
    style: { setProperty() {} },
    classList: { toggle() {}, add() {}, remove() {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    set innerHTML(v) {
      if (id === 'motion-console-root') consoleHtml = v;
      if (id === 'app') appHtml = v;
    },
    get innerHTML() { return id === 'motion-console-root' ? consoleHtml : id === 'app' ? appHtml : ''; },
    remove() {},
    appendChild() {},
    addEventListener() {},
  });
  const consoleRoot = makeEl('motion-console-root');
  const appRoot = makeEl('app');
  const doc = {
    documentElement: {},
    body: { classList: { add() {}, remove() {} }, appendChild() {} },
    fullscreenEnabled: false,
    fullscreenElement: null,
    getElementById: (id) => (id === 'motion-console-root' ? consoleRoot : id === 'app' ? appRoot : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: (t) => makeEl(t),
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
    S: { server: { ble: true, origin: 'https://ai-passport.folotoy.cn' } },
    C: { user: { id: 42, name: 'Creator' } },
    parseRoute: () => ({ name: 'motion', game: '' }),
    api: async () => {
      apiCalls++;
      return signedIn
        ? payload
        : { authoritative: true, games: payload.games.filter((g) => !g.isOwnerPreview) };
    },
    fetch: async () => ({ ok: false }),
    console,
  });

  vm.runInContext(zoneSource, ctx);
  const ui = win.MotionZoneUI;
  await ui.fetchCatalog();

  // Recent sort puts owner-preview games first (despite lower sortOrder); newestGameId excludes them
  const ordered = ui.orderedGames();
  assert.deepEqual(
    ordered.map((g) => g.id),
    ['draft-pending', 'draft-update', 'draft-rejected', 'pub-old', 'pub-new'],
  );
  assert.equal(ui.newestGameId(), 'pub-new');

  // Hall (zh): hero, shelf tiles, and game list cards all render amber preview badges with zero inline styles
  const hallZh = ui.render({ name: 'motion', game: '' });
  assert.match(hallZh, /class="mh-preview-row"><span class="mz-preview-badge">待审核 · 仅自己可见<\/span>/);
  assert.match(hallZh, /<b class="is-preview">待审核 · 仅自己可见<\/b>/);
  assert.match(hallZh, /<b class="is-preview">需修改 · 仅自己可见<\/b>/);
  assert.match(hallZh, /<b class="is-preview">未通过 · 仅自己可见<\/b>/);
  assert.match(hallZh, /class="mh-entry-preview"><span class="mz-preview-badge">待审核 · 仅自己可见<\/span>/);
  assert.doesNotMatch(hallZh, /\bstyle="/, 'Motion Hall HTML must stay CSP-compliant with zero inline styles');

  // Big Screen Console (zh): hero and shelf tiles render amber preview badges with zero inline styles
  ui.enterBigScreen(false);
  assert.match(consoleHtml, /class="mc-preview-row"><span class="mc-preview-badge">待审核 · 仅自己可见<\/span>/);
  assert.match(consoleHtml, /class="mc-badge is-preview">待审核 · 仅自己可见<\/span>/);
  assert.match(consoleHtml, /class="mc-badge is-preview">需修改 · 仅自己可见<\/span>/);
  assert.match(consoleHtml, /class="mc-badge is-preview">未通过 · 仅自己可见<\/span>/);
  assert.doesNotMatch(consoleHtml, /\bstyle="/, 'Big Screen Console HTML must stay CSP-compliant with zero inline styles');

  // English locale renders Pending / Needs update / Rejected + Only visible to you
  ctx.lang = 'en';
  const hallEn = ui.render({ name: 'motion', game: '' });
  assert.match(hallEn, /Pending · Only visible to you/);
  assert.match(hallEn, /Needs update · Only visible to you/);
  assert.match(hallEn, /Rejected · Only visible to you/);

  ui.exitBigScreen();
  ctx.lang = 'zh';

  // Sign out immediately strips owner-preview games and refreshes catalog without stale items
  signedIn = false;
  ctx.C.user = null;
  const callsBefore = apiCalls;
  ui.refreshCatalog({ signedOut: true });
  assert.equal(ui.state.games.some((g) => g.isOwnerPreview), false, 'sign-out must immediately drop stale owner-preview items');
  assert.equal(ui.state.focusId, 'pub-old');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(apiCalls, callsBefore + 1, 'refreshCatalog must refetch /api/motion-games on active Motion tab');
  assert.equal(ui.state.games.some((g) => g.isOwnerPreview), false);
});

test('Sandbox bridge recordPlay callback, developer.avatarUrl parsing, and deduplicated play reporting', async () => {
  // 1. normalizeMotionCatalog preserves developer.avatarUrl when present and omits it when absent
  const parsed = MI.normalizeMotionCatalog({
    authoritative: true,
    games: [
      {
        id: 'star-catch',
        isOfficial: false,
        entryUrl: '/api/motion-games/play/star-catch/5/index.html',
        coverUrl: '/api/motion-games/play/star-catch/5/cover.png',
        title: { zh: '捕星手', en: 'Star Catcher' },
        developer: { name: 'Alice', avatarUrl: 'https://cdn-passport.folotoy.cn/avatars/alice.webp' },
        playCount: 10,
      },
      {
        id: 'plain-dev',
        isOfficial: false,
        entryUrl: '/api/motion-games/play/plain-dev/1/index.html',
        coverUrl: '/api/motion-games/play/plain-dev/1/cover.png',
        title: { zh: '纯文本作者', en: 'Plain Dev' },
        developer: { name: 'Bob' },
      },
      {
        id: 'draft-game',
        isOfficial: false,
        isOwnerPreview: true,
        reviewStatus: 'pending',
        entryUrl: '/api/motion-games/preview/ptok/draft-game/1/index.html',
        coverUrl: '/api/motion-games/preview/ptok/draft-game/1/cover.png',
        title: { zh: '草稿游戏', en: 'Draft Game' },
        playCount: 0,
      },
    ],
  });
  assert.equal(parsed.games[0].developer.name, 'Alice');
  assert.equal(parsed.games[0].developer.avatarUrl, 'https://cdn-passport.folotoy.cn/avatars/alice.webp');
  assert.equal(parsed.games[1].developer.name, 'Bob');
  assert.equal('avatarUrl' in parsed.games[1].developer, false);

  // 2. attachMotionSandboxBridge invokes onRecordPlay on { __pm: 1, dir: 'g2h', type: 'recordPlay' }
  const msgListeners = new Set();
  const fakeWin = {
    addEventListener: (t, fn) => { if (t === 'message') msgListeners.add(fn); },
    removeEventListener: (t, fn) => { if (t === 'message') msgListeners.delete(fn); },
  };
  const fakeIframeWin = { postMessage() {} };
  const fakeIframe = { contentWindow: fakeIframeWin };
  let recordPlayCalls = 0;
  const handle = MI.attachMotionSandboxBridge({
    iframe: fakeIframe,
    zone: { seats: [undefined, undefined, undefined, undefined] },
    gameId: 'star-catch',
    hostWindow: fakeWin,
    onRecordPlay: () => { recordPlayCalls++; },
  });
  for (const fn of msgListeners) {
    fn({ source: {}, data: { __pm: 1, dir: 'g2h', type: 'recordPlay' } });
    fn({ source: fakeIframeWin, data: { __pm: 1, dir: 'g2h', type: 'recordPlay' } });
  }
  assert.equal(recordPlayCalls, 1, 'attachMotionSandboxBridge must invoke onRecordPlay for iframe recordPlay messages');
  handle.detach();

  // 3. MotionZoneUI wires onRecordPlay -> anonymous X-Motion-Start beacon, deduplicates per session, skips owner previews
  const zoneSource = fs.readFileSync(new URL('../motion-zone.js', import.meta.url), 'utf8');
  const winListeners = new Map();
  const elements = new Map();
  const makeEl = (tag, id = '') => {
    const el = {
      tagName: String(tag).toUpperCase(),
      id,
      dataset: {},
      style: { setProperty() {} },
      classList: { toggle() {}, add() {}, remove() {} },
      children: [],
      parentElement: null,
      contentWindow: tag === 'iframe' ? { postMessage() {}, addEventListener() {} } : undefined,
      focus() {},
      addEventListener() {},
      querySelector(sel) {
        if (sel === 'iframe') return el.children.find((c) => c.tagName === 'IFRAME') || null;
        return null;
      },
      querySelectorAll: () => [],
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        if (child.id) elements.set(child.id, child);
        return child;
      },
      remove() {
        if (el.id) elements.delete(el.id);
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
          el.parentElement = null;
        }
      },
      set innerHTML(v) {
        if (v === '') {
          for (const c of el.children) c.parentElement = null;
          el.children = [];
        }
      },
      get innerHTML() { return ''; },
    };
    if (id) elements.set(id, el);
    return el;
  };
  const body = makeEl('body', 'body');
  const consoleRoot = makeEl('div', 'motion-console-root');
  const doc = {
    documentElement: {},
    body,
    fullscreenEnabled: false,
    fullscreenElement: null,
    getElementById: (id) => elements.get(id) || null,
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
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent() {},
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ paddingLeft: '0' }),
  };
  const fetchCalls = [];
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
    esc: (v) => String(v ?? ''),
    S: { server: { ble: true, origin: 'https://ai-passport.folotoy.cn' } },
    C: { user: { id: 42 } },
    parseRoute: () => ({ name: 'motion', game: '' }),
    api: async () => ({
      authoritative: true,
      games: [
        {
          id: 'star-catch',
          isOfficial: false,
          entryUrl: '/api/motion-games/play/star-catch/5/index.html',
          coverUrl: '/api/motion-games/play/star-catch/5/cover.png',
          title: { zh: '捕星手', en: 'Star Catcher' },
          playCount: 10,
        },
        {
          id: 'draft-game',
          isOfficial: false,
          isOwnerPreview: true,
          reviewStatus: 'pending',
          entryUrl: '/api/motion-games/preview/ptok/draft-game/1/index.html',
          coverUrl: '/api/motion-games/preview/ptok/draft-game/1/cover.png',
          title: { zh: '草稿游戏', en: 'Draft Game' },
          playCount: 0,
        },
      ],
    }),
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 204 };
    },
    console,
  });

  vm.runInContext(zoneSource, ctx);
  const ui = win.MotionZoneUI;
  await ui.fetchCatalog();

  const emitRecordPlay = () => {
    const iframe = ui.state.sandboxBridge?.getIframe?.();
    assert.ok(iframe, 'sandbox bridge iframe must be mounted');
    for (const fn of winListeners.get('message') || []) {
      fn({ source: iframe.contentWindow, data: { __pm: 1, dir: 'g2h', type: 'recordPlay' } });
    }
  };

  // Launch star-catch and emit recordPlay twice in the same session -> only 1 beacon, count 10 -> 11
  ui.play('star-catch', true);
  emitRecordPlay();
  emitRecordPlay();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/motion-games/started/star-catch');
  assert.equal(fetchCalls[0].init.headers['X-Motion-Start'], '1');
  assert.equal(fetchCalls[0].init.cache, 'no-store');
  assert.equal(fetchCalls[0].init.credentials, 'omit');
  assert.equal(ui.state.counts['star-catch'], 11);

  // Close and relaunch star-catch -> deduplication resets, second beacon fires, count 11 -> 12
  ui.closeGame();
  ui.play('star-catch', true);
  emitRecordPlay();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls.length, 2);
  assert.equal(ui.state.counts['star-catch'], 12);

  // Owner preview game must never send play count beacons
  ui.closeGame();
  ui.play('draft-game', true);
  emitRecordPlay();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCalls.length, 2);
  assert.equal(ui.state.counts['draft-game'], undefined);
  assert.ok(consoleRoot);
});
