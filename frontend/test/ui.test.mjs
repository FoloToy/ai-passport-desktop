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

test('Top navigation has strictly 3 Android-style tabs with icons (Device, Plays, Me)', () => {
  let navHtml = '';
  let route = { name: 'library' };
  const ctx = vm.createContext({
    $: sel => (sel === '#topnav' ? { set innerHTML(v) { navHtml = v; } } : {}),
    parseRoute: () => route,
    libraryHash: () => '#/',
    renderTopRight: () => {},
    t: k => ({ nav_device: '设备', nav_plays: '玩法', nav_me: '我的' }[k] || k),
    S: { appUpdate: { data: { available: true } } },
  });
  vm.runInContext(extract('deviceIconSvg'), ctx);
  vm.runInContext(extract('playsIconSvg'), ctx);
  vm.runInContext(extract('meIconSvg'), ctx);
  vm.runInContext(extract('renderTop'), ctx);

  ctx.renderTop();
  const links = navHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.equal(links.length, 3, 'exactly 3 top nav tabs');
  assert.match(links[0], /href="#\/device"/);
  assert.match(links[0], /class="device-icon"/);
  assert.match(links[0], /<span>设备<\/span>/);
  assert.match(links[1], /class="active"/);
  assert.match(links[1], /class="nav-icon"/);
  assert.match(links[1], /<span>玩法<\/span>/);
  assert.match(links[2], /href="#\/me"/);
  assert.match(links[2], /class="nav-icon"/);
  assert.match(links[2], /<span>我的<\/span>/);
  assert.match(links[2], /class="nav-dot"/);
  assert.doesNotMatch(navHtml, /href="#\/tools"/);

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
    t: k => k,
    S: { server: { sync: { running: false }, update: { available: false }, library: { hasIndex: false } } },
  });
  vm.runInContext(extract('renderTopRight'), ctx);

  ctx.renderTopRight();
  assert.equal(rightHtml, '');
  assert.doesNotMatch(rightHtml, /lang-toggle|account-chip|data-action="login"/);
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
