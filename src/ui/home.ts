import { dailyCategories, dailyQuestions } from '../core/daily';
import { jstDate } from '../core/date';
import { CATEGORY_LABEL, FIELDS, LEVELS, type Level } from '../core/quiz';
import { balance, currentStreak, isDone, loadAnswers, pruneOld, score } from '../core/storage';
import { battleAvailable } from '../cloud/config';
import { CARDS } from '../data/cards';
import { accountBox } from './account';
import { h, hanamaru } from './dom';
import { shiba, shibaAvatar } from './shiba';
import { dateLabel, HOWTO, LEVEL_LABEL, LEVEL_NOTE, REWARD } from './text';

/** 右の列を出す画面のはば (styles.css の .home と同じ値) */
const WIDE = '(min-width: 64rem)';

/** 方眼ノートのマスに「理」「科」と書いた、タイトルのかざり */
function crest(): HTMLElement {
  const cells = ['', '理', '', '観', '科', '学', '', '察', ''];
  return h(
    'div',
    { class: 'crest', 'aria-hidden': 'true' },
    ...cells.map((ch, i) => (ch ? h('span', { class: i === 4 ? 'crest-cell crest-cross' : 'crest-cell' }, ch) : h('span'))),
  );
}

/** 理科たいせんへの入口。ひとりで学ぶメニューとちがって、みんなで遊ぶものだとわかるよう、2 ひきの柴犬が向き合う看板にする */
function battleBanner(): HTMLElement {
  const fighter = (id: string, cls: string) => h('span', { class: `battle-fighter ${cls}` }, shibaAvatar(CARDS.find((c) => c.id === id)!.look));
  return h(
    'a',
    { class: 'battle-banner', href: '#/battle' },
    h('span', { class: 'battle-versus', 'aria-hidden': 'true' }, fighter('s12', 'is-left'), h('b', { class: 'battle-vs' }, 'VS'), fighter('s14', 'is-right')),
    h(
      'span',
      { class: 'battle-banner-text' },
      h('span', { class: 'battle-banner-tag' }, '2〜8人で あそぶ'),
      h('span', { class: 'battle-banner-title' }, '理科たいせん'),
      h('span', { class: 'battle-banner-note' }, 'ともだちと 点をきそう「きょうそう」と、みんなで ボスをたおす「きょうりょく」'),
    ),
    h('span', { class: 'battle-banner-go' }, 'たいせんする'),
  );
}

function levelCard(level: Level, today: string): HTMLElement {
  const questions = dailyQuestions(today, level);
  const answers = loadAnswers(today, level, questions);
  const done = isDone(today, level) && answers.length >= questions.length;
  const correct = score(questions, answers);
  const status = done
    ? `${questions.length}問中 ${correct}問 正解`
    : answers.length > 0
      ? `${answers.length}問目まで答えました`
      : `全部で${questions.length}問`;
  const action = done ? '見直す' : answers.length > 0 ? 'つづきから' : 'はじめる';
  return h(
    'section',
    { class: `daily level-${level}`, 'aria-labelledby': `level-${level}` },
    h(
      'div',
      { class: 'daily-text' },
      h('h2', { id: `level-${level}`, class: 'daily-level' }, LEVEL_LABEL[level]),
      h('p', { class: 'daily-note' }, LEVEL_NOTE[level]),
      h('p', { class: done ? 'daily-status daily-status-done' : 'daily-status' }, status),
    ),
    done && correct === questions.length ? hanamaru('hanamaru hanamaru-daily') : null,
    h('a', { class: 'btn btn-primary', href: `#/quiz/${level}` }, action),
  );
}

export function renderHome(root: HTMLElement): void {
  const today = jstDate();
  pruneOld(today);
  const streak = currentStreak(today);
  const todays = new Set(dailyCategories(today));

  root.replaceChildren(
    h(
      'main',
      { class: 'home' },
      h(
        'div',
        { class: 'home-main' },
        h(
          'header',
          { class: 'hero' },
          crest(),
          h(
            'div',
            { class: 'hero-text' },
            h('h1', { class: 'brand' }, 'まいにち理科ノート'),
            h('p', { class: 'lead' }, '中学受験に出るような理科の問題を、毎日10問。'),
          ),
          shiba(),
        ),
        h(
          'section',
          { class: 'today', 'aria-labelledby': 'today-title' },
          h('h2', { id: 'today-title' }, '今日のチャレンジ'),
          h('p', { class: 'daily-date' }, dateLabel(today)),
          h('p', { class: 'section-note' }, streak > 1 ? `${streak}日つづけて、とき終えています。その調子！` : '自分の学年をえらぼう。ほかの学年にちょうせんしてもOK。'),
        ),
        h('div', { class: 'levels' }, ...LEVELS.map((level) => levelCard(level, today))),
        // スタンプカードと柴犬カードは、それぞれのページで見る
        h(
          'nav',
          { class: 'reward-links', 'aria-label': REWARD.rewardLinks },
          h('p', { class: 'points' }, h('span', { class: 'points-label' }, REWARD.pointsLabel), h('b', { class: 'points-num' }, REWARD.points(balance()))),
          h(
            'div',
            { class: 'reward-buttons' },
            h('a', { class: 'btn', href: '#/stamps' }, REWARD.stampTitle),
            h('a', { class: 'btn', href: '#/cards' }, REWARD.cardsTitle),
          ),
        ),
        h(
          'a',
          { class: 'learn-link', href: '#/learn' },
          h('span', { class: 'learn-title' }, '図で学ぶ しくみ'),
          h('span', { class: 'learn-note' }, 'てこ・ふりこ・回路、血液や消化、もののあたたまり方、植物のはたらき、発電所などを、図を動かして学ぼう'),
        ),
        // Realtime Database の設定があるビルドだけ
        battleAvailable
          ? battleBanner()
          : null,
      ),
      h(
        'aside',
        { class: 'home-side' },
        accountBox(),
        h(
          'section',
          { class: 'fields', 'aria-labelledby': 'fields-title' },
          h('h2', { id: 'fields-title' }, '出題される分野'),
          h('p', { class: 'fields-note' }, h('span', { class: 'chip chip-today' }, '色つき'), ' が、今日のチャレンジに出る分野です。'),
          ...FIELDS.map((f) =>
            h(
              'div',
              { class: 'field-group' },
              h('h3', { class: 'field-title' }, f.name),
              h(
                'ul',
                { class: 'chips' },
                ...f.categories.map((c) =>
                  todays.has(c)
                    ? h('li', { class: 'chip chip-today' }, CATEGORY_LABEL[c], h('span', { class: 'sr-only' }, '（今日出る）'))
                    : h('li', { class: 'chip chip-off' }, CATEGORY_LABEL[c]),
                ),
              ),
            ),
          ),
        ),
        h(
          'details',
          // 広い画面では場所があるので、はじめから開いておく
          { class: 'howto', open: matchMedia(WIDE).matches },
          h('summary', {}, 'あそびかた'),
          h('ul', {}, ...HOWTO.map((item) => h('li', {}, item))),
        ),
      ),
    ),
  );
}
