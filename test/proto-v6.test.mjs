import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBotBets as planV8, BOT_POLICY_V7, soccerGuardReason, BOT_ID } from '../src/lib/proto/bot.js';
// v7까지의 고르는 기준으로 검증하는 테스트 (v8 마감 직전·2~4폴은 test/proto-v8.test.mjs)
const planBotBets = (gs, o = {}) => planV8(gs, { ...o, policy: { ...BOT_POLICY_V7, ...(o.policy || {}) } });

// 수요일 12시 KST (주말 오프라인 칸 없음, 마감 소진 시각 아님)
const NOW = Date.parse('2026-12-09T03:00:00Z');
let seq = 0;
const base = (extra) => ({ id: ++seq, home: `H${seq}`, away: `A${seq}`, game_ts: new Date(NOW + 5 * 3600e3).toISOString(), result_idx: null, ...extra });
/** 일반 승패형(무 없음): 승(0) 선택지가 odds·prob */
const g = (odds, prob) => base({ odds_w: odds, odds_d: 0, odds_l: 1.2, pred: { prob_source: 'espn', p_w: prob, p_d: 0, p_l: 1 - prob } });
/** 축구 1골 핸디: handi −1이면 홈이 강팀. p = [강팀2골, 1골차, 약자쪽] 순서를 선택지(승무패)에 맞춰 넣는다 */
const hc = (handi, odds, p) => base({ sport_code: 'SC', bet_type_id: '4', handi, odds_w: odds[0], odds_d: odds[1], odds_l: odds[2], pred: { prob_source: 'espn', p_w: p[0], p_d: p[1], p_l: p[2] } });

test('BOT_ID (v9 = v8.1 + 심층분석 기록 전용 · 1골 핸디 분할 반반)', () => assert.equal(BOT_ID, 'claude-v9'));

test('soccerGuardReason: 핸패 확률 55% 이상·강팀 2골 차는 막고, 55% 미만 핸패·1골 차·다른 종목은 통과', () => {
  const m = hc(-1, [3.6, 3.7, 1.63], [0.2, 0.2, 0.6]);
  assert.equal(soccerGuardReason({ game: m, pick_idx: 2, prob: 0.6 }), 'weak');     // 홈 −1 패 = 강팀 못 이김
  assert.equal(soccerGuardReason({ game: m, pick_idx: 2, prob: 0.5 }), null);
  assert.equal(soccerGuardReason({ game: m, pick_idx: 0, prob: 0.2 }), 'strong2');  // 홈 −1 승 = 강팀 2골 차+
  assert.equal(soccerGuardReason({ game: m, pick_idx: 1, prob: 0.2 }), null);       // 1골 차
  const away = hc(1, [1.5, 3.9, 4.0], [0.62, 0.2, 0.18]);                            // 홈 +1 → 원정이 강팀
  assert.equal(soccerGuardReason({ game: away, pick_idx: 0, prob: 0.62 }), 'weak'); // 홈 +1 승 = 약팀 안 짐
  assert.equal(soccerGuardReason({ game: away, pick_idx: 2, prob: 0.18 }), 'strong2');
  assert.equal(soccerGuardReason({ game: { ...m, sport_code: 'BK' }, pick_idx: 2, prob: 0.6 }), null);
  assert.equal(soccerGuardReason({ game: m, pick_idx: 2, prob: 0.6 }, null), null);  // 가드 끔
});

test('planBotBets v6: 고확률 핸패는 EV가 높아도 사지 않는다', () => {
  const weak = hc(-1, [3.6, 3.7, 1.7], [0.15, 0.25, 0.6]); // 핸패 1.7 × 60% = EV 1.02
  const other = g(1.8, 0.55);
  assert.equal(planBotBets([weak, other], { now: NOW }).bets.length, 0);
  // 가드를 끄면(v5) 산다
  assert.equal(planBotBets([weak, other], { now: NOW, policy: { soccerGuard: null } }).bets.length, 1);
});

test('planBotBets v6: 직전 슬립이 적중이어도 기본 모드(2만원, 배당 2.0~3.5) 그대로', () => {
  const done = { home: 'x', away: 'y', game_ts: new Date(NOW - 3 * 3600e3).toISOString(), result_idx: 0 };
  const prev = [{ stake: 20000, total_odds: 2.5, legs: [{ pick_idx: 0, odds: 1.6, game: done }] }];
  const out = planBotBets([g(1.7, 0.56), g(1.75, 0.55)], { now: NOW, prevBets: prev });
  assert.equal(out.mode, 'normal');
  assert.equal(out.bets.length, 1);
  assert.equal(out.bets[0].stake, 20000);
});

test('planBotBets v6: 22시에도 기준을 낮추지 않는다 (EV 0.84 슬립은 안 산다)', () => {
  const last = Date.parse('2026-12-09T13:10:00Z'); // 22:10 KST
  const mk = (odds, prob) => ({ ...g(odds, prob), game_ts: new Date(last + 5 * 3600e3).toISOString() });
  const out = planBotBets([mk(1.5, 0.6), mk(1.65, 0.56)], { now: last });
  assert.equal(out.lastCall, true);
  assert.equal(out.bets.length, 0);
});

test('요청 예외 슬립(reason "요청 · …")은 회차 예산에서 빠지고, 그 경기만 다시 안 산다', async () => {
  const { isRequestBet } = await import('../src/lib/proto/bot.js');
  assert.equal(isRequestBet({ reason: '요청 · UCL 예외 · 3폴' }), true);
  assert.equal(isRequestBet({ reason: '기본 · 2폴' }), false);
});
