// --- 理科たいせん: Firebase Realtime Database とのやりとり ---
// たいせんで Firebase を使うのは、このファイルだけ (kanji-quiz の battle-net と同じ形)。
// たいせんの画面を開いて、はじめてつなぐときに読みこむ。
import { signInAnonymously } from 'firebase/auth';
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  onDisconnect,
  onValue,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  update,
  type OnDisconnect,
} from 'firebase/database';
import * as Battle from '../core/battle';
import type { Room } from '../core/battle';
import { firebaseApp } from './app';
import { firebaseConfig, useEmulator } from './config';

// このアプリの部屋 (同じ Firebase プロジェクトの kanjiBattles・mathBattles などとは分ける)
const ROOT = 'scienceBattles';

/** Realtime Database は席 (0..7) や問題の番号を配列で返すことがあるので、いつも { 番号: 中身 } の形にする */
export function normalizeRoom(val: unknown): Room | null {
  if (!val || typeof val !== 'object') return null;
  const raw = val as Record<string, unknown>;
  const players: Room['players'] = {};
  Object.entries((raw.players as Record<string, Room['players'][string]>) ?? {}).forEach(([seat, p]) => {
    if (p) players[seat] = p;
  });
  const starts: Room['starts'] = {};
  Object.entries((raw.starts as Record<string, number>) ?? {}).forEach(([q, at]) => {
    if (typeof at === 'number') starts[q] = at;
  });
  const answers: Room['answers'] = {};
  Object.entries((raw.answers as Record<string, Record<string, Room['answers'][string][string]>>) ?? {}).forEach(([q, seats]) => {
    if (seats) answers[q] = Object.fromEntries(Object.entries(seats).filter(([, a]) => a));
  });
  return { ...(raw as unknown as Room), players, starts, answers };
}

export type JoinResult = 'ok' | 'missing' | 'started' | 'full' | 'version';

export interface BattleNet {
  uid: string;
  serverNow(): number;
  seatIn(code: string): string | null;
  create(settings: Battle.Settings, name: string, avatar: string): Promise<string>;
  join(code: string, name: string, avatar: string): Promise<JoinResult>;
  setAvatar(code: string, avatar: string): Promise<void>;
  watch(code: string, cb: (room: Room | null) => void): () => void;
  answer(code: string, round: number, q: number, choice: number): Promise<void>;
  start(code: string, hp: number | null): Promise<void>;
  advance(code: string, q: number, hp: number | null): Promise<void>;
  end(code: string): Promise<void>;
  rematch(code: string, round: number): Promise<void>;
  configure(code: string, settings: Battle.Settings): Promise<void>;
  leave(code: string): Promise<void>;
}

let connecting: Promise<BattleNet> | null = null;

/** Google でログインしていなければ匿名でログインして、たいせんの API を返す */
export function connectBattle(): Promise<BattleNet> {
  if (!connecting) {
    connecting = open();
    connecting.catch(() => {
      connecting = null;
    });
  }
  return connecting;
}

async function open(): Promise<BattleNet> {
  if (!firebaseConfig?.databaseURL) throw new Error('Realtime Database is not configured');
  const { app, auth } = firebaseApp(firebaseConfig, useEmulator);
  await auth.authStateReady();
  if (!auth.currentUser) await signInAnonymously(auth);
  const uid = auth.currentUser!.uid;
  const d = getDatabase(app);
  if (useEmulator) connectDatabaseEmulator(d, '127.0.0.1', 9000);
  const roomRef = (code: string) => ref(d, `${ROOT}/${code}`);
  const seatRef = (code: string, seat: string) => ref(d, `${ROOT}/${code}/players/${seat}`);

  let offset = 0;
  onValue(ref(d, '.info/serverTimeOffset'), (snap) => {
    offset = Number(snap.val()) || 0;
  });
  const serverNow = () => Date.now() + offset;

  // 部屋ごとの自分の席。つなぎ直したらまた「いる」にし、タブをとじたら「いない」にする
  const mySeat = new Map<string, string>();
  const disconnects = new Map<string, OnDisconnect>();
  onValue(ref(d, '.info/connected'), (snap) => {
    if (snap.val() !== true) return;
    mySeat.forEach((seat, code) => void markOnline(code, seat));
  });

  async function markOnline(code: string, seat: string) {
    const r = ref(d, `${ROOT}/${code}/players/${seat}/online`);
    const od = onDisconnect(r);
    disconnects.set(code, od);
    await od.set(false);
    await set(r, true).catch(() => {});
  }

  const freshPlayer = (name: string, avatar: string) => ({ uid, name, avatar, joinedAt: serverNow(), online: true });

  return {
    uid,
    serverNow,
    seatIn: (code) => mySeat.get(code) ?? null,

    // 部屋を作って、自分がすわる。もどり値は たいせんコード
    async create(settings, name, avatar) {
      for (let tries = 0; tries < 20; tries++) {
        const code = Battle.makeCode();
        const room = {
          app: 'science-quiz',
          hostUid: uid,
          createdAt: serverTimestamp(),
          ...settings,
          version: Battle.dataVersion(),
          round: 1,
          seed: '',
          status: 'waiting',
          players: { 0: freshPlayer(name, avatar) },
        };
        // 使われていない番号 (または 1 日より前の部屋) だけ
        const now = serverNow();
        const result = await runTransaction(
          roomRef(code),
          (current) => (current && current.createdAt >= now - Battle.ROOM_TTL_MS ? undefined : room),
          { applyLocally: false },
        );
        if (!result.committed) continue;
        mySeat.set(code, '0');
        await markOnline(code, '0');
        return code;
      }
      throw new Error('たいせんコードを作れませんでした');
    },

    // 部屋に入る (もう入っている部屋なら、同じ席にもどる)
    async join(code, name, avatar) {
      for (let tries = 0; tries < 10; tries++) {
        const room = normalizeRoom((await get(roomRef(code))).val());
        if (!room) return 'missing';
        if (room.version !== Battle.dataVersion()) return 'version';
        const mine = Battle.seatOf(room, uid);
        if (mine) {
          mySeat.set(code, mine);
          await update(seatRef(code, mine), { name, avatar });
          await markOnline(code, mine);
          return 'ok';
        }
        if (room.status !== 'waiting') return 'started';
        const seat = Battle.freeSeat(room);
        if (!seat) return 'full';
        try {
          await set(seatRef(code, seat), freshPlayer(name, avatar));
          mySeat.set(code, seat);
          await markOnline(code, seat);
          return 'ok';
        } catch {
          // ほぼ同時に、ほかの人が同じ席にすわった。別の席をさがす
        }
      }
      return 'full';
    },

    // 自分のアバターを変える
    async setAvatar(code, avatar) {
      const seat = mySeat.get(code);
      if (seat) await update(seatRef(code, seat), { avatar });
    },

    // 部屋を見つづける。部屋がなくなったら null。もどり値は、見るのをやめる関数
    watch(code, cb) {
      return onValue(roomRef(code), (snap) => cb(normalizeRoom(snap.val())), () => cb(null));
    },

    // q 問目に答える (1 回だけ。答えた時刻はサーバーの時刻)
    async answer(code, round, q, choice) {
      const seat = mySeat.get(code);
      if (!seat) return;
      await set(ref(d, `${ROOT}/${code}/answers/${q}/${seat}`), { choice, round, at: serverTimestamp() });
    },

    // ホストだけ: 新しい問題で、カウントダウンから始める。hp はボスの体力 (協力モードでなければ null)
    async start(code, hp) {
      const startAt = serverNow() + Battle.COUNTDOWN_MS;
      await update(roomRef(code), { seed: Battle.makeSeed(), status: 'playing', startAt, q: 0, qAt: startAt, starts: { 0: startAt }, answers: null, hp });
    },

    // ホストだけ: 正解を見せたあとで、次の問題へ
    async advance(code, q, hp) {
      const qAt = serverNow() + Battle.REVEAL_MS;
      await update(roomRef(code), { q, qAt, [`starts/${q}`]: qAt, hp });
    },

    // ホストだけ: この回はおしまい
    async end(code) {
      await set(ref(d, `${ROOT}/${code}/status`), 'finished');
    },

    // ホストだけ: 同じ部屋の待合室にもどる
    async rematch(code, round) {
      await update(roomRef(code), { round: round + 1, status: 'waiting', seed: '', starts: null, answers: null, hp: null });
    },

    // ホストだけ: 待合室で、遊び方・学年・問題の数・分野を変える
    async configure(code, settings) {
      await update(roomRef(code), { ...settings });
    },

    // 部屋を出る。ホストが出たら部屋ごとなくなる
    async leave(code) {
      const seat = mySeat.get(code);
      mySeat.delete(code);
      await disconnects.get(code)?.cancel().catch(() => {});
      disconnects.delete(code);
      const room = normalizeRoom((await get(roomRef(code)).catch(() => null))?.val());
      if (!room) return;
      if (room.hostUid === uid) {
        await remove(roomRef(code)).catch(() => {});
      } else if (seat && room.players?.[seat]?.uid === uid) {
        // 待っている間なら席をあける。たいせん中なら、とった問題は順位表に残す
        if (room.status === 'waiting') await remove(seatRef(code, seat)).catch(() => {});
        else await update(seatRef(code, seat), { online: false }).catch(() => {});
      }
    },
  };
}
