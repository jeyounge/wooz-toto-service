/**
 * bot.js — "Claude 배팅": 회차당 예산 안에서 규칙대로 스스로 사는 모의 배팅 (순수함수, DB 없음).
 *
 * 목적: 사용자 개인 배팅(/proto/my)과 같은 조건(회차 10만원, 베트맨 규칙)으로 분석 규칙만 따라 샀을 때의
 *       성적을 나란히 기록해 비교한다. 실제 구매가 아니라 기록용이다.
 *
 * 규칙 v2 (2026-11-25, 사용자 요청 반영)
 *  1) 2폴·3폴만. 단폴은 베트맨에서 되는 게임·안 되는 게임이 섞여 있어 아예 사지 않는다.
 *  2) 후보 레그 = 킥오프 minLeadMin분 이상 전(발매 마감 여유) · horizonH 시간 안 · 해외 확률이 있는 게임, 경기당 1개(EV 최고).
 *     같은 경기는 회차 안에서 한 번만 산다(다른 마켓 포함).
 *  3) 나눠 쓰기: 회차 예산 상한 = budget × (지금+horizonH 안에 시작하는 회차 게임 비율). 회차가 진행될수록 풀린다.
 *  4) 직전 결과로 모드 전환 (이 회차에서 가장 최근에 끝난 Claude 슬립 기준)
 *     - 기본: 2만원 · 조합 배당 2.0~3.5 · 적중확률 ≥ 28%
 *     - 적중 후(press): 저배당에 증액 — 3만원 · 1.8~2.6 · ≥ 38%
 *     - 낙첨 후(safe): 확률 우선 — 2만원 · 1.8~2.6 · ≥ 42%
 *  5) 모드 조건을 통과한 슬립 중 기대 회수율(조합 배당 × 확률곱) 높은 순, minEv 미만은 사지 않는다.
 *  ※ 국내과열 반대(◆)는 쓰지 않는다: 132건 재집계 ROI −0.8%로 우위가 사라졌고, 축구 언오버는 해외 확률이 없다.
 *
 * 규칙 v3 (2026-11-27, 사용자 요청: 해외 배당 없는 게임도 국내배당으로 분석해 산다)
 *  6) 국내배당만 있는 게임도 후보. 확률 = 국내 디빅 × 구간별 보정(domesticCal.js, 우리 DB 확정 경기로 측정).
 *     정보가 해외보다 약하므로 별도 칸으로 관리한다:
 *     - 국내 레그가 하나라도 낀 슬립 = '국내포함' 슬립: 1만원 고정 · 회차 예산의 20%까지 · 슬립 기대 회수율 ≥ 0.78
 *       (국내 레그 하나 EV ≈ 0.87~0.90 → 2폴 ≈ 0.76~0.81. 환급률 한계 안에서 가장 나은 것만)
 *     - 해외 확률만으로 된 슬립을 먼저 사고, 남은 예산·경기로 국내포함 슬립을 산다.
 *     - 국내 레그 후보는 해외 후보(maxCands)와 따로 domMaxCands개 (홀짝 같은 0.9 레그가 해외 후보를 밀어내지 않게).
 *     - 국내 게임은 경기당 마켓 domPerMatch개까지 후보(홀짝만 남으면 2폴 확률 25% < 28%). 같은 경기끼리는 한 슬립에 묶지 않는다.
 *
 * 규칙 v4 (2026-11-27, 사용자 요청)
 *  7) 구매 시간: 베트맨처럼 매일 23시(KST)까지만 산다. 23시~06시 배치는 결과 마킹만 하고 사지 않는다.
 *     자정 넘어 시작하는 경기는 전날 23시 전에 사야 하므로, 22시 배치(그날 마지막 구매 기회)는 '마감 소진':
 *     나눠 쓰기 상한까지 남은 돈을 기준을 낮춰(해외 EV ≥ 0.80, 국내포함 ≥ 0.70) 채운다 → 회차 10만원을 남기지 않는다.
 *     현재 모드(press/safe)로 못 채우면 기본 모드 범위로 한 번 더 찾는다.
 *  8) 무: 레그 확률 하한 30% 때문에 무(보통 22~30%)가 구조적으로 빠졌다. 무 레그는 22%부터 후보,
 *     무가 낀 슬립은 기본 모드에서 배당 5.0·확률 18%까지 허용(EV 기준은 같음). 확률 우선 모드(press/safe)는 그대로.
 *  9) 국내포함 칸 회차 예산 20% → 40%.
 *  10) 예산·중복은 버전과 무관하게 이 회차의 모든 Claude 슬립으로 센다(버전을 올려도 예산이 다시 풀리지 않게).
 *
 * 규칙 v5 (2026-11-28, 사용자 요청: 주말은 10만원 + 10만원, 넘는 10만원은 '오프라인 구매'로 표시, 배당·금액을 올려서)
 *  11) 금·토·일(KST 구매 시각 기준)에는 회차마다 오프라인 칸 10만원이 따로 열린다. 베트맨 온라인은 회차 10만원 한도라
 *      넘는 몫은 판매점(오프라인) 구매로 본다. reason 앞머리 '오프라인 구매'로 구분(스키마 변경 없음).
 *  12) 온라인 칸은 v4 규칙 그대로(예산·모드·국내포함 칸은 온라인 슬립만으로 센다). 오프라인 칸은 고정 규칙:
 *      3만원 · 조합 배당 3.0~6.0 · 적중확률 ≥ 17% · EV ≥ 0.88(마감 소진 0.82) · 해외 확률 레그만(국내 레그 EV ≈ 0.87~0.90은
 *      금액을 올리기엔 정보가 약함) · 무 레그 허용. 예산 풀림은 온라인과 같은 비율. 경기 중복은 두 칸을 합쳐 막는다.
 *  ※ 배당을 올려도 레그 EV가 같으면 기대 회수율은 그대로고 적중률만 내려간다(분산↑). 적중률이 좋았던 건 표본 10장 남짓이라 운 몫이 크다.
 *
 * 규칙 v6 (2026-12-08, 140~145회차 53장 복기 + 축구 확정 게임 376·382개 검증. 사용자 지적: "핸패를 너무 고집한다")
 *  13) 모드 전환 폐지: 적중 후 증액(press)·낙첨 후 확률 우선(safe) 15장이 ROI −45%(3장 적중). 직전 결과는 다음 경기와
 *      무관하고, 두 모드가 확률 42%+ 레그를 요구해 아래 14)의 '고확률 핸패'로 몰았다. 항상 기본 모드.
 *  14) 축구 1골 핸디 가드:
 *      - 약자쪽(홈 −1 '패' = 강팀 못 이김, 홈 +1 '승' = 약팀 안 짐)은 모델 확률 55% 이상이면 사지 않는다.
 *        이 구간 106경기 적중 51.9%(모델 59.6%) 회수 80%, 같은 경기 강팀 일반 승은 48.1% 회수 102%.
 *        봇 핸패 레그 42개 적중 45%(모델 56%), 오답 23개 중 16개가 '강팀이 딱 1골 차로 이김'.
 *      - 강팀 2골 차 이상(홈 −1 '승', 홈 +1 '패')은 사지 않는다: 모델 31.6% vs 실제 25.8%, 회수 67%.
 *        1골 차 승을 국내 비율로 나눠 과소평가(모델 22.2% vs 실제 27.7%)한 탓.
 *  15) 마감 소진 폐지: 22시에 기준을 EV 0.80까지 낮춰 채운 8장이 ROI −66%. 기준 미달이면 예산을 남긴다.
 *
 * 규칙 v8 (2026-12-12, 사용자 지적: "킥오프 23시간 전에 산다 — 심층분석 뒤 변수가 생긴다", "왜 2폴만 사나, 1.1 극정배 + 핸무만")
 *  16) 마감 직전 구매: 게임마다 구매 마감 = 킥오프 − minLeadMin, 그 시각이 23시~06시(베트맨 발매 중단)면 직전 23시.
 *      그 마감 buyLeadH시간 전부터만 후보 → 심층분석(뉴스·결장)과 킥오프 사이 간격을 베트맨 한계 안에서 최소로.
 *      v7은 24시간 안 게임을 06시부터 사서 평균 15~20시간 전에 샀다. 요청 칸(사용자가 지금 사 달라는 것)은 예외.
 *  17) 레그 배당 하한 legMinOdds 1.25: 1.05~1.11 소수핸디 정배(국내 보정 확률 81~84%)를 핸무 4배에 붙여 조합 배당만 맞추던
 *      '패딩 레그'를 뺀다. 배당은 거의 안 올리면서 16~19% 낙첨 위험만 더한다.
 *  18) 2~4폴 자유: 조합 배당 2.0~6.0 · 적중확률 ≥ 17%. 정렬·기준을 슬립 EV가 아니라 레그당 EV(EV^(1/폴수))로 바꾼다.
 *      레그 EV가 1 미만이면 폴을 더할수록 슬립 EV가 곱으로 줄어 v2~v7은 항상 2폴이 1등이었다(구조적 2폴 고집).
 *      대신 3폴 이상은 모든 레그 확률 ≥ multiLegMinProb(50%)여야 한다 — 확률 높은 레그끼리만 늘린다(무·역배는 2폴에서만).
 *      ※ 폴 수가 늘면 환급률(약 0.9)이 곱해져 슬립 기대 회수율은 내려간다(레그 0.94 기준 2폴 0.88 · 3폴 0.83). 그 비용을 알고 연다.
 *  19) v8.1 (같은 날, 사용자: "Claude 슬립을 보고 내가 살 시간이 필요하다", "분석 경기를 늘려 달라")
 *      구매 창 = 구매 마감 buyLeadH(3)시간 전 ~ userLeadH(1)시간 전. 마감 1시간 전까지는 사서 사용자가 따라 살 시간을 남긴다.
 *      심층분석은 살 후보만이 아니라 마감 scanAheadH(6)시간 전부터 EV 상위 후보 경기를 미리 분석한다(deepScanLegs, 배치당 상한).
 *      분석 캐시 3시간 → 미리 한 분석이 오래됐으면 구매 직전에 다시 확인한다.
 *
 * 규칙 v9 (2026-12-20, 1차 베타 복기: 140~150회차 Claude 102장·사용자 62장·심층분석 438건·전체 예측 5,257개)
 *  20) 심층분석은 기록 전용(deepApply false): 확률 보정·'불리' 제외를 하지 않고, 분석이 실패해도 배당 기준으로 산다.
 *      판정 438건(확정)이 배당 확률과 다르지 않았다 — 유리 27건 적중 48.1%(기대 51.3%) · 중립 375건 38.1%(42.3%) · 불리 36건 44.4%(45.1%).
 *      86%가 중립이라 보정은 대부분 ±3%p 안이었고, 심층분석 슬립 −6.1% vs 없는 슬립 +2.3%. 반면 CLI 로그인이 풀린 동안은
 *      분석 실패로 구매가 통째로 멈췄다. 분석·화면 표시·proto_deep 기록은 그대로 — 유리/불리가 100건 넘게 쌓여 차이가 보이면 다시 켠다.
 *  21) (predict.js) 축구 1골 핸디 '강팀 딱 1골 차' 비율 = 실측식과 국내 배당 비율 반반. v6 실측식만 쓴 146~150회차는
 *      딱1골 모델 27.4% vs 실제 20.1%, 그 레그로 잡힌 기대값 0.94↑ 97건 회수 61.5%. Claude 정수핸디 패 레그 45개 적중 40%(모델 53%).
 *      반반이면 604경기 딱1골 모델 25.4% vs 실제 25.5%. 축구 1골 핸디 가드(약자 55%↑ 제외)는 새 모델로도 유지 근거가 있다
 *      (약자 55%↑ 기대값 픽 60건 회수 91%, 55% 미만 91건 116%).
 *  ※ 해외 확률이 국내보다 확실히 나은 시장은 축구 승무패·NBA 승패·NBA 언오버(두 기간 모두 로그손실 우위, 기대값 픽 회수 100~183%).
 *    Claude 레그 전체는 배당 확률대로 맞았다(54.5% vs 55.3%). 구매 시 확률이 마감 때보다 평균 1.9%p 높았는데 구매 시각과 무관해
 *    (1.5~3h −2.7%p · 12h+ −0.9%p) '배당이 후해 보이는 것만 고른' 선택 효과로 본다 → 화면 복기 탭에서 계속 잰다.
 */
import { comboCandidates } from './combos.js';
import { comboOdds, settleBet } from './bets.js';

const DOM_TAG = '국내포함';
const OFF_TAG = '오프라인 구매';
const REQ_TAG = '요청'; // 사용자가 따로 요청한 예외 슬립 — 회차 예산·모드 계산에서 뺀다(경기 중복만 막음)

export const BOT_ID = 'claude-v9';
export const BOT_POLICY = Object.freeze({
  deepApply: false,    // v9: 심층분석은 기록 전용 — 확률 보정·불리 제외 없음, 분석 실패해도 배당 기준으로 산다 (true = v7~v8 동작)
  modeSwitch: false,   // v6: 직전 결과로 press/safe 전환하지 않음 (true = v2~v5 동작)
  lastCallFill: false, // v6: 22시 마감 소진(기준 낮춰 채우기) 안 함 (true = v4~v5 동작)
  soccerGuard: { weakMaxProb: 0.55, noStrong2: true }, // v6: 축구 1골 핸디 가드 (null = 끔)
  noBetTypes: ['9'],   // v7.1: 홀짝(SUM)은 사지 않는다 — 50:50 무작위 시장이라 분석 근거가 없음(사용자 결정 12/9). 화면 예측은 그대로
  budget: 100000,   // 회차 예산(원)
  step: 10000,      // 금액 단위(원)
  horizonH: 24,     // 레그 후보·예산 풀림 기준 시간
  minLeadMin: 30,   // 킥오프까지 최소 여유(분) — 베트맨 발매 마감 전에 살 수 있는 게임만
  legMinEv: 0.85,   // 레그 기대 회수율 하한 (조합 후보 수 제한용)
  legMinProb: 0.3,  // 레그 확률 하한
  maxCands: 20,     // 조합에 쓰는 레그 후보 수 (EV 상위)
  minLegs: 2,
  maxLegs: 4,       // v8: 2~4폴 (v7까지 3)
  minEv: 0.88,      // 슬립 기대 회수율 하한 (minGeoEv가 있으면 그쪽을 쓴다 — 요청 칸 등 옛 기준용)
  minGeoEv: 0.94,   // v8: 레그당 EV(EV^(1/폴수)) 하한 — 2폴 EV 0.88과 같은 수준
  buyLeadH: 3,      // v8.1: 게임별 구매 마감(킥오프−30분, 23~06시면 직전 23시) 3시간 전부터 산다 (null = 24시간 안 아무 때나)
  userLeadH: 1,     // v8.1: 구매 마감 1시간 전까지만 산다 — 사용자가 Claude 슬립을 보고 따라 살 시간
  scanAheadH: 6,    // v8.1: 심층분석 미리 보기 — 구매 마감 6시간 전부터 후보 경기를 분석해 둔다
  legMinOdds: 1.25, // v8: 레그 배당 하한 — 1.05~1.11 패딩 레그 금지
  multiLegMinProb: 0.5, // v8: 3폴 이상은 모든 레그 확률 50% 이상
  domMaxCands: 30,  // 국내 레그 후보 수 (EV 상위)
  domPerMatch: 3,   // 국내 게임은 경기당 마켓 3개까지 후보 (홀짝만 남으면 2폴 확률이 25%라 조합이 안 됨)
  domestic: { stake: 10000, capShare: 0.4, minEv: 0.78, minGeoEv: 0.89 }, // 국내포함 슬립 칸 (레그당 0.89 ≈ 2폴 0.79)
  perMatch: 2,      // 해외 게임도 경기당 마켓 2개까지 후보 (무 같은 다른 선택지가 같은 경기 최선 레그에 가려지지 않게)
  draw: { legMinProb: 0.22, oddsMax: 6.0, minProb: 0.17 }, // 무 레그·무 포함 슬립 (기본 모드만)
  buyHours: { open: 6, close: 23, lastCall: 22 }, // KST. close 이후 ~ open 전에는 안 산다. lastCall 시(時)는 마감 소진
  lastCall: { minEv: 0.80, domMinEv: 0.70 },
  // 주말(금·토·일 KST에 사는 슬립) 오프라인 칸: 온라인 10만원과 별도로 +10만원. 배당·금액을 올린다
  weekend: { days: [5, 6, 0], budget: 100000, stake: 30000, oddsMin: 3.0, oddsMax: 6.0, minProb: 0.17, minEv: 0.88, minGeoEv: 0.94, lastCallMinEv: 0.82, label: '주말 고배당' },
  modes: {
    normal: { label: '기본', stake: 20000, oddsMin: 2.0, oddsMax: 6.0, minProb: 0.17 }, // v8: 2.0~6.0 (v7까지 3.5 · 28%)
    press: { label: '적중 후 저배당 증액', stake: 30000, oddsMin: 1.8, oddsMax: 2.6, minProb: 0.38 },
    safe: { label: '낙첨 후 확률 우선', stake: 20000, oddsMin: 1.8, oddsMax: 2.6, minProb: 0.42 },
  },
});

/** v7까지의 고르는 기준(24시간 안 아무 때나 · 2·3폴 · 조합 2.0~3.5 · 슬립 EV 정렬). 옛 규칙 테스트·비교용. 심층분석·가드·홀짝 제외는 그대로. */
export const BOT_POLICY_V7 = Object.freeze({
  ...BOT_POLICY, maxLegs: 3, minGeoEv: null, buyLeadH: null, legMinOdds: 0, multiLegMinProb: 0,
  draw: { legMinProb: 0.22, oddsMax: 5.0, minProb: 0.18 },
  domestic: { ...BOT_POLICY.domestic, minGeoEv: null },
  weekend: { ...BOT_POLICY.weekend, minGeoEv: null },
  modes: { ...BOT_POLICY.modes, normal: { label: '기본', stake: 20000, oddsMin: 2.0, oddsMax: 3.5, minProb: 0.28 } },
});

/** 경기 키. 킥오프는 epoch(ms)로 — DB('…+00:00')와 베트맨 수집값('…Z' 등) 문자열 형식이 달라도 같은 경기로 본다. */
export const matchKeyOf = (g) => `${g.home}|${g.away}|${new Date(g.game_ts).getTime()}`;

/**
 * 직전 결과 → 모드. 이 회차 Claude 슬립 중 결과가 난(적중/낙첨) 것 가운데 마지막 레그가 가장 늦게 시작한 슬립 기준.
 * @param {Array} prevBets settleBet 입력 형태 (legs[].game.{result_idx, game_ts})
 */
export function botMode(prevBets = []) {
  let last = null; let lastTs = -Infinity;
  for (const b of prevBets) {
    const s = settleBet(b);
    if (s.status !== 'won' && s.status !== 'lost') continue;
    const ts = Math.max(...(b.legs || []).map((l) => new Date(l.game?.game_ts).getTime() || 0));
    if (ts > lastTs) { lastTs = ts; last = s.status; }
  }
  return last === 'won' ? 'press' : last === 'lost' ? 'safe' : 'normal';
}

/**
 * v6 축구 1골 핸디 가드: 이 레그를 사면 안 되면 사유 문자열, 괜찮으면 null.
 * 축구 정수핸디(bet_type_id '4') ±1에서 핸디를 준 쪽 = 강팀(국내 배당 기준).
 *  - 약자쪽(강팀 못 이김 / 약팀 안 짐) 확률 ≥ weakMaxProb → 'weak'
 *  - 강팀 2골 차 이상 → 'strong2'
 */
export function soccerGuardReason(leg, guard = BOT_POLICY.soccerGuard) {
  const g = leg?.game;
  if (!guard || !g || g.sport_code !== 'SC' || String(g.bet_type_id) !== '4' || Math.abs(Number(g.handi)) !== 1) return null;
  const h = Number(g.handi);
  const weakIdx = h < 0 ? 2 : 0, strongIdx = 2 - weakIdx;
  if (leg.pick_idx === weakIdx && Number(leg.prob) >= guard.weakMaxProb) return 'weak';
  if (guard.noStrong2 && leg.pick_idx === strongIdx) return 'strong2';
  return null;
}

/** 나눠 쓰기 상한: 회차 게임 중 now+horizonH 안에 시작하는 비율만큼 예산을 푼다 (step 단위 내림). */
export function spendCap(games, { now = Date.now(), policy = BOT_POLICY } = {}) {
  const ts = games.map((g) => new Date(g.game_ts).getTime()).filter(Number.isFinite);
  if (!ts.length) return 0;
  const frac = ts.filter((t) => t <= now + policy.horizonH * 3600e3).length / ts.length;
  return Math.floor((policy.budget * frac) / policy.step) * policy.step;
}

const kstHour = (t) => new Date(t + 9 * 3600e3).getUTCHours();

/**
 * v8: 이 게임을 살 수 있는 마지막 시각(ms). 킥오프 − minLeadMin, 그 시각이 베트맨 발매 중단 시간(close시~open시+10분)이면
 * 직전 close시(23시 KST). 예: 토 05:00 킥오프 → 금 23:00, 토 17:40 킥오프 → 토 17:10.
 */
/** v8.1: 일반 칸 구매 창(또는 aheadH를 주면 미리 분석 창) 안인지 — 구매 마감 aheadH시간 전 ~ userLeadH시간 전 */
export function inBuyWindow(g, now, policy = BOT_POLICY, aheadH = policy.buyLeadH) {
  const d = buyDeadline(g.game_ts, policy);
  return now >= d - aheadH * 3600e3 && now <= d - (policy.userLeadH || 0) * 3600e3;
}

/** 레그 필터: 홀짝 제외 · 레그 배당 하한 · 축구 1골 핸디 가드 · 심층분석 '불리' */
const legOk = (P, blockedLegs = null) => (l) => !(Number(l.odds) < (P.legMinOdds || 0)) && !P.noBetTypes?.includes(String(l.game.bet_type_id))
  && !soccerGuardReason(l, P.soccerGuard) && !blockedLegs?.has(`${l.game.id}:${l.pick_idx}`);

/**
 * v8.1 미리 분석할 후보 레그: 구매 마감 scanAheadH시간 전 ~ userLeadH시간 전 게임 중 레그 필터를 통과한 EV 상위,
 * 경기 단위로 maxMatches경기(경기당 2레그까지). 아직 안 산 경기만. 살지 말지는 planBotBets가 정한다.
 */
export function deepScanLegs(games, { now = Date.now(), prevBets = [], policy = BOT_POLICY, domesticCal = null, onlyGameIds = null, maxMatches = 8 } = {}) {
  const P = { ...BOT_POLICY, ...policy };
  const used = new Set(prevBets.flatMap((b) => (b.legs || []).map((l) => l.game && matchKeyOf(l.game)).filter(Boolean)));
  const pool = games.filter((g) => g.game_ts && !used.has(matchKeyOf(g)) && (!onlyGameIds || onlyGameIds.has(g.id))
    && (P.tag || !P.buyLeadH ? new Date(g.game_ts).getTime() <= now + P.horizonH * 3600e3 : inBuyWindow(g, now, P, P.scanAheadH)));
  const lead = { now: now + P.minLeadMin * 60e3, minEv: P.legMinEv, minProb: P.legMinProb, drawMinProb: P.draw.legMinProb };
  const legs = [
    ...comboCandidates(pool, { ...lead, perMatch: P.perMatch }),
    ...(domesticCal ? comboCandidates(pool.filter((g) => g.pred?.prob_source === 'domestic'), { ...lead, domesticCal, perMatch: P.domPerMatch }) : []),
  ].filter(legOk(P)).sort((a, b) => b.ev - a.ev);
  const order = []; const by = new Map();
  for (const l of legs) {
    const k = matchKeyOf(l.game);
    if (!by.has(k)) { if (order.length >= maxMatches) continue; by.set(k, []); order.push(k); }
    if (by.get(k).length < 2) by.get(k).push(l);
  }
  return order.flatMap((k) => by.get(k));
}

export function buyDeadline(gameTs, policy = BOT_POLICY) {
  const d = new Date(gameTs).getTime() - policy.minLeadMin * 60e3;
  const k = new Date(d + 9 * 3600e3); // KST를 UTC 필드로
  const h = k.getUTCHours() + k.getUTCMinutes() / 60;
  const B = policy.buyHours;
  if (h >= B.close) { k.setUTCHours(B.close, 0, 0, 0); return k.getTime() - 9 * 3600e3; }
  if (h < B.open + 10 / 60) { k.setUTCDate(k.getUTCDate() - 1); k.setUTCHours(B.close, 0, 0, 0); return k.getTime() - 9 * 3600e3; }
  return d;
}
/** 구매 가능 시간(KST open~close)인지, 그날 마지막 구매 시(時)인지 */
export function buyWindow(now = Date.now(), policy = BOT_POLICY) {
  const h = kstHour(now); const B = policy.buyHours;
  return { open: h >= B.open && h < B.close, lastCall: h === B.lastCall };
}

/** 주말 오프라인 칸 슬립인지 (reason 앞머리로 구분 — 스키마 변경 없음) */
export const isOfflineBet = (b) => String(b?.reason || '').startsWith(OFF_TAG);
export const isRequestBet = (b) => String(b?.reason || '').startsWith(REQ_TAG);

/** 구매 시각(KST)이 주말 오프라인 칸이 열리는 요일(금·토·일)인지 */
export function isWeekendBuy(now = Date.now(), policy = BOT_POLICY) {
  return (policy.weekend?.days || []).includes(new Date(now + 9 * 3600e3).getUTCDay());
}

/**
 * 이번 배치에서 살 슬립.
 * @param {Array} games 회차 전체 proto_games 행 + pred({p_w,p_d,p_l,prob_source})
 * @param {{now?:number, prevBets?:Array, policy?:object, pools?:string[]}} opts prevBets = 이 회차에 이미 산 Claude 슬립(레그·게임 포함)
 *   pools = 이번에 살 칸 ['online','offline'] (기본 둘 다. 사용자 요청으로 오프라인 칸만 돌릴 때 ['offline'])
 * @returns {{mode, cap, spent, closed, lastCall, weekend, offline:{cap, spent}, bets:Array<{stake, total_odds, model_prob, ev, reason, legs}>}}
 */
export function planBotBets(games, { now = Date.now(), prevBets = [], policy = BOT_POLICY, domesticCal = null, onlyGameIds = null, pools = ['online', 'offline'], blockedLegs = null } = {}) {
  const P = { ...BOT_POLICY, ...policy };
  const W = P.weekend;
  const sum = (bs) => bs.reduce((a, b) => a + Number(b.stake), 0);
  // 요청 칸(P.tag, 예 '요청 · UCL 예외')은 같은 표시의 슬립끼리만 예산을 센다. 일반 칸은 요청·오프라인 슬립을 빼고 센다.
  const mine = P.tag ? (b) => String(b?.reason || '').startsWith(P.tag) : (b) => !isOfflineBet(b) && !isRequestBet(b);
  const onBets = prevBets.filter(mine), offBets = P.tag ? [] : prevBets.filter(isOfflineBet);
  const mode = P.modeSwitch ? botMode(onBets) : 'normal'; // 온라인 칸 모드는 온라인 슬립 결과로만
  const spent = sum(onBets);
  const cap = P.fullCap ? P.budget : Math.min(spendCap(games, { now, policy: P }), P.budget);
  const used = new Set(prevBets.flatMap((b) => (b.legs || []).map((l) => l.game && matchKeyOf(l.game)).filter(Boolean)));
  const domSpent = onBets.filter((b) => String(b.reason || '').startsWith(DOM_TAG)).reduce((a, b) => a + Number(b.stake), 0);
  const win = buyWindow(now, P);
  const fill = win.lastCall && !!P.lastCallFill; // 마감 소진(기준 낮춰 채우기)은 v6부터 끔
  const weekend = !!W && isWeekendBuy(now, P);
  const offCap = weekend ? Math.min(spendCap(games, { now, policy: { ...P, budget: W.budget } }), W.budget) : 0;
  const offSpent = sum(offBets);
  const out = { mode, cap, spent, closed: !win.open, lastCall: win.lastCall, weekend, offline: { cap: offCap, spent: offSpent }, bets: [] };
  if (!win.open) return out;
  const horizon = now + P.horizonH * 3600e3;
  // v8: 일반 칸은 게임별 구매 창(마감 buyLeadH~userLeadH시간 전)에서만 (요청 칸은 사용자가 지금 사 달라는 것이라 예외)
  const late = P.buyLeadH && !P.tag;
  const near = games.filter((g) => g.game_ts && new Date(g.game_ts).getTime() <= horizon && !used.has(matchKeyOf(g))
    && (!onlyGameIds || onlyGameIds.has(g.id))
    && (!late || inBuyWindow(g, now, P)));

  /** 지금 남은 경기로 레그 후보 → 2·3폴 슬립 전부 (accept가 걸러서 모양을 정한다) → 정렬 */
  const slipsFor = ({ drawOk, withDomestic, accept }) => {
    const lead = { now: now + P.minLeadMin * 60e3, minEv: P.legMinEv, minProb: P.legMinProb, drawMinProb: drawOk ? P.draw.legMinProb : P.legMinProb };
    const pool = near.filter((g) => !used.has(matchKeyOf(g)));
    // v6: 상위 N개를 자르기 전에 거른다. v7: 심층분석에서 '불리' 판정된 레그(blockedLegs: 'game_id:pick_idx')도 뺀다
    const ok = legOk(P, blockedLegs);
    const cands = [
      ...comboCandidates(pool, { ...lead, perMatch: P.perMatch }).filter(ok).slice(0, P.maxCands),
      ...(withDomestic && domesticCal ? comboCandidates(pool.filter((g) => g.pred?.prob_source === 'domestic'), { ...lead, domesticCal, perMatch: P.domPerMatch }).filter(ok).slice(0, P.domMaxCands) : []),
    ];
    const slips = [];
    const consider = (legs) => {
      if (new Set(legs.map((l) => matchKeyOf(l.game))).size < legs.length) return; // 같은 경기 다른 마켓끼리는 못 묶는다
      if (legs.length >= 3 && P.multiLegMinProb && legs.some((l) => l.prob < P.multiLegMinProb)) return; // v8: 3폴+는 고확률 레그끼리만
      const odds = comboOdds(legs.map((l) => l.odds));
      const prob = legs.reduce((a, l) => a * l.prob, 1);
      const s = { legs, odds, prob, ev: odds * prob, gev: (odds * prob) ** (1 / legs.length), domestic: legs.some((l) => l.domestic), draw: drawOk && legs.some((l) => l.pick_idx === 1) };
      if (accept(s)) slips.push(s);
    };
    const n = cands.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (P.minLegs <= 2) consider([cands[i], cands[j]]);
        if (P.maxLegs >= 3) {
          for (let k = j + 1; k < n; k++) {
            if (P.minLegs <= 3) consider([cands[i], cands[j], cands[k]]);
            if (P.maxLegs >= 4) for (let m = k + 1; m < n; m++) consider([cands[i], cands[j], cands[k], cands[m]]);
          }
        }
      }
    }
    // 해외 확률만으로 된 슬립 먼저, 그다음 국내포함. 각각 기대 회수율 우선(v8: 레그당 EV), 근소하면(0.005) 적중확률 높은 쪽
    const key = P.minGeoEv != null ? 'gev' : 'ev';
    return slips.sort((a, b) => (a.domestic !== b.domestic ? (a.domestic ? 1 : -1)
      : Math.abs(b[key] - a[key]) > 0.005 ? b[key] - a[key] : b.prob - a.prob));
  };
  /** 정렬된 슬립을 room 안에서 산다. stakeOf(s, room) → 금액(0이면 건너뜀, null이면 중단), onBuy(s, stake)는 산 뒤 */
  const buy = (slips, room, stakeOf, reasonOf, onBuy = null) => {
    for (const s of slips) {
      if (room < P.step) break;
      const stake = stakeOf(s, room);
      if (stake == null) break;
      if (stake < P.step) continue;
      const keys = s.legs.map((l) => matchKeyOf(l.game));
      if (keys.some((k) => used.has(k))) continue;
      keys.forEach((k) => used.add(k));
      room -= stake;
      onBuy?.(s, stake);
      out.bets.push({
        stake,
        total_odds: s.odds,
        model_prob: s.prob,
        ev: s.ev,
        reason: `${P.tag ? `${P.tag} · ` : ''}${reasonOf(s)} · ${s.legs.length}폴 · EV ${s.ev.toFixed(3)} · 확률 ${Math.round(s.prob * 100)}% · ${BOT_ID}`,
        legs: s.legs.map((l) => ({ game_id: l.game.id, pick_idx: l.pick_idx, odds: l.odds, model_prob: l.prob })),
      });
    }
    return room;
  };

  // ---- 온라인 칸 (회차 10만원, v2~v4 규칙 그대로) ----
  let room = cap - spent;
  let domRoom = Math.floor((P.budget * P.domestic.capShare) / P.step) * P.step - domSpent;
  if (pools.includes('online') && room >= P.step) {
    const minEv = fill ? P.lastCall.minEv : P.minEv;
    const domMinEv = fill ? P.lastCall.domMinEv : P.domestic.minEv;
    // 마감 소진(22시)인데 현재 모드(press/safe)로 못 채우면 기본 모드 범위로 한 번 더 — 회차 예산을 남기지 않게
    const passes = fill && mode !== 'normal' ? [mode, 'normal'] : [mode];
    for (const pm of passes) {
      if (room < P.step) break;
      const M = P.modes[pm];
      const drawOk = pm === 'normal';
      const slips = slipsFor({
        drawOk,
        withDomestic: true,
        accept: (s) => s.odds >= M.oddsMin && s.odds <= (s.draw ? Math.max(M.oddsMax, P.draw.oddsMax) : M.oddsMax)
          && s.prob >= (s.draw ? Math.min(M.minProb, P.draw.minProb) : M.minProb)
          && (P.minGeoEv != null ? s.gev >= (s.domestic ? P.domestic.minGeoEv ?? P.minGeoEv : P.minGeoEv) : s.ev >= (s.domestic ? domMinEv : minEv)),
      });
      room = buy(slips, room, (s, r) => {
        const limit = s.domestic ? Math.min(r, domRoom) : r;
        const stake = Math.min(s.domestic ? P.domestic.stake : M.stake, Math.floor(limit / P.step) * P.step);
        return stake < P.step ? (s.domestic ? 0 : null) : stake;
      }, (s) => `${s.domestic ? `${DOM_TAG} · ` : ''}${fill ? '마감 소진 · ' : ''}${s.draw ? '무 포함 · ' : ''}${M.label}`,
      (s, stake) => { if (s.domestic) domRoom -= stake; });
    }
  }

  // ---- 주말 오프라인 칸 (금·토·일 +10만원: 배당·금액을 올린 슬립, 해외 확률만) ----
  const offRoom = offCap - offSpent;
  if (weekend && !P.tag && pools.includes('offline') && offRoom >= P.step) {
    const minEv = fill ? W.lastCallMinEv : W.minEv;
    const slips = slipsFor({
      drawOk: true,
      withDomestic: false,
      accept: (s) => !s.domestic && s.odds >= W.oddsMin && s.odds <= W.oddsMax && s.prob >= W.minProb && (W.minGeoEv != null && P.minGeoEv != null ? s.gev >= W.minGeoEv : s.ev >= minEv),
    });
    buy(slips, offRoom, (s, r) => Math.min(W.stake, Math.floor(r / P.step) * P.step),
      (s) => `${OFF_TAG} · ${fill ? '마감 소진 · ' : ''}${s.draw ? '무 포함 · ' : ''}${W.label}`);
  }
  out.offline.spent = offSpent + out.bets.filter(isOfflineBet).reduce((a, b) => a + b.stake, 0);
  return out;
}

/** 화면 안내용 규칙 요약 (UI와 규칙을 한 곳에서 관리) */
export const BOT_RULES_TEXT = `회차당 10만원을 회차 진행에 맞춰 나눠 씁니다(24시간 안에 시작하는 게임 비율만큼 예산이 풀림). 베트맨처럼 매일 23시까지만 사고, 기준에 맞는 조합이 없으면 예산을 남깁니다(억지로 채우지 않음). 게임마다 구매 마감(킥오프 30분 전, 그 시각이 23시~06시면 전날 23시) ${BOT_POLICY.buyLeadH}시간 전부터 ${BOT_POLICY.userLeadH}시간 전까지만 삽니다. 심층분석과 킥오프 사이 간격은 줄이고, 마지막 ${BOT_POLICY.userLeadH}시간은 Claude 슬립을 보고 따라 살 시간으로 남깁니다. 후보 경기는 마감 ${BOT_POLICY.scanAheadH}시간 전부터 미리 분석해 두고, 분석이 3시간 넘게 지났으면 사기 직전에 다시 확인합니다. 2~4폴로 사고(단폴 없음) 조합 배당 2.0~6.0배, 적중확률 17% 이상입니다. 폴 수에 상관없이 레그당 기대 회수율 ${BOT_POLICY.minGeoEv} 이상인 조합 중 레그당 기대 회수율이 높은 순으로 고르고, 3폴 이상은 모든 레그 확률이 ${Math.round(BOT_POLICY.multiLegMinProb * 100)}% 이상일 때만 삽니다. 배당 ${BOT_POLICY.legMinOdds} 미만 레그(극정배)는 조합 배당 맞추기용이라 쓰지 않습니다. 해외 배당이 없는 게임은 국내배당을 우리 기록(배당 구간별 실제 적중률)으로 보정해 '국내포함' 슬립으로 1만원씩, 회차 예산의 ${Math.round(BOT_POLICY.domestic.capShare * 100)}%까지만 삽니다. 무는 확률 22%부터 후보로 봅니다(2폴에서만). 살 후보 경기는 Claude가 직접 최근 경기·뉴스·결장자·동기부여·더비·상대전적을 찾아 심층분석해 기록합니다(화면에 ◈ 표시). v9부터는 분석 결과로 확률을 바꾸거나 레그를 빼지 않고 배당 기준대로 삽니다 — 1차 베타의 판정 438건이 배당 확률과 차이가 없었기 때문입니다(유리 48% vs 기대 51%, 불리 44% vs 45%). 분석이 실패해도 구매는 계속하고, 판정 성적은 계속 집계합니다. 화면의 예측 픽·확률은 심층분석과 무관하게 배당 기준 그대로입니다. 직전 결과와 상관없이 늘 같은 기준(2만원)으로 삽니다. 축구 1골 핸디에서는 '강팀 못 이김(핸패)' 확률이 55% 이상인 경우와 '강팀 2골 차 이상 승'은 사지 않습니다(우리 기록에서 강팀이 딱 1골 차로 이기는 경우가 모델보다 많았음). 홀짝은 50:50 무작위 시장이라 분석 근거가 없어 사지 않습니다. 주말(금·토·일)에는 온라인 10만원과 별도로 '오프라인 구매' 10만원을 더 씁니다: ${BOT_POLICY.weekend.stake / 10000}만원씩, 조합 배당 ${BOT_POLICY.weekend.oddsMin.toFixed(1)}~${BOT_POLICY.weekend.oddsMax.toFixed(1)}배, 해외 확률 게임만. 실제 구매가 아닌 모의 기록입니다.`;
