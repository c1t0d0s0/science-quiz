// 理科たいせんの協力モードで、みんなでたおすボスの絵 (たて 120 × よこ 120 の中にかく SVG)
import { hashString } from '../core/rng';
import { h } from './dom';

const LINE = '#33261d';

interface Boss {
  name: string;
  body: string;
}

const outline = `stroke="${LINE}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"`;

const BOSSES: Boss[] = [
  {
    name: 'もやもや雲',
    body: `<path fill="#8b8fb8" ${outline} d="M28 96C10 96 6 76 20 68C12 50 30 36 44 44C50 24 80 24 84 46C102 42 112 60 102 72C114 82 104 98 90 96Z"/><path fill="#ffe36e" ${outline} d="M44 98L34 112H44L40 119L56 106H46L52 98ZM84 98L76 110H84L81 117L96 104H87L92 98Z"/>`,
  },
  {
    name: 'ふんか大王',
    body: `<path fill="#f0894a" ${outline} d="M46 34C40 20 52 18 52 6C62 12 60 20 66 22C70 14 78 16 78 8C86 20 78 26 76 34Z"/><path fill="#a5694a" ${outline} d="M44 32H78L112 108H8Z"/><path fill="#e0563f" ${outline} d="M44 32H78L84 46C78 54 74 42 68 50C62 60 56 44 50 50C44 54 40 48 38 46Z"/>`,
  },
  {
    name: 'じしゃくロボ',
    body: `<path fill="none" ${outline} d="M60 24V12"/><circle cx="60" cy="9" r="5" fill="#ffe36e" ${outline}/><rect x="22" y="24" width="76" height="76" rx="12" fill="#7fb3c8" ${outline}/><path fill="#d63c2c" ${outline} d="M22 48H6V66H22ZM98 48H114V66H98Z"/><path fill="#eef1f4" ${outline} d="M6 48H12V66H6ZM108 48H114V66H108Z"/><path fill="#5d8ea3" ${outline} d="M34 100H50V112H34ZM70 100H86V112H70Z"/>`,
  },
];

/** 顔。元気なときはつり目、へるとあせをかき、たおすと目を回す */
function face(left: number): string {
  if (left <= 0)
    return `<g fill="none" ${outline}><path d="M38 60L50 72M50 60L38 72M70 60L82 72M82 60L70 72M50 88Q55 82 60 88T70 88"/></g>`;
  const brows = left > 0.5 ? 'M36 56L52 62M84 56L68 62' : 'M36 62L52 57M84 62L68 57';
  const mouth = left > 0.5 ? 'M46 86Q60 78 74 86' : 'M50 88Q60 82 70 88';
  const sweat = left > 0.5 ? '' : `<path fill="#9cc9e8" ${outline} d="M94 50C88 60 100 62 97 54Z"/>`;
  return `<g ${outline}><circle cx="45" cy="69" r="6.5" fill="#fff"/><circle cx="75" cy="69" r="6.5" fill="#fff"/><path fill="none" d="${brows}${mouth}"/></g><circle cx="46" cy="70" r="2.6" fill="${LINE}"/><circle cx="74" cy="70" r="2.6" fill="${LINE}"/>${sweat}`;
}

/** この回のボス (部屋の種で決まるので、全員の画面で同じ) */
const bossOf = (seed: string): Boss => BOSSES[hashString(`boss:${seed}`) % BOSSES.length];

export const bossName = (seed: string): string => bossOf(seed).name;

/** left は、のこりの体力の割合 (0〜1)。hit なら、ダメージを受けたときの動きをつける */
export function bossFigure(seed: string, left: number, hit: boolean): HTMLElement {
  const boss = bossOf(seed);
  const el = h('span', { class: `boss-figure${hit ? ' is-hit' : ''}${left <= 0 ? ' is-down' : ''}`, 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 120 122">${boss.body}${face(left)}</svg>`;
  return el;
}
