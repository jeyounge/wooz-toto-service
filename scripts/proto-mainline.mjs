// 메인 라인(정배) 백테스트·점검 리포트 (읽기 전용, service_role) — src/lib/proto/mainline.js 규칙의 근거를 같은 잣대로 다시 잰다.
// 사용: node scripts/proto-mainline.mjs [시작회차 gmTs]
//   1) 확정 경기 전체: 정배(모델 최고확률·배당 1.35~2.10·해외 배당)를 국내 배당에 1씩 샀다면 — 기대값 구간별·문턱별·마켓별·앞/뒤 기간
//      (마감 동결 예측 기준. 실제 구매는 마감 1~3시간 전이라 이보다 조금 나쁠 수 있다 — Claude 구매 확률은 마감보다 평균 −1.9%p)
//   2) 메인 라인 레그 심층분석 판정(proto_deep, bot claude-main-v1)별 적중 vs 배당 기대 — '정배가 깨질 위험' 점검이 쓸모 있는지
//   3) Claude 메인 라인 슬립 성적
// DB에 아무것도 쓰지 않는다.
import { readFileSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
import { TABLES } from '../src/lib/tables.js';
import { MODEL_VERSION } from '../src/lib/proto/predict.js';
import { MAIN_POLICY, MAIN_BOT_ID, isMainBet, mainLineLeg } from '../src/lib/proto/mainline.js';
import { settleBet } from '../src/lib/proto/bets.js';

const env = {};
readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').forEach((line) => {
  const m = line.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
});
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const fromGm = Number(process.argv[2]) || 0;
async function all(table, select, f = (q) => q) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await f(db.from(table).select(select)).order('id').range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

const SP = { SC: '축구', BK: '농구', BS: '야구', VL: '배구' };
const MK = { 1: '승무패', 2: '승패', 4: '정수핸디', 5: '소수핸디', 7: '언오버' };
const rounds = await all(TABLES.protoRounds, 'id, gm_ts');
const gmOf = new Map(rounds.map((r) => [r.id, r.gm_ts]));
const games = (await all(TABLES.protoGames, `id, round_id, home, away, game_ts, sport_code, bet_type_id, bet_name, odds_w, odds_d, odds_l, result_idx, preds:${TABLES.protoPreds}(model_version,p_w,p_d,p_l,prob_source)`,
  (q) => q.not('result_idx', 'is', null))).filter((g) => (gmOf.get(g.round_id) || 0) >= fromGm);

// 1) 정배 레그 (문턱 없이 모아 구간별로 본다)
const legs = [];
for (const g of games) {
  if (g.result_idx === 4) continue;
  const pr = (g.preds || []).find((x) => x.model_version === MODEL_VERSION);
  const l = pr ? mainLineLeg({ ...g, pred: pr }, { minEv: 0 }) : null; // 화면·배치와 같은 정배 정의, 기대값 문턱만 풀고
  if (!l) continue;
  const i = l.pick_idx;
  legs.push({ g, o: l.odds, p: l.prob, ev: l.ev, hit: g.result_idx === i, gm: gmOf.get(g.round_id),
    mk: `${SP[g.sport_code] || g.sport_code} ${MK[g.bet_type_id]}`, day: new Date(new Date(g.game_ts).getTime() + 9 * 3600e3).toISOString().slice(0, 10), match: `${g.home}|${g.away}|${g.game_ts}` });
}
const stat = (xs) => {
  const n = xs.length; const hit = xs.filter((l) => l.hit).length; const ret = xs.reduce((a, l) => a + (l.hit ? l.o : 0), 0);
  return { n, rate: n ? hit / n : null, exp: n ? xs.reduce((a, l) => a + l.p, 0) / n : null, roi: n ? ret / n : null };
};
const line = (label, s) => console.log(`${label.padEnd(22)} ${String(s.n).padStart(5)}건 · 적중 ${s.rate == null ? '-' : `${(s.rate * 100).toFixed(1)}%`} vs 모델 ${s.exp == null ? '-' : `${(s.exp * 100).toFixed(1)}%`} · 1만원당 ${s.roi == null ? '-' : `${Math.round(s.roi * 10000).toLocaleString('ko-KR')}원`}`);
const days = new Set(legs.map((l) => l.day)).size;
console.log(`메인 라인 백테스트 · 확정 정배 레그 ${legs.length}건 (배당 ${MAIN_POLICY.legOddsMin}~${MAIN_POLICY.legOddsMax} · 해외 배당 · ${days}일)${fromGm ? ` · ${fromGm}회차부터` : ''}\n`);
console.log('[기대값 구간별]');
const bins = [0, 0.8, 0.85, 0.88, 0.9, 0.92, 0.95, 9];
for (let b = 0; b < bins.length - 1; b++) line(`EV ${bins[b].toFixed(2)}~${bins[b + 1] > 5 ? '' : bins[b + 1].toFixed(2)}`, stat(legs.filter((l) => l.ev >= bins[b] && l.ev < bins[b + 1])));
console.log('\n[문턱별 누적 · 하루 경기 수]');
for (const t of [0.8, 0.85, 0.88, 0.9, 0.92, 0.95]) {
  const xs = legs.filter((l) => l.ev >= t); const s = stat(xs);
  const per = new Map(); for (const l of xs) { if (!per.has(l.day)) per.set(l.day, new Set()); per.get(l.day).add(l.match); }
  line(`EV≥${t.toFixed(2)}${t === MAIN_POLICY.minEv ? ' (현재)' : ''}`, s);
  console.log(`${''.padEnd(22)}       2폴 ≈ ${s.roi == null ? '-' : (s.roi ** 2).toFixed(2)} · 하루 ${([...per.values()].reduce((a, x) => a + x.size, 0) / Math.max(days, 1)).toFixed(1)}경기`);
}
const on = legs.filter((l) => l.ev >= MAIN_POLICY.minEv);
console.log(`\n[마켓별 · EV≥${MAIN_POLICY.minEv}]`);
for (const k of [...new Set(on.map((l) => l.mk))].sort()) { const s = stat(on.filter((l) => l.mk === k)); if (s.n >= 10) line(k, s); }
const gms = [...new Set(on.map((l) => l.gm))].sort((a, b) => a - b); const mid = gms[Math.floor(gms.length / 2)];
console.log(`\n[앞/뒤 기간 · EV≥${MAIN_POLICY.minEv} · 기준 ${mid}회차]`);
line('앞', stat(on.filter((l) => l.gm < mid))); line('뒤', stat(on.filter((l) => l.gm >= mid)));
line('EV<0.90 앞', stat(legs.filter((l) => l.ev < MAIN_POLICY.minEv && l.gm < mid))); line('EV<0.90 뒤', stat(legs.filter((l) => l.ev < MAIN_POLICY.minEv && l.gm >= mid)));

// 2) 메인 라인 심층분석 판정
const deep = await all(TABLES.protoDeep, `id, game_id, pick_idx, odds, model_prob, stance, bought, bot, game:${TABLES.protoGames}(result_idx)`, (q) => q.eq('bot', MAIN_BOT_ID));
console.log(`\n[메인 라인 심층분석 판정 · ${deep.length}건]`);
for (const k of ['전체', '유리', '중립', '불리']) {
  const xs = deep.filter((r) => (k === '전체' || r.stance === k) && r.game?.result_idx != null && r.game.result_idx !== 4)
    .map((r) => ({ o: Number(r.odds) || 0, p: Number(r.model_prob) || 0, hit: r.game.result_idx === r.pick_idx }));
  line(k, stat(xs));
}
console.log('→ 불리(뺀 정배)가 배당 기대보다 덜 맞고, 남긴 쪽(중립·유리)이 기대만큼 맞아야 심층분석이 쓸모 있다. 판정별 100건 전에는 결론 내지 않는다.');

// 3) Claude 메인 라인 슬립
const bets = (await all(TABLES.protoBotBets, `id, stake, total_odds, model_prob, reason, round_id, legs:${TABLES.protoBotBetLegs}(game_id, pick_idx, odds, game:${TABLES.protoGames}(result_idx, game_ts))`,
  (q) => q.eq('bot', MAIN_BOT_ID))).filter(isMainBet);
const st = bets.map((b) => ({ b, s: settleBet(b) })).filter((x) => x.s.status !== 'pending');
const stake = st.reduce((a, x) => a + Number(x.b.stake), 0); const pay = st.reduce((a, x) => a + (x.s.payout || 0), 0);
console.log(`\n[Claude 메인 라인 슬립] ${bets.length}장 · 확정 ${st.length}장 · 적중 ${st.filter((x) => x.s.status === 'won').length}장 · 손익 ${(pay - stake).toLocaleString('ko-KR')}원${stake ? ` · 수익률 ${(((pay - stake) / stake) * 100).toFixed(1)}%` : ''}`);
console.log('\n표본 30장(레그 100건) 미만은 운의 영향이 큽니다. 개인 분석·기록용 리포트입니다.');
