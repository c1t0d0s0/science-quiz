// --- 理科たいせん: 画面 ---
// 入口 (なまえ・学年・問題の数・分野・コード) → 待合室 (コード・QR コード・URL) → カウントダウン → 問題 → 結果。
// どの画面も Realtime Database の部屋を見て作る。次の問題へ進めるのはホストだけ。
// 開くときにはじめて読みこみ、Firebase のコードは、部屋を作るか入るときにはじめて読みこむ。
import { battleAvailable } from '../cloud/config';
import type { BattleNet, JoinResult } from '../cloud/battle-net';
import * as Battle from '../core/battle';
import type { Room } from '../core/battle';
import { CATEGORY_LABEL, FIELDS, type Question } from '../core/quiz';
import { getCards } from '../core/storage';
import { learnHref } from '../learn/href';
import { bossFigure, bossName } from './battle-boss';
import { play, soundButton, wakeSound } from './battle-sound';
import { figure, h, hanamaru, homeButton, mark, paragraphs, withRuby } from './dom';
import { shibaAvatar, type Mood } from './shiba';
import { LEVEL_LABEL } from './text';

const NAME_KEY = 'science-quiz:battle-name';
const SETTING_KEY = 'science-quiz:battle-setting';
const AVATAR_KEY = 'science-quiz:battle-avatar';
const TICK_MS = 100;

const gradeLabel = (grade: number) => LEVEL_LABEL[Battle.levelOf({ grade })];

export const BATTLE_HOWTO = [
  '2〜8人で、同じ問題に同時にこたえます。答えは 1問に 1回だけ。えらんだら変えられません。',
  'みんなが答えるか、時間切れになったら、正解が出ます。正解すると100点。つづけて正解するとボーナスがつき、さいごの問題は点が2倍になります。',
  '点が多い人の勝ち。同じ点なら、答えるまでにかかった時間の合計が短い人が上です。',
  '「きょうりょく」をえらぶと、みんなの点を合わせてボスをたおします。順位はつきません。',
  '部屋を作った人（ホスト）が、遊び方と学年と問題の数と分野をえらびます。3年生むけから6年生むけまで、学年のレベルに合わせた問題が出ます。',
  '部屋を作ったら、たいせんコードかQRコードを、ともだちに見せよう。',
];

const JOIN_ERRORS: Record<Exclude<JoinResult, 'ok'>, string> = {
  missing: 'その コードの 部屋は 見つからないよ。',
  started: 'その 部屋は もう はじまっているよ。',
  full: 'その 部屋は いっぱいだよ（8人まで）。',
  version: 'ページを 読みこみ直してから 入ってね（問題が 新しく なっているよ）。',
};

// ---- 今の状態 ----
let root: HTMLElement | null = null;
let net: BattleNet | null = null;
let code: string | null = null;
let room: Room | null = null;
let unwatch: (() => void) | null = null;
let busy = false;
let message = '';
let messageEl: HTMLElement | null = null;
let view: 'entry' | 'lobby' | 'playing' | 'result' = 'entry';
let setting = readSetting();
let qrFor = '';
let qrImg: HTMLImageElement | null = null;

// たいせん中
let game: { key: string; questions: Question[] } | null = null;
let shownQ = -1; // 画面に出している問題
let settledQ = -1; // 正解を見せた、さいごの問題
let advancedQ = -1; // ホスト: 次へ進めた、さいごの問題
let counting = false; // カウントダウンを出している
let locked = false; // この問題では、もうえらべない
const picks = new Map<number, number>(); // この回で自分がえらんだ答え
let tick: ReturnType<typeof setInterval> | undefined;
const g = {
  scores: null as HTMLElement | null,
  boss: null as HTMLElement | null,
  card: null as HTMLElement | null,
  timer: null as HTMLElement | null,
  buttons: [] as HTMLButtonElement[],
  feedback: null as HTMLElement | null,
  /** 「答えた人 2/3」 */
  waiting: null as HTMLElement | null,
};
let resultKey = '';
let scoresKey = ''; // 点数のならびの、今出している中身
let bossDamage = 0; // ボスの、画面に出しているダメージ
let standingsEl: HTMLElement | null = null;

const isHost = () => Boolean(room && net && room.hostUid === net.uid);
const mySeat = () => (net && code ? net.seatIn(code) : null);

function readName(): string {
  try {
    return localStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
}

function saveName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* この端末には残らない。次もなまえを聞く */
  }
}

/** えらべる柴犬 (はじめから使えるものと、持っている柴犬カード) */
const avatarChoices = () => Battle.avatarChoices(getCards().map((c) => c.id));

function readAvatar(): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(AVATAR_KEY);
  } catch {
    /* 無視 */
  }
  const choices = avatarChoices();
  return (choices.find((c) => c.id === saved) ?? choices[0]).id;
}

function saveAvatar(id: string): void {
  try {
    localStorage.setItem(AVATAR_KEY, id);
  } catch {
    /* この端末には残らない */
  }
}

/** 自分の柴犬をえらぶ */
function avatarPicker(current: string, onPick: (id: string) => void): HTMLElement {
  const choices = avatarChoices();
  const buttons = choices.map((c) =>
    h(
      'button',
      {
        type: 'button',
        class: 'avatar-pick',
        'aria-label': c.name,
        title: c.name,
        'aria-pressed': String(c.id === current),
        onclick: () => {
          buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(choices[i].id === c.id)));
          saveAvatar(c.id);
          onPick(c.id);
        },
      },
      shibaAvatar(c.look),
    ),
  );
  return h(
    'div',
    { class: 'avatar-picker' },
    h('p', { class: 'battle-label' }, '自分の柴犬'),
    h('div', { class: 'avatar-picks', role: 'group', 'aria-label': '自分の柴犬' }, ...buttons),
    h('p', { class: 'battle-hint' }, '今日の10問で 柴犬カードを あつめると、えらべる柴犬が ふえるよ'),
  );
}

const avatar = (p: { avatar?: string }, mood?: Mood) => shibaAvatar(Battle.avatarOf(p.avatar).look, mood);

function readSetting(): Battle.Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTING_KEY) || 'null') as Partial<Battle.Settings> | null;
    const grade = Battle.GRADES.includes(Number(s?.grade)) ? Number(s?.grade) : 3;
    const count = (Battle.COUNTS as readonly number[]).includes(Number(s?.count)) ? Number(s?.count) : 10;
    const cats = Battle.catsOf(Battle.categoriesOf(Number(s?.cats)));
    return { grade, count, cats, mode: s?.mode === 'coop' ? 'coop' : 'score' };
  } catch {
    return { grade: 3, count: 10, cats: Battle.ALL_CATS, mode: 'score' };
  }
}

function saveSetting(): void {
  try {
    localStorage.setItem(SETTING_KEY, JSON.stringify(setting));
  } catch {
    /* 無視 */
  }
}

function say(text: string): void {
  message = text;
  if (messageEl) messageEl.textContent = text;
}

function messageBox(): HTMLElement {
  messageEl = h('p', { class: 'battle-msg', 'aria-live': 'polite' }, message);
  return messageEl;
}

const setHash = (hash: string) => history.replaceState(null, '', hash);

function inviteUrl(roomCode: string): string {
  const url = new URL(location.href);
  url.search = '';
  url.hash = `#/battle/${roomCode}`;
  return url.href;
}

/** えらんでいるものに aria-pressed をつける、ボタンのならび */
function segmented<T extends string | number>(label: string, options: { value: T; text: string }[], current: T, onPick: (v: T) => void): HTMLElement {
  const buttons = options.map((o) =>
    h(
      'button',
      {
        type: 'button',
        class: 'battle-seg',
        'aria-pressed': String(o.value === current),
        onclick: () => {
          buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].value === o.value)));
          onPick(o.value);
        },
      },
      o.text,
    ),
  );
  return h('div', { class: 'battle-segs', role: 'group', 'aria-label': label }, ...buttons);
}

/**
 * 出す分野のえらび方。系統 (生物・地学・化学・物理) ごとに分野のボタンをならべ、系統の名前のボタンでまとめて切りかえる。
 * 1 つものこらないえらび方はできない
 */
function catsPicker(current: number, onPick: (cats: number) => void): HTMLElement {
  let cats = current;
  const bit = (c: (typeof FIELDS)[number]['categories'][number]) => Battle.catsOf([c]);
  const groupBits = FIELDS.map((f) => Battle.catsOf(f.categories));
  const buttons: { el: HTMLButtonElement; bits: number; whole: boolean }[] = [];
  const refresh = () =>
    buttons.forEach((b) => b.el.setAttribute('aria-pressed', String(b.whole ? (cats & b.bits) === b.bits : (cats & b.bits) !== 0)));
  const set = (next: number) => {
    if (next === 0) {
      say('分野は、どれか 1つは えらんでね');
      return;
    }
    cats = next;
    refresh();
    onPick(cats);
  };
  const button = (text: string, bits: number, whole: boolean, cls: string) => {
    const el = h(
      'button',
      {
        type: 'button',
        class: `battle-seg ${cls}`,
        onclick: () => {
          const on = whole ? (cats & bits) === bits : (cats & bits) !== 0;
          set(on ? cats & ~bits : cats | bits);
        },
      },
      text,
    );
    buttons.push({ el, bits, whole });
    return el;
  };
  const all = button('ぜんぶ', Battle.ALL_CATS, true, 'battle-seg-all');
  const groups = FIELDS.map((f, i) =>
    h(
      'div',
      { class: 'battle-cats-group', role: 'group', 'aria-label': f.name },
      button(f.name, groupBits[i], true, 'battle-seg-field'),
      ...f.categories.map((c) => button(CATEGORY_LABEL[c], bit(c), false, 'battle-seg-cat')),
    ),
  );
  refresh();
  return h('div', { class: 'battle-cats', role: 'group', 'aria-label': '出す分野' }, h('div', { class: 'battle-segs' }, all), ...groups);
}

const MODE_NAME: Record<Battle.Mode, string> = { score: 'きょうそう', coop: 'きょうりょく' };
const MODE_NOTE: Record<Battle.Mode, string> = { score: '点をきそって、順位を決めるよ', coop: 'みんなの点を 合わせて、ボスを たおそう！' };
const modeOptions = () => (['score', 'coop'] as const).map((mode) => ({ value: mode, text: MODE_NAME[mode] }));
const roomLabel = (r: Room) => `${MODE_NAME[r.mode ?? 'score']}・${gradeLabel(r.grade)}・${r.count}問`;

/** ホストがえらぶ設定 (入口と待合室で同じ)。変えたら、この端末にもおぼえておく */
function settingFields(current: Battle.Settings, onChange: (next: Battle.Settings) => void): HTMLElement {
  let now = { ...current };
  const note = h('p', { class: 'battle-hint' }, MODE_NOTE[now.mode]);
  const change = (part: Partial<Battle.Settings>) => {
    now = { ...now, ...part };
    note.textContent = MODE_NOTE[now.mode];
    setting = now;
    saveSetting();
    onChange(now);
  };
  const field = (label: string, ...inputs: HTMLElement[]) => [h('p', { class: 'battle-label' }, label), ...inputs];
  return h(
    'div',
    { class: 'battle-setting' },
    ...field('遊び方', segmented('遊び方', modeOptions(), now.mode, (mode) => change({ mode })), note),
    ...field('学年のレベル', segmented('学年のレベル', gradeOptions(), now.grade, (grade) => change({ grade }))),
    ...field('問題の数', segmented('問題の数', countOptions(), now.count, (count) => change({ count }))),
    ...field('出す分野', catsPicker(now.cats, (cats) => change({ cats }))),
  );
}

const gradeOptions = () => Battle.GRADES.map((grade) => ({ value: grade, text: gradeLabel(grade) }));
const countOptions = () => Battle.COUNTS.map((count) => ({ value: count, text: `${count}問` }));

function bar(meta = ''): HTMLElement {
  return h('div', { class: 'bar' }, homeButton(), h('h1', {}, '理科たいせん'), h('span', { class: 'bar-meta' }, meta ? h('span', {}, meta) : null, soundButton()));
}

async function connect(): Promise<BattleNet> {
  say('つないでいます…');
  const { connectBattle } = await import('../cloud/battle-net');
  net = await connectBattle();
  return net;
}

async function run(job: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await job();
  } catch (e) {
    console.error('Battle failed', e);
    say('つながりませんでした。時間を おいて、もう一度 ためしてね。');
  } finally {
    busy = false;
  }
}

// ---- 入口 ----
function showEntry(prefill = ''): void {
  if (!root) return;
  view = 'entry';
  stopTick();
  if (!battleAvailable) {
    root.replaceChildren(
      h(
        'main',
        { class: 'result-page battle' },
        bar(),
        h('p', { class: 'battle-msg' }, 'このページでは、たいせんは つかえません。'),
        h('div', { class: 'result-actions' }, h('a', { class: 'btn btn-primary', href: '#/' }, 'ホームへ')),
      ),
    );
    return;
  }
  const nameInput = h('input', {
    type: 'text',
    id: 'battle-name',
    class: 'battle-input',
    maxlength: Battle.NAME_MAX,
    autocomplete: 'nickname',
    enterkeyhint: 'done',
    value: readName(),
    placeholder: `${Battle.NAME_MAX}文字まで`,
  });
  const codeInput = h('input', {
    type: 'text',
    id: 'battle-code',
    class: 'battle-input battle-code-input',
    inputmode: 'numeric',
    autocomplete: 'off',
    maxlength: 7,
    value: prefill,
    placeholder: '12345',
  });

  const takeName = (): string | null => {
    const name = Battle.cleanName(nameInput.value);
    if (!name) {
      say('なまえを 入れてね');
      nameInput.focus();
      return null;
    }
    nameInput.value = name;
    saveName(name);
    return name;
  };

  const create = () => {
    const name = takeName();
    if (!name) return;
    void run(async () => {
      const n = await connect();
      enter(await n.create(setting, name, readAvatar()));
    });
  };

  const join = () => {
    const name = takeName();
    if (!name) return;
    const roomCode = Battle.parseCode(codeInput.value);
    if (!roomCode) {
      say('コードは 数字5けただよ');
      codeInput.focus();
      return;
    }
    void run(async () => {
      const n = await connect();
      const result = await n.join(roomCode, name, readAvatar());
      if (result === 'ok') enter(roomCode);
      else say(JOIN_ERRORS[result]);
    });
  };

  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') join();
  });

  root.replaceChildren(
    h(
      'main',
      { class: 'result-page battle' },
      bar(),
      h(
        'section',
        { class: 'battle-box' },
        h('label', { class: 'battle-label', for: 'battle-name' }, 'なまえ'),
        nameInput,
        h('p', { class: 'battle-hint' }, 'みんなに 見えるので、本名で なくても いいよ'),
        avatarPicker(readAvatar(), () => {}),
      ),
      h(
        'section',
        { class: 'battle-box', 'aria-labelledby': 'battle-create' },
        h('h2', { id: 'battle-create' }, '部屋を作る'),
        settingFields(setting, () => {}),
        h('div', { class: 'battle-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: create }, '部屋を作る')),
      ),
      h(
        'section',
        { class: 'battle-box', 'aria-labelledby': 'battle-join' },
        h('h2', { id: 'battle-join' }, '部屋に入る'),
        h('label', { class: 'battle-label', for: 'battle-code' }, 'たいせんコード（数字5けた）'),
        h('div', { class: 'battle-row' }, codeInput, h('button', { type: 'button', class: 'btn btn-primary', onclick: join }, '入る')),
      ),
      messageBox(),
      h('details', { class: 'howto', open: true }, h('summary', {}, 'たいせんの あそびかた'), h('ul', {}, ...BATTLE_HOWTO.map((t) => h('li', {}, t)))),
    ),
  );

  // 招待の URL から来て、なまえも分かっていれば、そのまま入る
  if (prefill && nameInput.value) join();
  else if (prefill) nameInput.focus();
}

function enter(roomCode: string): void {
  code = roomCode;
  room = null;
  game = null;
  resultKey = '';
  say('');
  setHash(`#/battle/${roomCode}`);
  void renderInvite(roomCode);
  unwatch = net!.watch(roomCode, onRoom);
}

/** 部屋を出る (ホストが出ると、部屋ごとなくなる) */
async function leave(): Promise<void> {
  const left = code;
  stop();
  if (left && net) await net.leave(left).catch(() => {});
}

async function leaveRoom(): Promise<void> {
  await leave();
  setHash('#/battle');
  say('');
  showEntry();
}

function stop(): void {
  unwatch?.();
  unwatch = null;
  code = null;
  room = null;
  game = null;
  stopTick();
}

// ---- 待合室 ----
async function renderInvite(roomCode: string): Promise<void> {
  if (qrFor === roomCode) return;
  qrFor = roomCode;
  qrImg = null;
  try {
    const QRCode = (await import('qrcode')).default;
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const url = await QRCode.toDataURL(inviteUrl(roomCode), {
      margin: 1,
      width: 240,
      color: dark ? { dark: '#eef1e4', light: '#1d2f28' } : { dark: '#1c2a4a', light: '#fdfdfa' },
    });
    if (qrFor !== roomCode) return;
    qrImg = h('img', { class: 'battle-qr', src: url, width: 240, height: 240, alt: 'たいせんに入る QRコード' });
    if (room?.status === 'waiting') renderLobby(room);
  } catch {
    // QR コードがなくても、コードと URL で入れる
  }
}

function renderLobby(r: Room): void {
  if (!root || !code) return;
  view = 'lobby';
  const roomCode = code;
  const seat = mySeat();
  const players = Battle.playersList(r);
  const here = players.filter((p) => p.online).length;
  const host = isHost();
  const url = inviteUrl(roomCode);
  const urlInput = h('input', { type: 'text', class: 'battle-input battle-url', readonly: true, value: url, 'aria-label': '招待の URL' });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      say('URLを コピーしたよ');
    } catch {
      urlInput.select();
    }
  };

  const settingBox = host
    ? settingFields({ grade: r.grade, count: r.count, cats: r.cats ?? Battle.ALL_CATS, mode: r.mode ?? 'score' }, (next) => {
        void net?.configure(roomCode, next).catch((e) => console.error(e));
      })
    : h(
        'div',
        {},
        h('p', { class: 'battle-setting-text' }, `${roomLabel(r)}・${Battle.catsLabel(r.cats)}`),
        h('p', { class: 'battle-hint' }, MODE_NOTE[r.mode ?? 'score']),
      );

  const startButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-primary btn-next',
      disabled: here < 2,
      onclick: () => {
        if (!net || !code) return;
        startButton.disabled = true;
        net.start(code, hpFor(room ?? r)).catch((e) => {
          console.error(e);
          startButton.disabled = false;
        });
      },
    },
    'スタート！',
  );

  if (host) say(here < 2 ? 'ともだちが 入るのを まってね。コードか QRコードを 見せよう！' : 'みんな そろったら スタート！');
  else say('ホストが スタートするのを まってね');

  root.replaceChildren(
    h(
      'main',
      { class: 'result-page battle' },
      bar(roomLabel(r)),
      h(
        'section',
        { class: 'battle-box battle-invite' },
        h('p', { class: 'battle-label' }, 'たいせんコード'),
        h('p', { class: 'battle-code' }, roomCode),
        qrImg,
        h('div', { class: 'battle-row' }, urlInput, h('button', { type: 'button', class: 'btn', onclick: () => void copy() }, 'コピー')),
      ),
      h('section', { class: 'battle-box' }, h('h2', {}, '問題'), settingBox),
      h(
        'section',
        { class: 'battle-box' },
        h('h2', {}, `入っている人（${here}人）`),
        h(
          'ul',
          { class: 'battle-players' },
          ...players.map((p) =>
            h(
              'li',
              { class: `battle-player${p.online ? '' : ' is-away'}${p.seat === seat ? ' is-me' : ''}` },
              avatar(p),
              h('span', { class: 'battle-player-name' }, p.name),
              p.uid === r.hostUid ? h('span', { class: 'chip chip-small' }, 'ホスト') : null,
              p.seat === seat ? h('span', { class: 'chip chip-small chip-today' }, 'あなた') : null,
              p.online ? null : h('span', { class: 'battle-away' }, 'いない'),
            ),
          ),
        ),
        avatarPicker(r.players[seat ?? '']?.avatar ?? readAvatar(), (id) => void net?.setAvatar(roomCode, id).catch((e) => console.error(e))),
      ),
      messageBox(),
      h(
        'div',
        { class: 'result-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => void leaveRoom() }, '部屋を出る'),
        host ? startButton : null,
      ),
    ),
  );
}

/** 部屋に書くボスの体力 (協力モードでなければ null) */
const hpFor = (r: Room): number | null => (Battle.isCoop(r) ? Battle.nextHp(r) : null);

// ---- 部屋を見る ----
function onRoom(next: Room | null): void {
  if (!code || !root) return;
  if (!next) {
    stop();
    setHash('#/battle');
    showEntry();
    say('部屋が なくなりました（ホストが 出たよ）');
    return;
  }
  room = next;
  if (room.status === 'playing') {
    startGame(room);
    renderScores(room);
    step();
    return;
  }
  stopTick();
  if (room.status === 'waiting') renderLobby(room);
  else renderResult(room);
}

function startGame(r: Room): void {
  const key = `${r.round}:${r.seed}`;
  if (game && game.key === key && view === 'playing') return;
  game = { key, questions: Battle.makeGame(r) };
  shownQ = -1;
  settledQ = -1;
  advancedQ = -1;
  counting = false;
  locked = false;
  picks.clear();
  view = 'playing';
  g.scores = h('ol', { class: 'battle-scores', 'aria-label': '点数' });
  g.boss = Battle.isCoop(r) ? h('section', { class: 'boss', 'aria-label': 'ボス' }) : null;
  g.card = h('article', { class: 'card battle-card' });
  scoresKey = '';
  bossDamage = 0;
  g.timer = h('span', { class: 'battle-timer', 'aria-label': 'のこり時間' });
  const quit = h(
    'button',
    {
      type: 'button',
      class: 'back home-btn',
      onclick: () => {
        if (confirm('たいせんを ぬけますか？')) location.hash = '#/';
      },
    },
    h('span', { 'aria-hidden': 'true' }, '‹'),
    'ぬける',
  );
  root!.replaceChildren(
    h(
      'main',
      { class: 'quiz battle' },
      h('div', { class: 'bar' }, quit, h('h1', {}, '理科たいせん'), h('span', { class: 'bar-meta' }, h('span', {}, roomLabel(r)), soundButton())),
      // 解説までスクロールしても、点・表情・ボスが見えるように、上にとめておく
      h('div', { class: 'battle-top' }, g.scores, g.boss),
      g.card,
    ),
  );
  stopTick();
  tick = setInterval(step, TICK_MS);
}

function stopTick(): void {
  clearInterval(tick);
  tick = undefined;
}

/**
 * たいせん中の点数のならび。正解を発表した問題の分だけで数える (発表前に、点数の変化で正誤がわからないように)。
 * 今の問題に答えた人には、名前の横に印をつける
 */
function renderScores(r: Room): void {
  if (!g.scores || !game) return;
  const seat = mySeat();
  const q = r.q ?? 0;
  const revealed = game.questions.slice(0, settledQ === q ? q + 1 : q);
  // 表情は正解を発表してから変え、次の問題を出すまでそのまま (ホストは、発表してすぐ次の問題の番号を書く)
  const moodQ = settledQ === shownQ ? shownQ : -1;
  const rows = Battle.standings(r, revealed).map((row) => ({
    ...row,
    answered: settledQ !== q && Battle.answerOf(r, q, row.seat) !== null,
    // 部屋を出た人の表情は変えない
    mood: (moodQ < 0 || !row.online ? undefined : row.right.includes(moodQ) ? 'happy' : 'sad') as Mood | undefined,
  }));
  // 同じ中身ならかき直さない (アバターの動きがくり返されないように)
  const key = JSON.stringify(rows.map((row) => [row.seat, row.name, row.avatar, row.online, row.points, row.answered, row.mood]));
  if (key !== scoresKey) {
    scoresKey = key;
    g.scores.replaceChildren(
      ...rows.map((row) =>
        h(
          'li',
          { class: `battle-score${row.seat === seat ? ' is-me' : ''}${row.online ? '' : ' is-away'}${row.answered ? ' is-answered' : ''}` },
          avatar(row, row.mood),
          h('span', { class: 'battle-score-name' }, row.name),
          row.answered ? h('span', { class: 'battle-score-done', role: 'img', 'aria-label': '答えた' }, '✓') : null,
          h('b', { class: 'battle-score-num' }, String(row.points)),
        ),
      ),
    );
  }
  renderBoss(r, revealed, moodQ >= 0);
}

const starText = (stars: number) => '★'.repeat(stars) + '☆'.repeat(3 - stars);

/** 協力モードのボス。正解を発表した問題の分だけ、体力をへらす。showing は、正解を見せている間 (その問題のダメージを出す) */
function renderBoss(r: Room, revealed: Question[], showing: boolean): void {
  if (!g.boss) return;
  const s = Battle.bossState(r, revealed);
  // とちゅうで体力だけが変わる (人がへった) ことがあるので、ダメージは問題から計算する
  const gained = showing ? s.damage - Battle.bossState(r, revealed.slice(0, -1)).damage : 0;
  const hit = s.damage > bossDamage && gained > 0;
  const key = `${s.hp}:${s.damage}:${showing}`;
  if (g.boss.dataset.key === key) return;
  g.boss.dataset.key = key;
  bossDamage = s.damage;
  if (hit) play('hit');
  const name = bossName(r.seed);
  g.boss.replaceChildren(
    bossFigure(r.seed, s.left, hit),
    h(
      'div',
      { class: 'boss-info' },
      h('p', { class: 'boss-name' }, name, gained > 0 ? h('b', { class: 'boss-damage' }, `${gained}ダメージ！`) : null),
      h('span', { class: 'boss-track', 'aria-hidden': 'true' }, h('span', { class: 'boss-hp', style: `width:${Math.ceil(s.left * 100)}%` })),
      h('p', { class: 'boss-note', 'aria-live': 'polite' }, s.stars
          ? `たおした！ ${starText(s.stars)}${revealed.length < r.count ? '　のこりは とどめの ボーナス' : ''}`
          : `体力 ${s.hp - s.damage} / ${s.hp}`),
    ),
  );
}

/** ホストがいないと次の問題へ進まないので、その間は待っていることを出す */
const hostAway = (r: Room) => !Battle.playersList(r).some((p) => p.uid === r.hostUid && p.online);

/** 今の問題に答えた人の数 (「答えた人 2 / 3」) */
function renderWaiting(r: Room, q: number): void {
  if (!g.waiting) return;
  const { done, here } = Battle.answeredCount(r, q);
  const text = hostAway(r) ? 'ホストの つうしんを まっているよ' : settledQ === q ? '' : `答えた人 ${done} / ${here}`;
  if (g.waiting.textContent !== text) g.waiting.textContent = text;
}

/** TICK_MS ごとと、部屋が変わるたびに動く */
function step(): void {
  if (!room || room.status !== 'playing' || !game || !net || !code || !g.card) return;
  const now = net.serverNow();
  const startAt = room.startAt ?? 0;
  if (now < startAt) {
    const left = String(Math.ceil((startAt - now) / 1000));
    if (!counting) {
      counting = true;
      play('count');
      g.card.replaceChildren(
        h('p', { class: 'battle-count', 'aria-live': 'polite' }, left),
        h('p', { class: 'battle-count-note' }, Battle.isCoop(room) ? `${bossName(room.seed)}が あらわれた！ みんなの 正解で たおそう` : 'まもなく スタート！ みんなが 答えたら、正解が 出るよ'),
      );
    }
    const el = g.card.querySelector('.battle-count');
    if (el && el.textContent !== left) {
      el.textContent = left;
      play('count');
    }
    return;
  }
  const q = room.q ?? 0;
  // 前の問題の正解を見せ終わるまで、次の問題は出さない
  if (now < (room.qAt ?? 0)) {
    if (shownQ >= 0) renderWaiting(room, shownQ);
    return;
  }
  const item = game.questions[q];
  if (!item) return;
  if (shownQ !== q) {
    if (q === 0) play('start');
    showQuestion(room, q);
    renderScores(room);
  }
  renderWaiting(room, q);

  const level = Battle.levelOf(room);
  const qAt = room.qAt ?? 0;
  const limit = Battle.timeLimit(level, item) * 1000;
  if (settledQ !== q) {
    const left = Math.max(0, Math.ceil((qAt + limit - now) / 1000));
    if (g.timer) {
      const text = String(left);
      if (g.timer.textContent !== text) {
        g.timer.textContent = text;
        // 答えた人には、せかす音を鳴らさない
        if (left > 0 && left <= 5 && !locked) play('low');
      }
      g.timer.classList.toggle('is-low', left <= 5);
    }
    if (Battle.settled(room, q) || now >= qAt + limit) reveal(room, q);
  }
  if (isHost() && settledQ === q && advancedQ !== q) {
    advancedQ = q;
    const roomCode = code;
    if (q + 1 < game.questions.length) net.advance(roomCode, q + 1, hpFor(room)).catch((e) => console.error(e));
    else
      setTimeout(() => {
        if (code === roomCode && net) net.end(roomCode).catch((e) => console.error(e));
      }, Battle.REVEAL_MS);
  }
}

function showQuestion(r: Room, q: number): void {
  const card = g.card;
  const timer = g.timer;
  if (!game || !card || !timer) return;
  const item = game.questions[q];
  shownQ = q;
  counting = false;
  locked = false;
  g.buttons = item.choices.map((c, i) => {
    const btn = h('button', { type: 'button', class: 'choice', onclick: () => pick(i) }, h('span', { class: 'choice-num', 'aria-hidden': 'true' }, String(i + 1)));
    btn.append(withRuby('span', 'choice-text', c));
    return btn;
  });
  const box = h('div', { class: 'feedback', 'aria-live': 'polite' });
  g.feedback = box;
  g.waiting = h('p', { class: 'battle-waiting', 'aria-live': 'polite' });
  timer.textContent = '';
  timer.classList.remove('is-low');
  card.replaceChildren(
    h(
      'header',
      { class: 'card-head' },
      h('span', { class: 'q-num' }, `${q + 1}問目`),
      h('span', { class: 'battle-of' }, `/ ${game.questions.length}問`),
      h('span', { class: 'chip' }, CATEGORY_LABEL[item.category]),
      timer,
    ),
    ...(Battle.isLast(r, q) ? [h('p', { class: 'battle-last' }, 'さいごの問題！ 点が 2倍')] : []),
    paragraphs('q-text', item.text),
    ...(item.svg ? [figure(item.svg)] : []),
    h('div', { class: item.choices.some((c) => c.length > 14) ? 'choices choices-long' : 'choices' }, ...g.buttons),
    g.waiting,
    box,
  );
  window.scrollTo(0, 0);
  // 読みこみ直したとき: もう答えた問題は、答えをえらんだままにする
  const mine = Battle.answerOf(r, q, mySeat());
  if (mine) showPicked(q, mine.choice);
}

/** 答えをえらんだあと: えらんだボタンに印をつけて、正解の発表を待つ (正誤はまだ出さない) */
function showPicked(q: number, index: number): void {
  locked = true;
  picks.set(q, index);
  g.buttons.forEach((b) => (b.disabled = true));
  g.buttons[index]?.classList.add('choice-picked');
  feedback('答えたよ。みんなが 答えるのを まってね', 'feedback feedback-wait');
}

function feedback(title: string, cls: string): void {
  if (!g.feedback) return;
  g.feedback.className = cls;
  g.feedback.replaceChildren(h('p', { class: 'feedback-title' }, title));
}

function pick(index: number): void {
  if (locked || !room || !net || !code || !game || shownQ !== room.q || settledQ === shownQ) return;
  const q = shownQ;
  play('pick');
  showPicked(q, index);
  net.answer(code, room.round, q, index).catch((e) => {
    console.error(e);
    say('答えを 送れなかったよ（時間切れかも）');
  });
}

/** 「+140点（3問れんぞく！）」 */
function gainText({ points, streak }: { points: number; streak: number }, last: boolean): string {
  const notes = [streak >= 2 ? `${streak}問れんぞく！` : '', last ? 'さいごは 2倍' : ''].filter(Boolean);
  return `+${points}点${notes.length ? `（${notes.join('・')}）` : ''}`;
}

function reveal(r: Room, q: number): void {
  if (!game || !g.feedback) return;
  settledQ = q;
  locked = true;
  const item = game.questions[q];
  g.buttons.forEach((b) => (b.disabled = true));
  // 自分の答え (読みこみ直したときは、部屋に残っている答え)
  const chosen = picks.get(q) ?? Battle.answerOf(r, q, mySeat())?.choice;
  g.buttons.forEach((b) => b.classList.remove('choice-picked'));
  g.buttons[item.answer].classList.add('choice-correct');
  g.buttons[item.answer].append(mark(true, 'mark mark-choice'));
  if (chosen !== undefined && chosen !== item.answer) {
    g.buttons[chosen]?.classList.add('choice-wrong');
    g.buttons[chosen]?.append(mark(false, 'mark mark-choice'));
  }
  const ok = chosen === item.answer;
  play(ok ? 'right' : 'wrong');
  const title = ok ? '正解！' : chosen === undefined ? '時間切れ…' : 'ざんねん…';
  const winners = Battle.playersList(r).filter((p) => Battle.answerOf(r, q, p.seat)?.choice === item.answer);
  const seat = mySeat();
  const gained = seat === null ? undefined : Battle.scoresOf(r, game.questions.slice(0, q + 1), seat)[q];
  g.feedback.className = ok ? 'feedback feedback-ok' : 'feedback feedback-ng';
  g.feedback.replaceChildren(
    h('p', { class: 'feedback-title' }, title, gained?.points ? h('span', { class: 'battle-gain' }, gainText(gained, Battle.isLast(r, q))) : null),
    h('p', { class: 'feedback-answer' }, '正解は ', withRuby('b', '', item.choices[item.answer])),
    h(
      'p',
      { class: 'battle-winners' },
      ...(winners.length ? ['正解した人: ', ...winners.map((p) => h('span', { class: 'battle-winner' }, avatar(p, 'happy'), p.name))] : ['正解した人は いなかったよ']),
    ),
    paragraphs('explain', item.explanation),
  );
  renderWaiting(r, q);
  renderScores(r);
  if (g.timer) {
    g.timer.textContent = '';
    g.timer.classList.remove('is-low');
  }
  g.feedback.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function onKey(e: KeyboardEvent): void {
  if (view !== 'playing' || e.metaKey || e.ctrlKey || e.altKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= g.buttons.length) pick(n - 1);
}

// ---- 結果 ----
function standingsList(r: Room, questions: Question[]): HTMLElement {
  const seat = mySeat();
  const coop = Battle.isCoop(r);
  // 協力モードは順位をつけず、席の順にならべる
  const rows = Battle.standings(r, questions);
  const won = coop && Battle.bossState(r, questions).stars > 0;
  if (coop) rows.sort((a, b) => Number(a.seat) - Number(b.seat));
  return h(
    coop ? 'ul' : 'ol',
    { class: `battle-standings${coop ? ' is-coop' : ''}` },
    ...rows.map((row) =>
      h(
        'li',
        { class: `battle-standing${row.seat === seat ? ' is-me' : ''}${row.online ? '' : ' is-away'}${!coop && row.rank === 1 ? ' is-top' : ''}` },
        coop ? null : h('span', { class: 'battle-rank' }, row.rank ? `${row.rank}位` : '—'),
        avatar(row, coop ? (won ? 'happy' : undefined) : row.rank === 1 ? 'happy' : undefined),
        h('span', { class: 'battle-standing-name' }, row.name, row.seat === seat ? h('span', { class: 'sr-only' }, '（あなた）') : null),
        h('span', { class: 'battle-standing-num' }, h('b', {}, String(row.points)), coop ? 'ダメージ' : '点'),
        h('span', { class: 'battle-standing-faults' }, `${row.correct}問正解（${Battle.rateText(row.rate)}）・${Battle.timeText(row.time)}`),
      ),
    ),
  );
}

function reviewItem(r: Room, q: Question, index: number): HTMLElement {
  const chosen = picks.get(index) ?? Battle.answerOf(r, index, mySeat())?.choice;
  const ok = chosen === q.answer;
  const wrong = chosen !== undefined && !ok;
  const winners = Battle.playersList(r).filter((p) => Battle.answerOf(r, index, p.seat)?.choice === q.answer).length;
  return h(
    'details',
    { class: ok ? 'review review-ok' : 'review review-ng', open: !ok },
    h(
      'summary',
      { class: 'review-head' },
      mark(ok, 'mark mark-small'),
      h('span', { class: 'review-num' }, `${index + 1}問目`),
      h('span', { class: 'chip chip-small' }, CATEGORY_LABEL[q.category]),
      h('span', { class: 'review-result' }, `${ok ? '正解' : chosen === undefined ? '答えなかった' : 'まちがい'}・正解した人 ${winners}人`),
    ),
    h(
      'div',
      { class: 'review-body' },
      paragraphs('q-text', q.text),
      q.svg ? figure(q.svg) : null,
      h(
        'dl',
        { class: 'review-answers' },
        ...(wrong ? [h('dt', {}, 'あなたの答え'), withRuby('dd', 'review-yours', q.choices[chosen])] : []),
        h('dt', {}, '正解'),
        withRuby('dd', 'review-correct', q.choices[q.answer]),
      ),
      paragraphs('explain', q.explanation),
      q.learn ? h('p', { class: 'learn-more' }, h('a', { href: learnHref(q.learn), target: '_blank', rel: 'noopener' }, '図でしくみを見る ›')) : null,
    ),
  );
}

function renderResult(r: Room): void {
  if (!root || !code) return;
  const key = `${code}:${r.round}:${r.seed}`;
  // 同じ回の結果を出しているなら、順位表だけをかき直す (開いた解説はそのまま)
  const questions = game && game.key === `${r.round}:${r.seed}` ? game.questions : r.seed ? Battle.makeGame(r) : [];
  if (view === 'result' && resultKey === key && standingsEl) {
    const next = standingsList(r, questions);
    standingsEl.replaceWith(next);
    standingsEl = next;
    return;
  }
  view = 'result';
  resultKey = key;
  const rows = Battle.standings(r, questions);
  const me = rows.find((row) => row.seat === mySeat());
  const boss = Battle.isCoop(r) ? Battle.bossState(r, questions) : null;
  const title = boss
    ? boss.stars
      ? `${bossName(r.seed)}を たおした！`
      : 'あと すこし！ もう一度 ちょうせんしよう'
    : !me ? 'たいせん おわり！' : me.rank === 1 ? 'ゆうしょう！ おめでとう！' : me.correct > 0 ? `${me.rank}位！ よく がんばったね` : 'おつかれさま！ 次は 正解できるかな';
  play(boss ? (boss.stars ? 'win' : 'end') : me?.rank === 1 ? 'win' : 'end');
  standingsEl = standingsList(r, questions);
  const host = isHost();
  say(host ? '' : 'ホストが「もう一度」を おすと、待合室に もどるよ');
  root.replaceChildren(
    h(
      'main',
      { class: 'result-page result-fresh battle' },
      bar(roomLabel(r)),
      h(
        'section',
        { class: 'result-head' },
        boss ? bossFigure(r.seed, boss.left, false) : me?.rank === 1 ? hanamaru() : null,
        h(
          'div',
          {},
          h('h2', { class: 'result-title' }, title),
          boss
            ? h(
                'p',
                { class: 'result-score' },
                boss.stars ? h('b', { role: 'img', 'aria-label': `星 ${boss.stars}こ` }, starText(boss.stars)) : null,
                ` みんなで ${boss.damage}ダメージ（ボスの体力 ${boss.hp}）`,
              )
            : me
            ? h('p', { class: 'result-score' }, h('b', {}, String(me.points)), `点・${questions.length}問中 ${me.correct}問 正解（${Battle.rateText(me.rate)}）・合計 ${Battle.timeText(me.time)}`)
            : null,
        ),
      ),
      h('section', { 'aria-labelledby': 'battle-rank-title' }, h('h2', { id: 'battle-rank-title' }, boss ? 'みんなの かつやく' : '順位'), standingsEl),
      messageBox(),
      h(
        'div',
        { class: 'result-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => void leaveRoom() }, '部屋を出る'),
        host
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn btn-primary',
                onclick: (e: Event) => {
                  if (!net || !code || !room) return;
                  (e.currentTarget as HTMLButtonElement).disabled = true;
                  net.rematch(code, room.round).catch((err) => console.error(err));
                },
              },
              'もう一度',
            )
          : null,
      ),
      h(
        'section',
        { 'aria-labelledby': 'battle-review-title' },
        h('h2', { id: 'battle-review-title' }, '問題の見直し'),
        h('p', { class: 'section-note' }, '問題をおすと、解説を開いたりとじたりできます。'),
        h('div', { class: 'review-list' }, ...questions.map((q, i) => reviewItem(r, q, i))),
      ),
    ),
  );
  window.scrollTo(0, 0);
}

/**
 * #/battle (入口) と #/battle/12345 (招待の URL) の画面。もどり値は、画面をはなれるときのあとしまつ (部屋を出る)
 */
export function renderBattle(el: HTMLElement, prefill: string | null): () => void {
  root = el;
  say('');
  showEntry(prefill ?? '');
  document.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', wakeSound);
  return () => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', wakeSound);
    root = null;
    messageEl = null;
    void leave();
  };
}
