// 프로토 배팅 복기 리포트 (읽기 전용, service_role) — 사용자 배팅 · Claude 배팅 · 심층분석 판정을 한 번에.
// 사용: node scripts/proto-review.mjs [시작회차 gmTs]   예) node scripts/proto-review.mjs 260146
//   화면 /proto/my '복기' 탭과 같은 계산(src/lib/proto/review.js)에 Claude 버전별·심층분석 판정별 표를 더한다.
//   2026-12-20 1차 베타 복기(140~150회차)를 다음 복기에도 같은 잣대로 하려고 만든 스크립트. DB에 아무것도 쓰지 않는다.
import { readFileSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
import { TABLES } from '../src/lib/tables.js';
import { MODEL_VERSION } from '../src/lib/proto/predict.js';
import { reviewBets, reviewInsights } from '../src/lib/proto/review.js';
import { slipSignature } from '../src/lib/proto/bets.js';
import { deepStats, parseDeepReason } from '../src/lib/proto/deep.js';

const env = {};
readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').forEach((line) => {
  const m = line.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
});
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const fromGm = Number(process.argv[2]) || 0;

const GAME = `game:${TABLES.protoGames}(sport_code, league_short, home, away, game_ts, bet_type_id, bet_type, bet_name, handi, txt_w, txt_d, txt_l, result_idx,
  preds:${TABLES.protoPreds}(model_version, p_w, p_d, p_l, prob_source))`;
async function all(table, select) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(select).order('id').range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
const shape = (b) => ({
  ...b,
  round_gm_ts: b.round?.gm_ts ?? null,
  legs: (b.legs || []).map((l) => {
    const { preds, ...g } = l.game || {};
    return { ...l, game: { ...g, pred: (preds || []).find((p) => p.model_version === MODEL_VERSION) || null } };
  }),
});
const legsSel = (t) => `legs:${t}(game_id, pick_idx, odds, model_prob, ${GAME})`;
const mine = (await all(TABLES.protoBets, `id, stake, total_odds, model_prob, payout_actual, placed_ts, round:${TABLES.protoRounds}(gm_ts), ${legsSel(TABLES.protoBetLegs)}`))
  .map(shape).filter((b) => b.round_gm_ts >= fromGm);
const bot = (await all(TABLES.protoBotBets, `id, bot, stake, total_odds, model_prob, reason, placed_ts, round:${TABLES.protoRounds}(gm_ts), ${legsSel(TABLES.protoBotBetLegs)}`))
  .map(shape).map((b) => ({ ...b, deep: parseDeepReason(b.reason).deep })).filter((b) => b.round_gm_ts >= fromGm);

const won = (x) => `${x > 0 ? '+' : ''}${Math.round(x).toLocaleString('ko-KR')}`;
const pc = (x, d = 1) => (x == null ? '   -' : `${(x * 100).toFixed(d)}%`);
const slipLine = (r) => `${String(r.key).padEnd(18)} ${String(r.settled).padStart(4)}장 손익 ${won(r.profit).padStart(9)} 수익률 ${pc(r.roi).padStart(7)} (기대 ${pc(r.expRoi)}) 적중 ${r.won}/${r.settled} · 게임 ${pc(r.legRate, 0)} vs ${pc(r.legExp, 0)}`;
const legLine = (r) => `${String(r.key).padEnd(18)} ${String(r.n).padStart(4)}게임 적중 ${pc(r.rate, 0)} vs 모델 ${pc(r.exp, 0)} · 단폴 회수 ${r.singleReturn == null ? '-' : r.singleReturn.toFixed(2)}`;

function section(name, r) {
  console.log(`\n==== ${name} ====`);
  for (const s of reviewInsights(r, name)) console.log(`· ${s}`);
  console.log('\n[폴더 수]'); r.byLegs.forEach((x) => console.log(slipLine(x)));
  console.log('[조합 배당]'); r.byOdds.forEach((x) => console.log(slipLine(x)));
  if (r.byCopy.length) { console.log('[따라 사기]'); r.byCopy.forEach((x) => console.log(slipLine(x))); }
  console.log('[마켓·선택 (10게임 이상)]'); r.byMarket.filter((x) => x.n >= 10).forEach((x) => console.log(legLine(x)));
  console.log('[게임 배당]'); r.byLegOdds.forEach((x) => console.log(legLine(x)));
  const c = r.clv;
  console.log(`[마감 확률 변화] ${c.n}게임 평균 ${c.avg == null ? '-' : `${(c.avg * 100).toFixed(2)}%p`} · 2%p↓ ${pc(c.downShare, 0)} (적중 ${pc(c.downRate, 0)}, n${c.downSettled}) · 나머지 적중 ${pc(c.restRate, 0)} (n${c.restSettled})`);
}

console.log(`프로토 배팅 복기 ${fromGm ? `(${fromGm}회차부터)` : '(전체)'} · 사용자 ${mine.length}장 · Claude ${bot.length}장`);
const botSigs = new Set(bot.map((b) => slipSignature(b.legs)));
const botLegKeys = new Set(bot.flatMap((b) => b.legs.map((l) => `${Number(l.game_id)}:${Number(l.pick_idx)}`)));
section('나', reviewBets(mine, { botSigs, botLegKeys }));
section('Claude', reviewBets(bot));

console.log('\n==== Claude 버전별 ====');
const vers = [...new Set(bot.map((b) => b.bot))].sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
for (const v of vers) console.log(slipLine({ ...reviewBets(bot.filter((b) => b.bot === v)).total, key: v }));
const tagOf = (b) => (String(b.reason).startsWith('국내포함') ? '국내포함' : String(b.reason).startsWith('오프라인') ? '오프라인' : String(b.reason).startsWith('요청') ? '요청' : '온라인(해외)');
for (const t of ['온라인(해외)', '국내포함', '오프라인', '요청']) {
  const bs = bot.filter((b) => tagOf(b) === t); if (bs.length) console.log(slipLine({ ...reviewBets(bs).total, key: `칸: ${t}` }));
}
for (const [k, f] of [['심층분석 있음', (b) => !!b.deep], ['심층분석 없음', (b) => !b.deep]]) {
  const bs = bot.filter(f); if (bs.length) console.log(slipLine({ ...reviewBets(bs).total, key: k }));
}

console.log('\n==== 심층분석 판정 (proto_deep) ====');
const deep = await all(TABLES.protoDeep, `id, stance, bought, pick_idx, odds, model_prob, delta, round:${TABLES.protoRounds}(gm_ts), game:${TABLES.protoGames}(result_idx)`).catch(() => null);
if (!deep) console.log('proto_deep 없음(0011 미적용)');
else {
  const rows = deep.filter((r) => (r.round?.gm_ts ?? 0) >= fromGm).map((r) => ({ ...r, result_idx: r.game?.result_idx ?? null }));
  for (const s of deepStats(rows)) {
    console.log(`${s.key.padEnd(10)} ${String(s.settled).padStart(4)}건 적중 ${pc(s.rate)} vs 배당 기대 ${pc(s.exp)} (보정 후 ${pc(s.adjExp)}) · 단폴 회수 ${s.roi == null ? '-' : s.roi.toFixed(2)}`);
  }
  console.log('→ 유리/불리 판정이 배당 기대와 계속 같으면 심층분석은 기록 전용(BOT_POLICY.deepApply=false)으로 둔다. 유리·불리 각각 100건 넘게 쌓여 차이가 3%p 넘게 유지되면 다시 켜 본다.');
}
console.log('\n표본 30장 미만은 운의 영향이 큽니다. 개인 분석·기록용 리포트입니다.');
