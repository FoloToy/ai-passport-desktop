/**
 * Motion Zone & Big Screen Console core engine (pure ES module, zero DOM/Bluetooth deps
 * except optional AudioContext in ConsoleSound and frame DOM inspection in pilot helpers).
 *
 * Exact parity port of folo-ai-passport-landing-page:
 *   - motion-console-input.ts (KEY_BIT, readPad, keyTiming, KeyReader, HoldWatcher, Gravity, AirPointer, aimAt)
 *   - motion-console-copy.ts  (gameGuides, handsFor, clipFor, stillFor, consoleCopy, withNote)
 *   - motion-games.ts         (officialMotionGames, motionGameUrl, motionGameArt)
 *   - motion-console-sound.ts (ConsoleSound)
 *   - motion-pad-screen.ts    (fitBytes, PadOutput, PadPainter, FrameMimic, keepKeys)
 *   - motion-game-pilot.ts    (padFocus, gameOptions, dressFrame, spotsIn, firstSpot, spotName, pressSpot)
 *   - zero.js                 (Stillness, correctGyro, learnZero)
 *   - MotionHall.tsx          (hallCopy)
 *   - pad-setup.js            (setupCopy)
 */

/* ==================== 1. Input Engine (motion-console-input.ts) ==================== */

export const KEY_BIT = { up: 1, middle: 2, down: 4 };
const keyNames = ['up', 'middle', 'down'];

export function readPad(view) {
  if (!view || typeof view.byteLength !== 'number') return null;
  const size = view.byteLength;
  if (!size) return null;
  const type = view.getUint8(0);
  if (type === 3 && size === 2) {
    const key = keyNames[view.getUint8(1)];
    return key ? { mask: null, key, accel: null, gyro: null } : null;
  }
  if (type === 4 && size === 5) return { mask: view.getUint8(3) & 7, key: null, accel: null, gyro: null };
  if (type === 5 && size === 7) return { mask: view.getUint8(5) & 7, key: null, accel: null, gyro: null };
  if (type === 6 && (size === 15 || size === 20)) {
    const valid = view.getUint8(14) === 1;
    const read = (at) => view.getInt16(at, true);
    return {
      mask: view.getUint8(13) & 7,
      key: null,
      accel: valid ? [read(1) / 1000, read(3) / 1000, read(5) / 1000] : null,
      gyro: valid ? [read(7), read(9), read(11)] : null,
    };
  }
  return null;
}

export const keyTiming = {
  /** A middle press longer than this no longer means "next". */
  tap: 480,
  /** The ring starts to fill here, so a quick tap never flashes it. */
  showHold: 240,
  back: 800,
  /** The firmware shows its own exit hint from 600 ms. */
  confirm: 600,
};

/** Turns held-key frames into one action per press. */
export class KeyReader {
  constructor() {
    this.held = 0;
    this.since = 0;
    this.armed = false;
    this.fired = false;
  }

  /** Ignore everything until all keys are up, e.g. after taking the pad back from a game. */
  reset() {
    this.held = 0;
    this.armed = false;
    this.fired = false;
  }

  feed(mask, now) {
    if (!this.armed) {
      if (mask === 0) this.armed = true;
      this.held = 0;
      return [];
    }
    const events = [];
    if (this.held === 0 && mask) {
      // Two keys in one frame: the lowest bit wins, the other one is ignored.
      const key = keyNames.find((name) => mask & KEY_BIT[name]);
      this.held = KEY_BIT[key];
      this.since = now;
      this.fired = false;
      events.push({ type: 'down', key });
      if (key === 'up') events.push({ type: 'prev' });
      return events;
    }
    if (!this.held) return events;
    const key = keyNames.find((name) => this.held === KEY_BIT[name]);
    const elapsed = now - this.since;
    if (mask & this.held) {
      if (key === 'middle' && !this.fired) {
        const progress = Math.min(1, Math.max(0, (elapsed - keyTiming.showHold) / (keyTiming.back - keyTiming.showHold)));
        if (progress > 0) events.push({ type: 'hold', progress });
        if (elapsed >= keyTiming.back) {
          this.fired = true;
          events.push({ type: 'hold', progress: 0 }, { type: 'back' });
        }
      }
      return events;
    }
    events.push({ type: 'up', key });
    if (!this.fired) {
      if (key === 'middle') {
        if (elapsed > keyTiming.showHold) events.push({ type: 'hold', progress: 0 });
        if (elapsed <= keyTiming.tap) events.push({ type: 'next' });
      }
      if (key === 'down' && elapsed < keyTiming.confirm) events.push({ type: 'ok' });
    }
    // Anything still held was pressed during this press. Wait for a clean release.
    this.held = 0;
    this.armed = mask === 0;
    return events;
  }
}

/**
 * Watches a running game's own frames for a held middle key.
 */
export class HoldWatcher {
  constructor() {
    this.since = null;
    this.spent = true;
  }

  reset() {
    this.since = null;
    this.spent = true;
  }

  feed(mask, now) {
    if (mask !== KEY_BIT.middle) {
      this.since = null;
      if (mask === 0) this.spent = false;
      return { progress: 0, fired: false };
    }
    if (this.spent) return { progress: 0, fired: false };
    if (this.since === null) this.since = now;
    const elapsed = now - this.since;
    if (elapsed >= keyTiming.back) {
      this.reset();
      return { progress: 0, fired: true };
    }
    return {
      progress: Math.max(0, (elapsed - keyTiming.showHold) / (keyTiming.back - keyTiming.showHold)),
      fired: false,
    };
  }
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => {
  const length = Math.hypot(...v);
  return length > 0.05 ? [v[0] / length, v[1] / length, v[2] / length] : null;
};

/** Which way is up, from the accelerometer and gyro together. */
export class Gravity {
  constructor() {
    this.up = [0, 0, 1];
    this.seen = false;
  }

  reset() {
    this.seen = false;
  }

  feed(accel, gyro, dt) {
    const g = Math.hypot(...accel);
    if (!this.seen) {
      const start = unit(accel);
      if (start) {
        this.up = start;
        this.seen = true;
      }
      return;
    }
    const rate = (Math.PI / 180) * dt;
    const turned = cross(this.up, [gyro[0] * rate, gyro[1] * rate, gyro[2] * rate]);
    const trust = g > 0.8 && g < 1.2 ? 1 - Math.exp(-4 * dt) : 0;
    const next = unit([0, 1, 2].map((i) => (this.up[i] + turned[i]) * (1 - trust) + (accel[i] / (g || 1)) * trust));
    if (next) this.up = next;
  }
}

/**
 * Turns the pad into a mouse. The answer is in degrees of hand movement, right and down.
 */
export class AirPointer {
  constructor() {
    this.gravity = new Gravity();
    this.lastAt = 0;
    this.quietSince = 0;
    this.frozenUntil = 0;
    this.stance = null;
    this.turning = true;
    this.active = false;
  }

  reset() {
    this.gravity.reset();
    this.lastAt = 0;
    this.active = false;
    this.turning = true;
    this.stance = null;
    this.quietSince = 0;
  }

  /** A key press shakes the pad. Hold the cursor still until the hand settles. */
  freeze(now, ms = 160) {
    this.frozenUntil = Math.max(this.frozenUntil, now + ms);
  }

  feed(accel, gyro, now, pose = 'portrait') {
    const dt = this.lastAt ? Math.min(0.08, Math.max(0.004, (now - this.lastAt) / 1000)) : 0.02;
    this.lastAt = now;
    this.gravity.feed(accel, gyro, dt);
    const still = { x: 0, y: 0, active: false };
    const speed = Math.hypot(...gyro);
    const face = Math.hypot(this.gravity.up[0], this.gravity.up[1]) > 0.4
      ? (Math.atan2(this.gravity.up[1], this.gravity.up[0]) * 180) / Math.PI
      : null;
    if (face !== null) {
      const away = this.stance === null ? 0 : Math.abs((((face - this.stance + 540) % 360) - 180));
      if (away > AirPointer.regrip) this.turning = true;
      if (speed < 25) {
        if (this.turning) {
          this.quietSince ||= now;
          if (now - this.quietSince > 160) {
            this.turning = false;
            this.active = false;
            this.quietSince = 0;
          }
        }
        if (!this.turning) this.stance = face;
      } else if (this.turning) {
        this.quietSince = 0;
      }
    } else if (this.stance === null) {
      this.turning = false;
    }
    if (this.turning) return { ...still, turned: true };
    if (now < this.frozenUntil) {
      this.active = false;
      return still;
    }
    if (!this.active) {
      if (speed < AirPointer.wake) return still;
      this.active = true;
      this.quietSince = 0;
    } else if (speed < AirPointer.rest) {
      this.quietSince ||= now;
      if (now - this.quietSince > 180) {
        this.active = false;
        return still;
      }
    } else {
      this.quietSince = 0;
    }

    const up = this.gravity.up;
    const right = this.right(pose);
    const forward = cross(up, right);
    const pace = 0.62 + 0.38 * Math.min(1, speed / 70) + 0.5 * Math.min(1, Math.max(0, speed - 90) / 200);
    return {
      x: (dot(gyro, forward) - dot(gyro, up)) * dt * pace,
      y: -dot(gyro, right) * dt * pace,
      active: true,
    };
  }

  right(pose) {
    const up = this.gravity.up;
    const forward = Math.abs(up[2]) < 0.85 ? [0, 0, -1] : pose === 'portrait' ? [0, 1, 0] : [-1, 0, 0];
    return unit(cross(forward, up)) ?? [1, 0, 0];
  }
}
AirPointer.wake = 9;
AirPointer.rest = 4;
AirPointer.regrip = 52;

const outside = (box, x, y) =>
  Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));

/**
 * Bubble cursor snapping with hysteresis.
 */
export function aimAt(boxes, x, y, current, reach) {
  let best = -1;
  let area = Infinity;
  boxes.forEach((box, index) => {
    if (outside(box, x, y) > 0) return;
    const size = (box.right - box.left) * (box.bottom - box.top);
    if (size < area) {
      best = index;
      area = size;
    }
  });
  if (best >= 0) return best;
  let near = reach;
  boxes.forEach((box, index) => {
    const gap = outside(box, x, y);
    if (gap < near) {
      near = gap;
      best = index;
    }
  });
  if (best < 0) return current;
  const kept = boxes[current];
  return kept && outside(kept, x, y) < near + reach * 0.25 ? current : best;
}

/* ==================== 2. Gyro Zero Bias (zero.js) ==================== */

const GYRO_AXES = [7, 9, 11];

export function correctGyro(v, bias) {
  return GYRO_AXES.map((byte, i) => v.getInt16(byte, true) - ((bias && bias[i]) || 0));
}

export class Stillness {
  constructor() {
    this.frames = [];
  }

  add(v, now) {
    if (!v || v.byteLength !== 15 || v.getUint8(0) !== 6 || v.getUint8(14) !== 1) return null;
    const accel = [1, 3, 5].map((i) => v.getInt16(i, true));
    const gyro = correctGyro(v);
    const frames = this.frames;
    if ((v.getUint8(13) & 7) || Math.abs(Math.hypot(...accel) - 1000) > 95 || Math.hypot(...gyro) > 6) {
      frames.length = 0;
      return null;
    }
    const first = frames[0];
    if (
      first
      && (now - frames[frames.length - 1].now > 270
        || Math.hypot(...accel.map((x, i) => x - first.accel[i])) > 48
        || Math.hypot(...gyro.map((x, i) => x - first.gyro[i])) > 7)
    ) {
      frames.length = 0;
    }
    frames.push({ accel, gyro, now });
    if (frames.length > 80) frames.shift();
    if (frames.length < 5 || now - frames[0].now < 460) return null;
    return gyro.map((_, i) => frames.map((s) => s.gyro[i]).sort((a, b) => a - b)[frames.length >> 1]);
  }
}

export function learnZero(channel, collector, v, now) {
  if (!channel || channel.motionZero || (v.byteLength !== 15 && v.byteLength !== 20)) return null;
  const view = v.byteLength === 15 ? v : new DataView(v.buffer, v.byteOffset, 15);
  const bias = collector.add(view, now);
  if (bias) channel.motionZero = JSON.stringify(bias);
  return bias;
}

/* ==================== 3. Guides, Copy & Official Catalog ==================== */

const takes = (...parts) => {
  let from = 0;
  return parts.map(([seconds, zh, en]) => {
    const at = [from, from + seconds];
    from += seconds;
    return { at: { zh: at, en: at }, text: { zh, en } };
  });
};
const move = (zh, en, zhText, enText) => ({ at: { zh, en }, text: { zh: zhText, en: enText } });

export const gameGuides = {
  race: {
    short: { zh: '海湾竞速', en: 'Bay Run' },
    pose: 'landscape',
    pitch: { zh: '灯塔海岸三圈赛，最多四人同屏较量', en: 'Three laps of the lighthouse coast, up to four on one screen' },
    moves: takes(
      [2.6, '横握，三颗键朝下', 'Hold it sideways, buttons down'],
      [2.6, '左手压低，向左转', 'Left hand down to turn left'],
      [2.6, '右手压低，向右转', 'Right hand down to turn right'],
      [2.6, '顶边往前压，加速', 'Push the top away to speed up'],
      [2.6, '顶边往回拉，刹车', 'Pull the top back to brake'],
      [2.4, '最左边的键，用道具', 'Leftmost button uses your item'],
    ),
    keys: { zh: { down: '用道具' }, en: { down: 'Use item' } },
    lcd: { zh: '三键朝下横握', en: 'KEYS DOWN USB-C UP' },
  },
  badminton: {
    short: { zh: '潮汐羽球', en: 'Badminton' },
    pose: 'portrait',
    pitch: { zh: '真的挥拍：轻挥吊球，快挥扣杀，先得 7 分获胜', en: 'Swing for real. Drop it soft, smash it fast, first to 7 wins' },
    moves: takes(
      [2.6, '竖着握，像握球拍', 'Hold it upright like a racket'],
      [2.4, '正手，向前上方挥', 'Forehand: swing up and forward'],
      [2.4, '反手，手背带着挥', 'Backhand: lead with your knuckles'],
      [2.4, '轻轻一送，吊到网前', 'A soft push drops it at the net'],
      [2.4, '高点快挥，扣杀', 'A fast swing smashes'],
    ),
    keys: { zh: {}, en: {} },
    lcd: { zh: '像握球拍竖握', en: 'Like a racket' },
  },
  fishing: {
    short: { zh: '听潮', en: 'Tide Call' },
    pose: 'portrait',
    pitch: { zh: '甩竿、读漂、扬竿，跟大鱼较劲', en: 'Cast out, read the float and fight the big ones' },
    moves: takes(
      [2.6, '侧着握，三颗键朝上', 'Hold it on edge, buttons on top'],
      [3, '抬起来，再向前甩竿', 'Lift it, then cast forward'],
      [2.6, '看到提示，马上扬竿', 'Lift the moment you see the cue'],
      [3, '第二只手柄画圈，摇轮收线', 'Circle a second controller to reel'],
    ),
    keys: { zh: { up: '按住蓄力，松开抛竿' }, en: { up: 'Hold, then let go to cast' } },
    lcd: { zh: '侧握三键朝上', en: 'Keys on top' },
  },
  magic: {
    short: { zh: '魔法学院', en: 'Magic' },
    pose: 'portrait',
    pitch: { zh: '在空中画出五行咒语，和电脑或朋友决斗', en: 'Trace five elements in the air and duel a rival or a friend' },
    moves: takes(
      [2.6, '竖着拿，像一根魔杖', 'Hold it upright like a wand'],
      [3, '按住上键画一笔，松开施法', 'Hold the top button, draw, let go'],
      [3, '换个方向，就是另一道咒语', 'Another direction, another spell'],
    ),
    keys: { zh: { up: '按住画咒语' }, en: { up: 'Hold to draw' } },
    lcd: { zh: '像魔杖竖着握', en: 'Like a wand' },
  },
  'gold-trail': {
    short: { zh: '神庙逃亡', en: 'Gold Trail' },
    pose: 'landscape',
    pitch: { zh: '带着黄金奖杯逃出密林，身后有东西在追', en: 'Run from the jungle with the golden idol. Something follows' },
    moves: takes(
      [2.6, '横握，三颗键朝下', 'Hold it sideways, buttons down'],
      [2.6, '左手压低，换到左边', 'Left hand down to move left'],
      [2.6, '右手压低，换到右边', 'Right hand down to move right'],
      [2.4, '最右边的键起跳，空中再跳一次', 'Rightmost button jumps, twice in the air'],
      [2.4, '最左边的键，滑铲', 'Leftmost button slides'],
    ),
    keys: { zh: { down: '滑铲', up: '跳跃' }, en: { down: 'Slide', up: 'Jump' } },
    lcd: { zh: '三键朝下横握', en: 'KEYS DOWN USB-C UP' },
  },
};

export const motionGamesBase = '/motion-games/';
export const motionGamesSource = {
  repository: 'https://github.com/FoloToy/tideline-bay-run',
  branch: 'main',
  commit: 'c1203151be2b33d2a5ea77a4bd93b13eef1af539',
};

const foloToy = { name: 'FOLOTOY', profiles: { cn: 175, us: 4 } };
const fishingDeveloper = { name: '微信用户', profiles: { cn: 19610, us: 22 } };
const runnerDeveloper = { name: 'Lih', profiles: { cn: 127, us: 3 } };

export const officialMotionGames = [
  {
    developer: foloToy,
    id: 'race',
    released: 2026112800,
    updatedAt: 20261224204505,
    page: 'index.html',
    art: 'coast.jpg',
    title: { zh: '海湾竞速', en: 'Bay Run' },
    tags: { zh: ['驾驶', '1–4 人'], en: ['Racing', '1–4 players'] },
    grip: { zh: '横握 · 倾斜转向', en: 'Hold sideways · tilt to steer' },
    pad: { zh: 'Motion 版 · 默认固件「体感手柄」', en: 'Motion edition · Motion Pad in the default firmware' },
    description: {
      zh: '灯塔海岸三圈赛。压低一侧转向，前压加速、回拉刹车，车库里先练习再开赛。',
      en: 'Three laps around the lighthouse coast. Tilt to steer, lean forward to speed up and pull back to brake. Warm up in the garage first.',
    },
  },
  {
    developer: foloToy,
    id: 'badminton',
    released: 2026120500,
    updatedAt: 20261224204501,
    page: 'badminton/index.html',
    art: 'badminton/assets/keyart.webp',
    title: { zh: '潮汐羽球', en: 'Tideline Badminton' },
    tags: { zh: ['挥拍', '1–4 人'], en: ['Swing', '1–4 players'] },
    grip: { zh: '竖握 · 挥动击球', en: 'Hold upright · swing to hit' },
    pad: { zh: 'Motion 版 · 默认固件「体感手柄」', en: 'Motion edition · Motion Pad in the default firmware' },
    description: {
      zh: '先做挥拍练习：正手、反手、轻挥吊球、加速快挥。比赛先得 7 分获胜。',
      en: 'Practice forehand, backhand, drop shots and smashes, then play a match. First to 7 points wins.',
    },
  },
  {
    developer: fishingDeveloper,
    id: 'fishing',
    released: 2026121116,
    updatedAt: 20261224204503,
    page: 'fishing/index.html',
    art: 'fishing/cover.jpg',
    title: { zh: '听潮 · 深蓝之约', en: 'Tide Call: Deep Blue' },
    tags: { zh: ['海钓', '1–2 台手柄'], en: ['Sea fishing', '1–2 pads'] },
    grip: { zh: '持竿 · 扬竿摇轮', en: 'Hold like a rod · lift and reel' },
    pad: { zh: 'Motion 版 · 默认固件「体感手柄」', en: 'Motion edition · Motion Pad in the default firmware' },
    description: {
      zh: '向前或侧向甩竿，跟提示扬竿，钓上第一尾后也可以自己读漂。单柄自动收线，双柄用 P2 摇轮。',
      en: 'Cast forward or sideways and lift on the bite cue. After your first catch, you can read the float on your own. Use one pad for auto reel or a second to reel by hand.',
    },
  },
  {
    developer: foloToy,
    id: 'magic',
    released: 2026121123,
    updatedAt: 20261224204502,
    page: 'magic/index.html',
    art: 'magic/cover.png',
    title: { zh: 'Folo 魔法学院', en: 'Folo Academy of Magic' },
    tags: { zh: ['五行决斗', '1–2 人'], en: ['Elemental duels', '1–2 players'] },
    grip: { zh: '竖握 · 手势施法', en: 'Hold upright · trace spells' },
    pad: { zh: 'Motion 版 · 默认固件「体感手柄」', en: 'Motion edition · Motion Pad in the default firmware' },
    description: {
      zh: '拿起手柄就能施法，学会五行咒语后即可挑战电脑，或在同一台电脑上双人 PK。',
      en: 'Pick up a controller and cast. Learn five spells to unlock computer and two-player duels.',
    },
  },
  {
    developer: runnerDeveloper,
    id: 'gold-trail',
    released: 2026122119,
    updatedAt: 20261224204504,
    page: 'gold-trail/index.html',
    art: 'gold-trail/cover.webp',
    pageEn: 'gold-trail/en/index.html',
    lesson: { zh: 'gold-trail/lesson.mp4', en: 'gold-trail/lesson-en.mp4' },
    title: { zh: '神庙逃亡', en: 'Gold Trail' },
    tags: { zh: ['跑酷', '1–4 人'], en: ['Runner', '1–4 players'] },
    grip: { zh: '横握 · 倾斜换道', en: 'Hold sideways · tilt to switch lanes' },
    pad: { zh: 'Motion 版 · 默认固件「体感手柄」', en: 'Motion edition · Motion Pad in the default firmware' },
    description: {
      zh: '带着黄金奖杯逃出密林。左右倾斜换道，二段跳越墙，滑铲钻过低门。也可以和好友分屏竞速。',
      en: 'Tilt to change lanes. Tap left to slide, middle to jump and right to pause. Jump again in midair to clear high walls. Run solo or race up to three friends in split screen.',
    },
  },
];

export const handsFor = (id, locale) => `/motion-games/motion/hands/${id}${locale === 'en' ? '-en' : ''}.mp4`;
export const pairFilmFor = (locale) => `/motion-games/motion/lessons/race${locale === 'en' ? '-en' : ''}.mp4`;
export const pairMoves = [move([0.2, 6.1], [0.2, 6.5], '', ''), move([6.5, 11.9], [6.9, 13], '', '')];

export function guideFor(id) {
  return Object.hasOwn(gameGuides, id) ? gameGuides[id] : null;
}

export function clipFor(id) {
  return Object.hasOwn(gameGuides, id) ? `/motion-games/motion/heroes/${id}.mp4` : '';
}

export function stillFor(id) {
  return id === 'magic' || id === 'badminton' ? `/motion-games/motion/heroes/${id}.webp` : '';
}

export function motionGameUrl(game, locale) {
  if (game.isPackaged || game.isCommunity) {
    const raw = game.entryUrl || game.page || '';
    const lang = locale === 'en' ? 'en' : 'zh-CN';
    try {
      const parsed = new URL(raw, 'https://ai-passport.folotoy.cn');
      if (!parsed.searchParams.has('lang')) parsed.searchParams.set('lang', lang);
      return raw.startsWith('/') ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
    } catch {
      return raw;
    }
  }
  const base = motionGamesBase + (locale === 'en' && game.pageEn ? game.pageEn : game.page);
  return `${base}?lang=${locale}${game.id === 'gold-trail' ? '&v=' + game.updatedAt : ''}`;
}

export function motionGameArt(game, locale = 'zh') {
  if (game.isPackaged || game.isCommunity) {
    return locale === 'en' && game.coverEnUrl ? game.coverEnUrl : (game.coverUrl || game.art || '');
  }
  const version = game.id === 'gold-trail' ? game.updatedAt : motionGamesSource.commit.slice(0, 12);
  return `${motionGamesBase}${game.art}?v=${version}`;
}

export function motionGameLesson(game, locale = 'zh') {
  if (game && game.isPackaged) {
    return locale === 'en'
      ? (game.lessonEnUrl || game.lessonZhUrl || '')
      : (game.lessonZhUrl || game.lessonEnUrl || '');
  }
  return game && Object.hasOwn(gameGuides, game.id) ? handsFor(game.id, locale) : '';
}

export function titleLength(title) {
  const width = [...String(title || '')].reduce((sum, char) => sum + (char > '\u2e80' ? 2 : 1), 0);
  return width > 24 ? 'longer' : width > 16 ? 'long' : undefined;
}

export const withNote = (note, text) =>
  note ? `${note.replace(/[。.]$/, '')}${/[\u4e00-\u9fff]/.test(text) ? '。' : '. '}${text}` : text;

const builtInIds = new Set(officialMotionGames.map((g) => g.id));
const gripLabels = {
  upright: { zh: '竖握 · 体感操控', en: 'Hold upright · motion play' },
  landscape: { zh: '横握 · 倾斜操控', en: 'Hold sideways · tilt play' },
  rod: { zh: '持竿 · 体感操控', en: 'Hold like a rod · motion play' },
  wand: { zh: '魔杖 · 手势操控', en: 'Hold like a wand · gesture play' },
  custom: { zh: '体感手柄 · 支持键鼠触屏', en: 'Motion pad · keyboard & touch ready' },
};

function dateToCompactInt(date) {
  const p = (n) => String(n).padStart(2, '0');
  return Number(
    `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}`
    + `${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`,
  );
}

function toSortableTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 19700101000000) return Math.floor(value);
    const ms = value > 1e12 ? value : value * 1000;
    return dateToCompactInt(new Date(ms));
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric >= 19700101000000) return Math.floor(numeric);
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return dateToCompactInt(new Date(parsed));
  }
  return 0;
}

function pickLocalizedText(value, fallbackZh, fallbackEn, defaultText) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const zh = typeof value.zh === 'string' ? value.zh : typeof value['zh-CN'] === 'string' ? value['zh-CN'] : '';
    const en = typeof value.en === 'string' ? value.en : '';
    if (zh || en) return { zh: zh || en, en: en || zh };
  }
  const direct = typeof value === 'string' ? value : '';
  const zh = (typeof fallbackZh === 'string' && fallbackZh) || direct || (typeof fallbackEn === 'string' && fallbackEn) || defaultText;
  const en = (typeof fallbackEn === 'string' && fallbackEn) || direct || zh;
  return { zh, en };
}

function pickLocalizedTags(value, fallbackZh, fallbackEn) {
  const clean = (input) =>
    Array.isArray(input) ? input.filter((item) => typeof item === 'string' && item.trim().length > 0).slice(0, 4) : [];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const zh = clean(value.zh ?? value['zh-CN']);
    const en = clean(value.en);
    if (zh.length || en.length) return { zh: zh.length ? zh : en, en: en.length ? en : zh };
  }
  const zh = clean(fallbackZh ?? value);
  const en = clean(fallbackEn ?? value);
  return { zh: zh.length ? zh : ['社区体感'], en: en.length ? en : ['Community'] };
}

export function normalizeMotionCatalog(payload) {
  const authoritative = Boolean(
    payload && typeof payload === 'object' && !Array.isArray(payload) && payload.authoritative === true,
  );
  const rawList = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? (payload.games ?? payload.items)
      : null;
  if (!Array.isArray(rawList)) return { authoritative, games: [] };
  const seen = new Set(authoritative ? [] : builtInIds);
  const result = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const idRaw = typeof item.slug === 'string' ? item.slug : typeof item.gameId === 'string' ? item.gameId : typeof item.id === 'string' ? item.id : '';
    const id = idRaw.trim();
    const entryUrl = typeof item.entryUrl === 'string' ? item.entryUrl.trim() : '';
    if (!id || !entryUrl || seen.has(id)) continue;
    seen.add(id);

    const isOfficial = item.isOfficial === true;
    const isOwnerPreview = item.isOwnerPreview === true;
    const reviewStatusRaw = typeof item.reviewStatus === 'string' ? item.reviewStatus.trim().toLowerCase() : '';
    const reviewStatus = (reviewStatusRaw === 'pending' || reviewStatusRaw === 'needs_update' || reviewStatusRaw === 'rejected' || reviewStatusRaw === 'approved')
      ? reviewStatusRaw
      : (isOwnerPreview ? 'pending' : '');
    const sortOrderRaw = Number(item.sortOrder);
    const coverUrl = typeof item.coverUrl === 'string' ? item.coverUrl.trim() : '';
    const coverEnUrl = typeof item.coverEnUrl === 'string' ? item.coverEnUrl.trim() : '';
    const lessonZhUrl = typeof item.lessonZhUrl === 'string' ? item.lessonZhUrl.trim() : '';
    const lessonEnUrl = typeof item.lessonEnUrl === 'string' ? item.lessonEnUrl.trim() : '';
    const trailerUrl = typeof item.trailerUrl === 'string' ? item.trailerUrl.trim() : '';
    const rawGrip = item.grip ?? (item.pads && typeof item.pads === 'object' ? item.pads.grip : undefined);
    const hint = pickLocalizedText(item.hint, item.hintZh, item.hintEn, '');
    const grip = (hint.zh || hint.en) && isOfficial
      ? hint
      : typeof rawGrip === 'string' && gripLabels[rawGrip]
        ? gripLabels[rawGrip]
        : pickLocalizedText(rawGrip, item.gripZh, item.gripEn, gripLabels.custom.zh);
    const pad = pickLocalizedText(item.pad, item.padZh, item.padEn, 'Motion 版 · 支持手柄及键盘/触屏');
    if (!item.pad && !item.padZh && !item.padEn) {
      pad.zh = isOfficial ? 'Motion 版 · 默认固件「体感手柄」' : 'Motion 版 · 支持手柄及键盘/触屏';
      pad.en = isOfficial ? 'Motion edition · Motion Pad in the default firmware' : 'Motion edition · Pad, keyboard & touch';
    }
    const devObj = item.developer && typeof item.developer === 'object' ? item.developer : null;
    const devName = (devObj && typeof devObj.name === 'string' && devObj.name.trim())
      || (typeof item.authorName === 'string' && item.authorName.trim())
      || (typeof item.author === 'string' && item.author.trim())
      || (typeof item.creatorName === 'string' && item.creatorName.trim())
      || 'Community';
    const devAvatarUrl = (devObj && typeof devObj.avatarUrl === 'string' && devObj.avatarUrl.trim())
      || (typeof item.authorAvatarUrl === 'string' && item.authorAvatarUrl.trim())
      || (typeof item.avatarUrl === 'string' && item.avatarUrl.trim())
      || '';
    const updatedAt = toSortableTimestamp(item.updatedAt ?? item.publishedAt ?? item.createdAt);
    const released = toSortableTimestamp(item.released ?? item.publishedAt ?? item.createdAt) || updatedAt;
    const playCountRaw = Number(item.playCount ?? item.plays);
    result.push({
      id,
      developer: devAvatarUrl ? { name: devName, profiles: {}, avatarUrl: devAvatarUrl } : { name: devName, profiles: {} },
      released,
      updatedAt,
      page: entryUrl,
      art: coverUrl,
      title: pickLocalizedText(item.title, item.titleZh, item.titleEn, id),
      description: pickLocalizedText(item.description, item.descriptionZh, item.descriptionEn, ''),
      hint: (hint.zh || hint.en) ? hint : undefined,
      tags: pickLocalizedTags(item.tags, item.tagsZh, item.tagsEn),
      grip,
      pad,
      isPackaged: true,
      isOfficial,
      isCommunity: !isOfficial,
      isOwnerPreview,
      reviewStatus: reviewStatus || undefined,
      sortOrder: Number.isFinite(sortOrderRaw) ? sortOrderRaw : 0,
      entryUrl,
      coverUrl,
      coverEnUrl: coverEnUrl || undefined,
      lessonZhUrl: lessonZhUrl || undefined,
      lessonEnUrl: lessonEnUrl || undefined,
      trailerUrl: trailerUrl || undefined,
      playCount: Number.isSafeInteger(playCountRaw) && playCountRaw >= 0 ? playCountRaw : undefined,
    });
  }
  return { authoritative, games: result };
}

export function normalizeCommunityGames(payload) {
  return normalizeMotionCatalog(payload).games;
}

export function ownerPreviewStatusLabel(game, locale = 'zh') {
  if (!game || !game.isOwnerPreview) return '';
  const copy = hallCopy[locale === 'en' ? 'en' : 'zh'];
  return copy.reviewStatus[game.reviewStatus] || copy.reviewStatus.pending;
}

export const hallCopy = {
  zh: {
    brand: '体感游戏专区',
    back: '返回',
    backZone: '← 返回专区',
    bigScreen: '大屏模式',
    start: '开始游戏',
    startShort: '开始',
    look: '看看怎么玩',
    lookShort: '怎么玩',
    newest: '最新',
    community: '社区',
    ownerPreview: '仅自己可见',
    reviewStatus: {
      pending: '待审核',
      needs_update: '需修改',
      rejected: '未通过',
    },
    plays: (n) => `${n.toLocaleString('zh-CN')} 次游玩`,
    row: '游戏',
    prev: '往前',
    next: '往后',
    list: '游戏列表',
    sort: '游戏排序',
    recent: '最近更新',
    popular: '玩的最多',
    about: '这个游戏',
    how: '怎么玩',
    others: '其他游戏',
    facts: { players: '人数', grip: '怎么拿', tags: '玩法', by: '作者', pad: '手柄', updated: '更新', plays: '玩过' },
    padsTitle: '第一次玩，三步连上手柄',
    padsReady: '手柄连好了',
    padsReadyText: '选一个游戏就能开始。朋友也有手柄的话，点一个空位接着连。',
    padsAgain: '手柄断开了',
    padsAgainText: '正在自动重连。手柄停在「体感手柄」就会连回来。',
    padsSteps: ['手柄开机，打开「体感手柄」', '点「连接手柄」', '在列表里，选和手柄屏幕上一样的名字'],
    connect: '连接手柄',
    connecting: '连接中…',
    disconnect: '断开',
    disconnectAll: '全部断开',
    padsUnsupported: '当前设备不支持蓝牙连接，仍可用键盘或鼠标直接试玩所有体感游戏。',
    setupLead: '手柄首页没有「体感手柄」？',
    setupLink: '恢复默认固件',
    lcd: ['体感手柄', '遥控器', '设置'],
    chooser: '想要配对',
    pair: '配对',
    seats: '手柄位置',
    foot: '手柄需使用 Motion 版 · 桌面端通过系统蓝牙直连 · 长按下键 3 秒退出手柄模式',
    padPillIdle: '手柄',
    padPillLinked: (n) => `已连 ${n} 只`,
    padLostSeat: (i) => `P${i + 1} 断开了`,
    pickerTitle: '选择体感手柄',
    pickerSub: '在 AI Passport 首页打开「体感手柄」，从下方选择屏幕显示的 Passport-XXXX。',
    pickerScanning: '正在搜索附近的体感手柄…',
    pickerNone: '暂未发现开启「体感手柄」的设备。请确认手柄已开机并进入「体感手柄」页。',
    pickerRescan: '重新搜索',
    pickerInUse: (seat) => `已分配 ${seat}`,
    pickerCancel: '取消',
    seatAvailable: '可加入',
    seatLobby: '操作大厅',
    seatConnected: '已连接',
    seatLobbyConnected: '已连接 · 大厅操作',
    seatReconnecting: '断开了，正在自动重连…',
    seatLostPick: '没有自动连回来，点此重新连接',
    seatConnectPad: '连接手柄',
    emptyTitle: '暂无已上架体感游戏',
    emptyText: '体感游戏专区已独立就绪，你可以先连接手柄、进入大屏模式，或稍后刷新。',
  },
  en: {
    brand: 'Motion Games',
    back: 'Back',
    backZone: '← Back to games',
    bigScreen: 'Big Screen',
    start: 'Start game',
    startShort: 'Start',
    look: 'How to play',
    lookShort: 'How to play',
    newest: 'New',
    community: 'Community',
    ownerPreview: 'Only visible to you',
    reviewStatus: {
      pending: 'Pending',
      needs_update: 'Needs update',
      rejected: 'Rejected',
    },
    plays: (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'play' : 'plays'}`,
    row: 'Games',
    prev: 'Back',
    next: 'Forward',
    list: 'All games',
    sort: 'Sort games',
    recent: 'Recently updated',
    popular: 'Most played',
    about: 'About this game',
    how: 'How to play',
    others: 'Other games',
    facts: { players: 'Players', grip: 'Grip', tags: 'Style', by: 'Made by', pad: 'Controller', updated: 'Updated', plays: 'Played' },
    padsTitle: 'First time? Connect in three steps',
    padsReady: 'Controller connected',
    padsReadyText: 'Pick a game and play. If a friend has one too, click an empty seat.',
    padsAgain: 'Controller lost',
    padsAgainText: 'Reconnecting. It comes back by itself while Motion Pad is open on it.',
    padsSteps: ['Turn it on and open Motion Pad', 'Click Connect controller', 'In the list, pick the name shown on the controller'],
    connect: 'Connect controller',
    connecting: 'Connecting…',
    disconnect: 'Disconnect',
    disconnectAll: 'Disconnect all',
    padsUnsupported: 'Bluetooth is unavailable on this computer. You can still play every game with keyboard or mouse.',
    setupLead: 'No Motion Pad on the home screen?',
    setupLink: 'Restore default firmware',
    lcd: ['Motion Pad', 'Remote', 'Settings'],
    chooser: 'wants to pair',
    pair: 'Pair',
    seats: 'Controller seats',
    foot: 'Use a Motion Edition controller via native desktop Bluetooth. Hold the bottom button for 3 seconds to exit controller mode.',
    padPillIdle: 'Controllers',
    padPillLinked: (n) => `${n} linked`,
    padLostSeat: (i) => `P${i + 1} lost`,
    pickerTitle: 'Choose a Motion Pad',
    pickerSub: 'Open Motion Pad on your AI Passport and pick the Passport-XXXX name shown on screen.',
    pickerScanning: 'Searching for nearby Motion Pads…',
    pickerNone: 'No Motion Pads found yet. Turn on your device and open Motion Pad.',
    pickerRescan: 'Search again',
    pickerInUse: (seat) => `Assigned to ${seat}`,
    pickerCancel: 'Cancel',
    seatAvailable: 'Available',
    seatLobby: 'Lobby controls',
    seatConnected: 'Connected',
    seatLobbyConnected: 'Connected · Lobby controls',
    seatReconnecting: 'Disconnected. Reconnecting…',
    seatLostPick: 'Didn’t come back. Click to reconnect',
    seatConnectPad: 'Connect pad',
    emptyTitle: 'No motion games published yet',
    emptyText: 'Motion Zone works independently — connect your controllers or enter Big Screen mode anytime.',
  },
};

export const consoleCopy = {
  zh: {
    brand: '体感游戏专区',
    pads: '手柄',
    settings: '设置',
    leave: '退出大屏',
    newest: '最新',
    community: '社区',
    ownerPreview: '仅自己可见',
    reviewStatus: {
      pending: '待审核',
      needs_update: '需修改',
      rejected: '未通过',
    },
    plays: (n) => `${n.toLocaleString('zh-CN')} 次游玩`,
    hold: '长按',
    enter: '进入',
    ok: '确认',
    back: '返回',
    exit: '退出大屏',
    goOn: '继续游戏',
    change: '切换',
    play: '开始',
    playNow: '开玩',
    select: '选择',
    resume: '继续游戏',
    menu: '菜单',
    startGame: '开始游戏',
    threeKeys: '游戏里的按键',
    entering: '正在进入',
    menuTitle: '主菜单',
    paused: '游戏已暂停',
    notPaused: '游戏仍在进行',
    options: '本局选项',
    restart: '重新开始',
    hall: '回到大厅',
    keepHolding: {
      menu: '继续按住，打开主菜单',
      back: '继续按住，返回',
      resume: '继续按住，回到游戏',
      leave: '继续按住，退出大屏',
    },
    gripTitle: '这样拿',
    gripStart: '拿好了，开始',
    fullscreen: '全屏',
    leaveTitle: '要退出大屏吗？',
    leaveText: '手柄保持连接。按一下手柄上的任意键，就能回到这里。',
    leaveTextNoPad: '想再进来，点一下「大屏模式」。',
    stay: '留在大屏',
    padsTitle: '手柄',
    padsWelcome: '先连上手柄',
    padsReady: '手柄连好了',
    padsLead: '手柄上打开「体感手柄」，在这里选一个空位，再从列表里挑同名的那一只。',
    pairSteps: ['手柄首页选「体感手柄」，按下键打开', '在电脑上点「连接 P1」', '弹出的列表里，选和手柄屏幕上一样的名字'],
    connectSeat: (seat) => `连接 ${seat}`,
    addSeat: (seat) => `再连一只，给 ${seat}`,
    connecting: '正在连接…',
    enterHall: '进入大厅',
    air: '陀螺仪鼠标',
    padsMouse: '添加手柄请在列表中用鼠标或键盘确认。',
    padEmpty: '空位',
    padConnect: '连接',
    padDrop: '断开',
    padDropSure: '再按一次断开',
    padConnected: '已连接',
    padLead: 'P1 操作大厅',
    padsUnsupported: '当前设备蓝牙不可用，现在可以先用键盘或鼠标玩。',
    done: '完成',
    keyboardFirst: '先用键盘和鼠标',
    settingsTitle: '设置',
    pointing: '陀螺仪鼠标',
    pointingNote: '手柄往哪边转、往哪边斜，光标就往哪边走',
    on: '开',
    off: '关',
    speed: '移动快慢',
    slow: '慢',
    medium: '中',
    fast: '快',
    sound: '界面声音',
    mute: '关',
    low: '小',
    mid: '中',
    high: '大',
    sort: '游戏排序',
    recent: '最近更新',
    popular: '玩的最多',
    setup: '找不到「体感手柄」',
    setupNote: '恢复默认固件的步骤',
    setupLink: '打开恢复默认固件工具',
    connected: (seat) => `${seat} 已连接`,
    lost: (seat) => `${seat} 已断开`,
    lostTitle: (seat) => `${seat} 手柄断开了`,
    lostWait: '正在自动重连…',
    lostPick: '没有自动连回来，请重新选一次。',
    lostTips: ['按一下手柄，让屏幕亮起来', '手柄停在「体感手柄」这一页', '离电脑近一点'],
    repick: '重新选择手柄',
    without: (seat) => `${seat} 先不玩了`,
    lostBack: (seat) => `${seat} 连上了`,
    lostGo: '拿好手柄，按下键继续。',
    padMenu: ['体感手柄', '遥控器', '设置'],
    lcd: {
      hall: 'P1 大厅',
      menu: '主菜单',
      exit: '长按中键退出',
      back: '长按中键返回',
      resume: '长按中键继续',
      inGame: '长按中键菜单',
      keysEnter: { portrait: '进入|下|上', landscape: '进入|左|右' },
      keysOk: { portrait: '确认|下|上', landscape: '确认|左|右' },
      keysGrip: '开始|菜单|',
      keep: '继续按住…',
      cancel: '松开就取消',
      playOn: '松开继续玩',
      does: {
        menu: ['打开主菜单', '菜单'],
        back: ['返回上一页', '返回'],
        resume: ['回到游戏', '继续'],
        leave: ['退出大屏', '退出'],
      },
      short: {},
    },
    keyboard: { move: '← →', ok: 'Enter', back: 'Esc' },
    keyboardMove: '选择',
  },
  en: {
    brand: 'Motion Games',
    pads: 'Controllers',
    settings: 'Settings',
    leave: 'Exit big screen',
    newest: 'New',
    community: 'Community',
    ownerPreview: 'Only visible to you',
    reviewStatus: {
      pending: 'Pending',
      needs_update: 'Needs update',
      rejected: 'Rejected',
    },
    plays: (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'play' : 'plays'}`,
    hold: 'Hold',
    enter: 'Open',
    ok: 'OK',
    back: 'Back',
    exit: 'Exit',
    goOn: 'Resume',
    change: 'Change',
    play: 'Start',
    playNow: 'Play',
    select: 'Choose',
    resume: 'Resume game',
    menu: 'Menu',
    startGame: 'Start game',
    threeKeys: 'Buttons in this game',
    entering: 'Opening',
    menuTitle: 'Main menu',
    paused: 'Game paused',
    notPaused: 'The game is still running',
    options: 'Game options',
    restart: 'Start over',
    hall: 'Back to all games',
    keepHolding: {
      menu: 'Keep holding for the main menu',
      back: 'Keep holding to go back',
      resume: 'Keep holding to resume',
      leave: 'Keep holding to exit big screen',
    },
    gripTitle: 'Hold it like this',
    gripStart: 'Got it, start',
    fullscreen: 'Full screen',
    leaveTitle: 'Exit big screen?',
    leaveText: 'Your controllers stay connected. Press any of their buttons to come back here.',
    leaveTextNoPad: 'Click Big Screen to come back.',
    stay: 'Stay here',
    padsTitle: 'Controllers',
    padsWelcome: 'Connect a controller first',
    padsReady: 'Controller connected',
    padsLead: 'Open Motion Pad on the controller, choose an empty seat here, then pick the matching name.',
    pairSteps: ['On the controller, choose Motion Pad and press the bottom button', 'On this computer, click Connect P1', 'In the list, pick the name shown on the controller'],
    connectSeat: (seat) => `Connect ${seat}`,
    addSeat: (seat) => `Add one for ${seat}`,
    connecting: 'Connecting…',
    enterHall: 'See all games',
    air: 'Gyro mouse',
    padsMouse: 'Choose a controller from the list with mouse or keyboard.',
    padEmpty: 'Empty',
    padConnect: 'Connect',
    padDrop: 'Disconnect',
    padDropSure: 'Press again to disconnect',
    padConnected: 'Connected',
    padLead: 'P1 runs the lobby',
    padsUnsupported: 'Bluetooth is unavailable right now. You can still play with a keyboard or mouse.',
    done: 'Done',
    keyboardFirst: 'Use a keyboard for now',
    settingsTitle: 'Settings',
    pointing: 'Gyro mouse',
    pointingNote: 'The cursor goes the way you turn or tilt the controller',
    on: 'On',
    off: 'Off',
    speed: 'Movement speed',
    slow: 'Slow',
    medium: 'Medium',
    fast: 'Fast',
    sound: 'Interface sound',
    mute: 'Off',
    low: 'Low',
    mid: 'Medium',
    high: 'High',
    sort: 'Sort games',
    recent: 'Recently updated',
    popular: 'Most played',
    setup: "Can't find Motion Pad",
    setupNote: 'How to restore the default firmware',
    setupLink: 'Open Restore Default tool',
    connected: (seat) => `${seat} connected`,
    lost: (seat) => `${seat} disconnected`,
    lostTitle: (seat) => `${seat} controller lost`,
    lostWait: 'Reconnecting…',
    lostPick: 'It didn’t come back. Choose it again.',
    lostTips: ['Press a button to wake its screen', 'Keep it on the Motion Pad page', 'Bring it closer to the computer'],
    repick: 'Choose controller',
    without: (seat) => `Play without ${seat}`,
    lostBack: (seat) => `${seat} is back`,
    lostGo: 'Hold it ready and press the bottom button.',
    padMenu: ['Motion Pad', 'Remote', 'Settings'],
    lcd: {
      hall: 'P1 Lobby',
      menu: 'Main menu',
      exit: 'Hold mid:exit',
      back: 'Hold mid:back',
      resume: 'Hold mid:play',
      inGame: 'Hold mid:menu',
      keysEnter: { portrait: 'Open|Next|Prev', landscape: 'Open|Left|Rt' },
      keysOk: { portrait: 'OK|Next|Prev', landscape: 'OK|Left|Right' },
      keysGrip: 'Start|Menu|',
      keep: 'Keep holding',
      cancel: 'Let go: cancel',
      playOn: 'Let go: play',
      does: {
        menu: ['for the menu', 'Menu'],
        back: ['to go back', 'Back'],
        resume: ['to play on', 'Play'],
        leave: ['to exit', 'Exit'],
      },
      short: {
        leave: 'Exit',
        hall: 'All games',
        setup: 'Fix my pad',
        pointing: 'Gyro mouse',
        speed: 'Speed',
        sound: 'Sound',
        sort: 'Sort',
        'seat-0': 'P1',
        'seat-1': 'P2',
        'seat-2': 'P3',
        'seat-3': 'P4',
      },
    },
    keyboard: { move: '← →', ok: 'Enter', back: 'Esc' },
    keyboardMove: 'Choose',
  },
};

export const setupCopy = {
  zh: {
    title: '恢复默认固件',
    lead: '首页已有「体感手柄」？直接打开它即可连接。仅支持 AI PASSPORT Motion 版。',
    steps: [
      ['用数据线连接电脑', '插上支持数据传输的 USB-C 线，长按设备左侧电源键开机。'],
      ['进入桌面端「设备 › 恢复出厂」', '打开本应用内置的一键恢复工具，自动识别您的 Motion 体感版设备。'],
      ['执行默认固件恢复', '确认连接无误后开始恢复，过程中会先备份原有内容并逐段校验。'],
      ['重启后进入「体感手柄」', '在手柄首页打开「体感手柄」，回到这里选 P1–P4 配对即可开玩。'],
    ],
    warning: '完整恢复会覆盖设备上的现有玩法。请保持数据线连接，直到提示完成。',
  },
  en: {
    title: 'Restore default firmware',
    lead: 'Already have Motion Pad? Open it on your controller and connect directly. Requires AI Passport Motion Edition.',
    steps: [
      ['Connect over USB-C', 'Plug in a data-capable USB-C cable and hold the power button to turn on your device.'],
      ['Open Device › Restore Default', 'Use the built-in Restore Default tool in this desktop app to match your Motion Edition automatically.'],
      ['Run recovery', 'Confirm the device and start restoring. The app backs up first and verifies every segment.'],
      ['Open Motion Pad after restart', 'Open Motion Pad on the home screen, then come back here and pair P1–P4.'],
    ],
    warning: 'Full recovery replaces the current app on this device. Keep the cable connected until recovery finishes.',
  },
};

/* ==================== 4. Sound Engine (motion-console-sound.ts) ==================== */

const soundLevels = [0, 0.3, 0.6, 1];
const pentatonic = [0, 2, 4, 7, 9, 12, 14, 16, 19];

export class ConsoleSound {
  constructor() {
    this.context = null;
    this.master = null;
    this.lastMove = 0;
    this.level = 2;
  }

  unlock() {
    if (typeof AudioContext === 'undefined') return;
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: 'interactive' });
      this.master = this.context.createGain();
      this.master.connect(this.context.destination);
      this.setLevel(this.level);
    }
    void this.context.resume().catch(() => {});
  }

  setLevel(level) {
    this.level = level;
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(soundLevels[level] ?? 0.6, this.context.currentTime, 0.01);
    }
  }

  close() {
    if (this.context) void this.context.close().catch(() => {});
    this.context = null;
    this.master = null;
  }

  play(...voices) {
    const { context, master } = this;
    if (!context || !master || !this.level || context.state !== 'running') return;
    for (const { hz, at = 0, length, gain, wave = 'sine', to } of voices) {
      const start = context.currentTime + at;
      const osc = context.createOscillator();
      const amp = context.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(hz, start);
      if (to) osc.frequency.exponentialRampToValueAtTime(to, start + length);
      amp.gain.setValueAtTime(0, start);
      amp.gain.linearRampToValueAtTime(gain, start + 0.003);
      amp.gain.exponentialRampToValueAtTime(0.0001, start + length);
      osc.connect(amp).connect(master);
      osc.start(start);
      osc.stop(start + length + 0.02);
    }
  }

  move(index, system = false) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastMove < 45) return;
    this.lastMove = now;
    const hz = (system ? 392 : 523.25) * 2 ** (pentatonic[Math.abs(index) % pentatonic.length] / 12);
    this.play({ hz, length: 0.09, gain: 0.16 }, { hz: hz * 2.76, length: 0.03, gain: 0.05 });
  }

  edge() { this.play({ hz: 150, to: 110, length: 0.07, gain: 0.16 }); }
  ok() { this.play({ hz: 659.25, length: 0.1, gain: 0.14, wave: 'triangle' }, { hz: 987.77, at: 0.05, length: 0.16, gain: 0.14, wave: 'triangle' }); }
  back() { this.play({ hz: 587.33, length: 0.09, gain: 0.12, wave: 'triangle' }, { hz: 392, at: 0.05, length: 0.14, gain: 0.12, wave: 'triangle' }); }
  menu() {
    this.play(
      { hz: 392, length: 0.12, gain: 0.12, wave: 'triangle' },
      { hz: 523.25, at: 0.045, length: 0.12, gain: 0.12, wave: 'triangle' },
      { hz: 783.99, at: 0.09, length: 0.22, gain: 0.12, wave: 'triangle' },
    );
  }
  start() {
    this.play(
      { hz: 523.25, length: 0.16, gain: 0.13, wave: 'triangle' },
      { hz: 659.25, at: 0.07, length: 0.16, gain: 0.13, wave: 'triangle' },
      { hz: 783.99, at: 0.14, length: 0.2, gain: 0.13, wave: 'triangle' },
      { hz: 1046.5, at: 0.21, length: 0.42, gain: 0.13, wave: 'triangle' },
    );
  }
  joined() { this.play({ hz: 783.99, length: 0.12, gain: 0.13 }, { hz: 1174.66, at: 0.08, length: 0.28, gain: 0.13 }); }
  failed() { this.play({ hz: 220, length: 0.14, gain: 0.13, wave: 'triangle' }, { hz: 185, at: 0.12, length: 0.22, gain: 0.13, wave: 'triangle' }); }
}

/* ==================== 5. Pad Screen & Frame Queue (motion-pad-screen.ts) ==================== */

const CLAIM = 0x01;
const TITLE = 0x10;
const HINT = 0x12;
const WIDGET = 0x20;
const LAYOUT = 0x21;
const VALUES = 0x22;
const METER = 4;
const KEYS = 5;
const METER_SLOT = 7;

const utf8Encoder = new TextEncoder();
export function fitBytes(text, limit) {
  const out = [];
  for (const char of String(text || '')) {
    const bytes = utf8Encoder.encode(char);
    if (out.length + bytes.length > limit) break;
    out.push(...bytes);
  }
  return out;
}

const copyOf = (value) => (ArrayBuffer.isView(value)
  ? Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  : new Uint8Array(value.slice(0)));
const claimKey = (claim) => (claim ? `${claim[2]}:${claim[3] ?? 0}` : '');
const textKey = (line) => (line ? line.subarray(2).join() : '');

export class PadOutput {
  constructor(raw) {
    this.raw = raw;
    this.chain = Promise.resolve();
    this.cover = 'none';
    this.claim = null;
    this.told = '';
    this.draftLines = [];
    this.lines = null;
    this.draftWidgets = [];
    this.layout = null;
    this.values = null;
    this.reminder = null;
    this.changedAt = 0;
  }

  writeValueWithResponse(value) {
    const bytes = copyOf(value);
    if (bytes[0] === CLAIM) {
      const next = bytes[2] ? bytes : null;
      if (claimKey(next) !== claimKey(this.claim)) this.forget();
      this.claim = next;
      if (this.cover === 'all') return Promise.resolve();
    } else if (bytes[0] >= TITLE && bytes[0] <= VALUES) {
      const swapped = this.record(bytes);
      if (this.cover !== 'none') return Promise.resolve();
      if (swapped) return this.send(() => swapped);
    }
    return this.send(() => bytes);
  }

  writeValue(value) { return this.writeValueWithResponse(value); }
  writeValueWithoutResponse(value) { return this.writeValueWithResponse(value); }

  direct(make) {
    return this.send(make).catch(() => {});
  }

  hide(what) {
    this.cover = what;
    this.reminder = null;
  }

  restore() {
    if (this.cover === 'none') return;
    this.cover = 'none';
    const layout = this.layout;
    const lines = this.lines;
    const shown = (bytes) => () => (this.cover === 'none' && this.layout === layout && this.lines === lines ? bytes : null);
    void this.direct(() => (this.cover === 'none' && this.claim && this.claim.join() !== this.told ? this.claim : null));
    for (const bytes of [...(layout ?? [Uint8Array.of(LAYOUT, 0, 0, 0)]), ...(lines ?? [])]) void this.direct(shown(bytes));
    void this.direct(() => (this.cover === 'none' ? this.values : null));
  }

  remind(text) {
    if (this.cover !== 'none' || !this.lines || text === this.reminder) return;
    this.reminder = text;
    const lines = this.lines;
    for (const bytes of [lines[0], lines[1], text === null ? lines[2] : this.reminderLine(lines[2][1])]) {
      void this.direct(() => (this.cover === 'none' && this.lines === lines && this.reminder === text ? bytes : null));
    }
  }

  get reminding() { return this.reminder !== null; }
  get wants() { return this.claim ? { mode: this.claim[3] ?? 0, timed: this.claim.length === 5 } : null; }

  forget() {
    this.lines = this.layout = this.values = this.reminder = null;
    this.draftLines = [];
    this.draftWidgets = [];
  }

  reminderLine(revision) {
    return Uint8Array.from([HINT, revision, ...fitBytes(this.reminder ?? '', 18)]);
  }

  record(bytes) {
    if (bytes[0] <= HINT) {
      if (bytes[0] === TITLE) this.draftLines = [];
      this.draftLines[bytes[0] - TITLE] = bytes;
      if (bytes[0] !== HINT || !this.draftLines[0] || !this.draftLines[1]) return null;
      const news = this.draftLines.some((line, index) => textKey(line) !== textKey(this.lines?.[index]));
      const hintNews = textKey(bytes) !== textKey(this.lines?.[2]);
      this.lines = this.draftLines;
      this.draftLines = [];
      if (news) this.changedAt = performance.now();
      if (hintNews) this.reminder = null;
      return this.reminder === null ? null : this.reminderLine(bytes[1]);
    }
    if (bytes[0] === WIDGET) {
      if (this.draftWidgets.find(Boolean)?.[1] !== bytes[1]) this.draftWidgets = [];
      this.draftWidgets[bytes[2]] = bytes;
    } else if (bytes[0] === LAYOUT) {
      this.layout = bytes[2] ? [...this.draftWidgets.slice(0, bytes[2]).filter(Boolean), bytes] : null;
      this.draftWidgets = [];
    } else if (bytes[0] === VALUES) {
      this.values = bytes;
    }
    return null;
  }

  send(make) {
    const sent = this.chain.then(async () => {
      const bytes = make();
      if (!bytes) return;
      await this.raw.writeValueWithResponse(bytes);
      if (bytes[0] === CLAIM) this.told = bytes[2] ? bytes.join() : '';
    });
    this.chain = sent.catch(() => {});
    return sent;
  }
}

export class PadPainter {
  constructor(output = () => null) {
    this.output = output;
    this.timer = null;
    this.screen = null;
    this.sent = '';
    this.revision = 0;
    this.started = 0;
    this.fast = true;
    this.frames = 0;
    this.owns = false;
    this.holding = false;
    this.level = 0;
    this.pumping = false;
    this.remindedAt = -Infinity;
    this.meter = () => {
      if (!this.holding) return null;
      const bytes = new Uint8Array(1 + 2 * (METER_SLOT + 1));
      bytes[0] = VALUES;
      bytes[1 + 2 * METER_SLOT] = this.level;
      return bytes;
    };
  }

  use(output) { this.output = output; }

  start(now) {
    this.stopBeat();
    this.output()?.hide('all');
    this.owns = true;
    this.holding = false;
    this.started = now;
    this.frames = 0;
    this.sent = '';
    this.beat(now);
    this.timer = setInterval(() => this.beat(performance.now()), 2400);
  }

  stop() {
    this.stopBeat();
    if (!this.owns && !this.holding) return;
    this.owns = false;
    this.holding = false;
    this.screen = null;
    this.remindedAt = -Infinity;
    this.output()?.restore();
  }

  sawFrame() { this.frames++; }

  show(screen) {
    this.screen = screen;
    if (this.owns && !this.holding) this.draw(screen, false);
  }

  hold(progress, screen) {
    if (progress <= 0) {
      if (!this.holding) return;
      this.holding = false;
      if (this.owns) {
        if (this.screen) this.draw(this.screen, true);
      } else {
        this.output()?.restore();
      }
      return;
    }
    this.level = Math.round(Math.min(1, progress) * 100);
    if (!this.holding) {
      this.holding = true;
      if (!this.owns) this.output()?.hide('screen');
      this.draw(screen, true, screen.label);
    }
    this.pump();
  }

  remind(text, now) {
    const output = this.output();
    if (!output || this.owns || this.holding) return;
    if (output.reminding) {
      if (now - this.remindedAt > 3400) output.remind(null);
      return;
    }
    if (now - output.changedAt < 2600 || now - this.remindedAt < 15000) return;
    output.remind(text);
    if (output.reminding) this.remindedAt = now;
  }

  stopBeat() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  beat(now) {
    if (this.fast && !this.frames && now - this.started > 1500) this.fast = false;
    const claim = this.fast ? Uint8Array.of(CLAIM, 1, 1, 3, 50) : Uint8Array.of(CLAIM, 1, 1, 3);
    void this.output()?.direct(() => (this.owns ? claim : null));
    if (this.screen && !this.holding) this.draw(this.screen, true);
  }

  draw(screen, force, meter) {
    const output = this.output();
    const key = JSON.stringify([screen, meter]);
    if (!output || (!force && key === this.sent)) return;
    if (key !== this.sent) this.revision = (this.revision + 1) & 255;
    this.sent = key;
    const revision = this.revision;
    const holding = this.holding;
    const put = (bytes) => void output.direct(() => (this.sent === key && this.holding === holding && (this.owns || holding) ? bytes : null));
    const text = screen.lines.map((line, index) => Uint8Array.from([TITLE + index, revision, ...fitBytes(line, 18)]));
    const widgets = [
      ...(meter === undefined ? [] : [[METER, METER_SLOT, 100, ...fitBytes(meter, 14)]]),
      [KEYS, 0, 0, ...fitBytes(screen.keys, 14)],
    ].map((rest, index) => Uint8Array.from([WIDGET, revision, index, ...rest]));
    const layout = [...widgets, Uint8Array.of(LAYOUT, revision, widgets.length, screen.rotation)];
    if (meter === undefined) {
      [...text, ...layout].forEach(put);
      return;
    }
    void output.direct(this.meter);
    layout.forEach(put);
    void output.direct(this.meter);
    text.forEach(put);
  }

  pump() {
    const output = this.output();
    if (this.pumping || !output) return;
    this.pumping = true;
    const level = this.level;
    void output.direct(this.meter).then(() => {
      this.pumping = false;
      if (this.holding && this.level !== level) this.pump();
    });
  }
}

export class FrameMimic {
  constructor() {
    this.gravity = new Gravity();
    this.at = 0;
    this.pitch = 0;
  }

  feed(view, wants, now) {
    const type = view.getUint8(0);
    if (type === 1 && view.byteLength === 4 && (wants?.mode === 1 || wants?.mode === 2)) {
      return new DataView(Uint8Array.of(1, view.getUint8(1), view.getUint8(2), view.getUint8(3) | 16).buffer);
    }
    if (type !== 6) return type === 1 ? view : null;
    if (!wants?.mode) return null;
    if (wants.mode === 3) {
      const size = wants.timed ? view.byteLength : 15;
      const copy = new Uint8Array(size);
      copy.set(new Uint8Array(view.buffer, view.byteOffset, size));
      copy[13] = 0;
      return new DataView(copy.buffer);
    }
    const valid = view.getUint8(14) === 1;
    const read = (index) => view.getInt16(1 + index * 2, true);
    if (valid) {
      if (now - this.at > 120) this.gravity.reset();
      this.gravity.feed([read(0) / 1000, read(1) / 1000, read(2) / 1000], [read(3), read(4), read(5)], Math.min(0.12, (now - this.at) / 1000));
      this.at = now;
    }
    const [x, y, z] = this.gravity.up;
    const flat = Math.hypot(y, z);
    const degrees = 18000 / Math.PI;
    if (flat > 0.045) this.pitch = Math.atan2(-y, z) * degrees;
    const out = new DataView(new ArrayBuffer(wants.mode === 2 ? 7 : 5));
    out.setUint8(0, wants.mode === 2 ? 5 : 4);
    out.setInt16(1, Math.round(Math.atan2(-x, flat) * degrees), true);
    if (wants.mode === 2) out.setInt16(3, Math.round(this.pitch), true);
    out.setUint8(out.byteLength - 1, Number(valid));
    return out;
  }
}

const keyByte = { 4: 3, 5: 5, 6: 13 };
export function keepKeys(view, keys) {
  const at = keyByte[view.getUint8(0)];
  if (at === undefined || at >= view.byteLength) return view;
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  copy[at] &= keys;
  return new DataView(copy.buffer);
}

/* ==================== 6. In-Game Menu Pilot (motion-game-pilot.ts) ==================== */

export function padFocus(frame) {
  try {
    const said = frame?.MotionRuntime?.padState?.() ?? 'play';
    return typeof said === 'string' ? { state: said } : said;
  } catch {
    return { state: 'play' };
  }
}

export function gameOptions(frame) {
  try {
    return frame?.MotionRuntime?.options?.bind(frame.MotionRuntime) ?? null;
  } catch {
    return null;
  }
}

const pressable = 'button, a[href], select, summary, [role=button], [role=tab], [role=option], [role=menuitemradio], input[type=range], input[type=checkbox], input[type=radio], label[for], [data-pad-item]';

function scroller(node, view) {
  for (let up = node.parentElement; up; up = up.parentElement) {
    if (up.scrollHeight <= up.clientHeight + 4) continue;
    const flow = view.getComputedStyle(up).overflowY;
    if (flow === 'auto' || flow === 'scroll' || up === up.ownerDocument.documentElement || up === up.ownerDocument.body) return up;
  }
  return null;
}

export function dressFrame(frame, on) {
  try {
    const page = frame?.document;
    if (!page?.head) return;
    const own = page.getElementById('console-pad');
    if (on && !own) {
      const style = page.createElement('style');
      style.id = 'console-pad';
      style.textContent = "[data-pad-skip=''] { display: none !important; } [data-pad-skip=space] { visibility: hidden !important; }";
      page.head.append(style);
    } else if (!on && own) {
      own.remove();
    }
  } catch { /* cross-origin */ }
}

export function spotsIn(frame) {
  const { document: page, innerWidth: width, innerHeight: height } = frame;
  const sheets = page.querySelectorAll('dialog[open]');
  const top = sheets[sheets.length - 1] ?? page;
  const found = [];
  for (const node of top.querySelectorAll(pressable)) {
    if (node.disabled || node.closest('[inert], [data-pad-skip], [aria-disabled=true]')) continue;
    if (node.parentElement?.closest(pressable)) continue;
    const visible = (item) => (typeof item.checkVisibility === 'function'
      ? item.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      : item.offsetParent !== null);
    if (!visible(node)) continue;
    const control = node.localName === 'label' ? node.control : null;
    if (control && !node.contains(control) && visible(control) && control.getBoundingClientRect().width >= 10) continue;
    const box = node.getBoundingClientRect();
    if (box.width < 10 || box.height < 10) continue;
    const x = (Math.max(0, box.left) + Math.min(width, box.right)) / 2;
    const y = (Math.max(0, box.top) + Math.min(height, box.bottom)) / 2;
    const seen = box.right > 0 && box.bottom > 0 && box.left < width && box.top < height ? page.elementFromPoint(x, y) : null;
    const reached = seen !== null && (node.contains(seen) || seen.closest(pressable) === node);
    if (!reached) {
      const panel = scroller(node, frame);
      if (!panel) continue;
      const area = panel.getBoundingClientRect();
      const cover = page.elementFromPoint((Math.max(0, area.left) + Math.min(width, area.right)) / 2, (Math.max(0, area.top) + Math.min(height, area.bottom)) / 2);
      if (!cover || !(panel.contains(cover) || cover.contains(panel))) continue;
      if (seen && box.top >= area.top && box.bottom <= area.bottom && !panel.contains(seen)) continue;
      if (seen && panel.contains(seen) && box.top >= area.top && box.bottom <= area.bottom) continue;
    }
    found.push({ node, left: box.left, top: box.top, right: box.right, bottom: box.bottom, away: !reached });
  }
  const tool = (spot) => Number(spot.node.closest('header, [data-pad-last]') !== null);
  return found.sort((a, b) => tool(a) - tool(b));
}

export function firstSpot(spots, wish) {
  for (const selector of [...(wish ? wish.split(',') : []), '[autofocus]', 'button.primary', '.primary']) {
    const at = spots.findIndex((spot) => spot.node.matches(selector.trim()));
    if (at >= 0) return at;
  }
  return spots.length ? 0 : -1;
}

export function spotName(node) {
  const own = node.dataset.padName || node.getAttribute('aria-label');
  const view = node.ownerDocument.defaultView;
  const text = own || (view && node instanceof view.HTMLSelectElement
    ? node.selectedOptions[0]?.textContent
    : node.innerText?.split('\n').map((line) => line.trim()).find((line) => /[\p{L}\p{N}]/u.test(line)));
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function pressSpot(node) {
  const view = node.ownerDocument.defaultView;
  const tell = () => {
    for (const type of ['input', 'change']) node.dispatchEvent(new view.Event(type, { bubbles: true }));
  };
  if (view && node instanceof view.HTMLSelectElement) {
    const options = [...node.options].filter((option) => !option.disabled);
    if (!options.length) return;
    node.value = options[(options.findIndex((option) => option.index === node.selectedIndex) + 1) % options.length].value;
    tell();
  } else if (view && node instanceof view.HTMLInputElement && node.type === 'range') {
    const low = Number(node.min || 0);
    const high = Number(node.max || 100);
    const stride = Math.max((high - low) / 5, Number(node.step) || 0);
    const next = Number(node.value) + stride;
    node.value = String(Number(node.value) >= high ? low : Math.min(high, next));
    tell();
  } else {
    node.click();
  }
}

/* ==================== 7. PassportGame v2 Sandbox & Pilot Bridge ==================== */

const BRIDGE_SLOTS = [0, 1, 2, 3];
const BRIDGE_KEEPALIVE_MS = 2500;
const BRIDGE_MAX_STORE_BYTES = 64 * 1024;

function parseBridgeSlot(raw) {
  const num = Number(raw);
  return num === 1 || num === 2 || num === 3 ? num : 0;
}

function bridgeStoreKey(gameId) {
  return `motion-store:${gameId}`;
}

function loadBridgeStore(gameId) {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(bridgeStoreKey(gameId)) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
      else if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
  } catch {
    return {};
  }
}

function saveBridgeStore(gameId, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  try {
    const serialized = JSON.stringify(data);
    const byteLen = utf8Encoder.encode(serialized).length;
    if (byteLen > BRIDGE_MAX_STORE_BYTES) return false;
    if (typeof localStorage !== 'undefined') localStorage.setItem(bridgeStoreKey(gameId), serialized);
    return true;
  } catch {
    return false;
  }
}

function parseBridgeBias(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length >= 3 && typeof parsed[0] === 'number' && typeof parsed[1] === 'number' && typeof parsed[2] === 'number') {
      return [parsed[0], parsed[1], parsed[2]];
    }
  } catch { /* ignore */ }
  return null;
}

function readBridgeChannel(zone, slot) {
  const candidate = slot === 0 ? zone.channels : (zone.seats && zone.seats[slot]);
  if (!candidate || !candidate.device || !candidate.device.gatt || !candidate.device.gatt.connected) return null;
  return candidate;
}

function getBridgeTheme() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement?.getAttribute?.('data-theme') === 'light' ? 'light' : 'dark';
}

/**
 * Attaches the PassportGame v2 (`__pm: 1` postMessage) host bridge + Sandbox Pilot
 * to a packaged game iframe. Exact parity with website `motion-sandbox-bridge.ts` (v2.2.2).
 */
export function attachMotionSandboxBridge(options) {
  const {
    iframe,
    zone,
    gameId,
    region = 'cn',
    lessonZhUrl = '',
    lessonEnUrl = '',
    trailerUrl = '',
    onExit = () => {},
    onReady,
    onRecordPlay,
    onPilotState,
    hostWindow = typeof window !== 'undefined' ? window : null,
  } = options;

  let detached = false;
  let handshaken = false;
  let currentLang = options.lang === 'en' ? 'en' : 'zh-CN';
  let currentTheme = getBridgeTheme();
  let currentEnvPhase = 'active';
  let currentBigScreen = Boolean(options.bigScreen);
  let currentPilotDressed = false;
  let latestPilot = { state: 'play', hasOptions: false, activeIndex: -1, activeName: '', spots: [] };
  let keepaliveTimer = null;
  let lastSeatsSignature = '';
  const bindings = new Map();

  function post(type, payload = {}) {
    if (detached && type !== 'lifecycle') return;
    try {
      iframe.contentWindow?.postMessage({ __pm: 1, dir: 'h2g', type, ...payload }, '*');
    } catch { /* iframe navigating or closing */ }
  }

  function replyRpc(reqId, ok, data, error) {
    if (reqId === undefined || reqId === null) return;
    const msg = { id: reqId, reqId, ok };
    if (data !== undefined) {
      msg.data = data;
      msg.result = data;
    }
    if (error !== undefined) msg.error = error;
    post('rpc.result', msg);
  }

  function seatReady(binding) {
    if (!binding) return false;
    if (!binding.acked) return true;
    return !(binding.flags & 4) && (!(binding.flags & 1) || Boolean(binding.flags & 2));
  }

  function buildSeatsSnapshot() {
    const list = [];
    for (const slot of BRIDGE_SLOTS) {
      const channel = readBridgeChannel(zone, slot);
      if (!channel) continue;
      const binding = bindings.get(slot);
      list.push({
        slot,
        connected: true,
        ready: seatReady(binding),
        name: channel.device.name || `AI Passport P${slot + 1}`,
        canWidgets: Boolean(binding && (binding.flags & 64)),
      });
    }
    return list;
  }

  function emitSeatsIfChanged(force = false) {
    if (!handshaken || detached) return;
    const seats = buildSeatsSnapshot();
    const sig = JSON.stringify(seats);
    if (!force && sig === lastSeatsSignature) return;
    lastSeatsSignature = sig;
    post('pads.change', { seats });
  }

  function enqueueWrite(binding, bytes, isDisplay) {
    const run = async () => {
      if (detached && !(bytes[0] === 1 && bytes[1] === 1 && bytes[2] === 0)) return false;
      if (!binding.channel.device.gatt.connected) return false;
      const payload = Uint8Array.from(bytes);
      try {
        await binding.channel.output.writeValueWithResponse(payload);
        return true;
      } catch {
        if (isDisplay) return false;
        await new Promise((r) => setTimeout(r, 150));
        if (!binding.channel.device.gatt.connected) return false;
        try {
          await binding.channel.output.writeValueWithResponse(payload);
          return true;
        } catch {
          return false;
        }
      }
    };
    const next = binding.writeQueue.then(run, run);
    binding.writeQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  function sendClaim(binding) {
    if (detached || binding.recalibrating || binding.customClaim || !binding.channel.device.gatt.connected) return;
    if (binding.rawSupported) {
      binding.rawRequested = true;
      void enqueueWrite(binding, [1, 1, binding.wireSlot, 3], false);
    } else {
      void enqueueWrite(binding, [1, 1, binding.wireSlot], false);
    }
  }

  function readBias(binding) {
    const raw = binding.channel.motionZero;
    if (raw !== binding.cachedZeroRaw) {
      binding.cachedZeroRaw = raw;
      binding.cachedZero = parseBridgeBias(raw);
    }
    return binding.cachedZero;
  }

  function detachSlot(slot, releaseClaim) {
    const binding = bindings.get(slot);
    if (!binding) return;
    bindings.delete(slot);
    binding.valuesNext = null;
    binding.channel.input.removeEventListener('characteristicvaluechanged', binding.onPacket);
    binding.channel.device.removeEventListener('gattserverdisconnected', binding.onDisconnected);
    if (releaseClaim && binding.channel.device.gatt.connected) {
      void enqueueWrite(binding, [1, 1, 0], false);
    }
  }

  function attachSlot(slot, channel) {
    const existing = bindings.get(slot);
    if (existing && existing.channel === channel) return;
    if (existing) detachSlot(slot, false);

    const wireSlot = (slot % 2) + 1;
    const binding = {
      slot,
      wireSlot,
      channel,
      flags: 0,
      acked: false,
      rawSupported: false,
      rawRequested: false,
      customClaim: false,
      recalibrating: false,
      displayRev: 0,
      layoutRev: 0,
      writeQueue: Promise.resolve(),
      valuesBusy: false,
      valuesNext: null,
      cachedZeroRaw: channel.motionZero,
      cachedZero: parseBridgeBias(channel.motionZero),
      stillness: new Stillness(),
      onPacket: () => {},
      onDisconnected: () => {},
    };

    binding.onPacket = (event) => {
      if (detached || bindings.get(slot) !== binding) return;
      const v = event && event.target && event.target.value;
      if (!v || v.byteLength === 0) return;

      // Forward raw BLE notification bytes for games using PassportGame.pads.onRaw
      const rawBytes = Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      post('pads.raw', { event: { slot, bytes: rawBytes }, slot, bytes: rawBytes });

      const packetType = v.getUint8(0);

      // 0x01: Handshake / keepalive ACK -> [0x01, 0x01, wireSlot, flags] (e.g. flags=0xFB)
      if (packetType === 1 && v.byteLength === 4 && v.getUint8(1) === 1 && v.getUint8(2) === wireSlot) {
        const flags = v.getUint8(3);
        const prevFlags = binding.flags;
        const wasAcked = binding.acked;
        binding.flags = flags;
        binding.acked = true;
        if ((flags & 0x81) === 0x81 && !(flags & 0x04)) {
          binding.rawSupported = true;
          if (!binding.rawRequested && !binding.recalibrating && !binding.customClaim) {
            binding.rawRequested = true;
            void enqueueWrite(binding, [1, 1, wireSlot, 3], false);
          }
        }
        if (!wasAcked || prevFlags !== flags) emitSeatsIfChanged();
        return;
      }

      // 0x06: 6-axis raw IMU (15-byte standard or 20-byte high-rate; accel in milli-g 1g=1000)
      if (packetType === 6 && (v.byteLength === 15 || v.byteLength === 20)) {
        let bias = readBias(binding);
        if (!bias && binding.stillness) {
          const learned = learnZero(binding.channel, binding.stillness, v, performance.now());
          if (learned) {
            binding.cachedZeroRaw = binding.channel.motionZero;
            binding.cachedZero = learned;
            bias = learned;
          }
        }
        const ax = v.getInt16(1, true);
        const ay = v.getInt16(3, true);
        const az = v.getInt16(5, true);
        const gx = v.getInt16(7, true) - (bias ? bias[0] : 0);
        const gy = v.getInt16(9, true) - (bias ? bias[1] : 0);
        const gz = v.getInt16(11, true) - (bias ? bias[2] : 0);
        const buttons = v.getUint8(13) & 7;
        post('pads.imu', {
          frame: {
            slot,
            t: performance.now(),
            ax,
            ay,
            az,
            gx,
            gy,
            gz,
            buttons,
            calibrated: bias !== null,
          },
        });
        return;
      }

      // 0x03: Physical button press -> [0x03, key]
      if (packetType === 3 && v.byteLength === 2) {
        const key = v.getUint8(1);
        if (key <= 2) {
          const ev = { slot, key, pressed: true };
          post('pads.key', { ev, event: ev, slot, key, pressed: true });
        }
      }
    };

    binding.onDisconnected = () => {
      if (detached || bindings.get(slot) !== binding) return;
      detachSlot(slot, false);
      const ev = { slot };
      post('pads.disconnect', { ev, event: ev, slot });
      emitSeatsIfChanged(true);
    };

    bindings.set(slot, binding);
    channel.input.addEventListener('characteristicvaluechanged', binding.onPacket);
    channel.device.addEventListener('gattserverdisconnected', binding.onDisconnected);
    sendClaim(binding);
  }

  function ensureKeepalive() {
    if (keepaliveTimer !== null || detached) return;
    keepaliveTimer = setInterval(() => {
      if (detached) return;
      for (const binding of bindings.values()) sendClaim(binding);
    }, BRIDGE_KEEPALIVE_MS);
  }

  function syncSeatsInternal(forceEmit = false) {
    if (detached || !handshaken) return;
    for (const slot of BRIDGE_SLOTS) {
      const channel = readBridgeChannel(zone, slot);
      const existing = bindings.get(slot);
      if (channel) {
        if (!existing || existing.channel !== channel) attachSlot(slot, channel);
      } else if (existing) {
        detachSlot(slot, false);
      }
    }
    emitSeatsIfChanged(forceEmit);
  }

  async function handlePadRequest(msg) {
    const reqId = msg.reqId ?? msg.id;
    const args = msg.args && typeof msg.args === 'object' ? msg.args : null;
    const opts = msg.opts && typeof msg.opts === 'object' ? msg.opts : null;
    const slot = parseBridgeSlot(msg.slot ?? args?.slot ?? opts?.slot);
    try {
      const ok = slot === 0
        ? Boolean(await zone.connect?.())
        : Boolean(await zone.connectSeat?.(slot));
      if (detached) return;
      syncSeatsInternal(true);
      const seat = buildSeatsSnapshot().find((e) => e.slot === slot) || null;
      if (ok && seat) replyRpc(reqId, true, seat);
      else replyRpc(reqId, false, undefined, (slot === 0 ? zone.lastError : zone.seatError?.(slot)) || 'Controller connection cancelled');
    } catch (err) {
      if (!detached) replyRpc(reqId, false, undefined, err instanceof Error ? err.message : 'Controller connection failed');
    }
  }

  async function handlePadRecalibrate(msg) {
    const reqId = msg.reqId ?? msg.id;
    const args = msg.args && typeof msg.args === 'object' ? msg.args : null;
    const slot = parseBridgeSlot(msg.slot ?? args?.slot);
    const channel = readBridgeChannel(zone, slot);
    const binding = bindings.get(slot);
    if (!channel || !binding) {
      replyRpc(reqId, false, false, 'Controller seat not available for recalibration');
      return;
    }
    binding.channel.motionZero = '';
    binding.cachedZeroRaw = '';
    binding.cachedZero = null;
    binding.stillness = new Stillness();
    replyRpc(reqId, true, true);
  }

  function handleDisplayLines(msg) {
    const slot = parseBridgeSlot(msg.slot);
    const binding = bindings.get(slot);
    if (!binding || binding.recalibrating || !binding.channel.device.gatt.connected) return;
    const rawLines = Array.isArray(msg.lines) ? msg.lines : [];
    const rev = (++binding.displayRev) & 0xff;
    for (let i = 0; i < 3; i++) {
      void enqueueWrite(binding, [0x10 + i, rev, ...fitBytes(rawLines[i] ?? '', 18)], true);
    }
  }

  function handleWidgets(msg) {
    const slot = parseBridgeSlot(msg.slot);
    const binding = bindings.get(slot);
    if (!binding || binding.recalibrating || !binding.channel.device.gatt.connected) return;
    const rawWidgets = Array.isArray(msg.widgets) ? msg.widgets.slice(0, 6) : [];
    const rotation = (Number(msg.rotation) || 0) & 3;
    const rev = (++binding.layoutRev) & 0xff;
    for (let i = 0; i < rawWidgets.length; i++) {
      const w = rawWidgets[i] || {};
      const type = (Number(w.type) || 0) & 0xff;
      const src = (Number(w.src) || 0) & 0xff;
      const range = Math.max(0, Math.min(255, Math.round(Number(w.range) || 0)));
      const labelBytes = fitBytes(w.label ?? '', 14);
      void enqueueWrite(binding, [0x20, rev, i, type, src, range, ...labelBytes], true);
    }
    void enqueueWrite(binding, [0x21, rev, rawWidgets.length, rotation], true);
  }

  function pumpWidgetValues(binding) {
    if (detached || bindings.get(binding.slot) !== binding) {
      binding.valuesBusy = false;
      binding.valuesNext = null;
      return;
    }
    const next = binding.valuesNext;
    binding.valuesNext = null;
    if (!next) {
      binding.valuesBusy = false;
      return;
    }
    const bytes = [0x22];
    for (const val of next) bytes.push(val & 0xff, (val >> 8) & 0xff);
    void enqueueWrite(binding, bytes, true).then(() => pumpWidgetValues(binding));
  }

  function handleWidgetValues(msg) {
    const slot = parseBridgeSlot(msg.slot);
    const binding = bindings.get(slot);
    if (!binding || binding.recalibrating || !binding.channel.device.gatt.connected) return;
    const rawValues = Array.isArray(msg.values) ? msg.values.slice(0, 8) : [];
    binding.valuesNext = rawValues.map((value) => Math.max(-32768, Math.min(32767, Math.round(Number(value) || 0))));
    if (!binding.valuesBusy) {
      binding.valuesBusy = true;
      pumpWidgetValues(binding);
    }
  }

  function handleSendRaw(msg) {
    const slot = parseBridgeSlot(msg.slot);
    const binding = bindings.get(slot);
    if (!binding || binding.recalibrating || !binding.channel.device.gatt.connected) return;
    if (!Array.isArray(msg.bytes) || msg.bytes.length === 0 || msg.bytes.length > 64) return;
    const bytes = msg.bytes.map((b) => Math.max(0, Math.min(255, Math.round(Number(b) || 0))) & 0xff);
    if (bytes.length >= 3 && bytes[0] === 1 && bytes[1] === 1 && bytes[2] !== 0) {
      binding.customClaim = true;
    }
    const isDisplay = bytes[0] >= 0x10 && bytes[0] <= 0x22;
    void enqueueWrite(binding, bytes, isDisplay);
  }

  function onMessage(event) {
    if (detached) return;
    const frameWindow = iframe.contentWindow;
    if (!frameWindow || event.source !== frameWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.__pm !== 1 || msg.dir !== 'g2h') return;

    switch (msg.type) {
      case 'hello': {
        handshaken = true;
        for (const slot of BRIDGE_SLOTS) {
          const channel = readBridgeChannel(zone, slot);
          if (channel) attachSlot(slot, channel);
        }
        ensureKeepalive();
        const seats = buildSeatsSnapshot();
        lastSeatsSignature = JSON.stringify(seats);
        currentTheme = getBridgeTheme();
        post('init', {
          env: {
            runtimeVersion: '2.0',
            platform: 'desktop',
            region,
            gameId,
            phase: currentEnvPhase,
            theme: currentTheme,
            lang: currentLang,
            bigScreen: currentBigScreen,
            lessonZhUrl,
            lessonEnUrl,
            trailerUrl,
            safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
          },
          seats,
          store: loadBridgeStore(gameId),
        });
        post('pilot.bigScreen', { bigScreen: currentBigScreen });
        if (currentPilotDressed) post('pilot.dress', { on: true });
        if (currentBigScreen) post('pilot.sync', {});
        break;
      }
      case 'pilot.state': {
        const st = msg.state === 'menu' || msg.state === 'cast' ? msg.state : 'play';
        const rawSpots = Array.isArray(msg.spots) ? msg.spots : [];
        latestPilot = {
          state: st,
          hasOptions: Boolean(msg.hasOptions),
          activeIndex: typeof msg.activeIndex === 'number' ? msg.activeIndex : -1,
          activeName: typeof msg.activeName === 'string' ? msg.activeName : '',
          spots: rawSpots,
        };
        onPilotState?.(latestPilot);
        break;
      }
      case 'ready':
        onReady?.();
        break;
      case 'exit':
        onExit();
        break;
      case 'recordPlay':
        onRecordPlay?.();
        break;
      case 'store.save': {
        const ok = saveBridgeStore(gameId, msg.data);
        replyRpc(msg.reqId ?? msg.id, ok, ok ? true : undefined, ok ? undefined : 'Store payload exceeds 64 KiB or could not be saved');
        break;
      }
      case 'rpc': {
        const method = typeof msg.method === 'string' ? msg.method : '';
        if (method === 'pads.request') void handlePadRequest(msg);
        else if (method === 'pads.recalibrate') void handlePadRecalibrate(msg);
        else replyRpc(msg.id ?? msg.reqId, false, undefined, `Unknown RPC method: ${method}`);
        break;
      }
      case 'pads.request':
        void handlePadRequest(msg);
        break;
      case 'pads.recalibrate':
        void handlePadRecalibrate(msg);
        break;
      case 'pads.displayLines':
        handleDisplayLines(msg);
        break;
      case 'pads.widgets':
        handleWidgets(msg);
        break;
      case 'pads.widgetValues':
        handleWidgetValues(msg);
        break;
      case 'pads.sendRaw':
        handleSendRaw(msg);
        break;
      default:
        break;
    }
  }

  hostWindow?.addEventListener?.('message', onMessage);

  return {
    detach() {
      if (detached) return;
      detached = true;
      currentEnvPhase = 'exited';
      post('lifecycle', { phase: 'exit' });
      if (keepaliveTimer !== null) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      hostWindow?.removeEventListener?.('message', onMessage);
      for (const slot of [...bindings.keys()]) detachSlot(slot, true);
      bindings.clear();
    },
    syncSeats() { syncSeatsInternal(false); },
    setLang(nextLang) {
      const normalized = nextLang === 'en' ? 'en' : 'zh-CN';
      if (normalized === currentLang) return;
      currentLang = normalized;
      if (handshaken && !detached) post('lang', { lang: normalized });
    },
    setPhase(phase) {
      if (detached) return;
      currentEnvPhase = phase === 'pause' ? 'paused' : phase === 'exit' ? 'exited' : 'active';
      if (handshaken) post('lifecycle', { phase });
    },
    setBigScreen(on) {
      if (detached) return;
      currentBigScreen = Boolean(on);
      if (handshaken) {
        post('bigScreen', { bigScreen: currentBigScreen });
        post('pilot.bigScreen', { bigScreen: currentBigScreen });
        if (currentBigScreen) post('pilot.sync', {});
      }
    },
    setPilotDressed(on) {
      if (detached) return;
      currentPilotDressed = Boolean(on);
      if (handshaken) post('pilot.dress', { on: currentPilotDressed });
    },
    pilotSync() { if (!detached && handshaken) post('pilot.sync', {}); },
    pilotSelect(index, quiet = false) { if (!detached && handshaken) post('pilot.select', { index, quiet }); },
    pilotPress() { if (!detached && handshaken) post('pilot.press', {}); },
    pilotBlur() { if (!detached && handshaken) post('pilot.blur', {}); },
    pilotOptions() { if (!detached && handshaken) post('pilot.options', {}); },
    pilotScroll(x, y, dy) { if (!detached && handshaken) post('pilot.scroll', { x, y, dy }); },
    getPilotSnapshot() { return latestPilot; },
    getIframe() { return iframe; },
  };
}
