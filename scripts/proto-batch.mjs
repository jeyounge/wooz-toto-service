// 프로토 승부식 배치 — 수집 → 예측 → 결과 마킹 → 자동 복기 (LLM 없음, service_role).
// 사용: node scripts/proto-batch.mjs [gmTs...]
//   인자 없으면: 발매 중 회차 + 결과 대기 경기가 남은 최근 회차를 자동 처리.
//   PREDICT=0 이면 예측 갱신 생략, NOESPN=1 이면 해외 배당·경기 기록 생략, RETRO=0 이면 복기 생략, BOT=0 이면 Claude 배팅 생략.
//   BOT_LEAGUE=남농월예 / BOT_SPORT=SC / BOT_UNTIL=2026-11-27T15:00+09:00 을 주면 이번 배치의 Claude 배팅 후보를 그 리그(league_short)·종목(sport_code)·킥오프 시각까지로 한정한다(요청 경기만 살 때).
//   DEEP=0 이면 심층분석(claude -p)을 아예 돌리지 않는다. v9부터 심층분석은 기록 전용(BOT_POLICY.deepApply=false)이라
//   분석이 실패하거나 CLI 로그인이 풀려 있어도 배당 기준으로 산다(v7~v8은 분석 실패 시 그 배치 구매 중단).
//   DEEP_SCAN_MAX=4: 살 후보 외에 미리 분석할 새 경기 수(구매 마감 6시간 전부터 EV 상위, 배치당). 분석만 한 경기도 proto_deep에 남는다. 3시간 지난 분석은 살 슬립에 들 때만 다시 한다(사용량 절약).
//   텔레그램: .env.local TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID 가 있으면 배팅·구매 마감 리마인더·분석·결과·실패·로그인 만료를 알린다(NOTIFY=0 이면 끔).
//   BOT_REQUEST="UCL 예외" 이면 요청 칸: 회차 예산과 별도로 BOT_REQUEST_STAKE(기본 1만원) 한 장, BOT_REQUEST_LEGS(기본 3-4)폴, '요청 · …' 표시.
//   BOT_REQUEST_RULES=normal 을 더하면 요청 칸도 일반 칸 기준(2~4폴·조합 2~6배·레그당 EV 0.94 등)으로 고른다(예산·구매 창만 예외).
//   BOT_POOL=offline|online 이면 그 칸만 산다(기본 둘 다. 오프라인 칸은 금·토·일만 열림). BOT_DRY=1 이면 살 슬립을 로그로만 보여 주고 저장하지 않는다(BOT_NOW=2026-12-12T21:05+09:00 으로 그 시각 배치 시뮬레이션).
//   메인 라인(src/lib/proto/mainline.js, 2026-12-22): 정배 · 배당 1.35~2.10 · 기대값 0.90+ · 해외 배당 게임으로 2폴(2.2~3.6배) 1만원,
//   회차 10만원을 v9와 따로 센다(bot = claude-main-v1, reason '메인 라인 · …'). 살 레그는 심층분석('정배가 깨질 위험' 점검)을 거쳐
//   '불리'면 빼고, 대신 들어온 레그도 분석한 뒤에만 산다(최대 3번). 분석이 안 되면(로그인·한도) 배당 기준으로 사고 '분석 없음'을 붙인다.
//   구매 마감 = min(게임 마감, 회차 발매 마감). MAIN=0 이면 끔, BOT_POOL에 main이 없으면 끔, 요청 칸(BOT_REQUEST) 실행 때도 끔.
// 원칙: 예측은 킥오프 전까지만 갱신하고 킥오프 후에는 동결 → 적중률이 사후 보정 없이 기록된다.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync, unlinkSync, statSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
import { listOpenProtoRounds, fetchProtoRound } from '../src/lib/proto/betman.js';
import { predictGame, devig, isHit, MODEL_VERSION } from '../src/lib/proto/predict.js';
import { matchExternal, matchEspnFinals, fetchMatchContext } from '../src/lib/proto/espn.js';
import { classifyPred, rawScoreOf, verdictOf } from '../src/lib/proto/retro.js';
import { isFirstHalf } from '../src/lib/proto/accuracy.js';
import { planBotBets, isOfflineBet, BOT_ID, BOT_POLICY, deepScanLegs } from '../src/lib/proto/bot.js';
import { applyDeep, encodeDeepReason, parseDeepReason, deepRows, legMeaning } from '../src/lib/proto/deep.js';
import { settleBet } from '../src/lib/proto/bets.js';
import { planMainBets, mainScanLegs, isMainBet, mainDeadline, MAIN_BOT_ID } from '../src/lib/proto/mainline.js';
import { deepAnalyze, verdictMap, matchKey, loadCache, claudeBin, legState } from './lib/deep-claude.mjs';
import { telegram, loadState, saveState, claudeAuthStatus } from './lib/notify.mjs';
import { buildDomesticCal } from '../src/lib/proto/domesticCal.js';
import { harmonizePicks } from '../src/lib/proto/consistency.js';
import { TABLES } from '../src/lib/tables.js';

const env = {};
readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').forEach((line) => {
  const m = line.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
});
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const now = Date.now();
// --log: 작업 스케줄러 실행용. logs/proto-batch.log에 이어 쓴다.
const LOG_FILE = process.argv.includes('--log') ? new URL('../logs/proto-batch.log', import.meta.url) : null;
if (LOG_FILE) mkdirSync(new URL('../logs/', import.meta.url), { recursive: true });
const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  if (LOG_FILE) appendFileSync(LOG_FILE, line + '\n');
};

// 0008(bet_name·복기 컬럼) 미적용 DB에서도 결과 마킹은 계속되게: 컬럼이 없으면 bet_name을 빼고 복기를 건너뛴다.
const HAS_0008 = await (async () => {
  const a = await db.from(TABLES.protoGames).select('bet_name').limit(1);
  const b = await db.from(TABLES.protoPreds).select('retro_ts').limit(1);
  return !a.error && !b.error;
})();

// 0010(Claude 배팅) 미적용 DB면 Claude 배팅만 건너뛴다.
const HAS_0010 = !(await db.from(TABLES.protoBotBets).select('id').limit(1)).error;
// 0011(심층분석 기록) 미적용이면 분석은 logs/deep 캐시에만 남고, 적용 후 첫 배치에서 회차 캐시를 통째로 올린다.
const HAS_0011 = !(await db.from(TABLES.protoDeep).select('id').limit(1)).error;

async function upsertChunks(table, rows, onConflict, select) {
  const out = [];
  for (let i = 0; i < rows.length; i += 400) {
    let q = db.from(table).upsert(rows.slice(i, i + 400), { onConflict });
    if (select) q = q.select(select);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    if (data) out.push(...data);
  }
  return out;
}

async function processRound(gmTs, saleEndTs) {
  const rows = await fetchProtoRound(gmTs);
  if (!rows.length) { log(`${gmTs}: 게임 없음`); return; }

  const { data: rr, error: rErr } = await db.from(TABLES.protoRounds)
    .upsert({ gm_ts: gmTs, ...(saleEndTs ? { sale_end_ts: saleEndTs } : {}), updated_ts: new Date().toISOString() }, { onConflict: 'gm_ts' })
    .select('id, gm_ts, sale_end_ts').single();
  if (rErr) throw new Error(`round ${gmTs}: ${rErr.message}`);

  // 기존 결과 상태 (결과 마킹 시각 기록용)
  const { data: prev } = await db.from(TABLES.protoGames).select('match_seq, result_idx').eq('round_id', rr.id);
  const prevRes = new Map((prev || []).map((g) => [g.match_seq, g.result_idx]));
  const stamp = new Date().toISOString();
  const gameRows = rows.map(({ bet_name, ...r }) => ({
    ...r, ...(HAS_0008 ? { bet_name } : {}), round_id: rr.id, updated_ts: stamp,
    ...(r.result_idx != null && prevRes.get(r.match_seq) == null ? { result_ts: stamp } : {}),
  }));
  // result_ts 키가 있는 행과 없는 행을 나눠 upsert (없는 행에서 기존 result_ts를 지우지 않도록)
  const withTs = gameRows.filter((g) => 'result_ts' in g), withoutTs = gameRows.filter((g) => !('result_ts' in g));
  const saved = [
    ...(await upsertChunks(TABLES.protoGames, withTs, 'round_id,match_seq', 'id, match_seq')),
    ...(await upsertChunks(TABLES.protoGames, withoutTs, 'round_id,match_seq', 'id, match_seq')),
  ];
  const idOf = new Map(saved.map((g) => [g.match_seq, g.id]));
  const newly = gameRows.filter((g) => g.result_ts).length;

  // ---- 예측 (킥오프 전 게임만) ----
  let predicted = 0, extCount = 0;
  const preds = [];
  if (process.env.PREDICT !== '0') {
    const upcoming = rows.filter((r) => r.game_ts && new Date(r.game_ts).getTime() > now && r.result_idx == null);
    const key = (r) => `${r.home}|${r.away}|${r.game_ts}`;
    let ext = new Map();
    if (process.env.NOESPN !== '1') {
      // 해외 배당은 풀타임 경기 배당 → 전반전 마켓에는 쓰지 않는다
      const base = upcoming.filter((r) => (r.bet_type_id === '1' || r.bet_type_id === '2') && !isFirstHalf(r))
        .map((r) => ({ key: key(r), league_code: r.league_code, game_ts: r.game_ts, home: r.home, away: r.away, dom: devig([r.odds_w, r.odds_d, r.odds_l]) }))
        .filter((it) => it.dom.some((x) => x > 0));
      ext = await matchExternal(base);
      extCount = ext.size;
    }
    const items = upcoming.map((r) => ({ g: r, p: predictGame(r, isFirstHalf(r) ? null : ext.get(key(r)) || null) }));
    // 같은 경기 승무패·핸디 픽이 서로 모순되지 않게 (consistency.js)
    for (const { g: r, p } of harmonizePicks(items)) {
      if (!p || !idOf.get(r.match_seq)) continue;
      preds.push({ game_id: idOf.get(r.match_seq), ...p, created_ts: stamp });
    }
    await upsertChunks(TABLES.protoPreds, preds, 'game_id,model_version');
    predicted = preds.length;
  }

  // ---- 회차 상태 ----
  const pending = rows.filter((r) => r.result_idx == null && r.proto_status !== '9').length;
  const saleEnd = rr.sale_end_ts ? new Date(rr.sale_end_ts).getTime() : null;
  const status = pending === 0 ? 'settled' : saleEnd && saleEnd < now ? 'closed' : 'open';
  await db.from(TABLES.protoRounds).update({ status }).eq('id', rr.id);

  log(`${gmTs}: 게임 ${rows.length} · 결과 신규 ${newly} · 대기 ${pending} · 예측 ${predicted} (해외 매칭 경기 ${extCount}) · ${status}`);
  if (status === 'open' && preds.length && process.env.BOT !== '0') {
    if (!HAS_0010) log(`   ${gmTs} Claude 배팅 건너뜀: 0010 마이그레이션 미적용`);
    else {
      try { await botRound(rr.id, gmTs, gameRows, idOf, preds, rr.sale_end_ts); } catch (e) {
        log(`   ${gmTs} Claude 배팅 실패: ${e.message}`); process.exitCode = 1;
        await telegram(env, `⚠️ ${gmTs}회차 Claude 배팅 배치 오류: ${e.message.slice(0, 300)}`, { log });
      }
    }
  }
  await summarize(rr.id, gmTs);
  if (!HAS_0008) log(`   ${gmTs} 복기 건너뜀: 0008 마이그레이션 미적용`);
  else if (process.env.RETRO !== '0') {
    try { await retroRound(rr.id, gmTs); } catch (e) { log(`   ${gmTs} 복기 실패(결과 마킹은 완료): ${e.message}`); process.exitCode = 1; }
  }
}

/**
 * Claude 배팅 (bot.js): 이번 배치에서 갓 계산한 예측으로 회차 예산(나눠 쓰기 상한) 안에서 산다.
 * 이미 산 슬립(금액·경기·결과)은 DB에서 다시 읽어 배치가 여러 번 돌아도 예산·중복을 넘지 않고, 직전 결과로 모드를 정한다.
 */
async function botRound(roundId, gmTs, gameRows, idOf, preds, saleEndTs = null) {
  const { data: prevBets, error } = await db.from(TABLES.protoBotBets)
    .select(`stake, total_odds, reason, legs:${TABLES.protoBotBetLegs}(game_id, pick_idx, odds, game:${TABLES.protoGames}(home, away, game_ts, result_idx))`)
    .eq('round_id', roundId); // 버전 무관 — 회차 예산·중복은 모든 Claude 슬립 기준
  if (error) throw new Error(error.message);
  const predOf = new Map(preds.map((p) => [p.game_id, p]));
  // 회차 전 게임(예산 풀림 비율 계산용). 예측 없는 게임은 후보에서 자동 제외된다.
  const games = gameRows.map((r) => ({ ...r, id: idOf.get(r.match_seq), pred: predOf.get(idOf.get(r.match_seq)) || null })).filter((g) => g.id);
  const domesticCal = await loadDomesticCal();
  const until = process.env.BOT_UNTIL ? new Date(process.env.BOT_UNTIL).getTime() : Infinity;
  const { BOT_LEAGUE, BOT_SPORT, BOT_UNTIL, BOT_POOL } = process.env;
  const only = BOT_LEAGUE || BOT_SPORT || BOT_UNTIL
    ? new Set(games.filter((g) => (!BOT_LEAGUE || g.league_short === BOT_LEAGUE) && (!BOT_SPORT || g.sport_code === BOT_SPORT)
      && new Date(g.game_ts).getTime() <= until).map((g) => g.id))
    : null;
  const pools = BOT_POOL ? BOT_POOL.split(',') : undefined;
  const policy = requestPolicy();
  // BOT_NOW: 저장 없는 시뮬레이션(BOT_DRY=1)에서만 '그 시각 배치라면 무엇을 샀나'를 본다
  const botNow = process.env.BOT_DRY === '1' && process.env.BOT_NOW ? new Date(process.env.BOT_NOW).getTime() : now;
  const gOfAll = new Map(games.map((g) => [g.id, g]));
  // 메인 라인 슬립은 v9 예산·경기 중복에서 뺀다(비교군을 따로) — 메인 라인은 자기 슬립만 센다
  const allPrev = prevBets || [];
  const mainPrev = allPrev.filter(isMainBet);
  const base = { now: botNow, prevBets: allPrev.filter((b) => !isMainBet(b)), domesticCal, onlyGameIds: only, pools, policy };
  let plan = planBotBets(games, base);
  const mainOn = process.env.MAIN !== '0' && !process.env.BOT_REQUEST && (!BOT_POOL || BOT_POOL.split(',').includes('main'));
  const mainGames = only ? games.filter((g) => only.has(g.id)) : games;
  const mainOpts = { now: botNow, prevBets: mainPrev, saleEndTs };
  let mainPlan = mainOn ? planMainBets(mainGames, mainOpts) : { bets: [], candidates: [], cap: 0, spent: 0 };
  const mainLeg = (l) => ({ game: l.game, pick_idx: l.pick_idx, odds: l.odds, prob: l.prob, main: true });
  const mainLegsOf = (p) => p.bets.flatMap((b) => b.legs.map((l) => ({ game: gOfAll.get(l.game_id), pick_idx: l.pick_idx, odds: l.odds, prob: l.model_prob, main: true })));
  const gOf = gOfAll;
  // v9: 로그인이 풀린 게 확인되면(notifyAuth) claude -p를 부르지 않는다 — 매시 실패만 쌓이고, 구매는 배당 기준으로 계속
  const deepOn = process.env.DEEP !== '0' && !plan.closed && authOk !== false;
  const applyOn = !!BOT_POLICY.deepApply; // v9 false: 분석은 기록·표시만, 살 슬립은 배당 기준 그대로
  const newKeys = new Set(); const deepErrors = [];
  let analyses = new Map();
  if (deepOn) {
    // v8.1 2단계: 살 후보(구매 창) + 미리 분석 후보(구매 마감 6시간 전부터 EV 상위 DEEP_SCAN_MAX경기)를 심층분석
    // → 불리 레그 막고 확률 보정 → 같은 규칙으로 다시. 새로 들어온 경기는 다시 분석(최대 3번). 안 산 후보의 분석도 proto_deep에 남는다.
    // 살 후보를 먼저 분석하고(deepAnalyze는 넘긴 순서대로 4경기씩), 일부 묶음이 실패하면 분석 안 된 레그가 낀 슬립만 안 산다(v7~v8, applyOn).
    const legsOf = (p) => p.bets.flatMap((b) => b.legs.map((l) => ({ game: gOf.get(l.game_id), pick_idx: l.pick_idx, odds: l.odds, prob: l.model_prob })));
    // 미리 분석: 창 안 후보 전부 중 캐시가 살아 있는 건 그대로 쓰고(비용 없음), 처음 보는 경기만 DEEP_SCAN_MAX경기 새로 분석한다.
    // 3시간 지난(stale) 분석은 미리 분석에서 다시 하지 않는다 — 살 슬립 레그(legsOf(plan))일 때만 다시 확인(12/13 사용자: 구독 사용량 절약, 배치당 8→4경기)
    const scanMax = Number(process.env.DEEP_SCAN_MAX || 4);
    const cache0 = loadCache(gmTs);
    // 메인 라인 미리 분석 후보를 v9 후보보다 먼저(새 경기 DEEP_SCAN_MAX 한도는 같이 쓴다 — 사용량은 그대로)
    const scanAll = [...(mainOn ? mainScanLegs(mainGames, mainOpts).map(mainLeg) : []),
      ...deepScanLegs(games, { now: botNow, prevBets: base.prevBets, policy, domesticCal, onlyGameIds: only, maxMatches: 60 })];
    const newScanKeys = []; const st = (l) => legState(cache0, l, now);
    for (const l of scanAll) { const k = matchKey(l.game); if (st(l) === 'none' && !newScanKeys.includes(k) && newScanKeys.length < scanMax) newScanKeys.push(k); }
    const scan = scanAll.filter((l) => st(l) === 'fresh' || newScanKeys.includes(matchKey(l.game)));
    const pool = [];
    for (const l of [...mainLegsOf(mainPlan), ...legsOf(plan), ...scan]) if (!pool.some((x) => x.game.id === l.game.id && x.pick_idx === l.pick_idx)) pool.push(l);
    for (let pass = 0; pass < (applyOn ? 3 : 1); pass++) {
      const legs = (pass === 0 ? pool : legsOf(plan)).filter((l) => !analyses.get(matchKey(l.game))?.legs?.some((v) => v.game_id === l.game.id && v.pick_idx === l.pick_idx));
      if (!legs.length) break;
      const got = await deepAnalyze(gmTs, legs, { now, log });
      for (const [k, v] of got) analyses.set(k, v);
      for (const k of got.fresh || []) newKeys.add(k);
      deepErrors.push(...(got.errors || []));
      if (applyOn) {
        const adj = applyDeep(games, verdictMap(analyses));
        plan = planBotBets(adj.games, { ...base, blockedLegs: adj.blocked });
      }
      if ((got.errors || []).some((e) => e.kind !== 'other')) break;
    }
    // 메인 라인: '불리' 레그를 빼고 다시 고른다. 대신 들어온 레그가 분석 전이면 분석하고 다시(최대 3번)
    const analyzed = (l) => analyses.get(matchKey(l.game))?.legs?.some((v) => v.game_id === l.game.id && v.pick_idx === l.pick_idx);
    if (mainOn && mainPlan.bets.length) {
      for (let pass = 0; pass < 3; pass++) {
        const blocked = new Set([...verdictMap(analyses)].filter(([, v]) => v.stance === '불리').map(([k]) => k));
        mainPlan = planMainBets(mainGames, { ...mainOpts, blockedLegs: blocked });
        const missing = mainLegsOf(mainPlan).filter((l) => !analyzed(l));
        if (!missing.length || deepErrors.some((e) => e.kind !== 'other')) break;
        const got = await deepAnalyze(gmTs, missing, { now, log });
        for (const [k, v] of got) analyses.set(k, v);
        for (const k of got.fresh || []) newKeys.add(k);
        deepErrors.push(...(got.errors || []));
      }
      // 마지막 분석까지 반영해 한 번 더 고른다. 분석이 정상인데도 분석 전 레그가 남은 슬립은 다음 배치로 미룬다
      // (그 레그는 다음 배치 첫 분석에 들어간다). 로그인·한도로 분석이 막혔으면 배당 기준으로 사고 '분석 없음'을 붙인다.
      const blocked = new Set([...verdictMap(analyses)].filter(([, v]) => v.stance === '불리').map(([k]) => k));
      mainPlan = planMainBets(mainGames, { ...mainOpts, blockedLegs: blocked });
      if (!deepErrors.some((e) => e.kind !== 'other')) {
        mainPlan.bets = mainPlan.bets.filter((b) => b.legs.every((l) => analyzed({ game: gOf.get(l.game_id), pick_idx: l.pick_idx })));
      }
    }
    if (deepErrors.length) process.exitCode = 1;
    if (!plan.bets.length && analyses.size) log(`   ${gmTs} 심층분석 ${analyses.size}경기(새로 ${newKeys.size}) — 살 슬립 없음(분석은 기록)`);
    // 산 슬립에는 경기별 분석을 reason 뒤에 붙인다. v7~v8(applyOn)은 분석이 안 된 레그가 남은 슬립을 사지 않았다.
    // v9는 분석이 일부·전부 실패해도 산다 — 분석된 경기만 붙인다.
    const vm = verdictMap(analyses);
    plan.bets = plan.bets.filter((b) => !applyOn || b.legs.every((l) => vm.has(`${l.game_id}:${l.pick_idx}`))).map((b) => {
      const matches = [...new Set(b.legs.map((l) => matchKey(gOf.get(l.game_id))))].map((k) => analyses.get(k)).filter(Boolean);
      return matches.length ? { ...b, reason: encodeDeepReason(`${b.reason} · 심층분석`, { v: 1, matches }) } : b;
    });
    mainPlan.bets = mainPlan.bets.map((b) => {
      const matches = [...new Set(b.legs.map((l) => matchKey(gOf.get(l.game_id))))].map((k) => analyses.get(k)).filter(Boolean);
      const all = b.legs.every((l) => analyzed({ game: gOf.get(l.game_id), pick_idx: l.pick_idx }));
      return { ...b, reason: encodeDeepReason(`${b.reason} · ${all ? '심층분석' : '분석 없음'}`, matches.length ? { v: 1, matches } : null) };
    });
  } else if (mainPlan.bets.length) {
    mainPlan.bets = mainPlan.bets.map((b) => ({ ...b, reason: `${b.reason} · 분석 없음` }));
  }
  const allNew = [...plan.bets, ...mainPlan.bets];
  for (const s of process.env.BOT_DRY === '1' ? [] : allNew) {
    const { data: bet, error: e1 } = await db.from(TABLES.protoBotBets)
      .insert({ bot: isMainBet(s) ? MAIN_BOT_ID : BOT_ID, round_id: roundId, stake: s.stake, total_odds: s.total_odds, model_prob: s.model_prob, reason: s.reason })
      .select('id').single();
    if (e1) throw new Error(e1.message);
    const { error: e2 } = await db.from(TABLES.protoBotBetLegs).insert(s.legs.map((l) => ({ bet_id: bet.id, ...l })));
    if (e2) { await db.from(TABLES.protoBotBets).delete().eq('id', bet.id); throw new Error(e2.message); }
  }
  if (HAS_0011) await syncDeep(roundId, gmTs, games, allPrev, process.env.BOT_DRY === '1' ? [] : allNew);
  const total = plan.spent + plan.bets.filter((s) => !isOfflineBet(s)).reduce((a, s) => a + s.stake, 0);
  if (plan.closed) { log(`   ${gmTs} Claude 배팅: 구매 시간 아님(23~06시) · 누적 ${plan.spent.toLocaleString('ko-KR')}원`); return; }
  const won = (x) => `${x.toLocaleString('ko-KR')}원`;
  const nOff = plan.bets.filter(isOfflineBet).length;
  log(`   ${gmTs} Claude 배팅 [${plan.mode}${plan.lastCall && BOT_POLICY.lastCallFill ? '·마감 소진' : ''}] 온라인 ${plan.bets.length - nOff}장 신규 · 누적 ${won(total)} / 현재 상한 ${won(plan.cap)}`
    + (plan.weekend ? ` | 주말 오프라인 ${nOff}장 신규 · 누적 ${won(plan.offline.spent)} / 현재 상한 ${won(plan.offline.cap)}` : ''));
  if (mainOn) log(`   ${gmTs} 메인 라인: 구매 창 후보 ${mainPlan.candidates.length}경기 · ${mainPlan.bets.length}장 신규 · 누적 ${won(mainPlan.spent + mainPlan.bets.reduce((a, s) => a + s.stake, 0))} / 현재 상한 ${won(mainPlan.cap)}`);
  const kst = (t) => new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');
  for (const s of allNew) {
    const pr = parseDeepReason(s.reason);
    log(`     ${s.stake.toLocaleString('ko-KR')}원 ${s.total_odds}배 · ${pr.summary}`);
    for (const m of pr.deep?.matches || []) log(`       ◈ ${m.home} vs ${m.away}: ${m.summary} ${(m.legs || []).map((v) => `[${v.pick_idx}:${v.stance}${v.delta ? ` ${v.delta > 0 ? '+' : ''}${Math.round(v.delta * 100)}%p` : ''}]`).join(' ')}`);
    for (const l of s.legs) {
      const g = gOf.get(l.game_id);
      log(`       - ${kst(g.game_ts)} ${g.league_short} ${g.home} vs ${g.away} ${g.bet_name || ''}${g.handi ? ` ${g.handi}` : ''} → ${[g.txt_w, g.txt_d, g.txt_l][l.pick_idx] || l.pick_idx} ${l.odds} (${Math.round(l.model_prob * 100)}%)`);
    }
  }
  if (process.env.BOT_DRY !== '1') await notifyRound(gmTs, gOf, allNew, allPrev, analyses, newKeys, deepErrors, saleEndTs);
}

const hm = (t) => new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(11, 16);
const md = (t) => new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');
const pctS = (p) => `${Math.round(Number(p) * 100)}%`;
const deltaS = (d) => (d ? ` ${d > 0 ? '+' : ''}${Math.round(d * 100)}%p` : '');

/** 이번 배치 알림: 산 슬립 · 새로 한 심층분석 · 분석 실패 (텔레그램 설정 없으면 조용히 건너뜀) */
async function notifyRound(gmTs, gOf, bets, prevBets, analyses, newKeys, errors, saleEndTs = null) {
  const st = loadState(); const t = Date.now();
  const verdictOf = (gid, pi) => { for (const a of analyses.values()) { const v = (a.legs || []).find((x) => x.game_id === gid && x.pick_idx === pi); if (v) return v; } return null; };
  for (const b of bets) {
    const legs = b.legs.map((l) => ({ ...l, g: gOf.get(l.game_id) }));
    const deadline = Math.min(...legs.map((l) => mainDeadline(l.g.game_ts, saleEndTs))); // 회차 발매 마감이 더 이르면 그쪽
    const lines = legs.map((l, i) => {
      const v = verdictOf(l.game_id, l.pick_idx);
      return `${i + 1}) ${md(l.g.game_ts)} ${l.g.league_short} ${l.g.home} vs ${l.g.away}\n   ${legMeaning(l.g, l.pick_idx)} · ${l.odds} · ${pctS(l.model_prob)}${v ? ` · ${v.stance}${deltaS(v.delta)}` : ''}${v?.why ? `\n   ${v.why}` : ''}`;
    });
    await telegram(env, `◈ Claude ${isMainBet(b) ? '메인 라인' : '배팅'} · ${gmTs}회차\n${b.stake.toLocaleString('ko-KR')}원 · ${b.total_odds}배 · 적중확률 ${pctS(b.model_prob)} · ${b.legs.length}폴\n구매 마감 ≈ ${hm(deadline)} (가장 이른 경기, 킥오프 30분 전·23시·회차 마감 기준)\n\n${lines.join('\n')}\n\n모의 배팅 기록입니다.`, { log });
  }
  if (newKeys.size) {
    const bought = new Set([...prevBets, ...bets].flatMap((b) => (b.legs || []).map((l) => `${l.game_id}:${l.pick_idx}`)));
    const ms = [...newKeys].map((k) => analyses.get(k)).filter(Boolean);
    const cnt = { 유리: 0, 중립: 0, 불리: 0 };
    const rows = ms.map((m) => {
      const legs = (m.legs || []).map((v) => { cnt[v.stance] = (cnt[v.stance] || 0) + 1; const g = gOf.get(v.game_id); return `   ${bought.has(`${v.game_id}:${v.pick_idx}`) ? '◈' : '◇'} ${g ? legMeaning(g, v.pick_idx) : v.pick_idx} · ${v.stance}${deltaS(v.delta)}`; });
      const g0 = gOf.get(m.legs?.[0]?.game_id);
      return `· ${g0 ? `${md(g0.game_ts)} ` : ''}${m.home} vs ${m.away}\n${legs.join('\n')}${m.summary ? `\n   ${m.summary}` : ''}`;
    });
    await telegram(env, `🔍 심층분석 ${ms.length}경기 · ${gmTs}회차 (유리 ${cnt.유리} · 중립 ${cnt.중립} · 불리 ${cnt.불리})\n◈ = 배팅에 넣음, ◇ = 분석만\n\n${rows.join('\n\n')}`, { log, silent: true });
  }
  for (const kind of [...new Set(errors.map((e) => e.kind))]) {
    const key = `err_${kind}`; const gap = kind === 'other' ? 1 : 3;
    if (st[key] && t - st[key] < gap * 3600e3) continue; // 같은 종류는 몇 시간에 한 번만
    const e = errors.find((x) => x.kind === kind);
    // v9: 심층분석은 기록 전용 → 분석이 안 돼도 배당 기준으로 산다 (v7~v8은 '배팅하지 않습니다')
    const buyNote = BOT_POLICY.deepApply ? '분석이 안 된 경기는 배팅하지 않습니다.' : 'Claude 배팅은 배당 기준으로 계속합니다(분석 기록만 빠짐).';
    const msg = kind === 'login' ? `⚠️ Claude 로그인이 막혀 심층분석을 못 했습니다. ${buyNote}\nPC 터미널에서 claude 를 실행해 /login 으로 다시 로그인해 주세요.`
      : kind === 'limit' ? `⏳ Claude 구독 사용량 한도로 심층분석이 멈췄습니다. ${buyNote} 한도가 풀리면 다음 배치부터 다시 분석합니다.`
      : `⚠️ 심층분석 일부 실패(${gmTs}회차). ${buyNote}\n${e.message.slice(0, 300)}`;
    if (await telegram(env, msg, { log })) st[key] = t;
  }
  saveState(st);
}

/** 배치마다: Claude CLI 로그인 상태(만료 48시간 전 하루 한 번 경고, 로그아웃이면 3시간마다) */
/** notifyAuth 결과: true 로그인됨 / false 로그아웃 확인 / null 모름(확인 실패·안 함) — false면 이번 배치는 심층분석을 건너뛴다 */
let authOk = null;
async function notifyAuth() {
  if (process.env.DEEP === '0') return;
  const st = loadState(); const t = Date.now();
  const a = await claudeAuthStatus(claudeBin());
  authOk = a.error ? null : !!a.loggedIn;
  const day = new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
  if (a.error || !a.loggedIn) {
    log(`Claude CLI 로그인 확인 실패: ${a.error || '로그아웃 상태'}`);
    if (!st.authBad || t - st.authBad > 3 * 3600e3) { if (await telegram(env, `⚠️ Claude CLI 로그인 ${a.error ? `확인 실패: ${a.error}` : '이 풀렸습니다'}. 심층분석이 멈춥니다(Claude 배팅은 배당 기준으로 계속).\nPC 터미널에서 claude 를 실행해 /login 해 주세요.`, { log })) st.authBad = t; }
  } else {
    delete st.authBad;
    const left = a.loginExpiresAt ? new Date(a.loginExpiresAt).getTime() - t : Infinity;
    if (left < 48 * 3600e3 && st.authWarnDay !== day) {
      if (await telegram(env, `🔑 Claude CLI 로그인이 ${md(a.loginExpiresAt)}(KST)에 만료됩니다(약 ${Math.max(0, Math.round(left / 3600e3))}시간 남음).\n그 전에 PC 터미널에서 claude 실행 → /login 으로 갱신해 주세요.`, { log })) st.authWarnDay = day;
    }
  }
  saveState(st);
}

/**
 * 구매 마감 리마인더: 산 슬립의 구매 마감(가장 이른 레그 기준) 전 마지막 배치에서 한 번 더 알린다.
 * 배치는 매시 :05에 돌므로 '마감까지 65분 이내 남은 배치'가 마지막 배치다. 방금(50분 안) 산 슬립은 배팅 알림에 마감이 있으니 생략.
 * 회차 처리(심층분석으로 길어짐) 전에 보내서 배치 시작 시각 기준으로 제때 간다.
 */
async function notifyDeadlines() {
  const t = Date.now();
  const { data, error } = await db.from(TABLES.protoBotBets)
    .select(`id, stake, total_odds, placed_ts, reason, round:${TABLES.protoRounds}(gm_ts, sale_end_ts), legs:${TABLES.protoBotBetLegs}(game_id, pick_idx, odds, game:${TABLES.protoGames}(home, away, game_ts, league_short, bet_type_id, bet_name, handi, txt_w, txt_d, txt_l))`)
    .gte('placed_ts', new Date(t - 3 * 86400e3).toISOString()).order('id');
  if (error || !data) return;
  const st = loadState(); const done = new Set(st.reminded || []);
  for (const b of data) {
    if (done.has(b.id) || !b.legs?.length || t - new Date(b.placed_ts).getTime() < 50 * 60e3) continue;
    const deadline = Math.min(...b.legs.map((l) => mainDeadline(l.game.game_ts, b.round?.sale_end_ts)));
    const left = deadline - t;
    if (left <= 0 || left > 65 * 60e3) continue;
    const legs = b.legs.map((l) => `· ${md(l.game.game_ts)} ${l.game.league_short} ${l.game.home} vs ${l.game.away} · ${legMeaning(l.game, l.pick_idx)} ${l.odds}`);
    if (await telegram(env, `⏰ 구매 마감 ${hm(deadline)} (${Math.round(left / 60e3)}분 남음) · Claude ${isMainBet(b) ? '메인 라인 ' : ''}슬립 #${b.id} (${b.round?.gm_ts}회차)\n${Number(b.stake).toLocaleString('ko-KR')}원 · ${b.total_odds}배 · ${b.legs.length}폴\n${legs.join('\n')}`, { log })) done.add(b.id);
  }
  saveState({ ...loadState(), reminded: [...done].slice(-300) });
}

/** 결과가 난 Claude 슬립 알림(적중/낙첨, 한 번씩). 처음 켤 때는 이미 끝난 슬립을 알리지 않고 표시만 해 둔다. */
async function notifySettled() {
  const since = new Date(Date.now() - 14 * 86400e3).toISOString();
  const { data, error } = await db.from(TABLES.protoBotBets)
    .select(`id, stake, total_odds, model_prob, reason, placed_ts, round:${TABLES.protoRounds}(gm_ts), legs:${TABLES.protoBotBetLegs}(game_id, pick_idx, odds, game:${TABLES.protoGames}(home, away, game_ts, league_short, bet_type_id, bet_name, handi, txt_w, txt_d, txt_l, result_idx, result_score))`)
    .gte('placed_ts', since).order('id');
  if (error || !data) return;
  const st = loadState(); const done = new Set(st.settled || []);
  const first = !st.settledInit;
  for (const b of data) {
    if (done.has(b.id)) continue;
    const s = settleBet(b);
    if (s.status === 'pending') continue;
    done.add(b.id);
    if (first) continue;
    const head = s.status === 'won' ? '✅ 적중' : s.status === 'lost' ? '❌ 낙첨' : '↩️ 적중특례(환불)';
    const legs = s.legs.map((l) => `${l.result === 'hit' ? 'O' : l.result === 'miss' ? 'X' : '-'} ${l.game.home} vs ${l.game.away} · ${legMeaning(l.game, l.pick_idx)} ${l.odds}${l.game.result_score ? ` (${l.game.result_score})` : ''}`);
    await telegram(env, `${head} · Claude 슬립 #${b.id} (${b.round?.gm_ts}회차)\n${Number(b.stake).toLocaleString('ko-KR')}원 · ${s.effOdds}배 → ${(s.payout || 0).toLocaleString('ko-KR')}원\n${legs.join('\n')}`, { log, silent: true });
  }
  saveState({ ...loadState(), settled: [...done].slice(-500), settledInit: true });
}

/** logs/deep 회차 캐시 → proto_deep upsert. bought = 이 회차 Claude 슬립(기존 + 이번)에 든 레그. */
async function syncDeep(roundId, gmTs, games, prevBets, newBets) {
  const bought = new Set([...prevBets, ...newBets].flatMap((b) => (b.legs || []).map((l) => `${l.game_id}:${l.pick_idx}`)));
  const rows = deepRows(loadCache(gmTs), { roundId, gameIds: new Set(games.map((g) => g.id)), bought, bot: BOT_ID, mainBot: MAIN_BOT_ID });
  if (!rows.length) return;
  const { error } = await db.from(TABLES.protoDeep).upsert(rows, { onConflict: 'game_id,pick_idx' });
  if (error) log(`   ${gmTs} 심층분석 기록 실패: ${error.message}`);
}

/** BOT_REQUEST가 있으면 요청 칸 정책(회차 예산과 별도, 3~4폴, 해외 확률만), 없으면 기본 정책 */
function requestPolicy() {
  const label = process.env.BOT_REQUEST;
  if (!label) return BOT_POLICY;
  const stake = Number(process.env.BOT_REQUEST_STAKE || 10000);
  // BOT_REQUEST_RULES=normal: 예산(회차 10만원 밖)·구매 창만 예외, 고르는 기준은 일반 칸(현재 BOT_ID 규칙) 그대로
  // — 회차 예산이 이미 찬 뒤 새 규칙의 첫 비교 슬립을 살 때 (2026-12-20 v9 첫 배팅)
  if (process.env.BOT_REQUEST_RULES === 'normal') return { ...BOT_POLICY, tag: `요청 · ${label}`, fullCap: true, budget: stake };
  const [minLegs, maxLegs] = String(process.env.BOT_REQUEST_LEGS || '3-4').split('-').map(Number);
  const M = { label: `${minLegs}~${maxLegs || minLegs}폴`, stake, oddsMin: Number(process.env.BOT_REQUEST_ODDS_MIN || 3), oddsMax: Number(process.env.BOT_REQUEST_ODDS_MAX || 15), minProb: 0.05 };
  return { ...BOT_POLICY, tag: `요청 · ${label}`, fullCap: true, budget: stake, minLegs, maxLegs: maxLegs || minLegs, minEv: Number(process.env.BOT_REQUEST_MIN_EV || 0.7), minGeoEv: null, multiLegMinProb: 0,
    modes: { normal: M, press: M, safe: M }, domestic: { ...BOT_POLICY.domestic, capShare: 0 } };
}

/** 국내배당 보정표: DB의 결과 확정 게임 전체(배당 구간 → 실제 적중률). 배치당 한 번만 읽는다. */
let domCalCache = null;
async function loadDomesticCal() {
  if (domCalCache) return domCalCache;
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(TABLES.protoGames).select('odds_w, odds_d, odds_l, result_idx')
      .not('result_idx', 'is', null).neq('result_idx', 4).order('id').range(from, from + 999);
    if (error) throw new Error(`보정표: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  domCalCache = buildDomesticCal(rows);
  log(`   국내배당 보정표: 확정 ${rows.length}경기 · 계수 ${domCalCache.map((b) => b.factor.toFixed(3)).join('/')}`);
  return domCalCache;
}

/** 회차 적중 요약 (확정 경기 기준) */
async function summarize(roundId, gmTs) {
  const { data } = await db.from(TABLES.protoGames)
    .select(`sport, bet_type, result_idx, preds:${TABLES.protoPreds}(pick_idx, pick_prob, value_idx, value_ev, pick_odds, model_version)`)
    .eq('round_id', roundId).not('result_idx', 'is', null);
  const rows = (data || []).map((g) => ({ g, p: (g.preds || []).find((x) => x.model_version === MODEL_VERSION) })).filter((x) => x.p && isHit(x.g.result_idx, x.p.pick_idx) != null);
  if (!rows.length) return;
  const hit = rows.filter((x) => isHit(x.g.result_idx, x.p.pick_idx)).length;
  const exp = rows.reduce((s, x) => s + Number(x.p.pick_prob), 0);
  log(`   ${gmTs} 적중 ${hit}/${rows.length} (${(100 * hit / rows.length).toFixed(1)}%, 예상 ${(100 * exp / rows.length).toFixed(1)}%)`);
}

/**
 * 자동 복기: 결과 확정 + 예측 있음 + 아직 복기 안 한 건마다 실패 원인 태그·한 줄 노트.
 * 틀린 축구 경기는 ESPN 경기 기록(골 시간·PK·퇴장·슈팅)을 붙인다 (매칭 = 킥오프·스코어·이름).
 */
async function retroRound(roundId, gmTs) {
  const games = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(TABLES.protoGames)
      .select(`id, sport_code, league_code, home, away, game_ts, bet_type_id, bet_name, handi, txt_w, txt_d, txt_l, result_idx, result_score, preds:${TABLES.protoPreds}(id, model_version, pick_idx, pick_prob, flags, retro_ts)`)
      .eq('round_id', roundId).not('result_idx', 'is', null).range(from, from + 999);
    if (error) throw new Error(error.message);
    games.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const mkey = (g) => `${g.home}|${g.away}|${g.game_ts}`;
  const byMatch = new Map();
  for (const g of games) { if (!byMatch.has(mkey(g))) byMatch.set(mkey(g), []); byMatch.get(mkey(g)).push(g); }
  const todo = games.map((g) => ({ g, p: (g.preds || []).find((x) => x.model_version === MODEL_VERSION) }))
    .filter(({ g, p }) => p && !p.retro_ts && isHit(g.result_idx, p.pick_idx) != null);
  if (!todo.length) return;

  // 틀린 축구 경기만 ESPN 경기 기록
  const ctxOf = new Map();
  if (process.env.NOESPN !== '1') {
    const missKeys = new Set(todo.filter(({ g, p }) => g.sport_code === 'SC' && !isFirstHalf(g) && !isHit(g.result_idx, p.pick_idx)).map(({ g }) => mkey(g)));
    const items = [...missKeys].map((k) => { const g = byMatch.get(k)[0]; return { key: k, league_code: g.league_code, game_ts: g.game_ts, home: g.home, away: g.away, raw: rawScoreOf(byMatch.get(k)) }; });
    const matched = await matchEspnFinals(items);
    for (const it of items) { const m = matched.get(it.key); if (m) ctxOf.set(it.key, await fetchMatchContext(m, it.raw)); }
  }

  const stamp = new Date().toISOString();
  const updates = [];
  const cnt = { luck: 0, close: 0, read: 0 };
  for (const { g, p } of todo) {
    const half = isFirstHalf(g);
    const r = classifyPred(g, p, rawScoreOf(byMatch.get(mkey(g)), half), half ? null : ctxOf.get(mkey(g)) || null);
    if (!r) continue;
    if (r.tags.length || r.note) cnt[verdictOf(r.tags)]++;
    updates.push({ id: p.id, miss_tags: r.tags, retro_note: r.note, retro_ts: stamp });
  }
  // 행마다 다른 값이라 update를 병렬 묶음으로
  for (let i = 0; i < updates.length; i += 25) {
    const res = await Promise.all(updates.slice(i, i + 25).map(({ id, ...v }) => db.from(TABLES.protoPreds).update(v).eq('id', id)));
    const err = res.find((x) => x.error); if (err) throw new Error(err.error.message);
  }
  log(`   ${gmTs} 복기 ${updates.length}건 (오답 ${cnt.luck + cnt.close + cnt.read}: 변수 ${cnt.luck} · 근소 ${cnt.close} · 판단 실패 ${cnt.read} · 경기 기록 ${ctxOf.size}경기)`);
}

// ---- 동시 실행 잠금: 심층분석으로 배치가 길어져 매시 배치·수동 실행이 겹치면 같은 예산으로 두 번 살 수 있다 ----
// (저장 없는 BOT_DRY는 잠그지 않는다. 55분 넘은 잠금은 죽은 배치로 보고 무시)
const LOCK = new URL('../logs/proto-batch.lock', import.meta.url);
if (process.env.BOT_DRY !== '1') {
  mkdirSync(new URL('../logs/', import.meta.url), { recursive: true });
  let age = Infinity; try { age = Date.now() - statSync(LOCK).mtimeMs; } catch { /* 잠금 없음 */ }
  if (age < 55 * 60e3) { log(`다른 배치가 실행 중(잠금 ${Math.round(age / 60e3)}분 전) — 이번 실행은 건너뜀`); process.exit(0); }
  writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => { try { unlinkSync(LOCK); } catch { /* 이미 없음 */ } });
}

// ---- 대상 회차 ----
const args = process.argv.slice(2).map(Number).filter(Boolean);
const targets = new Map(args.map((t) => [t, null]));
if (!args.length) {
  try {
    for (const r of await listOpenProtoRounds()) targets.set(r.gmTs, r.saleEndTs);
  } catch (e) { log(`발매 목록 조회 실패(결과 마킹은 계속): ${e.message}`); process.exitCode = 1; }
  // 결과 대기 경기가 남은 회차 (킥오프 2시간 지난 경기)
  const { data: pend } = await db.from(TABLES.protoGames).select('round_id')
    .is('result_idx', null).lt('game_ts', new Date(now - 2 * 3600e3).toISOString()).limit(5000);
  const ids = [...new Set((pend || []).map((g) => g.round_id))];
  if (ids.length) {
    const { data: rs } = await db.from(TABLES.protoRounds).select('gm_ts').in('id', ids);
    for (const r of rs || []) if (!targets.has(r.gm_ts)) targets.set(r.gm_ts, null);
  }
}
log(`대상 회차: ${[...targets.keys()].join(', ') || '없음'}`);
if (process.env.BOT_DRY !== '1') await notifyAuth().catch((e) => log(`로그인 확인 오류: ${e.message}`));
if (process.env.BOT_DRY !== '1') await notifyDeadlines().catch((e) => log(`마감 알림 오류: ${e.message}`));
for (const [gmTs, saleEnd] of [...targets].sort((a, b) => a[0] - b[0])) {
  try { await processRound(gmTs, saleEnd); } catch (e) { log(`${gmTs} 실패: ${e.message}`); process.exitCode = 1; }
}
if (process.env.BOT_DRY !== '1') await notifySettled().catch((e) => log(`결과 알림 오류: ${e.message}`));
