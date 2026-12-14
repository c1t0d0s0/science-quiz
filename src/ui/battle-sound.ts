// 理科たいせんの効果音。音のファイルは使わず、Web Audio でその場で鳴らす。はじめは消しておく
import { h } from './dom';

const KEY = 'science-quiz:battle-sound';

/** [高さ (Hz), はじまり (秒), 長さ (秒)] のならび */
type Note = [number, number, number];

const SOUNDS = {
  count: [[660, 0, 0.12]],
  start: [[660, 0, 0.1], [990, 0.1, 0.3]],
  pick: [[520, 0, 0.07]],
  low: [[880, 0, 0.06]],
  right: [[784, 0, 0.12], [1047, 0.12, 0.28]],
  wrong: [[330, 0, 0.16], [262, 0.16, 0.3]],
  hit: [[180, 0.45, 0.1], [120, 0.55, 0.2]],
  win: [[523, 0, 0.14], [659, 0.14, 0.14], [784, 0.28, 0.14], [1047, 0.42, 0.5]],
  end: [[523, 0, 0.16], [659, 0.16, 0.35]],
} satisfies Record<string, Note[]>;

let on = read();
let ctx: AudioContext | null = null;

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** ブラウザは、画面をさわるまで音を出させないので、ボタンをおしたときにも呼ぶ */
export function wakeSound(): void {
  if (!on || typeof AudioContext === 'undefined') return;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
}

export function play(name: keyof typeof SOUNDS): void {
  wakeSound();
  // まだ鳴らせないときにためると、あとでまとめて鳴ってしまうので、すてる
  if (!on || ctx?.state !== 'running') return;
  for (const [freq, at, length] of SOUNDS[name]) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + length + 0.02);
  }
}

/** 音を出す・消すのボタン */
export function soundButton(): HTMLElement {
  const label = () => (on ? '音 あり' : '音 なし');
  const btn = h(
    'button',
    {
      type: 'button',
      class: 'battle-sound',
      'aria-pressed': String(on),
      onclick: () => {
        on = !on;
        try {
          localStorage.setItem(KEY, on ? '1' : '0');
        } catch {
          /* この端末には残らない */
        }
        btn.textContent = label();
        btn.setAttribute('aria-pressed', String(on));
        if (!on) return;
        wakeSound();
        // 鳴らせるようになるまで少しかかることがある
        setTimeout(() => play('right'), 80);
      },
    },
    label(),
  );
  return btn;
}
