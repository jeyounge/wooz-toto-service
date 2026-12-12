import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBotBets as planV8, BOT_POLICY_V7 } from '../src/lib/proto/bot.js';
// v7까지의 고르는 기준으로 검증하는 테스트 (v8 마감 직전·2~4폴은 test/proto-v8.test.mjs)
const planBotBets = (gs, o = {}) => planV8(gs, { ...o, policy: { ...BOT_POLICY_V7, ...(o.policy || {}) } });
import { encodeDeepReason, parseDeepReason, applyDeep, normVerdict, legKey, legMeaning } from '../src/lib/proto/deep.js';

const NOW = Date.parse('2026-12-09T03:00:00Z'); // 수 12시 KST
let seq = 1000;
const g = (odds, prob) => { const id = ++seq; return { id, home: `H${id}`, away: `A${id}`, game_ts: new Date(NOW + 5 * 3600e3).toISOString(), result_idx: null, odds_w: odds, odds_d: 0, odds_l: 1.2, pred: { prob_source: 'espn', p_w: prob, p_d: 0, p_l: 1 - prob } }; };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('reason 인코딩: 요약 + 심층분석 JSON 왕복, 예전 reason은 deep null', () => {
  const r = encodeDeepReason('기본 · 2폴', { v: 1, matches: [{ key: 'a', form: '3승' }] });
  const p = parseDeepReason(r);
  assert.equal(p.summary, '기본 · 2폴'); assert.equal(p.deep.matches[0].form, '3승');
  assert.deepEqual(parseDeepReason('기본 · 2폴'), { summary: '기본 · 2폴', deep: null });
  assert.equal(parseDeepReason(null).summary, '');
});

test('normVerdict: 보정폭 ±8%p, 불리는 내리기만·유리는 올리기만·중립은 ±3%p', () => {
  assert.equal(normVerdict({ stance: '유리', delta: 0.2 }).delta, 0.08);
  assert.equal(normVerdict({ stance: '불리', delta: 0.05 }).delta, 0);
  assert.equal(normVerdict({ stance: '중립', delta: -0.07 }).delta, -0.03);
  assert.equal(normVerdict({ stance: '이상함' }).stance, '중립');
});

test('applyDeep: 보정 확률은 합 1 유지, 불리는 막는 집합에 들어간다', () => {
  const a = { id: 1, pred: { p_w: 0.5, p_d: 0.25, p_l: 0.25 } };
  const { games, blocked } = applyDeep([a], new Map([[legKey(1, 0), { stance: '유리', delta: 0.06 }], [legKey(1, 2), { stance: '불리', delta: 0 }]]));
  close(games[0].pred.p_w, 0.56); close(games[0].pred.p_w + games[0].pred.p_d + games[0].pred.p_l, 1);
  assert.ok(blocked.has('1:2')); assert.equal(a.pred.p_w, 0.5); // 원본 불변
});

test('planBotBets: blockedLegs에 든 레그는 후보에서 빠진다', () => {
  const x = g(1.7, 0.56), y = g(1.75, 0.55), z = g(1.72, 0.555);
  const all = planBotBets([x, y, z], { now: NOW });
  assert.equal(all.bets.length, 1);
  const used = all.bets[0].legs.map((l) => l.game_id);
  const out = planBotBets([x, y, z], { now: NOW, blockedLegs: new Set([`${used[0]}:0`]) });
  assert.ok(out.bets.every((b) => !b.legs.some((l) => l.game_id === used[0])));
});

test('홀짝(bet_type_id 9)은 일반·요청 칸 모두 후보에서 빠진다', () => {
  const x = { ...g(1.8, 0.56), bet_type_id: '9' }, y = { ...g(1.8, 0.56), bet_type_id: '9' }, z = g(1.72, 0.555), w = g(1.75, 0.55);
  const out = planBotBets([x, y, z, w], { now: NOW });
  assert.ok(out.bets.length >= 1);
  assert.ok(out.bets.every((b) => b.legs.every((l) => l.game_id !== x.id && l.game_id !== y.id)));
  assert.equal(planBotBets([x, y], { now: NOW }).bets.length, 0);
});

test('요청 칸(tag): 3~4폴·전액 예산·이름표 붙은 슬립끼리만 예산을 센다', () => {
  const gs = [g(1.5, 0.64), g(1.55, 0.62), g(1.6, 0.6), g(1.65, 0.58)];
  const M = { label: 'UCL 예외', stake: 10000, oddsMin: 3, oddsMax: 15, minProb: 0.05 };
  const policy = { tag: '요청 · UCL', fullCap: true, budget: 10000, minLegs: 3, maxLegs: 4, minEv: 0.7, modes: { normal: M, press: M, safe: M }, domestic: { stake: 10000, capShare: 0, minEv: 9 } };
  const out = planBotBets(gs, { now: NOW, policy });
  assert.equal(out.bets.length, 1);
  assert.ok(out.bets[0].legs.length >= 3 && out.bets[0].reason.startsWith('요청 · UCL · '));
  // 일반 칸이 이미 9만원을 써도 요청 칸 예산은 따로
  const prev = [{ stake: 90000, reason: '기본 · 2폴', legs: [] }];
  assert.equal(planBotBets(gs, { now: NOW, policy, prevBets: prev }).bets.length, 1);
  // 같은 요청 칸에서 이미 1만원을 썼으면 더 안 산다
  assert.equal(planBotBets(gs, { now: NOW, policy, prevBets: [{ stake: 10000, reason: '요청 · UCL · x', legs: [] }] }).bets.length, 0);
});

test('legMeaning: 1골 핸디 뜻풀이', () => {
  const m = { bet_type_id: '4', handi: -1, home: '나폴리', away: '브뤼허', bet_name: '축구 핸디캡', txt_w: '승', txt_d: '무', txt_l: '패' };
  assert.match(legMeaning(m, 2), /나폴리 못 이김/);
  assert.match(legMeaning({ ...m, handi: 1 }, 0), /나폴리 안 짐/);
});

test('deepRows: 캐시 → proto_deep 행 (이 회차 게임만, 산 레그는 bought)', async () => {
  const { deepRows } = await import('../src/lib/proto/deep.js');
  const cache = { k1: { key: 'k1', home: 'A', away: 'B', ts: 0, form: 'f', legs: [{ game_id: 1, pick_idx: 0, stance: '유리', delta: 0.05, why: 'w', odds: 1.8, prob: 0.5 }, { game_id: 9, pick_idx: 2, stance: '중립', delta: 0 }] } };
  const rows = deepRows(cache, { roundId: 7, gameIds: new Set([1]), bought: new Set(['1:0']), bot: 'claude-v7' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bought, true); assert.equal(rows[0].match.form, 'f'); assert.equal(rows[0].model_prob, 0.5); assert.equal(rows[0].round_id, 7);
});

test('deepStats: 판정별·배팅 여부별 적중률·예상·회수율 (미확정·특례 제외)', async () => {
  const { deepStats } = await import('../src/lib/proto/deep.js');
  const rows = [
    { stance: '유리', bought: true, pick_idx: 0, odds: 2, model_prob: 0.5, delta: 0.05, result_idx: 0 },
    { stance: '유리', bought: false, pick_idx: 1, odds: 4, model_prob: 0.25, delta: 0.02, result_idx: 0 },
    { stance: '불리', bought: false, pick_idx: 2, odds: 1.8, model_prob: 0.55, delta: -0.04, result_idx: 2 },
    { stance: '중립', bought: true, pick_idx: 0, odds: 1.5, model_prob: 0.66, delta: 0, result_idx: null },
    { stance: '중립', bought: false, pick_idx: 0, odds: 1.5, model_prob: 0.66, delta: 0, result_idx: 4 },
  ];
  const by = Object.fromEntries(deepStats(rows).map((r) => [r.key, r]));
  assert.equal(by['전체'].n, 5); assert.equal(by['전체'].settled, 3); assert.equal(by['전체'].hit, 2);
  close(by['유리'].rate, 0.5); close(by['유리'].exp, 0.375); close(by['유리'].adjExp, 0.41); close(by['유리'].roi, 1);
  close(by['불리'].roi, 1.8);
  assert.equal(by['중립'].settled, 0); assert.equal(by['중립'].rate, null);
  assert.equal(by['배팅함'].n, 2); assert.equal(by['배팅함'].settled, 1);
  assert.equal(by['배팅 안 함'].settled, 2);
});
