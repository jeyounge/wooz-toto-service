import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mainLineLeg, mainLineLegs, mainLinePairs, mainDeadline, planMainBets, mainScanLegs, isMainBet, MAIN_TAG, MAIN_BOT_ID } from '../src/lib/proto/mainline.js';
import { STRATEGIES } from '../src/lib/proto/analysis.js';

const KST = (s) => new Date(`${s}+09:00`).getTime();
const iso = (s) => new Date(KST(s)).toISOString();
let seq = 1;
/** 게임 하나: odds·probs = [승, 무, 패] (무 없으면 null) */
const G = (home, ts, odds, probs, extra = {}) => ({
  id: seq++, sport_code: 'BK', league_short: 'NBA', home, away: `${home}원정`, game_ts: iso(ts), bet_type_id: '2', bet_name: '농구 승패',
  txt_w: '승', txt_d: null, txt_l: '패', odds_w: odds[0], odds_d: odds[1], odds_l: odds[2], result_idx: null,
  pred: { p_w: probs[0], p_d: probs[1], p_l: probs[2], prob_source: 'espn' }, ...extra,
});
const NOW = KST('2026-12-22T21:00');
const SALE_END = iso('2026-12-22T23:00');

test('mainLineLeg: 정배(확률 최고) · 배당 1.35~2.10 · 기대값 0.90+ · 해외 확률만', () => {
  const g = G('워싱턴', '2026-12-23T09:00', [1.87, null, 1.66], [0.508, 0, 0.492]);
  const l = mainLineLeg(g);
  assert.equal(l.pick_idx, 0); assert.ok(Math.abs(l.ev - 1.87 * 0.508) < 1e-9);
  // 확률 낮은 쪽이 기대값이 높아도 정배(확률 높은 쪽)만 본다
  assert.equal(mainLineLeg(G('a', '2026-12-23T09:00', [1.45, null, 2.9], [0.6, 0, 0.4])), null); // 정배 EV 0.90 미만 → 없음 (역배 EV 1.16이어도)
  assert.equal(mainLineLeg(G('b', '2026-12-23T09:00', [1.3, null, 3.5], [0.75, 0, 0.25])), null); // 배당 1.35 미만
  assert.equal(mainLineLeg(G('c', '2026-12-23T09:00', [2.2, 3.2, 3.0], [0.44, 0.27, 0.29], { bet_type_id: '1' })), null); // 배당 2.10 초과
  assert.equal(mainLineLeg({ ...g, pred: { ...g.pred, prob_source: 'domestic' } }), null); // 국내 배당만
  assert.equal(mainLineLeg({ ...g, bet_type_id: '9' }), null); // 홀짝
  assert.equal(mainLineLeg({ ...g, bet_type_id: '1', bet_name: '축구 전반 승무패' }), null); // 전반
  // 확률 동률(언오버 50:50)이면 기대값 높은 쪽
  const ou = G('d', '2026-12-23T09:00', [1.74, null, 1.82], [0.5, 0, 0.5], { bet_type_id: '7' });
  assert.equal(mainLineLeg(ou).pick_idx, 2);
});

test('mainLineLegs: 경기당 1개(기대값 최고) · 킥오프 30분 전까지 · 막힌 레그 제외', () => {
  const ml = G('워싱턴', '2026-12-23T09:00', [1.87, null, 1.66], [0.508, 0, 0.492]);
  const h = { ...G('워싱턴', '2026-12-23T09:00', [1.76, null, 1.76], [0.584, 0, 0.416]), bet_type_id: '5', bet_name: '농구 핸디캡' };
  const soon = G('곧시작', '2026-12-22T21:20', [1.8, null, 1.9], [0.55, 0, 0.45]);
  const legs = mainLineLegs([ml, h, soon], { now: NOW });
  assert.equal(legs.length, 1); assert.equal(legs[0].game.id, h.id); // 같은 경기 핸디 EV 1.03 > 승패 0.95, 21:20 경기는 30분 안이라 제외
  const legs2 = mainLineLegs([ml, h], { now: NOW, blockedLegs: new Set([`${h.id}:0`]) });
  assert.equal(legs2[0].game.id, ml.id); // 핸디가 '불리'면 같은 경기 승패로
});

test('mainLinePairs: 다른 경기끼리 · 조합 배당 2.2~3.6(베트맨 올림) · 기대값 순', () => {
  const a = mainLineLeg(G('a', '2026-12-23T09:00', [1.76, null, 1.76], [0.584, 0, 0.416]));
  const b = mainLineLeg(G('b', '2026-12-23T10:00', [1.76, null, 1.76], [0.52, 0, 0.48]));
  const c = mainLineLeg(G('c', '2026-12-23T11:00', [1.4, null, 2.6], [0.68, 0, 0.32]));
  const ps = mainLinePairs([a, b, c]);
  // a×c 2.5배 EV 0.993 · a×b 3.1배(1.76×1.76=3.0976→3.1) 0.941 · b×c 2.5배(1.76×1.4=2.464→2.5) 0.884
  assert.deepEqual(ps.map((p) => p.odds), [2.5, 3.1, 2.5]);
  assert.deepEqual(ps[0].legs.map((l) => l.game.home), ['a', 'c']);
  assert.ok(ps.every((p, i) => i === 0 || ps[i - 1].ev >= p.ev - 0.005));
  const d = mainLineLeg(G('d', '2026-12-23T11:00', [2.05, null, 1.7], [0.47, 0, 0.53]));
  const e = mainLineLeg(G('e', '2026-12-23T11:00', [2.0, null, 1.75], [0.46, 0, 0.54]));
  assert.equal(mainLinePairs([c, { ...c, key: 'x' }]).length, 0); // 1.4×1.4=1.96 < 2.2
  assert.equal(mainLinePairs([d, { ...d }]).length, 0); // 같은 경기끼리는 안 묶음
  assert.equal(mainLinePairs([d, e])[0].odds, 3.0); // 1.7×1.75=2.975 → 3.0
});

test('mainDeadline: 게임 마감과 회차 발매 마감 중 이른 쪽', () => {
  // 09:00 킥오프 → 게임 마감 08:30. 회차가 전날 23시에 끝나면 23시
  assert.equal(mainDeadline(iso('2026-12-23T09:00')), KST('2026-12-23T08:30'));
  assert.equal(mainDeadline(iso('2026-12-23T09:00'), SALE_END), KST('2026-12-22T23:00'));
  // 새벽 05:00 킥오프 → 전날 23시 (bot.js 규칙)
  assert.equal(mainDeadline(iso('2026-12-23T05:00')), KST('2026-12-22T23:00'));
});

test('planMainBets: 구매 창(마감 3~1시간 전) · 회차 마감 반영 · 자기 슬립만 중복·예산', () => {
  const games = [
    G('워싱턴', '2026-12-23T09:00', [1.76, null, 1.76], [0.584, 0, 0.416]),
    G('오클', '2026-12-23T10:00', [1.76, null, 1.76], [0.52, 0, 0.48]),
    G('골스', '2026-12-23T12:30', [1.78, null, 1.74], [0.503, 0, 0.497]), // 정배 EV 0.895 → 후보 아님
  ];
  // 회차 마감 23시 → 구매 창 20~22시. 21시에 산다
  const p = planMainBets(games, { now: NOW, saleEndTs: SALE_END });
  assert.equal(p.candidates.length, 2); assert.equal(p.bets.length, 1);
  assert.equal(p.bets[0].total_odds, 3.1); assert.equal(p.bets[0].stake, 10000);
  assert.ok(p.bets[0].reason.startsWith(MAIN_TAG)); assert.ok(p.bets[0].reason.includes(MAIN_BOT_ID)); assert.ok(isMainBet(p.bets[0]));
  // 회차 마감을 모르면 게임 마감(다음 날 08:30 등) 기준이라 21시는 창 밖
  assert.equal(planMainBets(games, { now: NOW }).bets.length, 0);
  // 22:30은 마감 1시간 전을 넘김 → 안 삼. anyTime이면 삼
  assert.equal(planMainBets(games, { now: KST('2026-12-22T22:30'), saleEndTs: SALE_END }).bets.length, 0);
  assert.equal(planMainBets(games, { now: KST('2026-12-22T22:30'), saleEndTs: SALE_END, anyTime: true }).bets.length, 1);
  // 23시 이후는 구매 시간 아님
  assert.equal(planMainBets(games, { now: KST('2026-12-22T23:30'), saleEndTs: SALE_END }).closed, true);
  // 이미 산 메인 라인 슬립의 경기는 다시 안 삼 → 남은 1경기로는 2폴이 안 됨
  const prev = [{ stake: 10000, reason: `${MAIN_TAG} · …`, legs: [{ game: games[0] }, { game: games[1] }] }];
  const p2 = planMainBets(games, { now: NOW, saleEndTs: SALE_END, prevBets: prev });
  assert.equal(p2.spent, 10000); assert.equal(p2.bets.length, 0);
  // 예산이 다 찼으면 안 삼
  const full = Array.from({ length: 10 }, () => ({ stake: 10000, reason: MAIN_TAG, legs: [] }));
  assert.equal(planMainBets(games, { now: NOW, saleEndTs: SALE_END, prevBets: full }).bets.length, 0);
});

test('mainScanLegs: 구매 마감 6시간 전부터 미리 분석할 후보', () => {
  const games = [G('워싱턴', '2026-12-23T09:00', [1.76, null, 1.76], [0.584, 0, 0.416])];
  assert.equal(mainScanLegs(games, { now: KST('2026-12-22T17:30'), saleEndTs: SALE_END }).length, 1); // 23시 마감 − 6h = 17시부터
  assert.equal(mainScanLegs(games, { now: KST('2026-12-22T16:30'), saleEndTs: SALE_END }).length, 0);
});

test('전략 장부: 메인 라인 정배 전략이 mainLineLeg와 같은 선택지를 고른다', () => {
  const fn = STRATEGIES['메인 라인 · 정배 EV≥0.90 · 1.35~2.10'];
  assert.ok(fn);
  const g = G('워싱턴', '2026-12-23T09:00', [1.87, null, 1.66], [0.508, 0, 0.492]);
  assert.equal(fn(g, g.pred), 0);
  const bad = G('a', '2026-12-23T09:00', [1.45, null, 2.9], [0.6, 0, 0.4]);
  assert.equal(fn(bad, bad.pred), null);
});
