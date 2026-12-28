'use strict';
/* Motion Zone (体感专区 / MotionHall) + Big Screen Console (大屏模式 / MotionConsole)
 * + Native Desktop 4-Seat BLE Pad Manager (P1–P4) & window.PassportZone / __apMotionBleBridge.
 *
 * Strictly CSP-compliant: zero inline style attributes (dynamic styles applied via JS DOM). */

(() => {
  const MOTION_SVC = '97c10001-46f9-4b71-b6df-0c6cde4117a0';
  const MOTION_IN = '97c10002-46f9-4b71-b6df-0c6cde4117a0';
  const MOTION_OUT = '97c10003-46f9-4b71-b6df-0c6cde4117a0';
  const SETTINGS_KEY = 'motion-console:v1';
  const REACHES = [1.5, 2.1, 3];
  const SYSTEM_ITEMS = ['pads', 'settings', 'leave'];
  const SETTING_ITEMS = ['pointing', 'speed', 'sound', 'sort', 'setup'];
  const TILE_WIDTH = 330;
  const TILE_GAP = 20;
  const RETRY_FOR_MS = 60000;
  const RETRY_MS = [400, 800, 1500, 2000];
  const MOTION_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

  const MI = () => window.MotionInput || null;
  const curLocale = () => (typeof lang !== 'undefined' && lang === 'en' ? 'en' : 'zh');
  const gameItem = (id) => `game:${id}`;
  const turnFor = (pose) => (pose === 'landscape' ? 1 : 0);

  function loadConsoleSettings() {
    const fallback = { pointing: true, speed: 1, sound: 2 };
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return {
        pointing: typeof saved.pointing === 'boolean' ? saved.pointing : fallback.pointing,
        speed: saved.speed === 0 || saved.speed === 1 || saved.speed === 2 ? saved.speed : fallback.speed,
        sound: saved.sound === 0 || saved.sound === 1 || saved.sound === 2 || saved.sound === 3 ? saved.sound : fallback.sound,
      };
    } catch {
      return fallback;
    }
  }

  function saveConsoleSettings(next) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch { /* ignore private mode */ }
  }

  /* ==================== State ==================== */

  function makeSeat(idx) {
    return {
      index: idx,
      device: null,
      conn: null,
      input: null,
      output: null,
      rawOutput: null,
      motionZero: '',
      connected: false,
      name: '',
      busy: '',
      error: '',
      lost: '',
      note: '',
      retries: 0,
      awaySince: 0,
      retryTimer: null,
      everLinked: false,
      onPacket: null,
      onLost: null,
    };
  }

  const MZ = {
    catalogLoaded: false,
    catalogFetching: false,
    catalogRefetchNeeded: false,
    catalogAccountKey: '',
    authoritativeCatalog: false,
    playsLoaded: false,
    games: [],
    counts: null,
    popular: false,
    focusId: 'race',
    userFocused: false,
    detailId: '',
    playingId: null,
    round: 0,
    stageReady: false,
    stageKey: '',
    recordedPlayKey: '',
    sandboxBridge: null,
    bigScreen: false,
    stuck: false,
    seats: [makeSeat(0), makeSeat(1), makeSeat(2), makeSeat(3)],
    picker: {
      open: false,
      seat: 0,
      scanning: false,
      devices: [],
      selectedIdx: 0,
      error: '',
      resolve: null,
      reject: null,
      pollTimer: null,
      scanTimer: null,
    },
    console: {
      stack: [{ name: 'home', on: 'game:race', game: 'race' }],
      input: 'mouse',
      held: null,
      holdProgress: 0,
      holdIntent: null,
      dropSure: null,
      dropTimer: null,
      menuPaused: true,
      veil: false,
      veilTimer: null,
      pose: 'portrait',
      focusState: 'play',
      gameOn: '',
      stripOn: false,
      toast: null,
      toastTimer: null,
      fullscreen: false,
      settings: loadConsoleSettings(),
      gripShown: new Set(),
      waved: new Set(),
      keysDown: false,
      swungAt: -Infinity,
      clockText: '',
      clockTimer: null,
      pilotTimer: null,
      rafId: 0,
      handsTimers: [],
      backdropSerial: 0,
      backdropLastChange: 0,
      backdropTimer: null,
      clipTimer: null,
      hoverTimer: null,
      lastMouse: { x: -1, y: -1 },
    },
    engines: {
      sound: null,
      reader: null,
      pointer: null,
      watcher: null,
      mimic: null,
      painter: null,
      stillness: null,
    },
    aim: {
      x: 0,
      y: 0,
      drawnX: 0,
      drawnY: 0,
      placed: false,
      snapUntil: 0,
      moved: false,
      movedAt: 0,
      inside: false,
      drawing: false,
      list: [],
      at: -1,
      node: null,
      scanned: 0,
      guess: false,
      from: { x: 0, y: 0, node: null, at: 0 },
      steady: true,
    },
  };

  function ensureEngines() {
    const mi = MI();
    if (!mi) return false;
    if (!MZ.games.length) {
      MZ.games = mi.officialMotionGames.slice();
      MZ.focusId = orderedGames()[0]?.id || 'race';
      MZ.console.stack[0] = { name: 'home', on: gameItem(MZ.focusId), game: MZ.focusId };
    }
    if (!MZ.engines.sound) {
      MZ.engines.sound = new mi.ConsoleSound();
      MZ.engines.sound.setLevel(MZ.console.settings.sound);
      MZ.engines.reader = new mi.KeyReader();
      MZ.engines.pointer = new mi.AirPointer();
      MZ.engines.watcher = new mi.HoldWatcher();
      MZ.engines.mimic = new mi.FrameMimic();
      MZ.engines.painter = new mi.PadPainter(() => (MZ.seats[0].connected ? MZ.seats[0].output : null));
      MZ.engines.stillness = new mi.Stillness();
    }
    return true;
  }

  /* ==================== Catalog & Ordering ==================== */

  function currentAccountKey() {
    const origin = (typeof S !== 'undefined' && S && S.server && S.server.origin) || '';
    const hasC = typeof C !== 'undefined' && C !== null;
    const uid = !hasC
      ? 'anon'
      : C.user === undefined
        ? 'unknown'
        : C.user
          ? String(C.user.id ?? C.user.email ?? C.user.maskedPhone ?? 'signed-in')
          : 'anon';
    return `${origin}|${uid}`;
  }

  function ownerPreviewText(game, loc, t) {
    if (!game || !game.isOwnerPreview) return '';
    const mi = MI();
    const status = (mi && typeof mi.ownerPreviewStatusLabel === 'function')
      ? mi.ownerPreviewStatusLabel(game, loc)
      : ((t.reviewStatus && (t.reviewStatus[game.reviewStatus] || t.reviewStatus.pending)) || (loc === 'en' ? 'Pending' : '待审核'));
    const vis = (t && t.ownerPreview) || (loc === 'en' ? 'Only visible to you' : '仅自己可见');
    return `${status} · ${vis}`;
  }

  function newestGameId() {
    const published = MZ.games.filter((g) => !g.isOwnerPreview);
    if (!published.length) return '';
    return published.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]?.id || '';
  }

  function playsOf(id) {
    if (MZ.counts && typeof MZ.counts[id] === 'number') return MZ.counts[id];
    const g = MZ.games.find((x) => x.id === id);
    return g && typeof g.playCount === 'number' ? g.playCount : undefined;
  }

  function orderedGames() {
    const list = MZ.games.slice();
    if (MZ.popular) {
      return list.sort((a, b) => (playsOf(b.id) ?? -1) - (playsOf(a.id) ?? -1) || (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    const previewCmp = (a, b) => Number(Boolean(b.isOwnerPreview)) - Number(Boolean(a.isOwnerPreview));
    if (MZ.authoritativeCatalog) {
      return list.sort((a, b) => previewCmp(a, b) || (b.sortOrder || 0) - (a.sortOrder || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return list.sort((a, b) => previewCmp(a, b) || (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function gameById(id) {
    return MZ.games.find((g) => g.id === id) || null;
  }

  function artOf(game) {
    const mi = MI();
    return mi && game ? mi.motionGameArt(game, curLocale()) : '';
  }

  function sceneOf(game) {
    const mi = MI();
    if (!mi || !game) return '';
    return (!game.isPackaged && mi.stillFor(game.id)) || mi.motionGameArt(game, curLocale());
  }

  function syncFocusToGames(preferFirst = false) {
    const ordered = orderedGames();
    if (preferFirst || !MZ.games.some((g) => g.id === MZ.focusId)) {
      MZ.focusId = ordered[0]?.id || '';
      if (MZ.console.stack[0]?.name === 'home') {
        MZ.console.stack[0] = { name: 'home', on: MZ.focusId ? gameItem(MZ.focusId) : 'pads', game: MZ.focusId };
      }
    }
  }

  function refreshMotionCatalog(options = {}) {
    const signedOut = Boolean(options && options.signedOut) || (typeof C !== 'undefined' && C && C.user === null);
    if (signedOut && MZ.games.some((g) => g.isOwnerPreview)) {
      MZ.games = MZ.games.filter((g) => !g.isOwnerPreview);
      if (!MZ.games.length && MI()) {
        MZ.authoritativeCatalog = false;
        MZ.games = MI().officialMotionGames.slice();
      }
      if (MZ.detailId && !MZ.games.some((g) => g.id === MZ.detailId)) {
        MZ.detailId = '';
      }
      syncFocusToGames(false);
    }
    MZ.catalogLoaded = false;
    MZ.catalogAccountKey = '';
    if (MZ.catalogFetching) {
      MZ.catalogRefetchNeeded = true;
      refreshMotionUI();
      return;
    }
    const onMotion = (typeof parseRoute === 'function' && parseRoute().name === 'motion') || MZ.bigScreen;
    if (onMotion) {
      refreshMotionUI();
      void fetchMotionCatalog();
    }
  }

  async function fetchMotionCatalog() {
    if (!ensureEngines()) return;
    if (MZ.catalogFetching) {
      MZ.catalogRefetchNeeded = true;
      return;
    }
    MZ.catalogFetching = true;
    MZ.catalogRefetchNeeded = false;
    const reqAccountKey = currentAccountKey();
    const mi = MI();
    try {
      const data = await api('motion-games', undefined, 12000);
      const parsed = mi.normalizeMotionCatalog(data);
      if (parsed.authoritative) {
        MZ.authoritativeCatalog = true;
        MZ.games = parsed.games;
      } else {
        MZ.authoritativeCatalog = false;
        MZ.games = [...mi.officialMotionGames, ...parsed.games];
      }
      syncFocusToGames(!MZ.userFocused);
      MZ.catalogAccountKey = reqAccountKey;
      MZ.catalogLoaded = true;
      refreshMotionViewIfActive();
      if (MZ.bigScreen) renderConsoleOverlay();
    } catch {
      /* Offline or upstream unavailable: keep built-in officialMotionGames */
    } finally {
      MZ.catalogFetching = false;
      if (MZ.catalogRefetchNeeded || (MZ.catalogLoaded && currentAccountKey() !== reqAccountKey)) {
        MZ.catalogRefetchNeeded = false;
        MZ.catalogLoaded = false;
        void fetchMotionCatalog();
      }
    }
  }

  async function fetchMotionPlays() {
    if (MZ.playsLoaded) return;
    MZ.playsLoaded = true;
    try {
      const r = await fetch('/motion-games/plays.json', { cache: 'no-store' });
      if (!r.ok) return;
      const data = await r.json();
      if (data && data.counts && typeof data.counts === 'object') {
        MZ.counts = data.counts;
        refreshMotionViewIfActive();
      }
    } catch { /* ignore */ }
  }

  async function recordMotionPlay(game) {
    if (!game || game.isOwnerPreview || !MOTION_SLUG_RE.test(game.id)) return false;
    const sessionKey = MZ.stageKey || `${game.id}:${MZ.round}:${curLocale()}`;
    if (MZ.recordedPlayKey === sessionKey) return false;
    MZ.recordedPlayKey = sessionKey;
    try {
      const r = await fetch('/motion-games/started/' + encodeURIComponent(game.id), {
        headers: { 'X-Motion-Start': '1' },
        cache: 'no-store',
        credentials: 'omit',
      });
      if (!r.ok) return false;
      MZ.counts = { ...(MZ.counts || {}), [game.id]: (playsOf(game.id) ?? 0) + 1 };
      refreshMotionViewIfActive();
      if (MZ.bigScreen) renderConsoleOverlay();
      return true;
    } catch {
      return false;
    }
  }

  /* ==================== SVG & Markup Helpers ==================== */

  function padGlyphSvg() {
    return '<svg class="mc-pad" viewBox="0 0 44 44" aria-hidden="true">'
      + '<rect class="mc-pad-body" x="6.5" y="3" width="22" height="38" rx="5"/>'
      + '<rect class="mc-pad-screen" x="10.5" y="9" width="14" height="15" rx="1.8"/>'
      + '<rect class="mc-pad-key" x="31" y="6.2" width="7.4" height="9.2" rx="2.6"/>'
      + '<rect class="mc-pad-key" x="31" y="17.4" width="7.4" height="9.2" rx="2.6"/>'
      + '<rect class="mc-pad-key" x="31" y="28.6" width="7.4" height="9.2" rx="2.6"/>'
      + '</svg>';
  }

  function padMenuSvg(words) {
    const items = (words || []).map((word, index) => (
      `<g${!index ? ' data-on=""' : ''}><rect x="68" y="${23 + index * 23}" width="54" height="20" rx="4"/>`
      + `<text x="95" y="${36.6 + index * 23}" text-anchor="middle">${esc(word)}</text></g>`
    )).join('');
    const keys = [18, 48, 78].map((y, idx) => `<rect class="${idx === 2 ? 'key' : 'body'}" x="139" y="${y}" width="14" height="24" rx="5"/>`).join('');
    return `<svg class="mc-padmenu" viewBox="0 0 200 120" aria-hidden="true"><rect class="body" x="56" y="6" width="78" height="126" rx="14"/><rect class="screen" x="64" y="18" width="62" height="78" rx="6"/>${items}${keys}</svg>`;
  }

  const CHEVRONS = {
    left: 'M2.4 -4.6 L-2.4 0 L2.4 4.6',
    right: 'M-2.4 -4.6 L2.4 0 L-2.4 4.6',
    up: 'M-4.6 2.4 L0 -2.4 L4.6 2.4',
    down: 'M-4.6 -2.4 L0 2.4 L4.6 -2.4',
  };

  function keyGlyphSvg(lit, pose, arrows) {
    const wide = pose === 'landscape';
    const turn = wide ? ' transform="translate(66 0) rotate(90)"' : '';
    const rows = [['up', 12], ['middle', 33], ['down', 54]];
    const centre = (y) => (wide ? `${66 - y} 37` : `37 ${y}`);
    const rects = rows.map(([key, y]) => (
      `<rect class="mc-pad-key"${lit.includes(key) ? ' data-lit=""' : ''} x="27.5" y="${y - 9}" width="19" height="18" rx="5"/>`
    )).join('');
    const arrs = arrows ? rows.map(([key, y]) => (
      arrows[key] ? `<path class="mc-keys-arrow" transform="translate(${centre(y)})" d="${CHEVRONS[arrows[key]]}"/>` : ''
    )).join('') : '';
    return `<svg class="mc-keys"${wide ? ' data-wide=""' : ''} viewBox="${wide ? '0 0 66 48' : '0 0 48 66'}" aria-hidden="true">`
      + `<g${turn}><path class="mc-keys-body" d="M8 3 H17 a7 7 0 0 1 7 7 V56 a7 7 0 0 1 -7 7 H8 Z"/>${rects}</g>${arrs}</svg>`;
  }

  function gameKeysHtml(pose, keys, label) {
    if (!keys) return '';
    const order = pose === 'landscape' ? ['down', 'middle', 'up'] : ['up', 'middle', 'down'];
    const rows = order.filter((k) => keys[k]);
    if (!rows.length) return '';
    return `<ul class="mc-game-keys" aria-label="${esc(label)}">${rows.map((k) => `<li>${keyGlyphSvg([k], pose)}${esc(keys[k])}</li>`).join('')}</ul>`;
  }

  const playTriSvg = () => '<svg class="mh-play" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.2 L17 10 L5 16.8 Z"/></svg>';
  const mcGoSvg = () => '<svg class="mc-go" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.2 L17 10 L5 16.8 Z"/></svg>';
  const chevronSvg = (back) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${back ? 'M15 5 L8 12 L15 19' : 'M9 5 L16 12 L9 19'}"/></svg>`;
  const fullIconSvg = () => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/></svg>';
  const airIconSvg = () => '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" aria-hidden="true"><path d="M7 4 L26 15.4 L17 17.6 L12.4 26 Z"/></svg>';
  const gamepadIconSvg = () => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M6.5 7.5h11a4.5 4.5 0 0 1 4.4 5.4l-.9 4.2a2.6 2.6 0 0 1-4.5 1.1l-1.9-2a1.6 1.6 0 0 0-1.15-.5h-2.9a1.6 1.6 0 0 0-1.15.5l-1.9 2a2.6 2.6 0 0 1-4.5-1.1l-.9-4.2A4.5 4.5 0 0 1 6.5 7.5Z"/>'
    + '<path d="M8.5 10.5v3M7 12h3"/><circle cx="15.2" cy="11.2" r=".9" fill="currentColor" stroke="none"/><circle cx="17.2" cy="12.8" r=".9" fill="currentColor" stroke="none"/></svg>';

  function systemIconSvg(name) {
    if (name === 'pads') return padGlyphSvg();
    if (name === 'settings') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.4"/><circle cx="8.5" cy="17" r="2.4"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M9 4v3a2 2 0 0 1-2 2H4M20 9h-3a2 2 0 0 1-2-2V4M15 20v-3a2 2 0 0 1 2-2h3M4 15h3a2 2 0 0 1 2 2v3"/></svg>';
  }

  function stepButtonSvg(words) {
    return '<svg viewBox="0 0 200 120" aria-hidden="true">'
      + `<rect class="on" x="24" y="36" width="152" height="46" rx="14"/><text class="t on is-big" x="100" y="64.5" text-anchor="middle">${esc(words)}</text>`
      + '<path class="hand" d="M138 62 L166 87 L153.5 89 L148 101 Z"/></svg>';
  }

  function stepListSvg(t) {
    const title = `${t.brand} ${t.chooser}`.slice(0, 26);
    return '<svg viewBox="0 0 200 120" aria-hidden="true">'
      + `<rect class="a" x="22" y="10" width="156" height="102" rx="10"/><text class="t is-left" x="34" y="29">${esc(title)}</text>`
      + '<rect class="on" x="30" y="38" width="140" height="22" rx="5"/><text class="t on is-left" x="40" y="52.8">Passport-7A2C</text>'
      + `<rect class="c" x="30" y="63" width="140" height="20" rx="5"/><rect class="key" x="132" y="90" width="38" height="16" rx="5"/><text class="t on" x="151" y="101.4" text-anchor="middle">${esc(t.pair)}</text></svg>`;
  }

  const peopleOf = (game, loc) => (game.tags[loc] || []).find((tag) => /\d.*(人|player|手柄|pad)/i.test(tag)) || '';
  const briefOf = (game, loc) => [peopleOf(game, loc), (game.grip[loc] || '').split(' · ')[0]].filter(Boolean).join(' · ');

  /** Applies background images and CSS custom properties via JS DOM APIs (keeps CSP style-src 'self' strict). */
  function applyMotionDynamicStyles(root) {
    if (!root) return;
    root.querySelectorAll('[data-bg]').forEach((el) => {
      const src = el.dataset.bg || '';
      el.style.backgroundImage = src ? `url("${src.replace(/"/g, '\\"')}")` : '';
    });
    if (root.dataset && root.dataset.ringX !== undefined) {
      root.style.setProperty('--ring-x', root.dataset.ringX);
    }
    root.querySelectorAll('[data-ring-x]').forEach((el) => {
      el.style.setProperty('--ring-x', el.dataset.ringX);
    });
  }

  /* ==================== Native Go BLE Pad Bridge (4 Seats P1–P4) ==================== */

  function bleSupported() {
    return !!(typeof S !== 'undefined' && S.server && S.server.ble && window.PB && window.PB.bridge);
  }

  function isMotionPadAdvert(d) {
    if (!d || !d.id) return false;
    const svcs = (d.services || []).map((s) => String(s).toLowerCase());
    if (svcs.includes(MOTION_SVC)) return true;
    const name = String(d.name || '');
    if (!name) return false;
    if (/^AI-PASSPORT-OTA-/i.test(name) || /^BLUFI_/i.test(name)) return false;
    return /^(Passport|AI-Passport|AI Passport)/i.test(name);
  }

  class DesktopGattChar extends EventTarget {
    constructor(device, serviceUuid, charUuid) {
      super();
      this.device = device;
      this.serviceUuid = serviceUuid.toLowerCase();
      this.uuid = charUuid.toLowerCase();
      this.value = null;
      this._subscribed = false;
    }

    async readValue() {
      const bytes = await this.device._conn.read(this.serviceUuid, this.uuid);
      this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return this.value;
    }

    async writeValueWithResponse(buf) {
      const bytes = ArrayBuffer.isView(buf)
        ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        : new Uint8Array(buf);
      await this.device._conn.write(this.serviceUuid, this.uuid, bytes);
    }

    writeValue(buf) { return this.writeValueWithResponse(buf); }
    writeValueWithoutResponse(buf) { return this.writeValueWithResponse(buf); }

    async startNotifications() {
      if (this._subscribed) return this;
      this._subscribed = true;
      await this.device._conn.subscribe(this.serviceUuid, this.uuid, (bytes) => {
        this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.dispatchEvent(new Event('characteristicvaluechanged'));
      });
      return this;
    }

    async stopNotifications() {
      this._subscribed = false;
      return this;
    }
  }

  class DesktopPadDevice extends EventTarget {
    constructor(id, name) {
      super();
      this.id = id;
      this.name = name || 'AI Passport';
      this._conn = null;
      this._chars = new Map();
      const self = this;
      this.gatt = {
        device: self,
        get connected() { return !!(self._conn && self._conn.connected); },
        async connect() {
          if (self._conn && self._conn.connected) return self.gatt;
          if (!window.PB || !window.PB.bridge) throw new Error('Bluetooth bridge unavailable');
          const conn = await window.PB.bridge.connect(self.id);
          self._conn = conn;
          if (conn.name) self.name = conn.name;
          self._chars.clear();
          conn.onDisconnect = () => {
            if (self._conn === conn) {
              self._conn = null;
              self.dispatchEvent(new Event('gattserverdisconnected'));
            }
          };
          return self.gatt;
        },
        disconnect() {
          const conn = self._conn;
          self._conn = null;
          if (conn) {
            conn.onDisconnect = () => {};
            conn.close();
            self.dispatchEvent(new Event('gattserverdisconnected'));
          }
        },
        async getPrimaryService(uuid) {
          if (!self._conn || !self._conn.connected) throw new Error('GATT server disconnected');
          const svc = String(uuid).toLowerCase();
          return {
            uuid: svc,
            device: self,
            async getCharacteristic(cuuid) {
              const ch = String(cuuid).toLowerCase();
              const k = `${svc}/${ch}`;
              if (!self._chars.has(k)) self._chars.set(k, new DesktopGattChar(self, svc, ch));
              return self._chars.get(k);
            },
          };
        },
      };
    }
  }

  function seatOfDeviceId(devId) {
    return MZ.seats.findIndex((s) => s.connected && s.device && s.device.id === devId);
  }

  function stopPickerScan() {
    if (MZ.picker.pollTimer) { clearInterval(MZ.picker.pollTimer); MZ.picker.pollTimer = null; }
    if (MZ.picker.scanTimer) { clearInterval(MZ.picker.scanTimer); MZ.picker.scanTimer = null; }
    MZ.picker.scanning = false;
    if (window.PB && window.PB.bridge) window.PB.bridge.stopScan().catch(() => {});
  }

  function closeBlePicker(selectedDevice, err) {
    stopPickerScan();
    const res = MZ.picker.resolve;
    const rej = MZ.picker.reject;
    MZ.picker.open = false;
    MZ.picker.resolve = null;
    MZ.picker.reject = null;
    MZ.picker.error = '';
    renderBlePicker();
    if (selectedDevice) res && res(selectedDevice);
    else if (rej) rej(err || new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'));
  }

  async function pickerScanTick(force = false) {
    if (!MZ.picker.open || !bleSupported()) return;
    MZ.picker.scanning = true;
    try {
      await window.PB.bridge.scan(25, force);
      MZ.picker.error = '';
    } catch (e) {
      MZ.picker.error = (e && e.message) || String(e);
      MZ.picker.scanning = false;
      MZ.picker.devices = [];
    }
    renderBlePicker();
  }

  async function pickerPollTick() {
    if (!MZ.picker.open || !bleSupported()) return;
    try {
      const r = await window.PB.bridge.devices();
      MZ.picker.scanning = !!r.scanning;
      if (r.scanError) {
        MZ.picker.error = r.scanError;
        MZ.picker.devices = [];
        renderBlePicker();
        return;
      }
      MZ.picker.devices = (r.devices || []).filter(isMotionPadAdvert);
      if (MZ.picker.selectedIdx >= MZ.picker.devices.length) MZ.picker.selectedIdx = Math.max(0, MZ.picker.devices.length - 1);
    } catch { /* keep last list */ }
    renderBlePicker();
  }

  function openBlePicker(seatIndex = 0) {
    if (!bleSupported()) {
      return Promise.reject(new DOMException('Bluetooth unavailable', 'NotSupportedError'));
    }
    if (MZ.picker.open) closeBlePicker(null);
    return new Promise((resolve, reject) => {
      MZ.picker.open = true;
      MZ.picker.seat = seatIndex;
      MZ.picker.devices = [];
      MZ.picker.selectedIdx = 0;
      MZ.picker.error = '';
      MZ.picker.resolve = resolve;
      MZ.picker.reject = reject;
      renderBlePicker();
      pickerScanTick(false);
      pickerPollTick();
      MZ.picker.scanTimer = setInterval(() => pickerScanTick(false), 4000);
      MZ.picker.pollTimer = setInterval(pickerPollTick, 800);
    });
  }

  function renderBlePicker() {
    let host = document.getElementById('mz-picker-host');
    if (!MZ.picker.open) {
      if (host) host.remove();
      return;
    }
    if (!host) {
      host = document.createElement('div');
      host.id = 'mz-picker-host';
      document.body.appendChild(host);
    }
    const mi = MI();
    const t = mi ? mi.hallCopy[curLocale()] : {};
    const listHtml = MZ.picker.devices.length
      ? MZ.picker.devices.map((d, idx) => {
          const usedSeat = seatOfDeviceId(d.id);
          const pill = usedSeat >= 0
            ? `<span class="mz-picker-pill is-used">${esc(t.pickerInUse(`P${usedSeat + 1}`))}</span>`
            : `<span class="mz-picker-pill">${esc(t.connect)}</span>`;
          return `<button type="button" class="mz-picker-row" data-mz-pick="${esc(d.id)}" data-mz-idx="${idx}"${idx === MZ.picker.selectedIdx ? ' data-selected=""' : ''}${usedSeat >= 0 ? ' disabled' : ''}>`
            + `<span><strong>${esc(d.name || 'Passport')}</strong><small>${d.rssi ? `${d.rssi} dBm` : ''}</small></span>${pill}</button>`;
        }).join('')
      : `<div class="searching">${MZ.picker.scanning ? `<span class="spinner"></span>${esc(t.pickerScanning)}` : esc(t.pickerNone)}</div>`;

    host.innerHTML = `<div class="mz-picker-backdrop" data-mz-picker-close="backdrop">
      <div class="mz-picker" role="dialog" aria-modal="true" aria-labelledby="mz-picker-title">
        <div class="mz-picker-head">
          <h2 id="mz-picker-title">${esc(t.pickerTitle)} · P${MZ.picker.seat + 1}</h2>
          <button type="button" class="mz-picker-close" data-mz-picker-close="btn" aria-label="${esc(t.pickerCancel)}">×</button>
        </div>
        <p class="mz-picker-sub">${esc(t.pickerSub)}</p>
        ${MZ.picker.error ? `<div class="notice red mt10">${esc(MZ.picker.error)}</div><div class="sp12"></div>` : ''}
        <div class="mz-picker-list">${listHtml}</div>
        <div class="mz-picker-foot">
          <button type="button" class="btn ghost small" data-mz-picker-rescan="">${esc(t.pickerRescan)}</button>
          <button type="button" class="btn small" data-mz-picker-close="btn">${esc(t.pickerCancel)}</button>
        </div>
      </div>
    </div>`;
  }

  function frameWindow() {
    if (MZ.sandboxBridge) return null;
    const f = document.querySelector('.motion-zone-stage iframe');
    try { return (f && f.contentWindow) || null; } catch { return null; }
  }

  function detachSandboxBridge() {
    if (MZ.sandboxBridge) {
      MZ.sandboxBridge.detach();
      MZ.sandboxBridge = null;
    }
  }

  function activePose() {
    if (MZ.playingId === null) return 'portrait';
    const mi = MI();
    const g = gameById(MZ.playingId);
    const guide = g && mi ? mi.guideFor(g.id) : null;
    return guide ? guide.pose : 'portrait';
  }

  function syncZoneObject() {
    const p1 = MZ.seats[0];
    const zone = window.PassportZone;
    if (!zone) return;
    zone.device = p1.connected ? p1.device : null;
    zone.channels = p1.connected && p1.input && p1.output
      ? { device: p1.device, input: p1.input, output: p1.output, get motionZero() { return p1.motionZero; }, set motionZero(v) { p1.motionZero = v; } }
      : undefined;
    zone.away = p1.lost || '';
    zone.awayNote = p1.note || '';
    for (let i = 0; i < 4; i++) {
      const s = MZ.seats[i];
      zone.seats[i] = s.connected && s.input && s.output
        ? { device: s.device, input: s.input, output: s.output, get motionZero() { return s.motionZero; }, set motionZero(v) { s.motionZero = v; } }
        : undefined;
    }
    MZ.sandboxBridge?.syncSeats();
  }

  function releasePad(seatIdx) {
    const s = MZ.seats[seatIdx];
    if (!s || !s.connected || !s.output) return;
    s.output.writeValueWithResponse(Uint8Array.of(1, 1, 0)).catch(() => {});
  }

  async function linkSeatDevice(seatIdx, device) {
    const s = MZ.seats[seatIdx];
    const mi = MI();
    const loc = curLocale();
    const tc = mi.consoleCopy[loc];
    s.busy = tc.connecting;
    s.error = '';
    s.device = device;
    refreshMotionUI();
    try {
      await device.gatt.connect();
      const service = await device.gatt.getPrimaryService(MOTION_SVC);
      const input = await service.getCharacteristic(MOTION_IN);
      const rawOut = await service.getCharacteristic(MOTION_OUT);
      const output = seatIdx === 0 ? new mi.PadOutput(rawOut) : rawOut;

      if (s.input && s.onPacket) s.input.removeEventListener('characteristicvaluechanged', s.onPacket);
      if (s.device && s.onLost) s.device.removeEventListener('gattserverdisconnected', s.onLost);

      s.input = input;
      s.rawOutput = rawOut;
      s.output = output;
      s.motionZero = '';
      s.name = device.name || `Passport P${seatIdx + 1}`;

      if (seatIdx === 0) {
        s.onPacket = (ev) => handlePrimaryPacket(ev);
        input.addEventListener('characteristicvaluechanged', s.onPacket);
      }
      s.onLost = () => handleSeatDisconnected(seatIdx, device);
      device.addEventListener('gattserverdisconnected', s.onLost);

      await input.startNotifications();
      s.connected = true;
      s.everLinked = true;
      s.busy = '';
      s.error = '';
      s.lost = '';
      s.note = '';
      s.retries = 0;
      s.awaySince = 0;
      if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
      syncZoneObject();

      if (MZ.engines.sound) MZ.engines.sound.joined();
      if (seatIdx === 0) {
        MZ.console.input = 'pad';
        MZ.engines.stillness = new mi.Stillness();
        syncConsolePadOwnership();
      }
      if (MZ.playingId) {
        try { frameWindow()?.PassportPad?.joinZone?.(seatIdx); } catch { /* ignore */ }
      } else if (!MZ.bigScreen) {
        releasePad(seatIdx);
      }
      if (MZ.bigScreen) {
        showConsoleToast(tc.connected(`P${seatIdx + 1}`), 'good');
      }
      refreshMotionUI();
      return true;
    } catch (e) {
      s.busy = '';
      s.connected = false;
      s.error = (e && e.message) || String(e);
      syncZoneObject();
      if (MZ.engines.sound) MZ.engines.sound.failed();
      refreshMotionUI();
      return false;
    }
  }

  function handleSeatDisconnected(seatIdx, device) {
    const s = MZ.seats[seatIdx];
    if (s.device !== device) return;
    s.connected = false;
    s.input = null;
    s.output = null;
    s.rawOutput = null;
    syncZoneObject();

    if (seatIdx === 0) {
      MZ.console.held = null;
      setConsoleHold(0, 'menu');
      MZ.engines.reader?.reset();
      MZ.engines.watcher?.reset();
      MZ.engines.painter?.stop();
      if (MZ.console.input === 'pad') MZ.console.input = 'mouse';
    }

    if (s.everLinked) {
      if (!s.awaySince) s.awaySince = performance.now();
      if (performance.now() - s.awaySince < RETRY_FOR_MS) {
        s.lost = 'retry';
        const delay = RETRY_MS[Math.min(s.retries++, RETRY_MS.length - 1)];
        if (MZ.bigScreen && !MZ.console.waved.has(seatIdx) && topView().name !== 'pads' && topView().name !== 'lost') {
          openLostOverlay(seatIdx);
        }
        refreshMotionUI();
        s.retryTimer = setTimeout(async () => {
          s.retryTimer = null;
          if (s.device !== device || s.connected || s.lost !== 'retry') return;
          const ok = await linkSeatDevice(seatIdx, device);
          if (!ok && s.device === device && !s.connected) {
            handleSeatDisconnected(seatIdx, device);
          }
        }, delay);
        return;
      }
      s.lost = 'pick';
      refreshMotionUI();
      return;
    }
    refreshMotionUI();
  }

  async function connectSeat(seatIdx) {
    ensureEngines();
    const s = MZ.seats[seatIdx];
    if (!s) return false;
    if (s.connected) return true;
    // P1 runs lobby & menus, so first pad goes to P1 unless connecting an explicitly lost seat
    const targetIdx = (!MZ.seats[0].connected && !MZ.seats[0].busy && !s.lost) ? 0 : seatIdx;
    const target = MZ.seats[targetIdx];
    if (target.retryTimer) { clearTimeout(target.retryTimer); target.retryTimer = null; }
    let chosen;
    try {
      chosen = await openBlePicker(targetIdx);
    } catch {
      return false;
    }
    const existing = seatOfDeviceId(chosen.id);
    if (existing >= 0 && existing !== targetIdx) {
      const loc = curLocale();
      target.error = loc === 'en' ? 'Already assigned to another player.' : '这只手柄已分配给其他玩家。';
      refreshMotionUI();
      return false;
    }
    const dev = new DesktopPadDevice(chosen.id, chosen.name);
    return linkSeatDevice(targetIdx, dev);
  }

  function dropSeat(seatIdx) {
    const s = MZ.seats[seatIdx];
    if (!s) return;
    if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = null; }
    try { frameWindow()?.PassportPad?.leaveZone?.(seatIdx); } catch { /* ignore */ }
    const dev = s.device;
    if (s.input && s.onPacket) s.input.removeEventListener('characteristicvaluechanged', s.onPacket);
    if (dev && s.onLost) dev.removeEventListener('gattserverdisconnected', s.onLost);
    s.device = null;
    s.input = null;
    s.output = null;
    s.rawOutput = null;
    s.connected = false;
    s.everLinked = false;
    s.lost = '';
    s.busy = '';
    s.error = '';
    s.note = '';
    s.awaySince = 0;
    s.retries = 0;
    if (dev && dev.gatt.connected) dev.gatt.disconnect();
    syncZoneObject();
    if (seatIdx === 0) {
      MZ.engines.painter?.stop();
      if (MZ.console.input === 'pad') MZ.console.input = 'mouse';
    }
    refreshMotionUI();
  }

  function dropAllSeats() {
    for (let i = 3; i >= 0; i--) dropSeat(i);
  }

  function installGlobals() {
    window.__apMotionBleBridge = {
      isSupported: () => bleSupported(),
      getDevices: () => MZ.seats.filter((s) => s.connected && s.device).map((s) => s.device),
      requestDevice: async () => {
        const chosen = await openBlePicker(Math.max(0, MZ.seats.findIndex((s) => !s.connected)));
        return new DesktopPadDevice(chosen.id, chosen.name);
      },
    };
    window.PassportZone = {
      version: 1,
      device: null,
      channels: undefined,
      seats: [undefined, undefined, undefined, undefined],
      bringsBack: true,
      connect: () => connectSeat(0),
      connectSeat: (seat) => connectSeat(seat),
      open: (id) => playMotionGame(id),
      home: () => closeMotionGame(),
      needsClick: () => false,
      seatChanged: () => refreshMotionUI(),
      seatBusy: () => MZ.seats.some((s) => !!s.busy),
      seatError: (i) => (MZ.seats[i] && MZ.seats[i].error) || '',
      away: '',
      awayNote: '',
    };
  }

  /* ==================== Big Screen Console Logic ==================== */

  function topView() {
    return MZ.console.stack[MZ.console.stack.length - 1];
  }

  function itemsOf(view) {
    const games = orderedGames();
    switch (view.name) {
      case 'home': return [...games.map((g) => gameItem(g.id)), ...SYSTEM_ITEMS];
      case 'hub': return ['start', 'back'];
      case 'lost': return MZ.seats[view.seat ?? 0].connected ? ['resume'] : [`seat-${view.seat ?? 0}`, 'letgo'];
      case 'pads': return ['seat-0', 'seat-1', 'seat-2', 'seat-3', 'done'];
      case 'settings': return [...SETTING_ITEMS, 'back'];
      case 'leave': return ['stay', 'leave'];
      case 'menu': return ['resume', ...(view.options ? ['options'] : []), 'restart', 'pads', 'pointing', 'hall'];
      case 'grip': return ['resume'];
      default: return ['back'];
    }
  }

  function activeItemOf(view) {
    const ids = itemsOf(view);
    return ids.includes(view.on) ? view.on : ids[0];
  }

  function showConsoleToast(text, tone = 'good') {
    MZ.console.toast = { text, tone };
    clearTimeout(MZ.console.toastTimer);
    MZ.console.toastTimer = setTimeout(() => {
      MZ.console.toast = null;
      renderConsoleOverlay();
    }, 3200);
    renderConsoleOverlay();
  }

  function setConsoleHold(progress, intent) {
    MZ.console.holdProgress = progress;
    MZ.console.holdIntent = progress > 0 ? intent : null;
    const root = document.querySelector('#motion-console-root .mc');
    if (root) {
      root.style.setProperty('--hold', progress.toFixed(3));
      const holdEl = root.querySelector('.mc-hold');
      if (holdEl) {
        if (progress > 0) holdEl.setAttribute('data-show', '');
        else holdEl.removeAttribute('data-show');
        const b = holdEl.querySelector('b');
        const mi = MI();
        if (b && mi) b.textContent = mi.consoleCopy[curLocale()].keepHolding[intent || 'menu'];
      }
    }
    const mi = MI();
    if (mi && MZ.engines.painter) {
      const t = mi.consoleCopy[curLocale()];
      const [line, key] = t.lcd.does[intent || 'menu'];
      MZ.engines.painter.hold(progress, {
        lines: [t.lcd.keep, line, intent === 'menu' && MZ.console.focusState === 'play' ? t.lcd.playOn : t.lcd.cancel],
        keys: `|${key}|`,
        label: key,
        rotation: turnFor(activePose()),
      });
    }
  }

  function syncConsolePadOwnership() {
    const linked = MZ.seats[0].connected;
    const playing = MZ.playingId !== null;
    const owns = MZ.bigScreen && linked && (!playing || MZ.console.stack.length > 1 || MZ.console.focusState === 'menu');
    if (owns) {
      MZ.engines.reader?.reset();
      MZ.engines.pointer?.reset();
      MZ.engines.painter?.start(performance.now());
      paintPadLcd();
    } else {
      MZ.engines.painter?.stop();
    }
    syncAimLoop();
  }

  function paintPadLcd() {
    const mi = MI();
    if (!mi || !MZ.engines.painter || !MZ.engines.painter.owns) return;
    const loc = curLocale();
    const t = mi.consoleCopy[loc];
    const view = topView();
    const on = activeItemOf(view);
    const playing = MZ.playingId !== null;
    const g = playing ? gameById(MZ.playingId) : gameById(MZ.console.stack[0].game || MZ.focusId);
    const guide = g ? mi.guideFor(g.id) : null;
    const gameMenu = playing && MZ.console.stack.length === 1 && MZ.console.focusState !== 'play';
    const label = labelOf(on, view);
    const shortTitle = (on.startsWith('game:') ? mi.guideFor(on.slice(5))?.short[loc] : t.lcd.short[on]) || label;
    const pose = activePose();
    MZ.console.pose = pose;
    const grip = view.name === 'grip';
    MZ.engines.painter.show({
      lines: grip
        ? [`P1 ${guide?.short[loc] || ''}`, guide?.lcd[loc] || '', t.lcd.inGame]
        : gameMenu
          ? [guide?.short[loc] || g?.title[loc] || '', MZ.console.gameOn, t.lcd.inGame]
          : [playing ? t.lcd.menu : t.lcd.hall, shortTitle, view.name === 'home' ? t.lcd.exit : view.name === 'menu' ? t.lcd.resume : t.lcd.back],
      keys: grip ? t.lcd.keysGrip : (view.name === 'home' && !playing ? t.lcd.keysEnter : t.lcd.keysOk)[pose],
      rotation: turnFor(pose),
    });
  }

  function pauseGame() {
    if (MZ.sandboxBridge) {
      MZ.sandboxBridge.setPhase('pause');
      return true;
    }
    let paused = false;
    try { paused = frameWindow()?.MotionRuntime?.pause?.() ?? false; } catch { /* ignore */ }
    return paused;
  }

  function resumeGame() {
    const f = document.querySelector('.motion-zone-stage iframe');
    try { f && f.focus({ preventScroll: true }); } catch { /* ignore */ }
    if (MZ.sandboxBridge) {
      MZ.sandboxBridge.setPhase('resume');
      return;
    }
    try { frameWindow()?.MotionRuntime?.resume?.(); } catch { /* ignore */ }
  }

  function closeConsoleMenu() {
    setConsoleHold(0, 'menu');
    MZ.console.held = null;
    MZ.engines.watcher?.reset();
    MZ.console.keysDown = true;
    MZ.console.stack = MZ.console.stack.slice(0, 1);
    syncConsolePadOwnership();
    if (MZ.playingId !== null) resumeGame();
    renderConsoleOverlay();
  }

  function openConsoleCover(name, seat = 0) {
    if (MZ.playingId === null || MZ.console.stack.length > 1) return;
    const mi = MI();
    MZ.console.held = null;
    MZ.engines.reader?.reset();
    MZ.engines.pointer?.reset();
    MZ.engines.sound?.unlock();
    MZ.engines.sound?.menu();
    const frame = frameWindow();
    const pilot = !frame ? MZ.sandboxBridge : null;
    const pSnap = pilot ? pilot.getPilotSnapshot() : null;
    const options = name === 'menu' && (
      frame
        ? Boolean(mi && mi.gameOptions(frame) !== null && mi.padFocus(frame).state === 'play')
        : Boolean(pSnap && pSnap.hasOptions && pSnap.state === 'play')
    );
    MZ.console.menuPaused = pauseGame();
    if (name === 'grip') MZ.console.input = 'pad';
    MZ.console.stack = [...MZ.console.stack, { name, on: name === 'lost' ? '' : 'resume', options, seat }];
    setConsoleHold(0, 'menu');
    syncConsolePadOwnership();
    renderConsoleOverlay();
  }

  function openLostOverlay(seat) {
    if (MZ.playingId !== null && MZ.console.stack.length === 1) {
      openConsoleCover('lost', seat);
    } else {
      MZ.engines.sound?.menu();
      MZ.console.stack = [...MZ.console.stack, { name: 'lost', on: '', seat }];
      syncConsolePadOwnership();
      renderConsoleOverlay();
    }
  }

  function consoleGoBack() {
    const views = MZ.console.stack;
    const top = views[views.length - 1];
    MZ.console.dropSure = null;
    if (views.length === 1) {
      if (MZ.playingId === null) {
        MZ.engines.sound?.menu();
        MZ.console.stack = [...views, { name: 'leave', on: 'stay' }];
        syncConsolePadOwnership();
        renderConsoleOverlay();
      } else {
        openConsoleCover('menu');
      }
      return;
    }
    MZ.engines.sound?.back();
    if (top.name === 'menu') { closeConsoleMenu(); return; }
    if (top.name === 'lost') MZ.console.waved.add(top.seat ?? 0);
    if (top.name === 'grip' || (top.name === 'lost' && MZ.playingId !== null && views.length === 2)) {
      MZ.console.stack = [...views.slice(0, -1), { name: 'menu', on: 'resume' }];
      syncConsolePadOwnership();
      renderConsoleOverlay();
      return;
    }
    MZ.console.stack = views.slice(0, -1);
    syncConsolePadOwnership();
    renderConsoleOverlay();
  }

  function consoleSelect(id, quiet = false) {
    const views = MZ.console.stack;
    const top = views[views.length - 1];
    const list = itemsOf(top);
    if (!list.includes(id)) return;
    if (top.on === id) return;
    MZ.console.dropSure = null;
    const nextTop = { ...top, on: id, ...(id.startsWith('game:') ? { game: id.slice(5) } : {}) };
    MZ.console.stack = [...views.slice(0, -1), nextTop];
    if (id.startsWith('game:')) {
      MZ.focusId = id.slice(5);
      MZ.userFocused = true;
    }
    if (!quiet) MZ.engines.sound?.move(list.indexOf(id), SYSTEM_ITEMS.includes(id) && top.name === 'home');
    paintPadLcd();
    updateConsoleSelectionInPlace() || renderConsoleOverlay();
  }

  function consoleStep(dir) {
    const now = performance.now();
    MZ.aim.snapUntil = now + 320;
    MZ.console.stripOn = false;
    if (inGameMenuMode()) {
      scanAimTargets(now);
      const list = MZ.aim.list.filter((x) => x.id !== 'air');
      if (list.length < 2) { MZ.engines.sound?.edge(); return; }
      chooseGameSpot(list[(Math.max(0, MZ.aim.at) + dir + list.length) % list.length]);
      return;
    }
    const top = topView();
    const list = itemsOf(top);
    if (list.length < 2) { MZ.engines.sound?.edge(); return; }
    const cur = Math.max(0, list.indexOf(activeItemOf(top)));
    consoleSelect(list[(cur + dir + list.length) % list.length]);
  }

  function consoleSteer(direction) {
    const top = topView();
    const list = itemsOf(top);
    const at = Math.max(0, list.indexOf(activeItemOf(top)));
    const go = (to, low = 0, high = list.length - 1) => {
      if (to < low || to > high) return false;
      consoleSelect(list[to]);
      return true;
    };
    const first = top.name === 'home' ? orderedGames().length : top.name === 'pads' ? 4 : 0;
    if (first) {
      const upper = at < first;
      if (direction === 'left') return upper ? go(at - 1, 0, first - 1) : go(at - 1, first);
      if (direction === 'right') return upper ? go(at + 1, 0, first - 1) : go(at + 1, first);
      if (top.name === 'home') {
        if (direction === 'up') return upper && go(first);
        return !upper && go(Math.max(0, list.indexOf(gameItem(top.game || MZ.focusId))));
      }
      return direction === 'down' ? upper && go(first) : !upper && go(0);
    }
    const sideways = top.name === 'leave' || top.name === 'lost';
    if (direction === (sideways ? 'left' : 'up')) return go(at - 1);
    if (direction === (sideways ? 'right' : 'down')) return go(at + 1);
    return false;
  }

  function consoleActivate(id) {
    const views = MZ.console.stack;
    const top = views[views.length - 1];
    if (id === 'back' || id === 'done' || id === 'stay') { consoleGoBack(); return; }
    if (id === 'resume') { MZ.engines.sound?.ok(); closeConsoleMenu(); return; }
    if (id === 'letgo') {
      MZ.engines.sound?.back();
      dropSeat(top.seat ?? 0);
      if (MZ.playingId !== null && views.length === 2) closeConsoleMenu();
      else { MZ.console.stack = views.slice(0, -1); renderConsoleOverlay(); }
      return;
    }
    if (id === 'air' || id === 'pointing') {
      MZ.engines.sound?.ok();
      MZ.console.settings = { ...MZ.console.settings, pointing: !MZ.console.settings.pointing };
      saveConsoleSettings(MZ.console.settings);
      renderConsoleOverlay();
      return;
    }
    if (id.startsWith('seat-')) {
      const seatIdx = Number(id.slice(5));
      const seat = MZ.seats[seatIdx];
      if (seat.connected) {
        if (MZ.console.dropSure === seatIdx) {
          MZ.console.dropSure = null;
          MZ.engines.sound?.back();
          dropSeat(seatIdx);
        } else {
          MZ.console.dropSure = seatIdx;
          MZ.engines.sound?.ok();
          clearTimeout(MZ.console.dropTimer);
          MZ.console.dropTimer = setTimeout(() => { MZ.console.dropSure = null; renderConsoleOverlay(); }, 3000);
          renderConsoleOverlay();
        }
      } else {
        MZ.engines.sound?.ok();
        void connectSeat(seatIdx);
      }
      return;
    }
    if (top.name === 'settings') {
      if (id === 'speed') {
        MZ.console.settings = { ...MZ.console.settings, speed: (MZ.console.settings.speed + 1) % 3 };
        saveConsoleSettings(MZ.console.settings);
      } else if (id === 'sound') {
        MZ.console.settings = { ...MZ.console.settings, sound: (MZ.console.settings.sound + 1) % 4 };
        saveConsoleSettings(MZ.console.settings);
        MZ.engines.sound?.setLevel(MZ.console.settings.sound);
      } else if (id === 'sort') {
        MZ.popular = !MZ.popular;
        MZ.focusId = orderedGames()[0]?.id || MZ.focusId;
        MZ.console.stack[0] = { ...MZ.console.stack[0], game: MZ.focusId, on: gameItem(MZ.focusId) };
      } else if (id === 'setup') {
        MZ.console.stack = [...views, { name: 'setup', on: 'back' }];
      }
      MZ.engines.sound?.ok();
      renderConsoleOverlay();
      return;
    }
    if (id.startsWith('game:')) {
      MZ.engines.sound?.ok();
      MZ.console.stack = [...views, { name: 'hub', on: 'start', game: id.slice(5) }];
      syncConsolePadOwnership();
      renderConsoleOverlay();
      return;
    }
    if (id === 'start') {
      if (top.game) playMotionGame(top.game, true);
      return;
    }
    if (id === 'options') {
      const mi = MI();
      const frame = frameWindow();
      const show = frame && mi ? mi.gameOptions(frame) : null;
      MZ.engines.sound?.ok();
      closeConsoleMenu();
      if (show) show();
      else MZ.sandboxBridge?.pilotOptions();
      return;
    }
    if (id === 'restart') {
      MZ.engines.sound?.start();
      MZ.console.veil = true;
      closeConsoleMenu();
      restartMotionGame();
      return;
    }
    if (id === 'hall') {
      MZ.engines.sound?.back();
      closeConsoleMenu();
      closeMotionGame();
      return;
    }
    if (id === 'leave' && top.name === 'leave') {
      MZ.engines.sound?.back();
      exitBigScreen();
      return;
    }
    if (id === 'leave') {
      MZ.engines.sound?.menu();
      MZ.console.stack = [...views, { name: 'leave', on: 'stay' }];
      renderConsoleOverlay();
      return;
    }
    MZ.engines.sound?.ok();
    if (id === 'pads') {
      MZ.console.stack = [...views, { name: 'pads', on: MZ.seats[0].connected ? 'done' : 'seat-0' }];
      syncConsolePadOwnership();
      renderConsoleOverlay();
    } else if (id === 'settings') {
      MZ.console.stack = [...views, { name: 'settings', on: 'pointing' }];
      syncConsolePadOwnership();
      renderConsoleOverlay();
    }
  }

  function consoleConfirm() {
    if (MZ.console.stripOn) {
      MZ.console.stripOn = false;
      consoleActivate('air');
      return;
    }
    if (inGameMenuMode()) {
      const mi = MI();
      const target = MZ.aim.list[MZ.aim.at];
      if (target && typeof target.pilotIndex === 'number') {
        MZ.engines.sound?.ok();
        MZ.sandboxBridge?.pilotPress();
        MZ.aim.scanned = 0;
        return;
      }
      const node = MZ.aim.node;
      if (!node || !node.isConnected) { MZ.engines.sound?.edge(); return; }
      MZ.engines.sound?.ok();
      mi && mi.pressSpot(node);
      MZ.aim.scanned = 0;
      return;
    }
    const top = topView();
    consoleActivate(activeItemOf(top));
  }

  /* ==================== Packet Routing (P1 Pad -> Console / Game) ==================== */

  function inGameMenuMode() {
    return MZ.playingId !== null && MZ.console.stack.length === 1;
  }

  function inspectGameFocus() {
    const mi = MI();
    const active = MZ.playingId !== null && MZ.stageReady && !MZ.console.veil;
    const frame = active ? frameWindow() : null;
    const dressed = MZ.bigScreen && MZ.seats[0].connected;
    if (mi) mi.dressFrame(frame, dressed);
    if (MZ.sandboxBridge) MZ.sandboxBridge.setPilotDressed(dressed);
    const next = active
      ? (frame && mi ? mi.padFocus(frame).state : (MZ.sandboxBridge ? MZ.sandboxBridge.getPilotSnapshot().state : 'play'))
      : 'play';
    if (next !== MZ.console.focusState) {
      MZ.console.focusState = next;
      MZ.console.keysDown = true;
      MZ.engines.reader?.reset();
      MZ.engines.pointer?.reset();
      MZ.engines.watcher?.reset();
      MZ.aim.node = null;
      MZ.aim.at = -1;
      syncConsolePadOwnership();
      renderConsoleOverlay();
    }
    return next;
  }

  function applyPadKeyEvents(events, now, casting = false) {
    const pose = activePose();
    for (const ev of events) {
      if (ev.type === 'down') {
        MZ.console.held = ev.key;
        MZ.console.input = 'pad';
        MZ.engines.pointer?.freeze(now);
        updateHeldHintsInPlace();
      } else if (ev.type === 'up') {
        MZ.console.held = null;
        MZ.engines.pointer?.freeze(now);
        updateHeldHintsInPlace();
      } else if (ev.type === 'prev' || ev.type === 'next') {
        const forward = (ev.type === 'next') !== (pose === 'landscape');
        if (!casting) consoleStep(forward ? 1 : -1);
      } else if (ev.type === 'ok') {
        consoleConfirm();
      } else if (ev.type === 'back') {
        consoleGoBack();
      } else if (ev.type === 'hold') {
        const views = MZ.console.stack;
        const top = views[views.length - 1].name;
        const intent = top === 'menu' ? 'resume'
          : (top === 'grip' || (top === 'lost' && MZ.playingId !== null)) ? 'menu'
            : views.length > 1 ? 'back'
              : MZ.playingId === null ? 'leave' : 'menu';
        setConsoleHold(ev.progress, intent);
      }
    }
  }

  function feedAirPointer(value, now) {
    const mi = MI();
    if (!mi) return;
    const sample = mi.readPad(value);
    if (!sample || !sample.accel || !sample.gyro) return;
    let bias = null;
    if (MZ.seats[0].motionZero) {
      try { bias = JSON.parse(MZ.seats[0].motionZero); } catch { bias = null; }
    }
    const gyro = [
      sample.gyro[0] - (bias ? bias[0] : 0),
      sample.gyro[1] - (bias ? bias[1] : 0),
      sample.gyro[2] - (bias ? bias[2] : 0),
    ];
    const move = MZ.engines.pointer.feed(sample.accel, gyro, now, activePose());
    if (!MZ.console.settings.pointing) return;
    const a = MZ.aim;
    if (move.turned) {
      if (now - a.from.at > 4000) return;
      a.from.at = 0;
      a.x = a.from.x;
      a.y = a.from.y;
      MZ.console.stripOn = false;
      const back = a.list.find((item) => item.node === a.from.node);
      if (back) {
        if (inGameMenuMode()) { chooseGameSpot(back, true); a.guess = false; }
        else if (back.id !== 'air') consoleSelect(back.id);
      }
      return;
    }
    if (!move.active) { a.steady = true; return; }
    if (a.steady) { a.steady = false; a.from = { x: a.x, y: a.y, node: a.list[a.at]?.node || null, at: now }; }
    const scale = (window.innerWidth * REACHES[MZ.console.settings.speed]) / 100;
    MZ.console.input = 'pad';
    a.x = Math.min(window.innerWidth - 4, Math.max(4, a.x + move.x * scale));
    a.y = Math.min(window.innerHeight - 4, Math.max(4, a.y + move.y * scale));
    a.moved = true;
    a.guess = false;
    a.movedAt = now;
  }

  function processConsolePacket(value) {
    const mi = MI();
    if (!mi) return false;
    const now = performance.now();
    const inGame = MZ.playingId !== null && MZ.console.stack.length === 1;
    const state = inGame ? inspectGameFocus() : 'menu';
    const sample = mi.readPad(value);

    if (state === 'play') {
      if (!sample) {
        if (value.byteLength && value.getUint8(0) === 2) MZ.console.swungAt = now;
        return false;
      }
      if (sample.key) {
        if (sample.key !== 'middle' || now - MZ.console.swungAt < 350) return false;
        openConsoleCover('menu');
        return true;
      }
      if (sample.mask === null || value.getUint8(0) === 4) return false;
      if (MZ.console.keysDown) {
        if (sample.mask) return mi.keepKeys(value, 0);
        MZ.console.keysDown = false;
      }
      const { progress, fired } = MZ.engines.watcher.feed(sample.mask, now);
      setConsoleHold(progress, 'menu');
      if (!fired) return false;
      openConsoleCover('menu');
      return true;
    }

    if (state === 'cast') {
      if (!sample || sample.mask === null) return false;
      if (MZ.console.keysDown && !sample.mask) MZ.console.keysDown = false;
      MZ.aim.drawing = (sample.mask & 1) > 0;
      if (MZ.aim.drawing) { MZ.engines.pointer.freeze(now, 900); MZ.aim.from.at = 0; }
      feedAirPointer(value, now);
      applyPadKeyEvents(MZ.engines.reader.feed(sample.mask & 6, now), now, true);
      return mi.keepKeys(value, MZ.console.keysDown ? 0 : 3);
    }

    const passed = () => (inGame ? (MZ.engines.mimic.feed(value, MZ.seats[0].output?.wants ?? null, now) ?? true) : true);
    if (!sample) return MZ.playingId === null ? false : passed();
    if (sample.key) {
      MZ.console.input = 'pad';
      applyPadKeyEvents([{ type: sample.key === 'up' ? 'prev' : sample.key === 'middle' ? 'next' : 'ok' }], now);
      return true;
    }
    MZ.aim.drawing = false;
    if (sample.gyro) MZ.engines.painter?.sawFrame();
    if (!sample.mask) feedAirPointer(value, now);
    if (sample.mask !== null) applyPadKeyEvents(MZ.engines.reader.feed(sample.mask, now), now);
    return passed();
  }

  let packetRewritten = false;
  function handlePrimaryPacket(event) {
    const source = event.target;
    if (packetRewritten) {
      packetRewritten = false;
      Reflect.deleteProperty(source, 'value');
    }
    const value = source.value;
    if (!value || !value.byteLength) return;

    const mi = MI();
    if (MZ.bigScreen && mi) {
      if (!MZ.seats[0].motionZero && value.getUint8(0) === 6) {
        mi.learnZero(MZ.seats[0], MZ.engines.stillness, value, performance.now());
      }
      const res = processConsolePacket(value);
      if (res === true) {
        event.stopImmediatePropagation();
        return;
      }
      if (res) {
        Object.defineProperty(source, 'value', { value: res, configurable: true, writable: true });
        packetRewritten = true;
      }
      if (MZ.playingId !== null) return;
    }

    // Outside Big Screen on Hall: unclaimed key release wakes Big Screen Console
    if (MZ.playingId === null && value.byteLength === 2 && value.getUint8(0) === 3) {
      const key = value.getUint8(1);
      if (key <= 2 && parseRoute().name === 'motion') {
        enterBigScreen();
      }
    }
  }

  /* ==================== Gyro Air Cursor & Bubble Snap Loop ==================== */

  function chooseGameSpot(target, quiet = false) {
    const mi = MI();
    const a = MZ.aim;
    a.guess = quiet;
    a.node = target.node;
    a.at = a.list.indexOf(target);
    if (typeof target.pilotIndex === 'number') {
      MZ.sandboxBridge?.pilotSelect(target.pilotIndex, quiet);
      MZ.console.gameOn = target.pilotName || '';
    } else if (target.node) {
      if (target.away) target.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      try { target.node.focus({ preventScroll: true }); } catch { /* ignore */ }
      MZ.console.gameOn = mi ? mi.spotName(target.node) : '';
    }
    if (!quiet) MZ.engines.sound?.move(a.at, false);
    paintPadLcd();
  }

  function scanAimTargets(now) {
    const mi = MI();
    const a = MZ.aim;
    const root = document.querySelector('#motion-console-root .mc');
    a.scanned = now;
    if (!root || !mi) return;
    const list = [];
    const add = (node) => {
      const box = node.getBoundingClientRect();
      if (box.right - box.left > 4) {
        list.push({ node, id: node.dataset.item || '', left: box.left, top: box.top, right: box.right, bottom: box.bottom, away: false });
      }
    };
    if (inGameMenuMode()) {
      const frame = frameWindow();
      const pilot = !frame ? MZ.sandboxBridge : null;
      if (frame) {
        let spots = [];
        if (MZ.console.focusState !== 'play') {
          try { spots = mi.spotsIn(frame); } catch { /* frame changing */ }
        }
        const host = frame?.frameElement?.getBoundingClientRect();
        if (host) {
          for (const s of spots) {
            list.push({ node: s.node, away: s.away, id: '', left: s.left + host.left, top: s.top + host.top, right: s.right + host.left, bottom: s.bottom + host.top });
          }
        }
        a.list = list;
        a.at = list.findIndex((t) => t.node === a.node);
        if (a.at < 0 || a.guess) {
          const first = list[mi.firstSpot(spots, mi.padFocus(frame).first)];
          if (first) {
            if (first.node !== a.node) { chooseGameSpot(first, true); a.snapUntil = now + 120; }
          } else {
            a.node = null;
            MZ.console.gameOn = '';
          }
        }
      } else if (pilot && MZ.console.focusState !== 'play') {
        const snap = pilot.getPilotSnapshot();
        const host = pilot.getIframe()?.getBoundingClientRect();
        if (host && Array.isArray(snap.spots)) {
          snap.spots.forEach((s, idx) => {
            list.push({
              node: null,
              away: Boolean(s.away),
              id: '',
              pilotIndex: idx,
              pilotName: s.name || '',
              pilotRadius: typeof s.radius === 'number' ? s.radius : 12,
              pilotMouseOnly: Boolean(s.mouseOnly),
              left: s.left + host.left,
              top: s.top + host.top,
              right: s.right + host.left,
              bottom: s.bottom + host.top,
            });
          });
        }
        a.list = list;
        a.at = snap.activeIndex >= 0 && snap.activeIndex < list.length ? snap.activeIndex : (list.length ? 0 : -1);
        a.node = null;
        if (a.at >= 0) {
          MZ.console.gameOn = list[a.at].pilotName || snap.activeName || '';
        } else {
          MZ.console.gameOn = '';
        }
      } else {
        a.list = list;
        a.at = -1;
        a.node = null;
      }
    } else {
      for (const node of root.querySelectorAll('[data-item]')) {
        if (node.dataset.item !== 'air' && !node.closest('[inert]')) add(node);
      }
      const on = activeItemOf(topView());
      a.list = list;
      a.at = list.findIndex((t) => t.id === on);
    }
    const toggle = root.querySelector('[data-item="air"]');
    if (toggle) add(toggle);
  }

  function syncAimLoop() {
    const linked = MZ.seats[0].connected;
    const gameMenu = MZ.playingId !== null && MZ.console.stack.length === 1 && MZ.console.focusState !== 'play';
    const aiming = MZ.bigScreen && linked && (MZ.playingId === null || MZ.console.stack.length > 1 || gameMenu);

    if (!aiming) {
      if (MZ.console.rafId) { cancelAnimationFrame(MZ.console.rafId); MZ.console.rafId = 0; }
      const ring = document.querySelector('#motion-console-root .mc-aim');
      if (ring) ring.style.opacity = '0';
      return;
    }
    if (MZ.console.rafId) return;

    const a = MZ.aim;
    const mi = MI();
    let before = performance.now();
    a.placed = a.inside = a.moved = false;
    a.from.at = 0;
    a.node = null;
    scanAimTargets(before);

    const draw = () => {
      MZ.console.rafId = requestAnimationFrame(draw);
      const now = performance.now();
      const dt = Math.min(60, now - before);
      const unit = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
      before = now;
      const inGM = inGameMenuMode() && MZ.console.focusState !== 'play';
      if (now - a.scanned > (a.moved ? 50 : 150)) scanAimTargets(now);
      const frame = inGM ? frameWindow() : null;
      const pilot = inGM && !frame ? MZ.sandboxBridge : null;
      const shift = frame?.frameElement?.getBoundingClientRect() || pilot?.getIframe()?.getBoundingClientRect();
      const boxNow = (target) => {
        if (!target) return null;
        if (typeof target.pilotIndex === 'number') {
          return { left: target.left, right: target.right, top: target.top, bottom: target.bottom };
        }
        if (!target.node || !target.node.isConnected) return null;
        const box = target.node.getBoundingClientRect();
        const inF = inGM && target.id !== 'air';
        return {
          left: box.left + (inF && shift ? shift.left : 0),
          right: box.right + (inF && shift ? shift.left : 0),
          top: box.top + (inF && shift ? shift.top : 0),
          bottom: box.bottom + (inF && shift ? shift.top : 0),
        };
      };
      const covers = (box) => a.x >= box.left && a.x <= box.right && a.y >= box.top && a.y <= box.bottom;
      if (a.moved && mi) {
        const near = a.list.filter((x) => !x.away);
        const curIdx = MZ.console.stripOn ? a.list.findIndex((x) => x.id === 'air') : a.at;
        const hit = near[mi.aimAt(near, a.x, a.y, near.indexOf(a.list[curIdx]), 90 * unit)];
        if (hit && hit !== a.list[curIdx]) {
          if (hit.id === 'air') {
            MZ.console.stripOn = true;
            updateAirPillInPlace();
          } else {
            MZ.console.stripOn = false;
            updateAirPillInPlace();
            if (inGM) chooseGameSpot(hit);
            else { a.at = a.list.indexOf(hit); consoleSelect(hit.id); }
          }
        } else if (hit && hit.id !== 'air' && MZ.console.stripOn) {
          MZ.console.stripOn = false;
          updateAirPillInPlace();
        }
        if (shift) {
          const push = a.y < shift.top + 36 * unit ? -1 : a.y > shift.bottom - 36 * unit ? 1 : 0;
          if (push) {
            if (frame) {
              for (let node = frame.document.elementFromPoint(a.x - shift.left, Math.min(shift.height - 2, Math.max(1, a.y - shift.top))); node; node = node.parentElement) {
                const was = node.scrollTop;
                node.scrollTop += push * dt * 0.9;
                if (node.scrollTop !== was) break;
              }
            } else if (pilot) {
              pilot.pilotScroll(a.x - shift.left, Math.min(shift.height - 2, Math.max(1, a.y - shift.top)), push * dt * 0.9);
            }
          }
        }
      }
      const box = MZ.console.stripOn ? null : boxNow(a.list[a.at]);
      if (box) {
        const margin = Math.min(14 * unit, (box.right - box.left) / 3, (box.bottom - box.top) / 3);
        const toX = Math.min(box.right - margin, Math.max(box.left + margin, a.x));
        const toY = Math.min(box.bottom - margin, Math.max(box.top + margin, a.y));
        if (!a.placed || now < a.snapUntil) {
          a.x = box.right - Math.min(44 * unit, (box.right - box.left) * 0.16);
          a.y = box.bottom - (box.bottom - box.top) * 0.34;
        } else if (!a.moved && a.inside && !covers(box)) {
          a.x = toX; a.y = toY;
        } else if (!covers(box) && now - a.movedAt > 420) {
          const pull = 1 - Math.exp(-dt / 110);
          a.x += (toX - a.x) * pull;
          a.y += (toY - a.y) * pull;
        }
        a.inside = covers(box);
      }
      if (!a.placed && box) { a.drawnX = a.x; a.drawnY = a.y; a.placed = true; }
      a.moved = false;
      const ease = 1 - Math.exp(-dt / 24);
      a.drawnX += (a.x - a.drawnX) * ease;
      a.drawnY += (a.y - a.drawnY) * ease;

      const cursorEl = document.querySelector('#motion-console-root .mc-cursor');
      if (cursorEl) {
        cursorEl.style.transform = `translate3d(${a.drawnX.toFixed(1)}px, ${a.drawnY.toFixed(1)}px, 0)`;
        cursorEl.style.opacity = a.placed && !a.drawing ? '' : '0';
        if (MZ.console.settings.pointing && MZ.console.input === 'pad') cursorEl.setAttribute('data-show', '');
        else cursorEl.removeAttribute('data-show');
      }
      const ring = document.querySelector('#motion-console-root .mc-aim');
      if (ring) {
        const shown = inGM && box !== null && !a.drawing;
        ring.style.opacity = shown ? '1' : '0';
        if (shown) {
          const curTarget = a.list[a.at];
          const gap = 7 * unit;
          const radius = typeof curTarget?.pilotRadius === 'number' ? curTarget.pilotRadius : 12;
          ring.style.transform = `translate3d(${(box.left - gap).toFixed(1)}px, ${(box.top - gap).toFixed(1)}px, 0)`;
          ring.style.width = `${(box.right - box.left + gap * 2).toFixed(1)}px`;
          ring.style.height = `${(box.bottom - box.top + gap * 2).toFixed(1)}px`;
          ring.style.borderRadius = `${(radius + gap).toFixed(1)}px`;
        }
      }
    };
    MZ.console.rafId = requestAnimationFrame(draw);
  }

  /* ==================== Cross-Fading Backdrop & Hands Sync ==================== */

  function updateBackdrop(container, src, gameId, clipUrl, moving) {
    if (!container) return;
    const existing = container.querySelectorAll('.mc-backdrop-layer');
    const last = existing[existing.length - 1];
    if (last && last.dataset.game === gameId && last.dataset.bg === src) return;

    const now = performance.now();
    const wait = now - MZ.console.backdropLastChange < 260 ? 170 : 0;
    MZ.console.backdropLastChange = now;
    clearTimeout(MZ.console.backdropTimer);
    MZ.console.backdropTimer = setTimeout(() => {
      if (!container.isConnected) return;
      const curLayers = container.querySelectorAll('.mc-backdrop-layer');
      const curLast = curLayers[curLayers.length - 1];
      if (curLast && curLast.dataset.game === gameId && curLast.dataset.bg === src) return;
      // Pause old video clips
      curLayers.forEach((l) => l.querySelectorAll('video').forEach((v) => v.pause()));
      while (container.querySelectorAll('.mc-backdrop-layer').length > 2) {
        container.querySelector('.mc-backdrop-layer').remove();
      }
      const layer = document.createElement('div');
      layer.className = 'mc-backdrop-layer';
      layer.dataset.game = gameId || '';
      layer.dataset.bg = src || '';
      if (src) layer.style.backgroundImage = `url("${src.replace(/"/g, '\\"')}")`;
      layer.addEventListener('animationend', (ev) => {
        if (ev.target !== layer) return;
        const all = container.querySelectorAll('.mc-backdrop-layer');
        for (let i = 0; i < all.length - 1; i++) all[i].remove();
      });
      const shade = container.querySelector('.mc-backdrop-shade');
      if (shade) container.insertBefore(layer, shade);
      else container.appendChild(layer);

      clearTimeout(MZ.console.clipTimer);
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (moving && clipUrl && !reduced) {
        MZ.console.clipTimer = setTimeout(() => {
          if (!layer.isConnected) return;
          const v = document.createElement('video');
          v.src = clipUrl;
          v.muted = true;
          v.loop = true;
          v.playsInline = true;
          v.autoplay = true;
          v.tabIndex = -1;
          v.addEventListener('playing', () => v.setAttribute('data-shown', ''));
          layer.appendChild(v);
          v.play().catch(() => {});
        }, 500);
      }
    }, wait);
  }

  function clearHandsTimers() {
    for (const id of MZ.console.handsTimers) cancelAnimationFrame(id);
    MZ.console.handsTimers = [];
  }

  function bindHandsVideos(root) {
    clearHandsTimers();
    const mi = MI();
    if (!root || !mi) return;
    const loc = curLocale();
    root.querySelectorAll('.mc-hands[data-guide-id]').forEach((box) => {
      const guide = mi.guideFor(box.dataset.guideId);
      const video = box.querySelector('video');
      const moveEl = box.querySelector('.mc-move');
      const dots = [...box.querySelectorAll('.mc-move-dots i')];
      if (!guide || !video || !guide.moves.length) return;
      let step = 0;
      const showStep = () => {
        if (moveEl) moveEl.textContent = guide.moves[step].text[loc] || '';
        dots.forEach((d, idx) => {
          if (idx === step) d.setAttribute('data-on', '');
          else d.removeAttribute('data-on');
        });
      };
      const begin = () => {
        try { video.currentTime = guide.moves[step].at[loc][0]; } catch { /* ignore */ }
        video.play().catch(() => {});
      };
      showStep();
      video.addEventListener('loadedmetadata', begin, { once: true });
      if (video.readyState >= 1) begin();
      const watch = () => {
        if (!video.isConnected) return;
        const id = requestAnimationFrame(watch);
        MZ.console.handsTimers.push(id);
        if (!(video.readyState > 1) || video.seeking) return;
        if (video.currentTime < guide.moves[step].at[loc][1] && !video.ended) return;
        step = (step + 1) % guide.moves.length;
        showStep();
        begin();
      };
      MZ.console.handsTimers.push(requestAnimationFrame(watch));
    });
  }

  function handsHtml(game, loc, keysLabel) {
    const mi = MI();
    const guide = game && !game.isCommunity ? mi.guideFor(game.id) : null;
    if (!guide) return '';
    const src = mi.motionGameLesson(game, loc) || mi.handsFor(game.id, loc);
    const firstText = guide.moves[0]?.text[loc] || '';
    const dots = guide.moves.map((_, idx) => `<i${idx === 0 ? ' data-on=""' : ''}></i>`).join('');
    return `<div class="mc-hands" data-guide-id="${esc(game.id)}">`
      + `<div class="mc-hands-picture"><video src="${esc(src)}" muted playsinline preload="metadata" tabindex="-1" aria-hidden="true"></video></div>`
      + `<p class="mc-move">${esc(firstText)}</p>`
      + `<div class="mc-move-dots" aria-hidden="true">${dots}</div>`
      + gameKeysHtml(guide.pose, guide.keys[loc], keysLabel)
      + '</div>';
  }

  /* ==================== Launch / Close / Big Screen Lifecycle ==================== */

  function playMotionGame(id, fromHub = false) {
    ensureEngines();
    const game = gameById(id);
    if (!game) return;
    const mi = MI();
    const guide = mi.guideFor(game.id);
    if (guide) MZ.console.pose = guide.pose;
    if (fromHub) MZ.console.gripShown.add(game.id);

    MZ.focusId = game.id;
    MZ.userFocused = true;
    MZ.playingId = game.id;
    MZ.stageReady = false;
    MZ.stageKey = '';
    MZ.recordedPlayKey = '';
    MZ.console.veil = true;
    MZ.console.stack = [{ name: 'home', on: gameItem(game.id), game: game.id }];
    MZ.engines.watcher?.reset();
    MZ.engines.painter?.stop();
    MZ.engines.sound?.start();

    if (window.innerWidth >= 900 && window.innerHeight >= 480) {
      enterBigScreen(false);
    }
    renderMotionStage();
    renderConsoleOverlay();
    startGamePilotTimer();
  }

  function restartMotionGame() {
    if (!MZ.playingId) return;
    MZ.round++;
    MZ.stageReady = false;
    MZ.console.veil = true;
    renderMotionStage();
    renderConsoleOverlay();
  }

  function closeMotionGame() {
    if (MZ.playingId === null) return;
    stopGamePilotTimer();
    detachSandboxBridge();
    try { frameWindow()?.PassportPad?.leaveZone?.(); } catch { /* ignore */ }
    MZ.playingId = null;
    MZ.stageReady = false;
    MZ.console.veil = false;
    MZ.console.focusState = 'play';
    MZ.console.pose = 'portrait';
    MZ.console.stack = [{ name: 'home', on: MZ.focusId ? gameItem(MZ.focusId) : 'pads', game: MZ.focusId }];
    releasePad(0);
    renderMotionStage();
    syncConsolePadOwnership();
    if (MZ.bigScreen) renderConsoleOverlay();
    else refreshMotionViewIfActive();
  }

  function startGamePilotTimer() {
    stopGamePilotTimer();
    MZ.console.pilotTimer = setInterval(() => {
      if (!MZ.bigScreen || !MZ.seats[0].connected || MZ.playingId === null || MZ.console.stack.length > 1) return;
      const mi = MI();
      if (inspectGameFocus() === 'play' && mi && MZ.engines.painter) {
        MZ.engines.painter.remind(mi.consoleCopy[curLocale()].lcd.inGame, performance.now());
      }
    }, 120);
  }

  function stopGamePilotTimer() {
    if (MZ.console.pilotTimer) { clearInterval(MZ.console.pilotTimer); MZ.console.pilotTimer = null; }
  }

  function requestWindowFullscreen() {
    const el = document.documentElement;
    if (!document.fullscreenElement) {
      try {
        const req = el.requestFullscreen ? el.requestFullscreen() : (el.webkitRequestFullscreen && el.webkitRequestFullscreen());
        if (req && typeof req.catch === 'function') req.catch(() => {});
      } catch { /* normal window also works */ }
    }
  }

  function exitWindowFullscreen() {
    if (document.fullscreenElement) {
      try {
        const ex = document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen && document.webkitExitFullscreen());
        if (ex && typeof ex.catch === 'function') ex.catch(() => {});
      } catch { /* ignore */ }
    }
  }

  function updateClock() {
    const loc = curLocale();
    MZ.console.clockText = new Date().toLocaleTimeString(loc === 'zh' ? 'zh-CN' : 'en-US', {
      hour: loc === 'zh' ? '2-digit' : 'numeric',
      minute: '2-digit',
      hour12: loc === 'en',
    });
    const el = document.querySelector('#motion-console-root .mc-clock');
    if (el) el.textContent = MZ.console.clockText;
  }

  function enterBigScreen(goFull = true) {
    ensureEngines();
    MZ.bigScreen = true;
    document.body.classList.add('motion-zone-bigscreen');
    const id = MZ.playingId || MZ.detailId || MZ.focusId || orderedGames()[0]?.id || 'race';
    MZ.focusId = id;
    const views = [{ name: 'home', on: gameItem(id), game: id }];
    if (MZ.playingId === null && MZ.detailId && gameById(MZ.detailId)) {
      views.push({ name: 'hub', on: 'start', game: id });
    }
    MZ.console.stack = views;
    MZ.console.dropSure = null;
    updateClock();
    clearInterval(MZ.console.clockTimer);
    MZ.console.clockTimer = setInterval(updateClock, 5000);
    if (goFull) requestWindowFullscreen();
    MZ.sandboxBridge?.setBigScreen(true);
    syncConsolePadOwnership();
    renderMotionStage();
    renderConsoleOverlay();
  }

  function exitBigScreen() {
    MZ.bigScreen = false;
    document.body.classList.remove('motion-zone-bigscreen');
    clearInterval(MZ.console.clockTimer);
    MZ.console.clockTimer = null;
    stopGamePilotTimer();
    MZ.sandboxBridge?.setBigScreen(false);
    MZ.sandboxBridge?.setPilotDressed(false);
    MZ.engines.painter?.stop();
    if (MZ.console.rafId) { cancelAnimationFrame(MZ.console.rafId); MZ.console.rafId = 0; }
    exitWindowFullscreen();
    if (MZ.playingId !== null && MZ.console.stack.length > 1) resumeGame();
    if (MZ.playingId === null) releasePad(0);
    const root = document.getElementById('motion-console-root');
    if (root) root.innerHTML = '';
    renderMotionStage();
    refreshMotionViewIfActive();
  }

  /* ==================== Render: Motion Zone Hall (.mh) ==================== */

  function renderHallTitle(game, loc, plays, t) {
    const mi = MI();
    const len = mi.titleLength(game.title[loc]);
    const facts = [game.grip[loc], ...(game.tags[loc] || []), ...(plays ? [t.plays(plays)] : [])]
      .flatMap((text) => String(text).split(' · '))
      .filter(Boolean);
    const preview = ownerPreviewText(game, loc, t);
    return `${preview ? `<p class="mh-preview-row"><span class="mz-preview-badge">${esc(preview)}</span></p>` : ''}`
      + `<h1${len ? ` data-length="${len}"` : ''}>${esc(game.title[loc])}</h1>`
      + `<p class="mc-meta">${facts.map((f) => `<span>${esc(f.charAt(0).toUpperCase() + f.slice(1))}</span>`).join('')}</p>`;
  }

  function renderHallSeatsHtml(t) {
    return MZ.seats.map((seat, i) => {
      const label = `P${i + 1}`;
      const status = seat.connected ? 'linked' : seat.busy || seat.lost === 'retry' ? 'connecting' : seat.error || seat.lost === 'pick' ? 'error' : 'idle';
      const title = seat.connected ? (seat.name || 'AI PASSPORT') : seat.busy ? t.connecting : t.seatConnectPad;
      const sub = seat.connected
        ? (i === 0 ? t.seatLobbyConnected : t.seatConnected)
        : seat.lost === 'retry' ? t.seatReconnecting
          : seat.lost === 'pick' ? t.seatLostPick
            : seat.error || (i === 0 ? t.seatLobby : t.seatAvailable);
      const icon = seat.connected ? '●' : seat.busy || seat.lost === 'retry' ? '…' : '+';
      return `<button type="button" data-seat-card="${i + 1}" data-status="${status}" data-mz-seat="${i}">`
        + `<b aria-hidden="true">${label}</b><span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span><i aria-hidden="true">${icon}</i></button>`;
    }).join('');
  }

  function renderMotionZone(route) {
    ensureEngines();
    const mi = MI();
    if (!mi) {
      return '<div class="center-page"><div class="searching"><span class="spinner"></span>Loading…</div></div>';
    }
    const acctKey = currentAccountKey();
    if ((!MZ.catalogLoaded || (MZ.catalogAccountKey && MZ.catalogAccountKey !== acctKey)) && !MZ.catalogFetching) {
      MZ.catalogLoaded = false;
      queueMicrotask(fetchMotionCatalog);
    }
    if (!MZ.playsLoaded) queueMicrotask(fetchMotionPlays);

    const loc = curLocale();
    const t = mi.hallCopy[loc];
    const games = orderedGames();
    const newest = newestGameId();
    MZ.detailId = (route && route.game) ? route.game : '';
    const opened = MZ.detailId ? gameById(MZ.detailId) : null;
    const view = opened ? 'game' : 'home';
    const shown = opened || gameById(MZ.focusId) || games[0];
    if (shown && !opened) MZ.focusId = shown.id;

    const linkedCount = MZ.seats.filter((s) => s.connected).length;
    const lostIdx = MZ.seats.findIndex((s) => !!s.lost);
    const padState = lostIdx >= 0 ? 'lost' : linkedCount > 0 ? 'linked' : MZ.seats.some((s) => !!s.busy) ? 'connecting' : 'idle';
    const padLabel = lostIdx >= 0 ? t.padLostSeat(lostIdx) : linkedCount > 0 ? t.padPillLinked(linkedCount) : t.padPillIdle;
    const scene = shown ? sceneOf(shown) : '';
    const supported = bleSupported();
    const ready = linkedCount > 0 || lostIdx >= 0;

    // If a game is currently running in non-Big-Screen mode, show the game bar + stage
    if (MZ.playingId && !MZ.bigScreen) {
      const curGame = gameById(MZ.playingId);
      const curPos = games.findIndex((g) => g.id === MZ.playingId);
      const prevGame = games[(curPos - 1 + games.length) % games.length];
      const nextGame = games[(curPos + 1) % games.length];
      return `<div class="motion-zone-wrap">
        <div class="motion-zone-bar">
          <button type="button" class="motion-zone-back" data-mz-action="close-game">${esc(t.backZone)}</button>
          <strong class="motion-zone-playing-title">${esc(curGame ? curGame.title[loc] : '')}</strong>
          <div class="motion-zone-nav">
            <button type="button" class="motion-zone-nav-btn" data-mz-play="${esc(prevGame.id)}" title="${esc(prevGame.title[loc])}">${chevronSvg(true)}</button>
            <button type="button" class="motion-zone-nav-btn" data-mz-play="${esc(nextGame.id)}" title="${esc(nextGame.title[loc])}">${chevronSvg(false)}</button>
          </div>
          <div class="motion-zone-bar-right">
            <button type="button" class="motion-zone-bar-btn" data-mz-action="pads">${padGlyphSvg()}<span>${esc(padLabel)}</span></button>
            <button type="button" class="motion-zone-bar-btn is-green" data-mz-action="bigscreen">${fullIconSvg()}<span>${esc(t.bigScreen)}</span></button>
          </div>
        </div>
        <div id="motion-stage-slot"></div>
      </div>`;
    }

    const heroHtml = view === 'home' ? (shown ? `
      <div class="mh-hero">
        <div class="mh-words" id="mh-hero-words">
          ${renderHallTitle(shown, loc, playsOf(shown.id), t)}
          <p class="mc-text">${esc(mi.guideFor(shown.id)?.pitch[loc] || shown.description[loc])}</p>
          <div class="mh-cta">
            <button type="button" class="mh-btn is-main" data-mz-play="${esc(shown.id)}">${playTriSvg()}${esc(t.start)}</button>
            <button type="button" class="mh-btn" data-mz-visit="${esc(shown.id)}">${esc(t.look)}</button>
          </div>
        </div>
        <div class="mh-rowbox">
          <div class="mh-row" id="mh-tile-row" role="group" aria-label="${esc(t.row)}">
            ${games.map((g) => {
              const preview = ownerPreviewText(g, loc, t);
              const badge = preview || (g.id === newest ? t.newest : g.isCommunity ? t.community : '');
              const label = mi.guideFor(g.id)?.short[loc] || g.title[loc];
              const art = artOf(g);
              return `<button type="button" class="mh-tile" data-game="${esc(g.id)}" data-mz-tile="${esc(g.id)}" aria-current="${g.id === shown.id ? 'true' : 'false'}" data-bg="${esc(art)}">`
                + `${badge ? `<b${preview ? ' class="is-preview"' : ''}>${esc(badge)}</b>` : ''}<span>${esc(label)}</span></button>`;
            }).join('')}
          </div>
          <button type="button" class="mh-arrow is-prev" data-mz-row-slide="-1" aria-label="${esc(t.prev)}">${chevronSvg(true)}</button>
          <button type="button" class="mh-arrow is-next" data-mz-row-slide="1" aria-label="${esc(t.next)}">${chevronSvg(false)}</button>
        </div>
      </div>` : `
      <div class="mh-hero is-empty">
        <div class="mh-words">
          <h1>${esc(t.emptyTitle)}</h1>
          <p class="mc-text">${esc(t.emptyText)}</p>
          <div class="mh-cta">
            <button type="button" class="mh-btn is-main" data-mz-action="bigscreen">${esc(t.bigScreen)}</button>
            <button type="button" class="mh-btn" data-mz-action="pads">${esc(padLabel)}</button>
          </div>
        </div>
      </div>`) : '';

    const gameDetailStageHtml = view === 'game' && opened ? `
      <div class="mh-game">
        <div class="mh-words">
          ${renderHallTitle(opened, loc, undefined, t)}
          <div class="mh-list">
            <button type="button" class="mh-btn is-main" data-mz-play="${esc(opened.id)}">${playTriSvg()}${esc(t.start)}</button>
            <button type="button" class="mh-btn" data-mz-visit="">${esc(t.back)}</button>
          </div>
        </div>
        <div class="mh-how">
          ${handsHtml(opened, loc, t.how) || (artOf(opened) ? `<img class="mh-film" src="${esc(artOf(opened))}" alt="">` : '')}
        </div>
      </div>` : '';

    let belowHtml = '';
    if (view === 'game' && opened) {
      const guide = opened.isCommunity ? null : mi.guideFor(opened.id);
      const others = games.filter((g) => g.id !== opened.id);
      const day = String(opened.updatedAt || '').replace(/^(\d{4})(\d{2})(\d{2}).*$/, '$1-$2-$3');
      const playsCount = playsOf(opened.id);
      const rows = [
        [t.facts.players, peopleOf(opened, loc)],
        [t.facts.grip, opened.grip[loc]],
        [t.facts.tags, (opened.tags[loc] || []).filter((x) => x !== peopleOf(opened, loc)).join(' · ')],
        [t.facts.pad, opened.pad[loc]],
        [t.facts.by, opened.developer?.name || ''],
        [t.facts.updated, /^\d{4}-\d\d-\d\d$/.test(day) ? day : ''],
        [t.facts.plays, playsCount !== undefined ? t.plays(playsCount) : ''],
      ].filter(([, val]) => val);

      belowHtml = `
        <section class="mh-info">
          <div>
            <h2>${esc(t.about)}</h2>
            <p>${esc(opened.description[loc])}</p>
            ${guide ? `<div class="mh-shots">${[1, 2, 3].map((n) => `<img src="/motion-games/motion/heroes/shots/${esc(opened.id)}-${n}.webp" alt="" loading="lazy" width="960" height="540">`).join('')}</div>` : ''}
            ${guide ? `<h2>${esc(t.how)}</h2><ol>${guide.moves.map((m, idx) => `<li><b>${idx + 1}</b>${esc(m.text[loc])}</li>`).join('')}</ol>` : ''}
          </div>
          <dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        </section>
        ${others.length ? `<section class="mh-section"><header><h2>${esc(t.others)}</h2></header><div class="mh-strip">${others.map((g) => {
          const preview = ownerPreviewText(g, loc, t);
          return `<button type="button" class="mh-card" data-mz-visit="${esc(g.id)}"><span class="mh-pic" data-bg="${esc(artOf(g))}">${preview ? `<b class="is-preview">${esc(preview)}</b>` : ''}</span><strong>${esc(g.title[loc])}</strong><em>${esc(briefOf(g, loc))}</em></button>`;
        }).join('')}</div></section>` : ''}`;
    } else {
      belowHtml = `
        <section class="mh-section" aria-labelledby="motion-zone-games-title">
          <header>
            <h2 id="motion-zone-games-title">${esc(t.list)}</h2>
            <div class="mh-sort" role="group" aria-label="${esc(t.sort)}">
              <button type="button" aria-pressed="${!MZ.popular}" data-mz-sort="recent">${esc(t.recent)}</button>
              <button type="button" aria-pressed="${MZ.popular}" data-mz-sort="popular">${esc(t.popular)}</button>
            </div>
          </header>
          <div class="mh-games">
            ${games.map((g) => {
              const p = playsOf(g.id);
              const meta = [briefOf(g, loc), ...(p !== undefined ? [t.plays(p)] : [])].filter(Boolean).join(' · ');
              const preview = ownerPreviewText(g, loc, t);
              return `<article class="mh-entry" data-game="${esc(g.id)}">
                <button type="button" class="mh-entry-pic" tabindex="-1" aria-hidden="true" data-bg="${esc(artOf(g))}" data-mz-visit="${esc(g.id)}"></button>
                <div>
                  ${preview ? `<div class="mh-entry-preview"><span class="mz-preview-badge">${esc(preview)}</span></div>` : ''}
                  <h3>${esc(g.title[loc])}</h3>
                  <p>${esc(g.description[loc])}</p>
                  <div class="mh-entry-meta">
                    <span>${esc(meta)}</span>
                    <span class="motion-credit">${esc(g.developer?.name || '')}</span>
                  </div>
                  <div class="mh-cta">
                    <button type="button" class="mh-btn is-main" data-mz-play="${esc(g.id)}">${playTriSvg()}${esc(t.startShort)}</button>
                    <button type="button" class="mh-btn" data-mz-visit="${esc(g.id)}">${esc(t.lookShort)}</button>
                  </div>
                </div>
              </article>`;
            }).join('')}
          </div>
        </section>
        <section class="mh-panel mh-connect" id="mh-connect-panel"${ready ? ' data-ready=""' : ''}>
          <h2>${esc(lostIdx >= 0 ? t.padsAgain : ready ? t.padsReady : t.padsTitle)}</h2>
          ${ready
            ? `<p>${esc(lostIdx >= 0 ? t.padsAgainText : t.padsReadyText)}</p>`
            : !supported
              ? `<p>${esc(t.padsUnsupported)}</p>`
              : `<ol>
                  <li>${padMenuSvg(t.lcd)}<span>${esc(t.padsSteps[0])}</span></li>
                  <li>${stepButtonSvg(t.connect)}<span>${esc(t.padsSteps[1])}</span></li>
                  <li>${stepListSvg(t)}<span>${esc(t.padsSteps[2])}</span></li>
                </ol>`}
          <div class="motion-seats" role="group" aria-label="${esc(t.seats)}">${renderHallSeatsHtml(t)}</div>
          <div class="mh-panel-foot">
            ${!ready && supported ? `<button type="button" class="mh-btn is-main" data-mz-seat="0">${esc(t.connect)}</button>` : ''}
            ${linkedCount > 0 ? `<button type="button" class="mh-btn" data-mz-action="drop-all">${esc(t.disconnectAll)}</button>` : ''}
            <p>${esc(t.setupLead)} <a href="#/tools/restore">${esc(t.setupLink)}</a></p>
          </div>
        </section>`;
    }

    return `<div class="mh" id="motion-hall" data-view="${view}"${MZ.stuck ? ' data-stuck=""' : ''} lang="${loc === 'zh' ? 'zh-CN' : 'en'}">
      <div class="mh-bar">
        ${opened
          ? `<button type="button" class="mh-brand" data-mz-visit="">${chevronSvg(true)}${esc(t.brand)}</button>`
          : `<span class="mh-brand">${esc(t.brand)}</span>`}
        <div class="mh-tools">
          <button type="button" class="mh-pads" data-state="${padState}" data-mz-action="pads">${padGlyphSvg()}<span>${esc(padLabel)}</span></button>
          <button type="button" class="mh-big" data-mz-action="bigscreen">${fullIconSvg()}<span>${esc(t.bigScreen)}</span></button>
        </div>
      </div>
      <section class="mh-stage" aria-label="${esc(shown ? shown.title[loc] : t.brand)}">
        <div class="mh-frame">
          <div class="mc-backdrop" id="mh-backdrop" aria-hidden="true">
            <div class="mc-backdrop-layer" data-game="${esc(shown ? shown.id : '')}" data-bg="${esc(scene)}"></div>
            <div class="mc-backdrop-shade"></div>
          </div>
          ${heroHtml}
          ${gameDetailStageHtml}
        </div>
      </section>
      <div class="mh-below">
        ${belowHtml}
        <p class="mh-foot">${esc(t.foot)}</p>
      </div>
    </div>`;
  }

  function updateHallFocusInPlace(gameId) {
    const hall = document.getElementById('motion-hall');
    const mi = MI();
    if (!hall || !mi || hall.dataset.view !== 'home') return false;
    const game = gameById(gameId);
    if (!game) return false;
    MZ.focusId = game.id;
    MZ.userFocused = true;
    const loc = curLocale();
    const t = mi.hallCopy[loc];
    const words = document.getElementById('mh-hero-words');
    if (words) {
      words.innerHTML = `${renderHallTitle(game, loc, playsOf(game.id), t)}`
        + `<p class="mc-text">${esc(mi.guideFor(game.id)?.pitch[loc] || game.description[loc])}</p>`
        + `<div class="mh-cta"><button type="button" class="mh-btn is-main" data-mz-play="${esc(game.id)}">${playTriSvg()}${esc(t.start)}</button>`
        + `<button type="button" class="mh-btn" data-mz-visit="${esc(game.id)}">${esc(t.look)}</button></div>`;
    }
    hall.querySelectorAll('.mh-tile').forEach((tile) => {
      const sel = tile.dataset.game === game.id;
      tile.setAttribute('aria-current', sel ? 'true' : 'false');
    });
    const backdrop = document.getElementById('mh-backdrop');
    updateBackdrop(backdrop, sceneOf(game), game.id, mi.clipFor(game.id), !MZ.bigScreen);
    scrollRowToSelected(document.getElementById('mh-tile-row'), '[aria-current="true"]');
    return true;
  }

  function scrollRowToSelected(row, selector) {
    if (!row) return;
    const tile = row.querySelector(selector);
    if (!tile) return;
    const side = parseFloat(window.getComputedStyle(row).paddingLeft) || 0;
    const left = Math.max(0, tile.offsetLeft - side);
    const right = tile.offsetLeft + tile.offsetWidth * 1.4 - row.clientWidth;
    if (row.scrollLeft > left) row.scrollTo({ left, behavior: 'smooth' });
    else if (row.scrollLeft < right) row.scrollTo({ left: right, behavior: 'smooth' });
  }

  /* ==================== Render: Game Iframe Stage ==================== */

  function renderMotionStage() {
    let stage = document.getElementById('motion-game-stage');
    if (!MZ.playingId) {
      detachSandboxBridge();
      MZ.stageKey = '';
      MZ.recordedPlayKey = '';
      if (stage) stage.remove();
      return;
    }
    const mi = MI();
    const game = gameById(MZ.playingId);
    if (!game || !mi) return;
    const loc = curLocale();
    const wantKey = `${game.id}:${MZ.round}:${loc}`;
    const host = MZ.bigScreen ? document.body : document.getElementById('motion-stage-slot');
    if (!host) return;

    if (!stage) {
      stage = document.createElement('section');
      stage.id = 'motion-game-stage';
      stage.className = 'motion-zone-stage';
    }
    stage.classList.toggle('is-bigscreen', MZ.bigScreen);
    if (stage.parentElement !== host) host.appendChild(stage);

    const existingIframe = stage.querySelector('iframe');
    if (!existingIframe || existingIframe.dataset.gameKey !== wantKey) {
      detachSandboxBridge();
      MZ.stageKey = wantKey;
      MZ.recordedPlayKey = '';
      stage.innerHTML = '';
      const iframe = document.createElement('iframe');
      iframe.title = game.title[loc];
      iframe.dataset.gameKey = wantKey;
      iframe.src = mi.motionGameUrl(game, loc);
      iframe.allow = 'bluetooth; fullscreen; autoplay';
      if (game.isPackaged && typeof mi.attachMotionSandboxBridge === 'function') {
        const origin = (typeof S !== 'undefined' && S.server && S.server.origin) || '';
        MZ.sandboxBridge = mi.attachMotionSandboxBridge({
          iframe,
          zone: window.PassportZone,
          gameId: game.id,
          lang: loc === 'en' ? 'en' : 'zh-CN',
          region: origin.includes('folotoy.com') ? 'global' : 'cn',
          bigScreen: MZ.bigScreen,
          lessonZhUrl: game.lessonZhUrl || '',
          lessonEnUrl: game.lessonEnUrl || '',
          trailerUrl: game.trailerUrl || '',
          hostWindow: window,
          onExit: () => closeMotionGame(),
          onRecordPlay: () => { void recordMotionPlay(game); },
          onReady: () => {
            MZ.stageReady = true;
            clearTimeout(MZ.console.veilTimer);
            MZ.console.veil = false;
            if (MZ.bigScreen) renderConsoleOverlay();
          },
          onPilotState: () => {
            if (MZ.bigScreen && MZ.playingId !== null && MZ.console.stack.length === 1) {
              inspectGameFocus();
            }
          },
        });
      }
      iframe.addEventListener('load', () => {
        MZ.stageReady = true;
        try { iframe.focus(); } catch { /* ignore */ }
        // Listen for M / Esc inside same-origin game frame
        try {
          iframe.contentWindow?.addEventListener('keydown', (ev) => {
            const typing = ev.target && ev.target.matches && ev.target.matches('input:not([type=range], [type=checkbox]), textarea, [contenteditable]');
            if (ev.code === 'KeyM' && !ev.repeat && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !typing && MZ.bigScreen) {
              openConsoleCover('menu');
            }
          });
        } catch { /* cross-origin */ }
        clearTimeout(MZ.console.veilTimer);
        MZ.console.veilTimer = setTimeout(() => {
          MZ.console.veil = false;
          renderConsoleOverlay();
        }, 350);
      });
      stage.appendChild(iframe);
    }
  }

  /* ==================== Render: Big Screen Console (.mc) ==================== */

  function labelOf(id, view) {
    const mi = MI();
    const loc = curLocale();
    const t = mi.consoleCopy[loc];
    if (id.startsWith('game:')) return gameById(id.slice(5))?.title[loc] || '';
    if (id === 'letgo') return view.seat ? t.without(`P${view.seat + 1}`) : t.keyboardFirst;
    if (id.startsWith('seat-') && view.name === 'lost') return t.repick;
    if (id.startsWith('seat-')) return `P${Number(id.slice(5)) + 1}`;
    if (id === 'start') return t.startGame;
    if (id === 'resume' && view.name === 'grip') return t.gripStart;
    return t[id] || id;
  }

  function renderKeyHint(keys, label, pose, options = {}) {
    const { before = '', arrows = null, hold = false, idle = false } = options;
    const held = MZ.console.held;
    const isHeld = hold ? (MZ.console.holdIntent && held && keys.includes(held)) : (!MZ.console.holdIntent && held && keys.includes(held));
    return `<span class="mc-hint"${hold ? ' data-hold=""' : ''}${idle ? ' data-idle=""' : ''}${isHeld ? ' data-held=""' : ''}>`
      + keyGlyphSvg(keys, pose, arrows)
      + (before ? `<b>${esc(before)}</b>` : '')
      + `<span>${esc(label)}</span></span>`;
  }

  function renderConsoleOverlay() {
    const root = document.getElementById('motion-console-root');
    if (!root) return;
    if (!MZ.bigScreen) {
      root.innerHTML = '';
      return;
    }
    const mi = MI();
    if (!mi) return;
    const loc = curLocale();
    const t = mi.consoleCopy[loc];
    const games = orderedGames();
    const newest = newestGameId();
    const view = topView();
    const playing = MZ.playingId !== null;
    const ids = itemsOf(view);
    const on = activeItemOf(view);
    const homeOn = MZ.console.stack[0].on || itemsOf(MZ.console.stack[0])[0];
    const gameSlot = Math.max(0, games.findIndex((g) => g.id === (MZ.console.stack[0].game || MZ.focusId)));
    const game = playing ? gameById(MZ.playingId) : (games[gameSlot] || games[0]);
    const guide = game ? mi.guideFor(game.id) : null;
    // The lobby/hall always uses one consistent portrait pose; only inside a running game use that game's grip pose.
    const pose = playing ? (guide?.pose || 'portrait') : 'portrait';
    MZ.console.pose = pose;
    const linked = MZ.seats[0].connected;
    const inPlay = playing && MZ.console.stack.length === 1;
    const gameMenu = inPlay && linked && MZ.console.focusState !== 'play';
    const choosable = !inPlay || gameMenu;
    const onShelf = homeOn.startsWith('game:');
    const ringX = gameSlot * (TILE_WIDTH + TILE_GAP);
    const scene = game ? sceneOf(game) : '';
    const count = game ? playsOf(game.id) : undefined;

    const mark = (id, chosen = on === id) =>
      `tabindex="-1" data-item="${esc(id)}"${chosen ? ' data-on="" aria-current="true"' : ''}`;

    const listHtml = (kind) => `<div class="mc-list ${kind}" role="menu">${ids.map((id) => (
      `<button type="button" role="menuitem" ${mark(id)} data-mc-press="${esc(id)}">`
      + `${id === 'start' || id === 'resume' ? mcGoSvg() : ''}${esc(labelOf(id, view))}`
      + `${id === 'pointing' ? `<em>${esc(MZ.console.settings.pointing ? t.on : t.off)}</em>` : ''}</button>`
    )).join('')}</div>`;

    const segHtml = (options, chosenIdx) => `<span class="mc-segments" aria-hidden="true">${options.map((opt, idx) => (
      `<i${idx === chosenIdx ? ' data-on=""' : ''}>${esc(opt)}</i>`
    )).join('')}</span>`;

    const handsBlock = guide && game ? handsHtml(game, loc, t.threeKeys) : '';

    let panelHtml = '';
    if (view.name === 'hub' && game) {
      panelHtml = `<section class="mc-hub" aria-label="${esc(game.title[loc])}">
        ${listHtml('is-hub')}
        <div class="mc-hub-side">${handsBlock || `${artOf(game) ? `<img class="mc-loop" src="${esc(artOf(game))}" alt="">` : ''}<p class="mc-hub-text">${esc(game.description[loc])}</p>`}</div>
      </section>`;
    } else if (view.name === 'pads') {
      panelHtml = `<section class="mc-panel mc-pads" aria-labelledby="mc-pads-title">
        <h1 id="mc-pads-title">${esc(t.padsTitle)}</h1>
        <p class="mc-lead">${esc(bleSupported() ? t.padsLead : t.padsUnsupported)}</p>
        <div class="mc-seat-cards">${MZ.seats.map((seat, idx) => {
          const id = `seat-${idx}`;
          const name = seat.connected ? seat.name : seat.lost === 'retry' ? t.lostWait : seat.busy || seat.error || t.padEmpty;
          const action = seat.lost ? t.repick : seat.connected ? (MZ.console.dropSure === idx ? t.padDropSure : on === id ? t.padDrop : t.padConnected) : seat.busy ? '…' : t.padConnect;
          return `<button type="button" class="mc-seat-card" data-seat="${idx + 1}"${seat.connected ? ' data-linked=""' : ''}${seat.busy ? ' data-busy=""' : ''} ${mark(id)} data-mc-press="${id}">`
            + `${padGlyphSvg()}<strong>P${idx + 1}</strong><span class="mc-seat-name">${esc(name)}</span><em>${esc(action)}</em></button>`;
        }).join('')}</div>
        <div class="mc-list is-row"><button type="button" ${mark('done')} data-mc-press="done">${esc(t.done)}</button></div>
      </section>`;
    } else if (view.name === 'settings') {
      const vals = {
        pointing: segHtml([t.off, t.on], Number(MZ.console.settings.pointing)),
        speed: segHtml([t.slow, t.medium, t.fast], MZ.console.settings.speed),
        sound: segHtml([t.mute, t.low, t.mid, t.high], MZ.console.settings.sound),
        sort: segHtml([t.recent, t.popular], Number(MZ.popular)),
        setup: `<small>${esc(t.setupNote)}</small>`,
      };
      panelHtml = `<section class="mc-panel mc-settings" aria-labelledby="mc-settings-title">
        <h1 id="mc-settings-title">${esc(t.settingsTitle)}</h1>
        <div class="mc-list is-settings" role="menu">${ids.map((id) => (
          `<button type="button" role="menuitem" ${mark(id)} data-mc-press="${esc(id)}">`
          + `<span>${esc(labelOf(id, view))}${id === 'pointing' ? `<small>${esc(t.pointingNote)}</small>` : ''}</span>${vals[id] || ''}</button>`
        )).join('')}</div>
      </section>`;
    } else if (view.name === 'setup') {
      const sc = mi.setupCopy[loc];
      panelHtml = `<section class="mc-panel mc-setup" aria-labelledby="mc-setup-title">
        <h1 id="mc-setup-title">${esc(sc.title)}</h1>
        <p class="mc-lead">${esc(sc.lead)}</p>
        <ol>${sc.steps.map(([label, text]) => `<li><b>${esc(label)}</b><span>${esc(text)}</span></li>`).join('')}</ol>
        <p class="mc-warning">${esc(sc.warning)}</p>
        <div class="mc-setup-foot">${listHtml('is-row')}<a href="#/tools/restore" data-mc-restore="">${esc(t.setupLink)} ↗</a></div>
      </section>`;
    } else if (view.name === 'leave') {
      panelHtml = `<section class="mc-panel mc-leave" role="alertdialog" aria-labelledby="mc-leave-title">
        <h1 id="mc-leave-title">${esc(t.leaveTitle)}</h1>
        <p class="mc-lead">${esc(linked ? t.leaveText : t.leaveTextNoPad)}</p>
        ${listHtml('is-row')}
      </section>`;
    } else if (view.name === 'menu' && game) {
      panelHtml = `<section class="mc-menu" role="dialog" aria-modal="true" aria-labelledby="mc-menu-title">
        <div>
          <p class="mc-menu-state"${!MZ.console.menuPaused ? ' data-running=""' : ''}>${esc(MZ.console.menuPaused ? t.paused : t.notPaused)}</p>
          <h1 id="mc-menu-title">${esc(game.title[loc])}</h1>
          ${listHtml('is-menu')}
        </div>
        ${handsBlock ? `<div class="mc-hub-side">${handsBlock}</div>` : ''}
      </section>`;
    } else if (view.name === 'grip' && game) {
      panelHtml = `<section class="mc-menu is-grip" role="dialog" aria-modal="true" aria-labelledby="mc-grip-title">
        <div>
          <p class="mc-menu-state">${esc(game.title[loc])}</p>
          <h1 id="mc-grip-title">${esc(t.gripTitle)}</h1>
          ${listHtml('is-menu')}
        </div>
        ${handsBlock ? `<div class="mc-hub-side">${handsBlock}</div>` : ''}
      </section>`;
    } else if (view.name === 'lost') {
      const sIdx = view.seat ?? 0;
      const seat = MZ.seats[sIdx];
      const name = `P${sIdx + 1}`;
      const st = seat.connected ? 'back' : (seat.lost === 'retry' || seat.busy) ? 'retry' : 'pick';
      panelHtml = `<section class="mc-panel mc-lost" role="alertdialog" data-state="${st}" data-seat="${sIdx + 1}">
        <div>
          ${playing ? `<p class="mc-menu-state"${!MZ.console.menuPaused ? ' data-running=""' : ''}>${esc(MZ.console.menuPaused ? t.paused : t.notPaused)}</p>` : ''}
          <h1>${esc(st === 'back' ? t.lostBack(name) : t.lostTitle(name))}</h1>
          <p class="mc-lost-state" role="status">${st === 'retry' ? '<i aria-hidden="true"></i>' : ''}${esc(st === 'back' ? t.lostGo : seat.lost === 'retry' ? mi.withNote(seat.note, t.lostWait) : seat.busy || seat.error || t.lostPick)}</p>
          ${st === 'back' ? '' : `<ul>${t.lostTips.map((tip) => `<li>${esc(tip)}</li>`).join('')}</ul>`}
          ${listHtml('is-row')}
        </div>
        <div class="mc-lost-art" aria-hidden="true">${padMenuSvg(t.padMenu)}<i></i><i></i><i></i></div>
      </section>`;
    }

    // Bottom Switch-style strip
    const upright = view.name === 'hub' || view.name === 'menu' || view.name === 'settings';
    const padHints = (inPlay && linked) || (view.name !== 'lost' && MZ.console.input === 'pad') || (linked && MZ.console.input !== 'keys' && MZ.console.input !== 'mouse');
    const okLabel = inPlay ? t.ok : view.name === 'home' ? t.enter
      : (view.name === 'settings' || view.name === 'menu') && on !== 'setup' && (view.name === 'settings' ? on !== 'back' : on === 'pointing') ? t.change
        : on === 'start' || view.name === 'grip' ? t.play : t.ok;
    const backLabel = inPlay || view.name === 'grip' || (view.name === 'lost' && playing && MZ.console.stack.length === 2)
      ? t.menu : view.name === 'home' ? t.exit : view.name === 'menu' ? t.goOn : t.back;
    const vertical = inPlay || upright;
    const arrows = pose === 'landscape'
      ? (vertical ? { middle: 'up', up: 'down' } : { middle: 'left', up: 'right' })
      : (vertical ? { up: 'up', middle: 'down' } : { up: 'left', middle: 'right' });

    const hintsHtml = padHints
      ? `${choosable && MZ.console.focusState !== 'cast' ? renderKeyHint(['up', 'middle'], t.select, pose, { arrows, idle: !inPlay && ids.length < 2 }) : ''}`
        + `${choosable ? renderKeyHint(['down'], okLabel, pose) : ''}`
        + renderKeyHint(['middle'], backLabel, pose, { before: t.hold, hold: true })
      : inPlay
        ? `<button type="button" tabindex="-1" class="mc-hint" data-hold="" data-mc-menu=""><kbd>M</kbd><span>${esc(t.menu)}</span></button>`
        : `<span class="mc-hint"${ids.length < 2 ? ' data-idle=""' : ''}><kbd>${upright ? '↑ ↓' : esc(t.keyboard.move)}</kbd><span>${esc(t.keyboardMove)}</span></span>`
          + `<button type="button" tabindex="-1" class="mc-hint" data-mc-confirm=""><kbd>${esc(t.keyboard.ok)}</kbd><span>${esc(okLabel)}</span></button>`
          + `<button type="button" tabindex="-1" class="mc-hint" data-hold="" data-mc-back=""><kbd>${esc(t.keyboard.back)}</kbd><span>${esc(backLabel)}</span></button>`;

    const activeGameKeysHtml = inPlay && game
      ? (guide && guide.keys && Object.keys(guide.keys[loc] || {}).length > 0
        ? `<div class="mc-foot-active-keys">${gameKeysHtml(guide.pose, guide.keys[loc], t.threeKeys)}</div>`
        : (game.hint?.[loc] || game.grip?.[loc]
          ? `<div class="mc-foot-active-keys"><span class="mc-game-hud-hint">${esc(game.hint?.[loc] || game.grip[loc])}</span></div>`
          : ''))
      : '';

    const footerHtml = `<footer class="mc-foot${inPlay ? ' mc-night' : ''}"${inPlay ? ' data-playing=""' : ''}>
      <div class="mc-seats" aria-label="${esc(t.pads)}">
        ${MZ.seats.map((s, idx) => `<span class="mc-seat-chip" data-seat="${idx + 1}"${s.connected ? ' data-linked=""' : ''}${s.lost ? ' data-lost=""' : ''}>${padGlyphSvg()}P${idx + 1}</span>`).join('')}
      </div>
      ${activeGameKeysHtml}
      ${linked && choosable ? `<button type="button" tabindex="-1" class="mc-air" data-item="air"${MZ.console.stripOn ? ' data-on=""' : ''} aria-pressed="${MZ.console.settings.pointing}" data-mc-press="air">${airIconSvg()}<span>${esc(t.air)}</span><i>${esc(MZ.console.settings.pointing ? t.on : t.off)}</i></button>` : ''}
      <div class="mc-hints">
        ${hintsHtml}
        <span class="mc-hold"${MZ.console.holdIntent ? ' data-show=""' : ''} aria-hidden="true"><i></i>${keyGlyphSvg(['middle'], pose)}<b>${esc(t.keepHolding[MZ.console.holdIntent || 'menu'])}</b></span>
      </div>
    </footer>`;

    const heroPreview = !playing && game ? ownerPreviewText(game, loc, t) : '';
    const titleBlockHtml = !playing && game ? `<div class="mc-title" id="mc-title-block" data-game="${esc(game.id)}">
      ${heroPreview ? `<p class="mc-preview-row"><span class="mc-preview-badge">${esc(heroPreview)}</span></p>` : ''}
      <h1${mi.titleLength(game.title[loc]) ? ` data-length="${mi.titleLength(game.title[loc])}"` : ''}>${esc(game.title[loc])}</h1>
      <p class="mc-meta">${[game.grip[loc], ...(game.tags[loc] || []), ...(count && view.name !== 'hub' ? [t.plays(count)] : [])].flatMap((x) => String(x).split(' · ')).filter(Boolean).map((x) => `<span>${esc(x.charAt(0).toUpperCase() + x.slice(1))}</span>`).join('')}</p>
      <p class="mc-text">${esc(mi.guideFor(game.id)?.pitch[loc] || game.description[loc])}</p>
    </div>` : (!playing && view.name === 'home' ? `<div class="mc-title mc-empty-hall" id="mc-title-block">
      <h1>${esc(mi.hallCopy[loc].emptyTitle)}</h1>
      <p class="mc-text">${esc(mi.hallCopy[loc].emptyText)}</p>
    </div>` : '');

    const homeHtml = !playing ? `<div class="mc-home"${MZ.console.stack.length > 1 ? ' inert=""' : ''}>
      <header class="mc-top">
        <span class="mc-brand">${esc(t.brand)}</span>
        <nav>
          ${!MZ.console.fullscreen && document.fullscreenEnabled ? `<button type="button" tabindex="-1" class="mc-system mc-full" data-mc-full="">${fullIconSvg()}<span>${esc(t.fullscreen)}</span><kbd>F</kbd></button>` : ''}
          ${SYSTEM_ITEMS.map((id) => `<button type="button" class="mc-system" ${mark(id, homeOn === id)} data-mc-press="${id}">${systemIconSvg(id)}<span>${esc(t[id])}</span></button>`).join('')}
        </nav>
        <time class="mc-clock">${esc(MZ.console.clockText)}</time>
      </header>
      ${game ? `<div class="mc-home-actions"><button type="button" tabindex="-1" class="mc-play-btn" data-mc-play-now="${esc(game.id)}">${gamepadIconSvg()}<span>${esc(t.playNow)}</span></button></div>` : ''}
      <div class="mc-shelf" id="mc-shelf" role="listbox" aria-label="${esc(t.brand)}">
        <div class="mc-row">
          ${games.map((entry, slot) => {
            const art = artOf(entry);
            const selected = slot === gameSlot;
            const preview = ownerPreviewText(entry, loc, t);
            const badge = preview
              ? `<span class="mc-badge is-preview">${esc(preview)}</span>`
              : entry.id === newest
                ? `<span class="mc-badge">${esc(t.newest)}</span>`
                : entry.isCommunity
                  ? `<span class="mc-badge is-quiet">${esc(t.community)}</span>`
                  : '';
            return `<button type="button" role="option" aria-selected="${selected ? 'true' : 'false'}" aria-label="${esc(entry.title[loc])}" class="mc-tile" data-game="${esc(entry.id)}" tabindex="-1" data-item="${esc(gameItem(entry.id))}" data-mc-tile="${esc(entry.id)}"${onShelf && selected ? ' data-on=""' : ''}>`
              + `<span class="mc-tile-art" data-bg="${esc(art)}"></span>`
              + `<span class="mc-tile-name">${esc(mi.guideFor(entry.id)?.short[loc] || entry.title[loc])}</span>${badge}</button>`;
          }).join('')}
          <div class="mc-ring" aria-hidden="true"><i></i></div>
        </div>
      </div>
    </div>` : '';

    const veilHtml = playing && MZ.console.veil && game ? `<div class="mc-veil" role="status">
      <div class="mc-veil-art" data-bg="${esc(scene)}"></div>
      <p>${esc(t.entering)}</p>
      <h1>${esc(game.title[loc])}</h1>
      <i class="mc-veil-bar"></i>
    </div>` : '';

    const prevBackdrop = root.querySelector('#mc-backdrop');
    root.innerHTML = `<div class="mc" data-view="${view.name}" data-input="${MZ.console.input}"${playing ? ' data-playing=""' : ''}${playing && MZ.console.stack.length > 1 ? ' data-overlay=""' : ''} data-row="${onShelf ? 'shelf' : 'system'}" lang="${loc === 'zh' ? 'zh-CN' : 'en'}" data-ring-x="${ringX}">
      ${!playing ? `<div class="mc-backdrop" id="mc-backdrop" aria-hidden="true"><div class="mc-backdrop-layer" data-game="${esc(game ? game.id : '')}" data-bg="${esc(scene)}"></div><div class="mc-backdrop-shade"></div></div>` : ''}
      ${titleBlockHtml}
      ${homeHtml}
      ${veilHtml}
      ${playing && MZ.console.stack.length > 1 ? '<div class="mc-shade"></div>' : ''}
      ${panelHtml}
      ${footerHtml}
      <div class="mc-aim" aria-hidden="true"></div>
      <div class="mc-cursor"${linked && MZ.console.settings.pointing && MZ.console.input === 'pad' ? ' data-show=""' : ''}${MZ.console.held === 'down' ? ' data-press=""' : ''} aria-hidden="true">${airIconSvg()}</div>
      ${MZ.console.toast ? `<p class="mc-toast" data-tone="${MZ.console.toast.tone}" role="status">${esc(MZ.console.toast.text)}</p>` : ''}
    </div>`;

    const mcEl = root.querySelector('.mc');
    applyMotionDynamicStyles(mcEl);
    // Preserve cross-fade backdrop smoothly across view changes when already mounted
    if (!playing && prevBackdrop && game) {
      const freshBackdrop = root.querySelector('#mc-backdrop');
      if (freshBackdrop) {
        freshBackdrop.replaceWith(prevBackdrop);
        updateBackdrop(prevBackdrop, scene, game.id, mi.clipFor(game.id), view.name === 'home');
      }
    }
    bindHandsVideos(mcEl);
    scrollRowToSelected(document.getElementById('mc-shelf'), '[aria-selected="true"]');
    MZ.aim.scanned = 0;
  }

  /** Fast in-place DOM update when stepping along the Home shelf so cross-fade & ring stay buttery smooth. */
  function updateConsoleSelectionInPlace() {
    const mc = document.querySelector('#motion-console-root .mc');
    const mi = MI();
    if (!mc || !mi || MZ.playingId !== null) return false;
    const view = topView();
    if (view.name !== 'home') return false;
    const loc = curLocale();
    const t = mi.consoleCopy[loc];
    const games = orderedGames();
    const homeOn = activeItemOf(view);
    const onShelf = homeOn.startsWith('game:');
    const gameSlot = Math.max(0, games.findIndex((g) => g.id === (view.game || MZ.focusId)));
    const game = games[gameSlot] || games[0];
    mc.dataset.row = onShelf ? 'shelf' : 'system';
    mc.dataset.input = MZ.console.input;
    mc.style.setProperty('--ring-x', String(gameSlot * (TILE_WIDTH + TILE_GAP)));

    mc.querySelectorAll('.mc-system[data-item]').forEach((btn) => {
      if (btn.dataset.item === homeOn) { btn.setAttribute('data-on', ''); btn.setAttribute('aria-current', 'true'); }
      else { btn.removeAttribute('data-on'); btn.removeAttribute('aria-current'); }
    });
    mc.querySelectorAll('.mc-tile').forEach((tile, slot) => {
      const sel = slot === gameSlot;
      tile.setAttribute('aria-selected', sel ? 'true' : 'false');
      if (onShelf && sel) tile.setAttribute('data-on', '');
      else tile.removeAttribute('data-on');
    });
    if (game) {
      const titleEl = document.getElementById('mc-title-block');
      const count = playsOf(game.id);
      if (titleEl && titleEl.dataset.game !== game.id) {
        titleEl.dataset.game = game.id;
        const preview = ownerPreviewText(game, loc, t);
        titleEl.innerHTML = `${preview ? `<p class="mc-preview-row"><span class="mc-preview-badge">${esc(preview)}</span></p>` : ''}`
          + `<h1${mi.titleLength(game.title[loc]) ? ` data-length="${mi.titleLength(game.title[loc])}"` : ''}>${esc(game.title[loc])}</h1>`
          + `<p class="mc-meta">${[game.grip[loc], ...(game.tags[loc] || []), ...(count ? [t.plays(count)] : [])].flatMap((x) => String(x).split(' · ')).filter(Boolean).map((x) => `<span>${esc(x.charAt(0).toUpperCase() + x.slice(1))}</span>`).join('')}</p>`
          + `<p class="mc-text">${esc(mi.guideFor(game.id)?.pitch[loc] || game.description[loc])}</p>`;
      }
      const playBtn = mc.querySelector('.mc-play-btn');
      if (playBtn) playBtn.dataset.mcPlayNow = game.id;
      updateBackdrop(document.getElementById('mc-backdrop'), sceneOf(game), game.id, mi.clipFor(game.id), true);
    }
    scrollRowToSelected(document.getElementById('mc-shelf'), '[aria-selected="true"]');
    return true;
  }

  function updateHeldHintsInPlace() {
    const mc = document.querySelector('#motion-console-root .mc');
    if (!mc) return;
    const cursor = mc.querySelector('.mc-cursor');
    if (cursor) {
      if (MZ.console.held === 'down') cursor.setAttribute('data-press', '');
      else cursor.removeAttribute('data-press');
    }
  }

  function updateAirPillInPlace() {
    const pill = document.querySelector('#motion-console-root .mc-air');
    if (!pill) return;
    if (MZ.console.stripOn) pill.setAttribute('data-on', '');
    else pill.removeAttribute('data-on');
  }

  function refreshMotionViewIfActive() {
    if (typeof parseRoute === 'function' && parseRoute().name === 'motion') {
      const app = document.getElementById('app');
      if (app) {
        app.innerHTML = renderMotionZone(parseRoute());
        motionAfterRender();
      }
    }
  }

  function refreshMotionUI() {
    refreshMotionViewIfActive();
    if (MZ.bigScreen) renderConsoleOverlay();
  }

  function motionAfterRender() {
    const app = document.getElementById('app');
    if (!app) return;
    applyMotionDynamicStyles(app);
    bindHandsVideos(app);
    renderMotionStage();
  }

  function motionCleanupOnLeave() {
    clearHandsTimers();
    if (MZ.bigScreen) exitBigScreen();
    if (MZ.playingId) closeMotionGame();
  }

  /* ==================== Event Listeners ==================== */

  document.addEventListener('click', (ev) => {
    // 1. BLE Pad Picker clicks
    const pickRow = ev.target.closest('[data-mz-pick]');
    if (pickRow && MZ.picker.open) {
      const id = pickRow.dataset.mzPick;
      const dev = MZ.picker.devices.find((d) => d.id === id);
      if (dev) closeBlePicker(dev);
      return;
    }
    if (ev.target.closest('[data-mz-picker-rescan]')) {
      MZ.picker.devices = [];
      pickerScanTick(true);
      return;
    }
    const closePick = ev.target.closest('[data-mz-picker-close]');
    if (closePick && (closePick.dataset.mzPickerClose === 'btn' || ev.target === closePick)) {
      closeBlePicker(null);
      return;
    }

    // 2. Big Screen Console clicks
    if (MZ.bigScreen) {
      const mcPlay = ev.target.closest('[data-mc-play-now]');
      if (mcPlay) {
        MZ.engines.sound?.unlock();
        MZ.console.input = 'mouse';
        playMotionGame(mcPlay.dataset.mcPlayNow, false);
        return;
      }
      const mcTile = ev.target.closest('[data-mc-tile]');
      if (mcTile) {
        MZ.engines.sound?.unlock();
        MZ.console.input = 'mouse';
        consoleSelect(gameItem(mcTile.dataset.mcTile));
        return;
      }
      const mcPress = ev.target.closest('[data-mc-press]');
      if (mcPress) {
        const id = mcPress.dataset.mcPress;
        MZ.engines.sound?.unlock();
        MZ.console.input = 'mouse';
        consoleSelect(id, true);
        consoleActivate(id);
        return;
      }
      if (ev.target.closest('[data-mc-full]')) { requestWindowFullscreen(); return; }
      if (ev.target.closest('[data-mc-menu]')) { openConsoleCover('menu'); return; }
      if (ev.target.closest('[data-mc-confirm]')) { MZ.engines.sound?.unlock(); consoleConfirm(); return; }
      if (ev.target.closest('[data-mc-back]')) { consoleGoBack(); return; }
      if (ev.target.closest('[data-mc-restore]')) { exitBigScreen(); return; }
    }

    // 3. Motion Hall clicks
    const mzPlay = ev.target.closest('[data-mz-play]');
    if (mzPlay) {
      MZ.engines.sound?.unlock();
      playMotionGame(mzPlay.dataset.mzPlay, MZ.detailId === mzPlay.dataset.mzPlay);
      return;
    }
    const mzVisit = ev.target.closest('[data-mz-visit]');
    if (mzVisit) {
      const target = mzVisit.dataset.mzVisit;
      location.hash = target ? '#/motion/' + encodeURIComponent(target) : '#/motion';
      return;
    }
    const mzTile = ev.target.closest('[data-mz-tile]');
    if (mzTile) {
      const id = mzTile.dataset.mzTile;
      location.hash = '#/motion/' + encodeURIComponent(id);
      return;
    }
    const mzSlide = ev.target.closest('[data-mz-row-slide]');
    if (mzSlide) {
      const row = document.getElementById('mh-tile-row');
      if (row) row.scrollBy({ left: Number(mzSlide.dataset.mzRowSlide) * row.clientWidth * 0.75, behavior: 'smooth' });
      return;
    }
    const mzSort = ev.target.closest('[data-mz-sort]');
    if (mzSort) {
      MZ.popular = mzSort.dataset.mzSort === 'popular';
      MZ.focusId = orderedGames()[0]?.id || MZ.focusId;
      refreshMotionViewIfActive();
      return;
    }
    const mzSeat = ev.target.closest('[data-mz-seat]');
    if (mzSeat) {
      const idx = Number(mzSeat.dataset.mzSeat);
      if (MZ.seats[idx].connected) dropSeat(idx);
      else void connectSeat(idx);
      return;
    }
    const mzAction = ev.target.closest('[data-mz-action]');
    if (mzAction) {
      const act = mzAction.dataset.mzAction;
      if (act === 'bigscreen') enterBigScreen(true);
      else if (act === 'close-game') closeMotionGame();
      else if (act === 'drop-all') dropAllSeats();
      else if (act === 'pads') {
        if (MZ.seats.some((s) => s.connected || s.lost)) {
          const panel = document.getElementById('mh-connect-panel');
          if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
          else void connectSeat(0);
        } else {
          void connectSeat(0);
        }
      }
    }
  });

  // Hover preview on Hall tiles & Big Screen Console items
  document.addEventListener('pointermove', (ev) => {
    if (ev.pointerType === 'touch') return;
    if (MZ.bigScreen) {
      const item = ev.target.closest('#motion-console-root [data-item]');
      if (!item || item.dataset.item === 'air') return;
      if (ev.clientX === MZ.console.lastMouse.x && ev.clientY === MZ.console.lastMouse.y) return;
      MZ.console.lastMouse = { x: ev.clientX, y: ev.clientY };
      MZ.console.input = 'mouse';
      consoleSelect(item.dataset.item);
    }
  });

  document.addEventListener('pointerover', (ev) => {
    if (ev.pointerType === 'touch' || MZ.bigScreen) return;
    const tile = ev.target.closest('[data-mz-tile]');
    if (!tile) return;
    const id = tile.dataset.mzTile;
    clearTimeout(MZ.console.hoverTimer);
    MZ.console.hoverTimer = setTimeout(() => updateHallFocusInPlace(id), 140);
  });

  document.addEventListener('pointerout', (ev) => {
    if (ev.target.closest('[data-mz-tile]')) clearTimeout(MZ.console.hoverTimer);
  });

  window.addEventListener('scroll', () => {
    const hall = document.getElementById('motion-hall');
    if (!hall) return;
    const stuck = window.scrollY > 24;
    if (stuck !== MZ.stuck) {
      MZ.stuck = stuck;
      if (stuck) hall.setAttribute('data-stuck', '');
      else hall.removeAttribute('data-stuck');
    }
  }, { passive: true });

  document.addEventListener('fullscreenchange', () => {
    MZ.console.fullscreen = Boolean(document.fullscreenElement);
    if (MZ.bigScreen) renderConsoleOverlay();
  });

  window.addEventListener('focus', () => {
    if (MZ.picker.open && (MZ.picker.error || !MZ.picker.scanning)) {
      pickerScanTick(true).then(() => pickerPollTick());
    }
  });

  // Keyboard control for BLE Picker and Big Screen Console
  window.addEventListener('keydown', (ev) => {
    if (MZ.picker.open) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeBlePicker(null); return; }
      if (ev.key === 'ArrowDown' && MZ.picker.devices.length) {
        ev.preventDefault();
        MZ.picker.selectedIdx = (MZ.picker.selectedIdx + 1) % MZ.picker.devices.length;
        renderBlePicker();
        return;
      }
      if (ev.key === 'ArrowUp' && MZ.picker.devices.length) {
        ev.preventDefault();
        MZ.picker.selectedIdx = (MZ.picker.selectedIdx - 1 + MZ.picker.devices.length) % MZ.picker.devices.length;
        renderBlePicker();
        return;
      }
      if (ev.key === 'Enter' && MZ.picker.devices.length) {
        ev.preventDefault();
        const chosen = MZ.picker.devices[MZ.picker.selectedIdx];
        if (chosen && seatOfDeviceId(chosen.id) < 0) closeBlePicker(chosen);
        return;
      }
      return;
    }

    if (!MZ.bigScreen) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

    // While game is running with no console overlay, only M or Esc opens main menu
    if (MZ.playingId !== null && MZ.console.stack.length === 1) {
      if ((ev.code === 'KeyM' || ev.key === 'Escape') && !ev.repeat) {
        ev.preventDefault();
        ev.stopPropagation();
        openConsoleCover('menu');
      }
      return;
    }

    if (ev.code === 'KeyF' && !ev.repeat && !MZ.console.fullscreen) {
      ev.preventDefault();
      requestWindowFullscreen();
      return;
    }
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[ev.key];
    if (dir) {
      ev.preventDefault();
      ev.stopPropagation();
      MZ.console.input = 'keys';
      MZ.engines.sound?.unlock();
      if (!consoleSteer(dir)) {
        const top = topView().name;
        if (top === 'home' || top === 'pads') MZ.engines.sound?.edge();
        else consoleStep(dir === 'left' || dir === 'up' ? -1 : 1);
      }
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.repeat) return;
      MZ.console.input = 'keys';
      MZ.engines.sound?.unlock();
      consoleConfirm();
      return;
    }
    if (ev.key === 'Escape' || ev.key === 'Backspace') {
      ev.preventDefault();
      ev.stopPropagation();
      MZ.console.input = 'keys';
      consoleGoBack();
    }
  }, true);

  // Initialize globals and react when ES module finishes loading
  installGlobals();
  window.addEventListener('motion-input-ready', () => {
    ensureEngines();
    refreshMotionViewIfActive();
  });

  // Expose hooks to app.js & unit tests
  window.MotionZoneUI = {
    state: MZ,
    render: renderMotionZone,
    afterRender: motionAfterRender,
    cleanup: motionCleanupOnLeave,
    refreshCatalog: refreshMotionCatalog,
    resetCatalog: refreshMotionCatalog,
    fetchCatalog: fetchMotionCatalog,
    orderedGames,
    newestGameId,
    enterBigScreen,
    exitBigScreen,
    play: playMotionGame,
    closeGame: closeMotionGame,
    isBigScreen: () => MZ.bigScreen,
    isPickerOpen: () => MZ.picker.open,
    connectSeat,
    dropSeat,
    itemsOf,
    consoleSelect,
    consoleSteer,
    consoleActivate,
    consoleGoBack,
  };
})();
