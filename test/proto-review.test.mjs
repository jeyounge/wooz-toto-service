import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewBets, reviewInsights, legMarket, oddsBand, legOddsBand, closingProb } from '../src/lib/proto/review.js';
import { oneGoalShareBlend } from '../src/lib/proto/predict.js';
import { errorKind } from '../scripts/lib/notify.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const G = (id, result_idx, extra = {}) => ({ id, sport_code: 'SC', bet_type_id: '1', txt_w: '승', txt_d: '무', txt_l: '패', result_idx, ...extra });
const L = (game, pick_idx, odds, model_prob) => ({ game_id: game.id, pick_idx, odds, model_prob, game });

test('legMarket·구간: 종목+마켓+선택, 전반전 구분', () => {
  assert.equal(legMarket(G(1, 0), 1), '축구 승무패 무');
  assert.equal(legMarket({ ...G(1, 0), bet_type_id: '4', bet_name: '축구 전반 핸디캡' }, 2), '축구 정수핸디 전반 패');
  assert.equal(oddsBand(3.5), '3.0~4.0'); assert.equal(oddsBand(1.9), '2.0 미만'); assert.equal(oddsBand(6), '6.0 이상');
  assert.equal(legOddsBand(1.29), '1.30 미만'); assert.equal(legOddsBand(1.8), '1.80~2.20');
});

test('closingProb: game.pred 또는 game.preds[0]의 선택지 확률', () => {
  assert.equal(closingProb({ pred: { p_w: 0.5, p_d: 0.3, p_l: 0.2 } }, 1), 0.3);
  assert.equal(closingProb({ preds: [{ p_w: 0.5, p_d: 0.3, p_l: 0.2 }] }, 2), 0.2);
  assert.equal(closingProb({}, 0), null);
});

test('reviewBets: 폴더 수·배당 구간·레그 적중 vs 모델·단폴 회수·마감 확률 변화·따라 사기', () => {
  const a = G(1, 0, { pred: { p_w: 0.5, p_d: 0.3, p_l: 0.2 } }); // 마감 0.5 (산 시점 0.55 → −5%p)
  const b = G(2, 2, { pred: { p_w: 0.3, p_d: 0.3, p_l: 0.4 } });
  const c = G(3, 0); const d = G(4, 0); const e = G(5, null);
  const bets = [
    { stake: 10000, total_odds: 2.9, model_prob: 0.3, legs: [L(a, 0, 1.6, 0.55), L(b, 0, 1.8, 0.5)] }, // 낙첨 (b 오답)
    { stake: 10000, total_odds: 3.2, model_prob: 0.3, legs: [L(c, 0, 1.6, 0.6), L(d, 0, 2.0, 0.5)] },  // 적중 32000
    { stake: 10000, total_odds: 9.0, model_prob: 0.1, legs: [L(a, 0, 1.6, 0.55), L(b, 2, 1.9, 0.45), L(c, 0, 1.6, 0.6), L(e, 0, 1.9, 0.5)] }, // 대기
  ];
  const r = reviewBets(bets, { botSigs: new Set(['3:0,4:0']), botLegKeys: new Set(['1:0']) });
  assert.equal(r.total.settled, 2); assert.equal(r.total.won, 1); assert.equal(r.total.profit, 12000);
  assert.deepEqual(r.byLegs.map((x) => [x.key, x.n]), [['2폴', 2], ['4폴+', 1]]);
  assert.deepEqual(r.byOdds.map((x) => x.key), ['2.5~3.0', '3.0~4.0', '6.0 이상']);
  // 확정 레그: a✓ b✗ c✓ d✓ (2장) + a✓ b✓ c✓ (대기 슬립의 확정 레그) = 7레그 6적중
  assert.equal(r.legs.n, 7); assert.equal(r.legs.hit, 6);
  const mk = r.byMarket.find((x) => x.key === '축구 승무패 승');
  assert.equal(mk.n, 6); assert.equal(mk.hit, 5);
  close(mk.singleReturn, (1.6 + 1.6 + 2.0 + 1.6 + 1.6) / 6);
  // 마감 확률 변화: a 두 번(−5%p), b 승 0.5→0.3(−20%p), b 패 0.45→0.4(−5%p)
  assert.equal(r.clv.n, 4); close(r.clv.avg, (-0.05 - 0.2 - 0.05 - 0.05) / 4);
  assert.equal(r.clv.downShare, 1);
  assert.deepEqual(r.byCopy.map((x) => x.key), ['Claude 슬립 그대로', 'Claude 레그 일부']);
});

test('reviewInsights: 4폴+가 5장 넘게 쌓이면 환급률 곱 경고, 표본이 작으면 말하지 않음', () => {
  const g = (id, res) => G(id, res);
  const four = Array.from({ length: 6 }, (_, i) => ({ stake: 10000, total_odds: 8, model_prob: 0.08,
    legs: [L(g(10 + i * 4, 0), 0, 1.7, 0.55), L(g(11 + i * 4, 0), 0, 1.7, 0.55), L(g(12 + i * 4, 0), 0, 1.7, 0.55), L(g(13 + i * 4, 2), 0, 1.7, 0.55)] }));
  const out = reviewInsights(reviewBets(four), '나');
  assert.ok(out.some((s) => s.startsWith('4폴 이상 6장')));
  assert.deepEqual(reviewInsights(reviewBets([]), '나'), []);
});

test('oneGoalShareBlend: 실측식과 국내 비율 반반', () => {
  close(oneGoalShareBlend(0.5, 0.3), (0.575 + 0.3) / 2);
});

test('errorKind: claude -p 실패 JSON의 result(Not logged in)를 로그인 만료로 본다', () => {
  assert.equal(errorKind('claude -p 종료 코드 1: Not logged in · Please run /login'), 'login');
  assert.equal(errorKind('claude -p 종료 코드 1: Claude AI usage limit reached'), 'limit');
});

test('slipWarnings: 4폴+ 환급률 곱 경고 · 기대 0.8 미만 · 약한 레그', async () => {
  const { slipWarnings } = await import('../src/lib/proto/review.js');
  const leg = (odds, p) => ({ odds, model_prob: p });
  assert.deepEqual(slipWarnings([leg(1.8, 0.53), leg(1.9, 0.5)], 0.95 * 0.95), []);
  const w4 = slipWarnings([leg(1.8, 0.5), leg(1.8, 0.5), leg(1.8, 0.5), leg(1.8, 0.5)], 0.656);
  assert.equal(w4.length, 2); assert.match(w4[0], /^4폴: .*0\.60/); assert.match(w4[1], /기대 회수율 0\.66/);
  assert.match(slipWarnings([leg(1.8, 0.53), leg(1.5, 0.55)], 0.79 + 0.02)[0], /기대 0\.85 미만 게임 1개/);
});
