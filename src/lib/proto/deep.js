/**
 * deep.js — Claude 배팅 2단계(심층분석) 순수함수.
 *
 * 1차: 배당(해외 디빅·국내 보정)으로 planBotBets가 살 슬립 후보를 뽑는다.
 * 2차: 그 후보 경기만 Claude Code CLI(구독, API 아님)가 웹 검색으로 최근 경기·뉴스·결장자·동기부여·더비·상대전적을 보고
 *      레그마다 유리/중립/불리 + 확률 보정(±DEEP_MAX_SHIFT)을 돌려준다.
 * 3차: 불리 레그는 막고, 보정 확률로 같은 규칙(v6)을 다시 돌려 산다.
 * 분석 결과는 스키마 변경 없이 proto_bot_bets.reason 뒤에 DEEP_SEP + JSON으로 붙인다.
 * 화면의 예측(픽·확률)은 그대로 두고, 실제 Claude 슬립에만 쓴다.
 */
export const DEEP_SEP = '\n§DEEP§';
export const DEEP_MAX_SHIFT = 0.08;
export const STANCES = ['유리', '중립', '불리'];

/** reason 요약 + 심층분석 JSON → 저장용 문자열 */
export function encodeDeepReason(summary, deep) {
  return deep ? `${summary}${DEEP_SEP}${JSON.stringify(deep)}` : summary;
}

/** 저장된 reason → {summary, deep|null} (심층분석 없는 예전 슬립은 deep null) */
export function parseDeepReason(reason) {
  const s = String(reason || '');
  const i = s.indexOf(DEEP_SEP);
  if (i < 0) return { summary: s, deep: null };
  try { return { summary: s.slice(0, i), deep: JSON.parse(s.slice(i + DEEP_SEP.length)) }; } catch { return { summary: s.slice(0, i), deep: null }; }
}

export const legKey = (gameId, pickIdx) => `${gameId}:${pickIdx}`;

/** Claude 판정 1개를 정리: stance는 세 값 중 하나, delta는 ±DEEP_MAX_SHIFT로 자른다. 불리는 delta ≤ 0, 유리는 ≥ 0. */
export function normVerdict(v) {
  const stance = STANCES.includes(v?.stance) ? v.stance : '중립';
  let d = Number(v?.delta); if (!Number.isFinite(d)) d = 0;
  d = Math.max(-DEEP_MAX_SHIFT, Math.min(DEEP_MAX_SHIFT, d));
  if (stance === '불리') d = Math.min(d, 0);
  if (stance === '유리') d = Math.max(d, 0);
  if (stance === '중립') d = Math.max(-0.03, Math.min(0.03, d));
  return { stance, delta: Math.round(d * 1000) / 1000, why: String(v?.why || '').slice(0, 300) };
}

/**
 * 판정을 게임 예측에 반영한 사본 + 막을 레그 집합.
 * @param {Array} games proto_games 행 + pred
 * @param {Map<string, {stance, delta}>} verdicts legKey → 판정
 */
export function applyDeep(games, verdicts) {
  const blocked = new Set();
  const out = games.map((g) => {
    if (!g.pred) return g;
    let p = [Number(g.pred.p_w) || 0, Number(g.pred.p_d) || 0, Number(g.pred.p_l) || 0];
    let touched = false;
    for (let i = 0; i < 3; i++) {
      const v = verdicts.get(legKey(g.id, i));
      if (!v) continue;
      if (v.stance === '불리') blocked.add(legKey(g.id, i));
      if (!v.delta || !(p[i] > 0)) continue;
      const ni = Math.max(0.01, Math.min(0.97, p[i] + v.delta));
      const rest = p.reduce((a, x, j) => a + (j === i ? 0 : x), 0);
      p = p.map((x, j) => (j === i ? ni : rest > 0 ? (x * (1 - ni)) / rest : x));
      touched = true;
    }
    return touched ? { ...g, pred: { ...g.pred, p_w: p[0], p_d: p[1], p_l: p[2] } } : g;
  });
  return { games: out, blocked };
}

/**
 * 캐시(경기별 분석) → proto_deep 행. bought = 이 회차 Claude 슬립에 든 'game_id:pick_idx' 집합.
 * 이 회차 게임(gameIds)의 레그만 만든다.
 */
export function deepRows(cache, { roundId, gameIds, bought, bot }) {
  const rows = [];
  for (const m of Object.values(cache || {})) {
    const { legs = [], ts, key, ...match } = m;
    for (const v of legs) {
      if (!gameIds.has(v.game_id)) continue;
      rows.push({
        round_id: roundId, game_id: v.game_id, pick_idx: v.pick_idx, odds: v.odds ?? null, model_prob: v.prob ?? null,
        stance: v.stance, delta: v.delta || 0, why: v.why || null, match: { key, ...match },
        bought: bought.has(legKey(v.game_id, v.pick_idx)), bot, analyzed_ts: new Date(ts || Date.now()).toISOString(),
      });
    }
  }
  return rows;
}

/** 이 선택지가 실제로 무슨 뜻인지 (프롬프트·화면용). 핸디는 홈에 적용된다. */
export function legMeaning(g, i) {
  const txt = [g.txt_w, g.txt_d, g.txt_l][i] || ['승', '무', '패'][i];
  const h = g.handi == null ? 0 : Number(g.handi);
  const name = `${g.bet_name || g.bet_type || ''}`.trim();
  if (String(g.bet_type_id) === '4' && Math.abs(h) === 1) {
    const m = h < 0
      ? [`${g.home} 2골 차 이상 승`, `${g.home} 딱 1골 차 승`, `${g.home} 못 이김(무 또는 ${g.away} 승)`]
      : [`${g.home} 안 짐(${g.home} 승 또는 무)`, `${g.away} 딱 1골 차 승`, `${g.away} 2골 차 이상 승`];
    return `${name} ${h > 0 ? '+' : ''}${h} '${txt}' = ${m[i]}`;
  }
  if (String(g.bet_type_id) === '1') return `${name} '${txt}' = ${[`${g.home} 승`, '무승부', `${g.away} 승`][i]}`;
  return `${name}${h ? ` ${h}` : ''} '${txt}'`;
}
