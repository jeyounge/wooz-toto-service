/**
 * review.js — 프로토 배팅 복기 (순수함수, DB 없음). /proto/my '복기' 탭과 scripts/proto-review.mjs가 같이 쓴다.
 *
 * 2026-12-20 베타(140~150회차) 복기에서 실제로 쓸모 있었던 잣대만 모았다.
 *  - 폴더 수·조합 배당 구간별 손익: 내 기록 4폴 이상 19장이 전부 낙첨(−26.8만원)이었다. 폴이 늘면 환급률(≈0.88)이 곱해진다.
 *  - 레그(게임) 단위 적중 vs 모델: 슬립 손익은 운이 크고, 레그 적중률이 모델 확률보다 계속 낮으면 고르는 방식이 문제다.
 *  - 마켓별 단폴 회수율: 어떤 마켓에서 새는지 (축구 1골 핸디 '딱 1골'이 v6 식 이후 과대평가됐던 것처럼).
 *  - 마감 확률 변화(CLV): 산 뒤 킥오프 직전 확률이 내 픽 쪽으로 움직였는지. 표본이 적을 때 손익보다 빨리 실력을 보여 준다.
 *    마감 확률 = 킥오프 직전 마지막 예측(proto_preds는 킥오프 후 동결)이라 따로 저장할 것이 없다.
 *  - 따라 사기: Claude 슬립을 그대로 산 것 / Claude 레그를 일부 섞은 것 / 독자 조합.
 */
import { settleBet, legBucket, slipSignature } from './bets.js';

const MARKET = { 1: '승무패', 2: '승패', 3: '승N패', 4: '정수핸디', 5: '소수핸디', 7: '언오버', 9: '홀짝', 13: '세트핸디' };
const SPORT = { SC: '축구', BK: '농구', VL: '배구', BS: '야구' };

/** 레그 → '축구 정수핸디 무' 같은 마켓·선택 이름 (전반전은 따로) */
export function legMarket(g, pickIdx) {
  if (!g) return '알 수 없음';
  const half = /전반/.test(g.bet_name || '') ? ' 전반' : '';
  const txt = [g.txt_w, g.txt_d, g.txt_l][pickIdx] || ['승', '무', '패'][pickIdx];
  return `${SPORT[g.sport_code] || g.sport_code || ''} ${MARKET[String(g.bet_type_id)] || g.bet_type || ''}${half} ${txt}`.trim();
}

/** 조합 배당 구간 */
export function oddsBand(o) {
  const x = Number(o);
  return x < 2 ? '2.0 미만' : x < 2.5 ? '2.0~2.5' : x < 3 ? '2.5~3.0' : x < 4 ? '3.0~4.0' : x < 6 ? '4.0~6.0' : '6.0 이상';
}
export const ODDS_BANDS = ['2.0 미만', '2.0~2.5', '2.5~3.0', '3.0~4.0', '4.0~6.0', '6.0 이상'];

/** 레그 배당 구간 */
export function legOddsBand(o) {
  const x = Number(o);
  return x < 1.3 ? '1.30 미만' : x < 1.5 ? '1.30~1.50' : x < 1.8 ? '1.50~1.80' : x < 2.2 ? '1.80~2.20' : x < 3 ? '2.20~3.00' : '3.00 이상';
}
export const LEG_ODDS_BANDS = ['1.30 미만', '1.30~1.50', '1.50~1.80', '1.80~2.20', '2.20~3.00', '3.00 이상'];

/** 게임의 킥오프 직전(마감) 확률 — game.pred(p_w,p_d,p_l) 또는 game.preds[] 중 첫 행. 없으면 null */
export function closingProb(g, pickIdx) {
  const p = g?.pred || (Array.isArray(g?.preds) ? g.preds[0] : null);
  if (!p) return null;
  const v = Number([p.p_w, p.p_d, p.p_l][pickIdx]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

const slipBlank = () => ({ n: 0, settled: 0, pending: 0, won: 0, stake: 0, payout: 0, evStake: 0, evReturn: 0, legN: 0, legHit: 0, legExp: 0, legExpN: 0 });
function addSlip(a, b, s) {
  a.n++;
  if (s.status === 'pending') { a.pending++; return; }
  a.settled++; a.stake += Number(b.stake); a.payout += s.payout || 0;
  if (s.status === 'won') a.won++;
  if (b.model_prob != null) { a.evStake += Number(b.stake); a.evReturn += Number(b.stake) * Number(b.model_prob) * Number(b.total_odds); }
  for (const l of s.legs) {
    if (l.result !== 'hit' && l.result !== 'miss') continue;
    a.legN++; if (l.result === 'hit') a.legHit++;
    if (l.model_prob != null) { a.legExp += Number(l.model_prob); a.legExpN++; }
  }
}
const slipRow = (key, a) => ({
  key, n: a.n, settled: a.settled, pending: a.pending, won: a.won, stake: a.stake, payout: a.payout, profit: a.payout - a.stake,
  roi: a.stake ? (a.payout - a.stake) / a.stake : null,
  expRoi: a.evStake ? (a.evReturn - a.evStake) / a.evStake : null,
  hitRate: a.settled ? a.won / a.settled : null,
  legN: a.legN, legRate: a.legN ? a.legHit / a.legN : null, legExp: a.legExpN ? a.legExp / a.legExpN : null,
});

const legBlank = () => ({ n: 0, hit: 0, prob: 0, probN: 0, ret: 0 });
const legRow = (key, a) => ({
  key, n: a.n, hit: a.hit, rate: a.n ? a.hit / a.n : null, exp: a.probN ? a.prob / a.probN : null,
  singleReturn: a.n ? a.ret / a.n : null, // 그 레그만 단폴로 1씩 샀다면 회수율 (1.00 = 본전)
});

/**
 * 배팅 복기.
 * @param {Array} bets settleBet 입력 형태(legs[].game 포함, game.pred 또는 game.preds가 있으면 마감 확률 변화까지)
 * @param {{botSigs?: Set<string>, botLegKeys?: Set<string>}} opts Claude 슬립 서명·레그 키('game_id:pick_idx')를 주면 따라 사기 집계
 */
export function reviewBets(bets = [], { botSigs = null, botLegKeys = null } = {}) {
  const total = slipBlank(); const byLegs = {}; const byOdds = {}; const byCopy = {};
  const byMarket = {}; const byLegOdds = {}; const legAll = legBlank();
  const clv = { n: 0, sum: 0, down: 0, up: 0, downHit: 0, downSettled: 0, restHit: 0, restSettled: 0 };
  let zVar = 0;
  for (const b of bets) {
    const s = settleBet(b);
    addSlip(total, b, s);
    const kL = legBucket((b.legs || []).length); addSlip(byLegs[kL] ||= slipBlank(), b, s);
    const kO = oddsBand(b.total_odds); addSlip(byOdds[kO] ||= slipBlank(), b, s);
    if (botSigs || botLegKeys) {
      const sig = slipSignature(b.legs);
      const kC = botSigs?.has(sig) ? 'Claude 슬립 그대로' : (b.legs || []).some((l) => botLegKeys?.has(`${Number(l.game_id)}:${Number(l.pick_idx)}`)) ? 'Claude 레그 일부' : '독자 조합';
      addSlip(byCopy[kC] ||= slipBlank(), b, s);
    }
    for (const l of s.legs) {
      const g = l.game || {};
      // 마감 확률 변화: 결과와 무관하게(대기 레그 포함) 산 시점 확률 → 킥오프 직전 확률
      const cp = closingProb(g, l.pick_idx);
      const settled = l.result === 'hit' || l.result === 'miss';
      if (cp != null && l.model_prob != null) {
        const d = cp - Number(l.model_prob);
        clv.n++; clv.sum += d; if (d < -0.02) clv.down++; if (d > 0.02) clv.up++;
        if (settled) { if (d < -0.02) { clv.downSettled++; if (l.result === 'hit') clv.downHit++; } else { clv.restSettled++; if (l.result === 'hit') clv.restHit++; } }
      }
      if (!settled) continue;
      const hit = l.result === 'hit' ? 1 : 0;
      for (const [map, key] of [[byMarket, legMarket(g, l.pick_idx)], [byLegOdds, legOddsBand(l.odds)], [null, null]]) {
        const a = map ? (map[key] ||= legBlank()) : legAll;
        a.n++; a.hit += hit; a.ret += hit * Number(l.odds);
        if (l.model_prob != null) { a.prob += Number(l.model_prob); a.probN++; }
      }
      if (l.model_prob != null) zVar += Number(l.model_prob) * (1 - Number(l.model_prob));
    }
  }
  const legs = legRow('전체', legAll);
  // 레그 적중 수가 모델 기대에서 몇 표준편차 떨어졌나 (레그 독립 가정 — 같은 날 경기끼리는 상관이 있어 실제 의미는 이보다 약하다)
  const z = legAll.probN && zVar > 0 ? (legAll.hit - legAll.prob) / Math.sqrt(zVar) : null;
  const order = (obj, keys) => (keys ? keys.filter((k) => obj[k]) : Object.keys(obj)).map((k) => [k, obj[k]]);
  return {
    total: slipRow('전체', total),
    byLegs: order(byLegs, ['단폴', '2폴', '3폴', '4폴+']).map(([k, a]) => slipRow(k, a)),
    byOdds: order(byOdds, ODDS_BANDS).map(([k, a]) => slipRow(k, a)),
    byCopy: order(byCopy, ['Claude 슬립 그대로', 'Claude 레그 일부', '독자 조합']).map(([k, a]) => slipRow(k, a)),
    legs: { ...legs, z },
    byMarket: Object.entries(byMarket).map(([k, a]) => legRow(k, a)).sort((x, y) => y.n - x.n),
    byLegOdds: order(byLegOdds, LEG_ODDS_BANDS).map(([k, a]) => legRow(k, a)),
    clv: {
      n: clv.n, avg: clv.n ? clv.sum / clv.n : null, downShare: clv.n ? clv.down / clv.n : null, upShare: clv.n ? clv.up / clv.n : null,
      downRate: clv.downSettled ? clv.downHit / clv.downSettled : null, downSettled: clv.downSettled,
      restRate: clv.restSettled ? clv.restHit / clv.restSettled : null, restSettled: clv.restSettled,
    },
  };
}

const won = (x) => `${x > 0 ? '+' : ''}${Math.round(x).toLocaleString('ko-KR')}원`;
const pct = (x) => `${Math.round(x * 100)}%`;

/**
 * 복기 결과 → 한 줄 요약들 (화면 상단·텔레그램·스크립트 공용). 표본이 작으면 말하지 않는다.
 * @param {ReturnType<typeof reviewBets>} r
 * @param {string} who '나' | 'Claude'
 */
export function reviewInsights(r, who = '나') {
  const out = [];
  const t = r.total;
  if (!t.settled) return out;
  out.push(`${who}: 확정 ${t.settled}장 · 손익 ${won(t.profit)} · 수익률 ${t.roi == null ? '-' : `${t.roi > 0 ? '+' : ''}${(t.roi * 100).toFixed(1)}%`}${t.expRoi == null ? '' : ` (모델 기대 ${(t.expRoi * 100).toFixed(1)}%)`}.`);
  const many = r.byLegs.find((x) => x.key === '4폴+');
  if (many && many.settled >= 5) {
    out.push(`4폴 이상 ${many.settled}장: 적중 ${many.won}장 · 손익 ${won(many.profit)}${many.expRoi == null ? '' : ` · 모델 기대부터 ${(many.expRoi * 100).toFixed(0)}%`}. 폴마다 환급률(약 0.88)이 곱해져 4폴이면 기대 회수율이 0.6 근처까지 내려갑니다.`);
  }
  const best = r.byLegs.filter((x) => x.settled >= 5 && x.key !== '4폴+').sort((a, b) => b.roi - a.roi)[0];
  if (best && many && many.settled >= 5 && best.roi > many.roi) out.push(`${best.key}만 보면 ${best.settled}장 손익 ${won(best.profit)}입니다.`);
  const L = r.legs;
  if (L.n >= 30 && L.exp != null) {
    const gap = L.rate - L.exp;
    if (Math.abs(gap) >= 0.05) out.push(`게임 적중 ${pct(L.rate)} vs 모델 ${pct(L.exp)} (${L.n}게임, ${gap > 0 ? '+' : ''}${(gap * 100).toFixed(1)}%p${L.z != null ? ` · ${L.z.toFixed(1)}σ` : ''}). ${gap < 0 ? '고른 게임이 배당이 말하는 확률보다 덜 맞았습니다.' : '배당 확률보다 잘 맞았습니다(운 몫 포함).'}`);
    else out.push(`게임 적중 ${pct(L.rate)} vs 모델 ${pct(L.exp)} (${L.n}게임) — 배당 확률대로 맞고 있습니다. 손익은 환급률과 운이 정합니다.`);
  }
  const leak = r.byMarket.filter((m) => m.n >= 10 && m.singleReturn != null && m.singleReturn < 0.7).sort((a, b) => a.singleReturn - b.singleReturn)[0];
  if (leak) out.push(`가장 많이 샌 마켓: ${leak.key} ${leak.n}게임 적중 ${pct(leak.rate)}(모델 ${leak.exp == null ? '-' : pct(leak.exp)}) · 단폴 회수 ${leak.singleReturn.toFixed(2)}.`);
  const C = r.clv;
  if (C.n >= 20 && C.avg != null) {
    out.push(`산 뒤 마감까지 확률 변화 평균 ${C.avg > 0 ? '+' : ''}${(C.avg * 100).toFixed(1)}%p (${C.n}게임, 2%p 넘게 불리해진 게임 ${pct(C.downShare)}${C.downSettled >= 10 && C.downRate != null ? ` → 적중 ${pct(C.downRate)}` : ''}). ${C.avg < -0.005 ? '산 가격이 마감 가격보다 나빴습니다 — 더 늦게 사거나 움직이는 경기를 피하는 편이 낫습니다.' : '마감 가격과 비슷하거나 나았습니다.'}`);
  }
  const copy = r.byCopy.filter((x) => x.settled >= 5);
  if (copy.length >= 2) out.push(`따라 사기: ${copy.map((x) => `${x.key} ${x.settled}장 ${x.roi > 0 ? '+' : ''}${(x.roi * 100).toFixed(0)}%`).join(' · ')}.`);
  return out;
}

/**
 * 배팅 기록 슬립 경고 (BetSlip, 2026-12-20 1차 베타 복기): 내 기록 4폴 이상 19장이 전부 낙첨(−26.8만원, 모델 기대부터 −38%),
 * 3폴 이하 43장은 같은 기간 +0.5만원. 폴마다 환급률(약 0.88)이 곱해지는 구조라 '느낌상 고배당'이 가장 큰 손실원이었다.
 * @param {Array<{odds:number, model_prob:number|null}>} rows 담은 레그
 * @param {number|null} ev 조합 기대 회수율 (slipModel)
 */
export function slipWarnings(rows, ev) {
  const out = [];
  if (rows.length >= 4) out.push(`${rows.length}폴: 폴마다 환급률(약 0.88)이 곱해져 레그가 모델만큼 맞아도 기대 회수율이 ${(0.88 ** rows.length).toFixed(2)} 근처로 내려갑니다. 1차 베타 기록에서 4폴 이상은 19장 모두 낙첨이었습니다.`);
  if (ev != null && ev < 0.8) out.push(`기대 회수율 ${ev.toFixed(2)}: 모델 기준으로도 손해 폭이 큰 조합입니다. 위 목록에서 '기대'가 낮은 게임부터 빼 보세요.`);
  const weak = rows.filter((r) => r.model_prob != null && Number(r.odds) * r.model_prob < 0.85);
  if (weak.length && !(ev != null && ev < 0.8)) out.push(`기대 0.85 미만 게임 ${weak.length}개 — 조합 기대 회수율을 깎는 레그입니다.`);
  return out;
}
