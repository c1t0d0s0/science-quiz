// --- 理科たいせん: きまり ---
// 2〜8 人が同じ部屋に入り、同じ問題を同時に見て、それぞれ 1 回だけ答える。答えた時点では正誤を出さず、
// 今いる人がみんな答えるか時間切れになったら、正解を出す。正解すると点がもらえ (つづけて正解するとボーナス、最後の問題は 2 倍)、
// 点数が多い順、同じなら答えるまでにかかった時間の合計が短い順に順位をつける。問題は部屋の学年 (3〜6 年生むけ) のジェネレーターから作る。
// 協力モードでは順位をつけず、みんなの点の合計でボスをたおす。
// 通信も画面もさわらない関数だけを置く (kanji-quiz の意味かるた たいせん と同じ形)。
//
// scienceBattles/{code}                 code = 0 で始まらない 5 けたの数
//   app: 'science-quiz', hostUid, createdAt, grade: 3..6, count: 5 | 10 | 20, version
//   cats: 出す分野 (CATEGORIES の順に 1 ビットずつ。ないときは全部)
//   mode: 'score' (きょうそう) | 'coop' (きょうりょく)。ないときは score
//   hp: ボスの体力 (協力モード。スタートのときに書き、人がへったら次の問題へ進むときにへらす)
//   round: 1, 2, …                       「もう一度」で 1 つふえる
//   seed, status: 'waiting' | 'playing' | 'finished', startAt
//   q: 出している問題 (0 から), qAt: その問題を出す時刻 (サーバーの時刻)
//   players/{seat}: { uid, name, avatar, joinedAt, online }   seat = 0..7 (avatar は柴犬カードの id)
//   starts/{q}: その問題を出した時刻 (サーバーの時刻。答えるまでの時間を出すのに使う)
//   answers/{q}/{seat}: { choice: 0..3, round, at }       その人の答え (1 回だけ。at はサーバーの時刻)
import { CARDS, type Card } from '../data/cards';
import { toQuestion } from './daily';
import { CATEGORIES, CATEGORY_LABEL, GRADE, LEVELS, type Category, type Level, type Question } from './quiz';
import { GENERATORS } from '../questions';
import { hashString, rngFromString, shuffle, type Rng } from './rng';

export const MAX_PLAYERS = 8;
export const NAME_MAX = 10;
/** スタートから 1 問目まで */
export const COUNTDOWN_MS = 3000;
/** 正解と解説を見せてから、次の問題を出すまで */
export const REVEAL_MS = 7000;
/** これより古い部屋は、だれが上書きしてもよい (database.rules.json と同じ値) */
export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
export const COUNTS = [5, 10, 20] as const;
export const GRADES = LEVELS.map((level) => GRADE[level]);
/**
 * 問題の作り方 (battleGame、乱数の使い方) や 1 問の時間を変えたら 1 つ上げる。
 * 古いページの人には、読みこみ直してもらう (ちがう問題を見たり、時間切れがずれたりするので)。
 * 2: 1 問の時間を 20 秒ふやした
 * 3: 出す分野をえらべるようにした
 * 4: 早おしをやめて、正解率と時間で順位をつけるようにした
 * 5: 点数 (連続正解のボーナス・最後の問題は 2 倍) で順位をつけるようにし、協力モードとアバターを足した
 */
export const RULES_VERSION = 5;

/** 正解 1 問の点 */
export const BASE_POINTS = 100;
/** つづけて正解したときのボーナス (1 問目・2 問連続・3 問連続・4 問連続より上) */
export const STREAK_BONUS = [0, 20, 40, 60] as const;

/** 全部の分野 (cats の値) */
export const ALL_CATS = (1 << CATEGORIES.length) - 1;

/** 分野のならび → cats の値 */
export const catsOf = (categories: readonly Category[]): number => categories.reduce((bits, c) => bits | (1 << CATEGORIES.indexOf(c)), 0);

/** cats の値 → 分野のならび (CATEGORIES の順)。おかしな値なら全部 */
export function categoriesOf(cats: number | undefined): Category[] {
  const bits = Number.isInteger(cats) && cats! > 0 && cats! <= ALL_CATS ? cats! : ALL_CATS;
  return CATEGORIES.filter((_, i) => bits & (1 << i));
}

/** 出す分野を短く言う (「すべての分野」「てこ・輪軸・かっ車」「5つの分野」) */
export function catsLabel(cats: number | undefined): string {
  const list = categoriesOf(cats);
  if (list.length === CATEGORIES.length) return 'すべての分野';
  return list.length <= 3 ? list.map((c) => CATEGORY_LABEL[c]).join('・') : `${list.length}つの分野`;
}

export interface Player {
  uid: string;
  name: string;
  /** 柴犬アバター (柴犬カードの id) */
  avatar?: string;
  joinedAt?: number;
  online?: boolean;
}

export type Mode = 'score' | 'coop';

/** ホストが部屋を作るときと待合室でえらぶもの */
export interface Settings {
  grade: number;
  count: number;
  cats: number;
  mode: Mode;
}

export interface Answer {
  choice: number;
  round: number;
  at?: number;
}

export interface Room {
  app?: string;
  hostUid: string;
  createdAt?: number;
  grade: number;
  count: number;
  /** 出す分野 (ないときは全部) */
  cats?: number;
  mode?: Mode;
  /** ボスの体力 (協力モードだけ) */
  hp?: number;
  version?: string;
  round: number;
  seed: string;
  status: 'waiting' | 'playing' | 'finished';
  startAt?: number;
  q?: number;
  qAt?: number;
  players: Record<string, Player>;
  /** 問題 (0 から) → その問題を出した時刻 */
  starts: Record<string, number>;
  /** 問題 (0 から) → 席 → 答え */
  answers: Record<string, Record<string, Answer>>;
}

/** だれでもはじめから使える柴犬 (色ともちもので見分けやすいもの)。ほかは、柴犬カードを持っている人だけ */
export const FREE_AVATARS = ['s01', 's05', 's06', 's08', 's09', 's10', 's12', 's14'] as const;

/** アバターの柴犬カード。ない・知らない id なら、ふつうの柴犬 */
export const avatarOf = (id: string | undefined): Card => CARDS.find((c) => c.id === id) ?? CARDS[0];

/** えらべるアバター (持っている柴犬カードの id をわたす) */
export const avatarChoices = (owned: readonly string[]): Card[] =>
  CARDS.filter((c) => (FREE_AVATARS as readonly string[]).includes(c.id) || owned.includes(c.id));

/** 部屋の学年のレベル (g3〜g6) */
export function levelOf(room: Pick<Room, 'grade'>): Level {
  return LEVELS.find((level) => GRADE[level] === room.grade) ?? 'g3';
}

export function freeSeat(room: Room): string | null {
  for (let i = 0; i < MAX_PLAYERS; i++) if (!room.players?.[i]) return String(i);
  return null;
}

export function seatOf(room: Room, uid: string): string | null {
  const found = Object.entries(room.players ?? {}).find(([, p]) => p.uid === uid);
  return found ? found[0] : null;
}

export function makeCode(random: () => number = Math.random): string {
  return String(10000 + Math.floor(random() * 90000));
}

/** 全角の数字・空白・ハイフンも受けつける */
export function parseCode(input: string): string | null {
  const s = String(input)
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-ー－]/g, '');
  return /^[1-9]\d{4}$/.test(s) ? s : null;
}

export function makeSeed(random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += Math.floor(random() * 36).toString(36);
  return s;
}

/** 制御文字をのぞき、空白は 1 つにまとめ、NAME_MAX 文字まで */
export function cleanName(input: string): string {
  const s = String(input)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, NAME_MAX).join('');
}

/**
 * その回の問題。同じ学年・数・分野・種なら、どの端末で作っても同じになる。
 * えらんだ分野をまぜた順に 1 問ずつ出し (分野が少なければ何周もする)、分野の中のジェネレーターは、
 * 全部を 1 回ずつ使い終わるまで同じものを使わない。同じ問題 (問題文と正解が同じもの) は 2 回出さない。
 */
export function battleQuestions(level: Level, count: number, rng: Rng, only: readonly Category[] = CATEGORIES): Question[] {
  const categories = shuffle(only.length > 0 ? only : CATEGORIES, rng);
  const used = new Set<string>();
  const texts = new Set<string>();
  const questions: Question[] = [];
  for (let i = 0; questions.length < count && i < count * 20; i++) {
    const category = categories[i % categories.length];
    const all = GENERATORS[level][category];
    // その分野のジェネレーターを全部使ったら、また 1 回ずつ使う
    if (all.every((g) => used.has(g.id))) all.forEach((g) => used.delete(g.id));
    const gens = all.filter((g) => !used.has(g.id));
    const gen = gens[Math.floor(rng() * gens.length)];
    used.add(gen.id);
    const q = toQuestion(level, category, gen, gen.make(rng));
    // 同じ問題文でも、正解がちがえば別の問題 (「昆虫のなかまはどれ」など)
    const key = `${q.text}|${q.choices[q.answer]}`;
    if (texts.has(key)) continue;
    texts.add(key);
    questions.push(q);
  }
  return questions;
}

/** 部屋の今の回の問題 */
export function makeGame(room: Pick<Room, 'grade' | 'count' | 'cats' | 'seed' | 'round'>): Question[] {
  return battleQuestions(levelOf(room), room.count, rngFromString(`${room.seed}:${room.round}`), categoriesOf(room.cats));
}

/**
 * 1 問の時間 (秒)。3・4 年生むけは短め、5・6 年生むけ (計算が多い) は長め。図があれば、図を読む時間を足す
 */
export function timeLimit(level: Level, q: Pick<Question, 'svg' | 'text'>): number {
  const base = GRADE[level] <= 4 ? 40 : 50;
  return base + (q.svg ? 10 : 0) + (q.text.length > 120 ? 5 : 0);
}

let version: string | null = null;
/**
 * 問題やその作り方が変わると変わる印。ちがう印のページどうしでは、ちがう問題を見てしまうので、
 * 部屋と印がちがう人には読みこみ直してもらう
 */
export function dataVersion(): string {
  if (!version) {
    const sample = LEVELS.flatMap((level) =>
      [0, 1, 2].map((n) => battleQuestions(level, 20, rngFromString(`version:${n}`)).map((q) => `${q.id}|${q.text}|${q.choices.join('/')}|${q.answer}`)),
    );
    const ids = LEVELS.map((level) => CATEGORIES.map((c) => GENERATORS[level][c].map((g) => g.id).join(',')).join(';'));
    version = `s${RULES_VERSION}-${hashString(JSON.stringify([ids, sample])).toString(16).padStart(8, '0')}`;
  }
  return version;
}

export interface SeatedPlayer extends Player {
  seat: string;
}

export function playersList(room: Room): SeatedPlayer[] {
  return Object.entries(room.players ?? {})
    .map(([seat, p]) => ({ seat, ...p }))
    .sort((a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0));
}

/** この回の、その人の q 問目の答え。まだなら null */
export function answerOf(room: Room, q: number, seat: string | null): Answer | null {
  const answer = seat === null ? undefined : room.answers?.[q]?.[seat];
  return answer && answer.round === room.round ? answer : null;
}

/** q 問目に、今いる人のうち何人が答えたか */
export function answeredCount(room: Room, q: number): { done: number; here: number } {
  const here = playersList(room).filter((p) => p.online);
  return { done: here.filter((p) => answerOf(room, q, p.seat)).length, here: here.length };
}

/** q 問目が終わったか: 今いる人がみんな答えた (時間切れは画面の方で見る) */
export function settled(room: Room, q: number): boolean {
  const { done, here } = answeredCount(room, q);
  return here > 0 && done === here;
}

/**
 * q 問目に答えるまでにかかった時間 (ミリ秒)。問題を出した時刻から答えた時刻まで。
 * 制限時間 (limitMs) より長いときや、答えていないときは、制限時間にする
 */
export function answerTime(room: Room, q: number, seat: string, limitMs: number): number {
  const answer = answerOf(room, q, seat);
  const start = room.starts?.[q];
  if (!answer || answer.at === undefined || start === undefined) return limitMs;
  return Math.min(limitMs, Math.max(0, answer.at - start));
}

/** 正解した問題の点。streak は、その問題をふくめて何問つづけて正解したか。last なら最後の問題で 2 倍 */
export function questionPoints(streak: number, last: boolean): number {
  if (streak < 1) return 0;
  return (BASE_POINTS + STREAK_BONUS[Math.min(streak, STREAK_BONUS.length) - 1]) * (last ? 2 : 1);
}

/** q 問目が、その回の最後の問題か (点が 2 倍) */
export const isLast = (room: Pick<Room, 'count'>, q: number) => q === room.count - 1;

/** その人の、問題ごとの点と、そのときの連続正解の数 (まちがい・時間切れは 0)。questions は、はじめからの何問かでもよい */
export function scoresOf(room: Room, questions: Question[], seat: string): { points: number; streak: number }[] {
  let streak = 0;
  return questions.map((question, q) => {
    streak = answerOf(room, q, seat)?.choice === question.answer ? streak + 1 : 0;
    return { points: questionPoints(streak, isLast(room, q)), streak };
  });
}

export interface Standing {
  seat: string;
  uid: string;
  name: string;
  avatar?: string;
  online: boolean;
  /** 点数の合計 */
  points: number;
  /** 正解した問題の数 */
  correct: number;
  /** 正解率 (0〜1) */
  rate: number;
  /** 答えるまでにかかった時間の合計 (ミリ秒。答えなかった問題は制限時間) */
  time: number;
  /** 正解した問題 (0 から) */
  right: number[];
  rank: number | null;
}

/**
 * 順位表。点数が多い順、同じなら時間の合計が短い順 (どちらも同じなら同じ順位)。
 * 部屋を出た人は、順位をつけずに最後にならべる。questions は、この回の問題 (makeGame の結果)
 */
export function standings(room: Room, questions: Question[]): Standing[] {
  const level = levelOf(room);
  const rows: Standing[] = playersList(room).map((p) => {
    const right = questions.flatMap((question, q) => (answerOf(room, q, p.seat)?.choice === question.answer ? [q] : []));
    const time = questions.reduce((sum, question, q) => sum + answerTime(room, q, p.seat, timeLimit(level, question) * 1000), 0);
    return {
      seat: p.seat,
      uid: p.uid,
      name: p.name,
      avatar: p.avatar,
      online: Boolean(p.online),
      points: scoresOf(room, questions, p.seat).reduce((sum, s) => sum + s.points, 0),
      correct: right.length,
      rate: questions.length > 0 ? right.length / questions.length : 0,
      time,
      right,
      rank: null,
    };
  });
  rows.sort((a, b) => Number(b.online) - Number(a.online) || b.points - a.points || a.time - b.time);
  let prev: Standing | null = null;
  rows.forEach((row, i) => {
    if (!row.online) return;
    row.rank = prev && prev.points === row.points && prev.time === row.time ? prev.rank : i + 1;
    prev = row;
  });
  return rows;
}

/** 協力モードか */
export const isCoop = (room: Pick<Room, 'mode'>) => room.mode === 'coop';

/**
 * ボスの体力。全員が全部正解したとき (ボーナスなし。最後の問題は 2 倍) の点の 6 割
 */
export const bossHp = (count: number, players: number) => 0.6 * BASE_POINTS * (count + 1) * Math.max(1, players);

/** 今いる人数に合わせたボスの体力 (ホストが部屋に書く)。もう決まっているときは、へらすだけでふやさない */
export function nextHp(room: Room): number {
  const hp = bossHp(room.count, playersList(room).filter((p) => p.online).length);
  return room.status === 'playing' && room.hp ? Math.min(room.hp, hp) : hp;
}

export interface BossState {
  hp: number;
  damage: number;
  /** のこりの体力の割合 (0〜1) */
  left: number;
  /** 0: たおせていない、1〜3: たおした (基準の点の 6・8・10 割) */
  stars: number;
}

/** ボスのようす。とちゅうで出た人のダメージも数える。questions は、正解を発表した問題まで */
export function bossState(room: Room, questions: Question[]): BossState {
  const hp = room.hp || bossHp(room.count, playersList(room).length);
  const damage = standings(room, questions).reduce((sum, row) => sum + row.points, 0);
  // hp が 6 割にあたる
  const stars = [6, 8, 10].filter((tenths) => damage * 6 >= hp * tenths).length;
  return { hp, damage, left: Math.max(0, 1 - damage / hp), stars };
}

/** 正解率の書き方 (「80%」) */
export const rateText = (rate: number) => `${Math.round(rate * 100)}%`;

/** 時間の書き方 (「1分23秒」「45.2秒」)。1 分より短いときは 0.1 秒まで */
export function timeText(ms: number): string {
  const sec = ms / 1000;
  if (sec < 60) return `${(Math.floor(sec * 10) / 10).toFixed(1)}秒`;
  const whole = Math.floor(sec);
  return `${Math.floor(whole / 60)}分${whole % 60}秒`;
}
