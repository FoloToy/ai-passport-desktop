import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing function ${name}`);
  const end = source.indexOf('\nfunction ', start + 10);
  return end >= 0 ? source.slice(start, end) : source.slice(start);
}

test('Motion detection, device filter, cards, and canonical DeviceIcon SVG', () => {
  const ctx = vm.createContext({
    lang: 'en',
    t: k => k,
    esc: v => String(v ?? ''),
    pick: o => (o && (o.en || o.zh)) || '',
    media: p => '/media/' + p,
    fmtNum: n => String(n || 0),
    updatedLabel: () => '',
    categoryName: k => k,
    installButton: () => '<button>Install</button>',
    ICON: { download: '[dl]', heart: '[like]', chat: '[chat]' },
  });
  vm.runInContext(extract('deviceIconSvg'), ctx);
  vm.runInContext(extract('isMotionOnly'), ctx);
  vm.runInContext(extract('matchesDevice'), ctx);
  vm.runInContext(extract('authorAvatarHtml'), ctx);
  vm.runInContext(extract('renderCard'), ctx);

  // DeviceIcon geometry check
  const svg = vm.runInContext('deviceIconSvg(24, true)', ctx);
  assert.match(svg, /viewBox="0 0 24 24"/);
  assert.match(svg, /x="5\.25" y="1\.6" width="13\.5" height="20\.8"/);
  assert.match(svg, /fill-opacity="0\.35"/);

  // Motion & Standard filtering
  const motionPlay = { slug: 'm1', category: 'games', title: { en: 'Tilt Maze' }, description: { en: '' }, supportedDevices: ['p20'], motionOnly: true, author: { name: 'Alice', avatar: 'avatars/a.webp' }, downloads: 12, hearts: 5, comments: 3 };
  const stdPlay = { slug: 's1', category: 'games', title: { en: 'Clock' }, description: { en: '' }, supportedDevices: ['p10', 'p20'], motionOnly: false, author: { name: 'Bob' }, downloads: 8, hearts: 2, comments: 1 };
  const legacyMotion = { slug: 'm2', category: 'games', title: { zh: '体感赛车' }, description: { zh: '' }, tags: [], author: { name: 'Car' }, downloads: 1, hearts: 0, comments: 0 };

  assert.equal(ctx.isMotionOnly(motionPlay), true);
  assert.equal(ctx.isMotionOnly(stdPlay), false);
  assert.equal(ctx.isMotionOnly(legacyMotion), true);
  assert.equal(ctx.matchesDevice(motionPlay, 'standard'), false);
  assert.equal(ctx.matchesDevice(motionPlay, 'motion'), true);
  assert.equal(ctx.matchesDevice(stdPlay, 'standard'), true);
  assert.equal(ctx.matchesDevice(stdPlay, 'motion'), true);

  // Play card layout: circular avatar + author above, downloads/likes/comments below, cyan MOTION badge
  const cardHtml = ctx.renderCard(motionPlay);
  assert.match(cardHtml, /chip cyan/);
  assert.match(cardHtml, /class="card-av" src="\/media\/avatars\/a\.webp"/);
  assert.match(cardHtml, /\[dl\]12.*\[like\]5.*\[chat\]3/);
  const fallbackCard = ctx.renderCard(stdPlay);
  assert.match(fallbackCard, /class="card-av av-t\d">B<\/span>/);
  assert.doesNotMatch(fallbackCard, /chip cyan/);
});

test('Top navigation has 4 main tabs (Device, Plays, Motion, Me) with Search button before Me', () => {
  let navHtml = '';
  let route = { name: 'library' };
  const ctx = vm.createContext({
    $: sel => (sel === '#topnav' ? { set innerHTML(v) { navHtml = v; } } : {}),
    parseRoute: () => route,
    libraryHash: () => '#/',
    renderTopRight: () => {},
    esc: v => String(v ?? ''),
    t: k => ({ nav_device: '设备', nav_plays: '玩法', nav_motion: '体感专区', nav_search: '搜索', nav_me: '我的' }[k] || k),
    S: { appUpdate: { data: { available: true } }, view: { q: '' }, modal: null },
  });
  vm.runInContext(extract('deviceIconSvg'), ctx);
  vm.runInContext(extract('playsIconSvg'), ctx);
  vm.runInContext(extract('motionIconSvg'), ctx);
  vm.runInContext(extract('meIconSvg'), ctx);
  vm.runInContext(extract('searchIconSvg'), ctx);
  vm.runInContext(extract('renderTop'), ctx);

  ctx.renderTop();
  const links = navHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.equal(links.length, 4, 'exactly 4 top nav tab links');
  assert.match(links[0], /href="#\/device"/);
  assert.match(links[0], /class="device-icon"/);
  assert.match(links[0], /<span>设备<\/span>/);
  assert.match(links[1], /class="active"/);
  assert.match(links[1], /class="nav-icon"/);
  assert.match(links[1], /<span>玩法<\/span>/);
  assert.match(links[2], /href="#\/motion"/);
  assert.match(links[2], /<span>体感专区<\/span>/);
  assert.match(links[3], /href="#\/me"/);
  assert.match(links[3], /class="nav-icon"/);
  assert.match(links[3], /<span>我的<\/span>/);
  assert.match(links[3], /class="nav-dot"/);
  assert.doesNotMatch(navHtml, /href="#\/tools"/);
  const playsIdx = navHtml.indexOf('<span>玩法</span>');
  const motionIdx = navHtml.indexOf('<span>体感专区</span>');
  const searchIdx = navHtml.indexOf('data-action="open-search"');
  const meIdx = navHtml.indexOf('<span>我的</span>');
  assert.ok(playsIdx >= 0 && motionIdx > playsIdx && searchIdx > motionIdx && meIdx > searchIdx, 'Motion sits right after Plays, Search sits before Me');

  // Motion route activates Motion tab
  route = { name: 'motion', game: 'race' };
  ctx.renderTop();
  const motionLinks = navHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.match(motionLinks[2], /class="active"/);
  assert.doesNotMatch(motionLinks[1], /class="active"/);

  // Tools sub-routes keep the Device tab active
  route = { name: 'tools', tool: 'restore' };
  ctx.renderTop();
  const toolLinks = navHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.match(toolLinks[0], /class="active"/);
  assert.doesNotMatch(toolLinks[1], /class="active"/);
});

test('Top-right bar omits login and language buttons (keeps only sync/update pill)', () => {
  let rightHtml = 'x';
  const ctx = vm.createContext({
    $: sel => (sel === '#topright' ? { set innerHTML(v) { rightHtml = v; } } : {}),
    applyWidths: () => {},
    countdown: () => '',
    esc: v => String(v ?? ''),
    t: (k, v) => (k === 'app_update_pill' ? `新版本 v${v}` : k),
    S: { server: { sync: { running: false }, update: { available: false }, library: { hasIndex: false } }, appUpdate: { data: null } },
  });
  vm.runInContext(extract('renderTopRight'), ctx);

  ctx.renderTopRight();
  assert.equal(rightHtml, '');
  assert.doesNotMatch(rightHtml, /lang-toggle|account-chip|data-action="login"/);

  // When a newer app version is available, show the upgrade pill in top-right
  ctx.S.appUpdate.data = { available: true, latestVersion: '0.10.10' };
  ctx.renderTopRight();
  assert.match(rightHtml, /data-action="open-app-update-modal"/);
  assert.match(rightHtml, /新版本 v0\.10\.10/);
});

test('operatorName matches Mainland China and Overseas legal entities in zh and en', () => {
  const ctxZh = vm.createContext({ lang: 'zh' });
  const ctxEn = vm.createContext({ lang: 'en' });
  vm.runInContext(extract('operatorName'), ctxZh);
  vm.runInContext(extract('operatorName'), ctxEn);

  assert.equal(ctxZh.operatorName('https://ai-passport.folotoy.cn'), '上海喜梨信息科技有限公司');
  assert.equal(ctxEn.operatorName('https://ai-passport.folotoy.cn'), 'Shanghai SiliconPear Technology Co., Ltd.');
  assert.equal(ctxZh.operatorName('https://ai-passport.folotoy.com'), '喜梨科技香港有限公司');
  assert.equal(ctxEn.operatorName('https://ai-passport.folotoy.com'), 'SiliconPear Technology (Hong Kong) Limited');
});

test('CSS hygiene, badge contrast, pp-card isolation, 3:4 thumbnails, and CSP compliance', () => {
  const css = fs.readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  const community = fs.readFileSync(new URL('../community.js', import.meta.url), 'utf8');
  const ble = fs.readFileSync(new URL('../ble.js', import.meta.url), 'utf8');
  const tools = fs.readFileSync(new URL('../tools.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

  // 1. No duplicate .badge collision; unread notifications use .unread-badge
  const badgeBlocks = css.match(/^\.badge\s*\{[^}]*\}/gm) || [];
  assert.equal(badgeBlocks.length, 1, 'exactly one standalone .badge rule');
  assert.match(badgeBlocks[0], /color:\s*#ffffff\b/i);
  assert.match(badgeBlocks[0], /rgba\(0,\s*0,\s*0,\s*0\.68\)/);
  assert.match(css, /^\.unread-badge\s*\{[^}]*background:\s*var\(--red\)/m);
  assert.match(community, /class="unread-badge"/);
  assert.doesNotMatch(community, /class="badge"/);
  assert.match(css, /\.feature-media \.badge\.motion-badge\s*\{[^}]*color:\s*#7dd3fc\b/i);

  // 2. Passport screen preview uses pp-card instead of colliding with .card:hover
  assert.match(ble, /class="pp-screen pp-card"/);
  assert.doesNotMatch(ble, /class="pp-screen card"/);
  assert.match(css, /\.pp-screen\.pp-card\s*\{/);
  assert.doesNotMatch(css, /\.pp-screen\.card\b/);

  // 3. Gallery overlay buttons and counters use explicit #ffffff text
  assert.match(css, /\.gallery-main \.round\s*\{[^}]*color:\s*#ffffff\b/i);
  assert.match(css, /\.gallery-count\s*\{[^}]*color:\s*#ffffff\b/i);

  // 4. .me-item thumbnails use 3:4 portrait aspect ratio (48x64) and var(--panel-3)
  assert.match(css, /\.me-item img,\s*\.me-item > span\s*\{[^}]*width:\s*48px;[^}]*height:\s*64px;[^}]*background:\s*var\(--panel-3\)/);

  // 5. Contrast, standalone .hint, defined CSS tokens, no duplicate non-media selectors, no inline style= (CSP)
  assert.match(css, /--muted-2:\s*#848b93;/i);
  assert.match(css, /^\.hint\s*\{[^}]*color:\s*var\(--muted\)/m);
  assert.doesNotMatch(css, /var\(--surface\b/);
  for (const sel of ['.btn.wide', '.check', '.me-head', '.pill-s.purple']) {
    const escaped = sel.replace(/\./g, '\\.');
    const matches = css.match(new RegExp(`^${escaped}\\s*\\{`, 'gm')) || [];
    assert.equal(matches.length, 1, `selector ${sel} must not be duplicated`);
  }
  const motionInput = fs.readFileSync(new URL('../motion-input.js', import.meta.url), 'utf8');
  const motionZone = fs.readFileSync(new URL('../motion-zone.js', import.meta.url), 'utf8');
  const motionPolyfill = fs.readFileSync(new URL('../motion-pad-polyfill.js', import.meta.url), 'utf8');
  for (const [name, content] of [
    ['index.html', html], ['app.js', source], ['community.js', community], ['tools.js', tools], ['ble.js', ble],
    ['motion-input.js', motionInput], ['motion-zone.js', motionZone], ['motion-pad-polyfill.js', motionPolyfill],
  ]) {
    assert.doesNotMatch(content, /\bstyle="/, `${name} must not contain inline style="..." attributes (CSP style-src 'self')`);
  }
});

test('Startup defers poll until DOMContentLoaded, guards late-loaded hooks, and builds paginated /api/plays queries', () => {
  // 1. app.js must wait for DOMContentLoaded so tools.js (watchUsb) and ble.js (bleAfterRender)
  //    finish executing before poll(true) can call render() on Windows WebView2.
  assert.match(source, /window\.addEventListener\('DOMContentLoaded',\s*startApp/);
  assert.doesNotMatch(source, /\napplyRoute\(\);\npoll\(true\);/);

  // 2. render() guards late-loaded hooks defensively.
  assert.match(source, /typeof watchUsb === 'function'/);
  assert.match(source, /typeof bleAfterRender === 'function'/);

  // 3. onlineQueryString maps category, topic tag, device, search query, sort, and offset.
  const ctx = vm.createContext({
    URLSearchParams,
    topicsList: () => [{ key: 'multiplayer', tag: 'entry:multiplayer' }, { key: 'must-play', tag: 'must-play' }],
  });
  vm.runInContext(extract('onlineQueryString'), ctx);
  assert.equal(
    ctx.onlineQueryString({ cat: 'games', tab: 'all', device: 'motion', q: '小智', sort: 'downloads' }, 30, 30),
    'limit=30&offset=30&category=games&device=motion&q=%E5%B0%8F%E6%99%BA&sort=downloads',
  );
  assert.equal(
    ctx.onlineQueryString({ cat: 'topic:must-play', tab: 'all', device: 'all', q: '', sort: 'newest' }, 0, 30),
    'limit=30&offset=0&tag=must-play',
  );
  assert.equal(
    ctx.onlineQueryString({ cat: 'all', tab: 'multiplayer', device: 'all', q: '', sort: 'hearts' }, 60, 30),
    'limit=30&offset=60&tag=entry%3Amultiplayer&sort=hearts',
  );
});

test('Motion has one restore choice for manual selection and SN matching in both languages', async () => {
  const tools = fs.readFileSync(new URL('../tools.js', import.meta.url), 'utf8');
  for (const [lang, title] of [['zh', 'Motion 体感版'], ['en', 'Motion Edition']]) {
    const I18N = { zh: {}, en: {} };
    const S = { restore: {} };
    const ctx = vm.createContext({
      I18N, S, actions: {}, esc: String, t: key => I18N[lang][key],
      api: async () => ({ product: 'motion', variant: 'ai-passport-motion' }),
      parseRoute: () => ({ tool: 'restore' }), render: () => {},
    });
    vm.runInContext(tools, ctx);
    const manual = ctx.renderRestoreVariantPicker(false);
    assert.equal((manual.match(/data-variant="ai-passport-motion[^"]*"/g) || []).length, 1);
    assert.ok(manual.includes('data-variant="ai-passport-motion"'));
    assert.ok(manual.includes('<b>' + title + '</b>'));
    await ctx.lookupRestoreSn('aabbccddeeff');
    assert.equal(S.restore.variant, 'ai-passport-motion');
    const matched = ctx.renderRestoreVariantPicker(false);
    assert.match(matched, /highlight selected" data-action="pick-restore-variant" data-variant="ai-passport-motion"/);
    assert.equal((matched.match(/data-variant="ai-passport-motion[^"]*"/g) || []).length, 1);
  }
});
