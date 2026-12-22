/**
 * mainline.js — "메인 라인": 정배(확률 높은 쪽) 위주 2폴 (순수함수, DB 없음).
 *
 * 사용자 방향 (2026-12-22): 수년간 토토는 큰 적중이 있어도 토탈 마이너스였다. 메인 배팅 라인은 정배에서 찾고,
 *   정배 배당이 너무 낮으면 핸디로, 정배인데 박빙·화력이 예상되면 언오버로 간다. 역배·고배당은 재미로 조금만.
 *
 * 규칙 v1 (근거: 확정 4,155경기 백테스트, 국내 배당에 1단위씩 · scripts/proto-mainline.mjs)
 *  1) 정배 = 그 게임 선택지 중 우리 모델 확률이 가장 높은 쪽(동률이면 기대값 높은 쪽).
 *     정배 전부를 사면 회수 0.877, 3배 이상은 0.835 — 정배도 그냥 사면 −12%다. 그래서 정배 안에서 고른다.
 *  2) 레그 = 정배 · 국내 배당 1.35~2.10 · 기대값(배당×확률) ≥ 0.90 · 해외 배당이 있는 게임.
 *     해외 배당 경기 정배의 기대값 구간별 회수: 0.70~0.80 0.45 · 0.80~0.85 0.81 · 0.85~0.88 0.79 · 0.88~0.90 0.84
 *     · 0.90~0.92 0.99 · 0.92~0.95 1.01 · 0.95+ 0.99. 0.90에서 끊긴다(729건 적중 58.2% vs 모델 54.8% · 회수 0.996, 앞 1.03·뒤 0.97 기간 모두).
 *     0.90이어도 하루 약 17경기가 남는다. 국내 배당만 있는 게임은 선택지 기대값이 환급률(0.86~0.87)로 같아 고를 근거가 없다.
 *  3) 마켓 = 승무패·승패·정수핸디·소수핸디·언오버(풀타임). 홀짝·전반·세트핸디 등은 뺀다(백테스트 밖).
 *     같은 정배라도 마켓 차이가 크다(정배 전체 회수: 농구 승패 0.795 · 축구 승무패 0.859 · 축구 정수핸디 0.907 · 농구 소수핸디 0.928)
 *     — 경기당 기준을 넘는 마켓 중 기대값이 가장 좋은 하나를 쓴다(뚜렷한 정배는 자연히 핸디·언오버로 간다).
 *  4) 슬립 = 2폴 · 조합 배당 2.2~3.6 · 1만원. 회차 예산 10만원을 v9처럼 24시간 안 게임 비율만큼 나눠 푼다.
 *     구매 창·시간(마감 3~1시간 전, 06~23시)은 Claude 배팅(bot.js)과 같다. Claude 배팅 v9와 예산·경기 중복을 따로 센다(비교군).
 *     단 구매 마감 = min(게임 마감, 회차 발매 마감). 회차가 23시에 끝나면 다음 날 아침 NBA도 그 전에 사야 한다
 *     (bot.js buyDeadline은 게임 시각만 봐서 260151 12/23 오전 NBA를 '12/23 06시에 산다'로 계산 → 회차가 닫혀 못 삼).
 *  5) 심층분석: 후보 정배마다 '정배가 깨질 위험'(확정 결장·백투백·로테이션·동기·라인 이동)을 점검해 '불리'면 뺀다.
 *     이게 적중률을 실제로 올리는지는 아직 모른다(1차 베타 정배 판정 189건: 유리 17건 58.8% vs 53.9% · 불리 12건 58.3% vs 59.4%).
 *     뺀 정배·남긴 정배를 proto_deep에 모두 남겨 결과로 잰다.
 */
import { comboOdds } from './bets.js';
import { isFirstHalf } from './accuracy.js';
import { BOT_POLICY, buyWindow, buyDeadline, spendCap, matchKeyOf } from './bot.js';

export const MAIN_TAG = '메인 라인';
export const MAIN_BOT_ID = 'claude-main-v1';
export const MAIN_POLICY = Object.freeze({
  betTypes: ['1', '2', '4', '5', '7'], // 승무패 · 승패 · 정수핸디 · 소수핸디 · 언오버 (풀타임)
  legOddsMin: 1.35,
  legOddsMax: 2.10,
  minEv: 0.90,
  legs: 2,
  comboOddsMin: 2.2,
  comboOddsMax: 3.6,
  stake: 10000,
  budget: 100000,
  step: 10000,
  minLeadMin: 30, // 킥오프 30분 전까지 (베트맨 발매 마감)
});

export const isMainBet = (b) => String(b?.reason || '').startsWith(MAIN_TAG);

/**
 * 이 게임의 메인 라인 레그, 없으면 null.
 * @param {object} g proto_games 행 + pred({p_w,p_d,p_l,prob_source})
 * @returns {{game, pick_idx, odds, prob, ev, key}|null}
 */
export function mainLineLeg(g, policy = MAIN_POLICY) {
  const P = { ...MAIN_POLICY, ...policy };
  const p = g?.pred;
  if (!p || p.prob_source === 'domestic' || !P.betTypes.includes(String(g.bet_type_id)) || isFirstHalf(g)) return null;
  const odds = [g.odds_w, g.odds_d, g.odds_l].map((o) => (o == null ? 0 : Number(o)));
  const probs = [p.p_w, p.p_d, p.p_l].map((x) => (x == null ? 0 : Number(x)));
  const opts = [0, 1, 2].filter((i) => odds[i] > 1 && probs[i] > 0);
  if (opts.length < 2) return null;
  const i = opts.reduce((b, j) => (probs[j] > probs[b] + 1e-9 || (Math.abs(probs[j] - probs[b]) <= 1e-9 && odds[j] * probs[j] > odds[b] * probs[b]) ? j : b), opts[0]);
  const o = odds[i], pr = probs[i], ev = o * pr;
  if (o < P.legOddsMin || o > P.legOddsMax || ev < P.minEv) return null;
  return { game: g, pick_idx: i, odds: o, prob: pr, ev, key: matchKeyOf(g) };
}

/**
 * 메인 라인 레그 후보: 킥오프 minLeadMin분 이상 남은 결과 미정 게임, 경기당 1개(기대값 최고, 근소하면 확률 높은 쪽).
 * @returns {Array} 기대값 내림차순
 */
export function mainLineLegs(games, { now = Date.now(), policy = MAIN_POLICY, blockedLegs = null } = {}) {
  const P = { ...MAIN_POLICY, ...policy };
  const best = new Map();
  for (const g of games) {
    if (g.result_idx != null || !g.game_ts || new Date(g.game_ts).getTime() <= now + P.minLeadMin * 60e3) continue;
    const l = mainLineLeg(g, P);
    if (!l || blockedLegs?.has(`${g.id}:${l.pick_idx}`)) continue;
    const cur = best.get(l.key);
    if (!cur || l.ev > cur.ev + 0.005 || (Math.abs(l.ev - cur.ev) <= 0.005 && l.prob > cur.prob)) best.set(l.key, l);
  }
  return [...best.values()].sort((a, b) => b.ev - a.ev);
}

/** 레그 후보 → 2폴 슬립(다른 경기끼리, 조합 배당 범위 안). 기대값 내림차순, 근소하면 확률 높은 쪽 */
export function mainLinePairs(legs, policy = MAIN_POLICY) {
  const P = { ...MAIN_POLICY, ...policy };
  const out = [];
  for (let i = 0; i < legs.length; i++) {
    for (let j = i + 1; j < legs.length; j++) {
      const ls = [legs[i], legs[j]];
      if (ls[0].key === ls[1].key) continue;
      const odds = comboOdds(ls.map((l) => l.odds));
      if (odds < P.comboOddsMin || odds > P.comboOddsMax) continue;
      const prob = ls[0].prob * ls[1].prob;
      out.push({ legs: ls, odds, prob, ev: odds * prob });
    }
  }
  return out.sort((a, b) => (Math.abs(b.ev - a.ev) > 0.005 ? b.ev - a.ev : b.prob - a.prob));
}

/** 메인 라인 구매 마감: 게임 마감(bot.js)과 회차 발매 마감 중 이른 쪽 */
export function mainDeadline(gameTs, saleEndTs = null) {
  const d = buyDeadline(gameTs);
  const e = saleEndTs ? new Date(saleEndTs).getTime() : Infinity;
  return Math.min(d, Number.isFinite(e) ? e : Infinity);
}
/** 구매 창: 마감 aheadH(기본 buyLeadH 3)시간 전 ~ userLeadH(1)시간 전 (사용자가 따라 살 시간) */
export function inMainWindow(g, now, saleEndTs = null, aheadH = BOT_POLICY.buyLeadH, policy = BOT_POLICY) {
  const d = mainDeadline(g.game_ts, saleEndTs);
  return now >= d - aheadH * 3600e3 && now <= d - (policy.userLeadH || 0) * 3600e3;
}
const openPool = (games, { now, prevBets, saleEndTs, aheadH, anyTime = false }) => {
  const used = new Set(prevBets.flatMap((b) => (b.legs || []).map((l) => l.game && matchKeyOf(l.game)).filter(Boolean)));
  const saleEnd = saleEndTs ? new Date(saleEndTs).getTime() : Infinity;
  const pool = games.filter((g) => !used.has(matchKeyOf(g)) && g.game_ts && mainDeadline(g.game_ts, saleEndTs) > now && now < saleEnd
    && (anyTime || inMainWindow(g, now, saleEndTs, aheadH)));
  return { used, pool };
};

/**
 * 미리 분석할 메인 라인 후보: 구매 마감 scanAheadH(6)시간 전 ~ 1시간 전 게임의 레그(기대값 순).
 * 사는 건 planMainBets — 이건 심층분석을 구매 직전에 몰지 않으려고 먼저 보는 목록이다.
 */
export function mainScanLegs(games, { now = Date.now(), prevBets = [], saleEndTs = null, policy = MAIN_POLICY } = {}) {
  const { pool } = openPool(games, { now, prevBets, saleEndTs, aheadH: BOT_POLICY.scanAheadH });
  return mainLineLegs(pool, { now, policy });
}

/**
 * 이번 배치에서 살 메인 라인 슬립.
 * @param {Array} games 회차 전체 게임 + pred
 * @param {{now?:number, prevBets?:Array, blockedLegs?:Set<string>, policy?:object, anyTime?:boolean, saleEndTs?:string|null}} opts
 *   prevBets = 이 회차 메인 라인 슬립만(레그·게임 포함). anyTime = 구매 창 무시(사용자 요청으로 지금 살 때).
 * @returns {{cap, spent, closed, candidates, bets:Array<{stake,total_odds,model_prob,ev,reason,legs}>}}
 */
export function planMainBets(games, { now = Date.now(), prevBets = [], blockedLegs = null, policy = MAIN_POLICY, anyTime = false, saleEndTs = null } = {}) {
  const P = { ...MAIN_POLICY, ...policy };
  const spent = prevBets.reduce((a, b) => a + Number(b.stake), 0);
  const cap = Math.min(spendCap(games, { now, policy: { ...BOT_POLICY, budget: P.budget, step: P.step } }), P.budget);
  const win = buyWindow(now);
  const out = { cap, spent, closed: !win.open, candidates: [], bets: [] };
  if (!win.open) return out;
  const { used, pool } = openPool(games, { now, prevBets, saleEndTs, aheadH: BOT_POLICY.buyLeadH, anyTime });
  out.candidates = mainLineLegs(pool, { now, policy: P, blockedLegs });
  let room = Math.max(0, cap - spent);
  for (const s of mainLinePairs(out.candidates, P)) {
    if (room < P.stake) break;
    const keys = s.legs.map((l) => l.key);
    if (keys.some((k) => used.has(k))) continue;
    keys.forEach((k) => used.add(k));
    room -= P.stake;
    out.bets.push({
      stake: P.stake,
      total_odds: s.odds,
      model_prob: s.prob,
      ev: s.ev,
      reason: `${MAIN_TAG} · 정배 2폴 · EV ${s.ev.toFixed(3)} · 확률 ${Math.round(s.prob * 100)}% · ${MAIN_BOT_ID}`,
      legs: s.legs.map((l) => ({ game_id: l.game.id, pick_idx: l.pick_idx, odds: l.odds, model_prob: l.prob })),
    });
  }
  return out;
}

/** 화면 안내용 규칙 요약 */
export const MAIN_RULES_TEXT = '정배(우리 확률이 가장 높은 쪽) 중 국내 배당 1.35~2.10 · 기대값(배당×확률) 0.90 이상 · 해외 배당이 있는 게임만 후보로 둡니다. 경기마다 기준을 넘는 마켓(승패·핸디·언오버) 중 기대값이 가장 좋은 하나를 쓰고, 두 경기를 묶어 조합 배당 2.2~3.6배 2폴을 만듭니다. 확정 4,155경기 백테스트에서 이 정배들은 적중 58%, 1만원당 약 1만원이 돌아왔고(기대값 0.90 미만 정배는 7,900~8,400원), 심층분석에서 정배가 깨질 위험이 확인되면 뺍니다. 표본이 쌓이기 전까지는 운의 영향이 큽니다.';
