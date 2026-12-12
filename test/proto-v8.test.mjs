import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBotBets, buyDeadline, deepScanLegs, BOT_POLICY_V7 } from '../src/lib/proto/bot.js';

const K = (s) => Date.parse(`${s}+09:00`); // KST 문자열 → ms
const NOW = K('2026-12-12T18:05:00');      // 토 18:05 KST (배치 시각)
let seq = 0;
const g = (odds, prob, ts = NOW + 2.5 * 3600e3) => { const id = ++seq; return { id, home: `H${id}`, away: `A${id}`, game_ts: new Date(ts).toISOString(), result_idx: null, odds_w: odds, odds_d: 0, odds_l: 1.2, pred: { prob_source: 'espn', p_w: prob, p_d: 0, p_l: 1 - prob } }; };
const v7 = (gs, o = {}) => planBotBets(gs, { ...o, policy: { ...BOT_POLICY_V7, ...(o.policy || {}) } });

test('buyDeadline: 킥오프 30분 전, 23~06시면 직전 23시', () => {
  assert.equal(buyDeadline(K('2026-12-12T17:40:00')), K('2026-12-12T17:10:00'));
  assert.equal(buyDeadline(K('2026-12-13T05:00:00')), K('2026-12-12T23:00:00')); // 새벽 경기 → 전날 23시
  assert.equal(buyDeadline(K('2026-12-12T23:30:00')), K('2026-12-12T23:00:00'));
  assert.equal(buyDeadline(K('2026-12-13T06:30:00')), K('2026-12-12T23:00:00')); // 06:00 마감은 06:05 배치로 못 산다
  assert.equal(buyDeadline(K('2026-12-13T07:00:00')), K('2026-12-13T06:30:00'));
});

test('v8.1 구매 창: 구매 마감 3시간 전 ~ 1시간 전에만 산다 (v7은 24시간 안이면 아무 때나)', () => {
  const ts = K('2026-12-12T20:00:00'); // 마감 19:30 → 16:30 ~ 18:30
  const gs = [g(1.75, 0.55, ts), g(1.72, 0.56, ts)];
  assert.equal(planBotBets(gs, { now: K('2026-12-12T10:05:00') }).bets.length, 0);
  assert.equal(v7(gs, { now: K('2026-12-12T10:05:00') }).bets.length, 1);
  assert.equal(planBotBets(gs, { now: K('2026-12-12T18:05:00') }).bets.length, 1);
  assert.equal(planBotBets(gs, { now: K('2026-12-12T19:05:00') }).bets.length, 0); // 마감 1시간 안 — 사용자가 따라 살 시간
});

test('v8.1 새벽 경기는 전날 20·21시 배치에서만 산다 (22시는 23시 마감까지 1시간이 안 남음)', () => {
  const ts = K('2026-12-13T04:30:00');
  const gs = [g(1.75, 0.55, ts), g(1.72, 0.56, ts)];
  assert.equal(planBotBets(gs, { now: K('2026-12-12T15:05:00') }).bets.length, 0);
  assert.equal(planBotBets(gs, { now: K('2026-12-12T21:05:00') }).bets.length, 1);
  assert.equal(planBotBets(gs, { now: K('2026-12-12T22:05:00') }).bets.length, 0);
});

test('v8.1 deepScanLegs: 마감 6시간 전부터 EV 상위 경기를 미리 분석 후보로 (살 슬립이 없어도)', () => {
  const soon = g(1.9, 0.5, K('2026-12-12T22:00:00'));   // 마감 21:30 → 15:30부터 분석
  const later = g(1.9, 0.52, K('2026-12-13T12:00:00')); // 마감 11:30 → 내일 05:30부터
  const pad = g(1.1, 0.9, K('2026-12-12T22:00:00'));    // 레그 배당 하한 미만
  const legs = deepScanLegs([soon, later, pad], { now: K('2026-12-12T16:05:00') });
  assert.deepEqual(legs.map((l) => l.game.id), [soon.id]);
  assert.equal(planBotBets([soon, later, pad], { now: K('2026-12-12T16:05:00') }).bets.length, 0);
  const many = Array.from({ length: 12 }, (_, i) => g(1.9, 0.5 + i * 0.001, K('2026-12-12T22:00:00')));
  assert.equal(new Set(deepScanLegs(many, { now: K('2026-12-12T16:05:00'), maxMatches: 8 }).map((l) => l.game.id)).size, 8);
});

test('v8 요청 칸은 마감 직전 제한 없이 지금 산다', () => {
  const ts = K('2026-12-12T23:30:00');
  const M = { label: '2폴', stake: 10000, oddsMin: 2, oddsMax: 15, minProb: 0.05 };
  const policy = { tag: '요청 · X', fullCap: true, budget: 10000, minGeoEv: null, minEv: 0.7, modes: { normal: M, press: M, safe: M }, domestic: { stake: 10000, capShare: 0, minEv: 9 } };
  assert.equal(planBotBets([g(1.75, 0.55, ts), g(1.72, 0.56, ts)], { now: K('2026-12-12T09:05:00'), policy }).bets.length, 1);
});

test('v8 레그당 EV 정렬: 고확률 레그 3폴이 약한 2폴보다 먼저 (v7은 슬립 EV라 늘 2폴)', () => {
  // 강 1.3(74.5%, 레그 EV 0.969)끼리 2폴은 1.7배라 기준 미달. 강+약(1.6, 59.5%) 2폴은 슬립 EV 0.931로 강 3폴(0.910)보다 높지만
  // 레그당 EV는 0.965 < 0.969 → v8은 고확률 레그를 묶은 3폴 이상을, v7은 2폴을 먼저 산다
  const strong = [g(1.3, 0.745), g(1.3, 0.745), g(1.3, 0.745)];
  const weak = [g(1.6, 0.595), g(1.6, 0.595)];
  const first = planBotBets([...strong, ...weak], { now: NOW }).bets[0];
  assert.ok(first.legs.length >= 3, first.reason);
  assert.ok(first.legs.every((l) => l.model_prob >= 0.5));
  assert.equal(v7([...strong, ...weak], { now: NOW }).bets[0].legs.length, 2);
});

test('v8 3폴 이상은 모든 레그 확률 50% 이상', () => {
  const out = planBotBets([g(1.35, 0.72), g(1.35, 0.72), g(2.1, 0.46)], { now: NOW });
  assert.ok(out.bets.every((b) => b.legs.length === 2));
});

test('v8 배당 1.25 미만 레그(극정배 패딩)는 안 쓴다', () => {
  const pad = g(1.1, 0.88), x = g(1.9, 0.5), y = g(2.0, 0.48);
  const out = planBotBets([pad, x, y], { now: NOW });
  assert.ok(out.bets.length >= 1 && out.bets.every((b) => b.legs.every((l) => l.game_id !== pad.id)));
  assert.equal(planBotBets([pad, g(1.9, 0.5)], { now: NOW }).bets.length, 0);
});

test('v8 조합 배당 2.0 미만은 안 산다', () => {
  assert.equal(planBotBets([g(1.3, 0.76), g(1.3, 0.76)], { now: NOW }).bets.length, 0);
});
