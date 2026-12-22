// Claude 배팅 2단계 심층분석 실행기 — Claude Code CLI(`claude -p`)를 구독 인증으로 부른다. Anthropic API·토큰 과금 없음.
// ANTHROPIC_API_KEY가 환경에 있으면 CLI가 API 과금으로 돌므로 자식 프로세스 환경에서 반드시 지운다.
// 경기별 결과는 logs/deep/<gmTs>.json에 캐시(DEEP_TTL_H 시간, 기본 3)해 매시 배치가 같은 경기를 다시 검색하지 않게 한다.
import { spawn } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { legMeaning, legKey, normVerdict } from '../../src/lib/proto/deep.js';
import { errorKind } from './notify.mjs';

const DEEP_DIR = new URL('../../logs/deep/', import.meta.url);
const TTL_H = Number(process.env.DEEP_TTL_H || 3); // v8: 마감 2시간 전부터 사므로 분석도 3시간 안 것만 재사용
const TIMEOUT_MS = Number(process.env.DEEP_TIMEOUT_MS || 12 * 60e3);
const CHUNK = Number(process.env.DEEP_CHUNK || 4); // claude -p 한 번에 분석할 경기 수 (많이 넣으면 느리고 품질이 떨어짐)

export function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const exe = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return existsSync(exe) ? exe : 'claude';
}

const kst = (t) => new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
export const matchKey = (g) => `${g.home}|${g.away}|${new Date(g.game_ts).getTime()}`;

function buildPrompt(groups) {
  const lines = groups.map((m, n) => {
    const h = m.game;
    const legs = m.legs.map((l) => `    - game_id ${l.game.id}, pick_idx ${l.pick_idx}: ${legMeaning(l.game, l.pick_idx)} | 국내배당 ${l.odds} | 배당 기준 확률 ${(l.prob * 100).toFixed(1)}%${l.main ? ' | [메인 라인 정배]' : ''}`).join('\n');
    return `${n + 1}. [${h.league_short || h.league || ''}] ${h.home} vs ${h.away} (킥오프 KST ${kst(h.game_ts)}, key: ${m.key})\n${legs}`;
  }).join('\n');
  return `너는 스포츠 경기 분석가다. 아래는 배당으로 1차 선정한 프로토 승부식 후보 레그다. 경기마다 웹 검색으로 다음을 확인하고 비교하라:
최근 경기(양 팀 최근 5경기 흐름), 뉴스, 결장자(부상·징계·로테이션 예고), 동기부여(순위·진출/강등 상황·다음 일정), 더비 여부, 상대전적.
그다음 각 레그가 '배당 기준 확률' 대비 유리/중립/불리한지 판정하라.
- 배당에는 공개된 정보가 이미 대부분 반영돼 있다. 배당이 놓쳤을 만한 구체적 사실(확정 결장, 로테이션 발표, 동기 차이)이 있을 때만 유리/불리를 주고, 아니면 중립.
- delta는 확률 보정치(소수, -0.08 ~ +0.08). 불리는 0 이하, 유리는 0 이상.
- 확인하지 못한 항목은 "정보 부족"이라고 쓴다. 추측을 사실처럼 쓰지 않는다. 각 항목은 한국어 한두 문장.
- 출처 URL을 경기마다 1~4개 남긴다.
- [메인 라인 정배] 표시 레그는 확률이 높은 쪽(정배)이다. 정배가 깨질 위험을 따로 점검하라: 핵심 선수 확정 결장(당일 발표 포함), 백투백·휴식일 차이, 로테이션 예고(컵대회·유럽대항전 사이), 동기 차이(순위·진출 확정, 탈락 확정), 최근 경기 급락, 해외 배당·라인이 정배 반대쪽으로 움직였는지. 그런 위험이 있고 배당에 아직 덜 반영됐다고 볼 근거가 있으면 불리, 정배 쪽에 배당이 놓친 확정 사실이 있으면 유리, 아니면 중립.

후보:
${lines}

마지막 출력은 설명 없이 JSON 하나만:
{"matches":[{"key":"<위 key 그대로>","form":"","news":"","absences":"","motivation":"","derby":"","h2h":"","summary":"한 줄 종합","sources":["url"],"legs":[{"game_id":0,"pick_idx":0,"stance":"유리|중립|불리","delta":0,"why":""}]}]}`;
}

function runClaude(prompt, log) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$|^CLAUDECODE$|^CLAUDE_CODE_ENTRYPOINT$/.test(k)) delete env[k];
    const args = ['-p', '--output-format', 'json', '--allowedTools', 'WebSearch', 'WebFetch'];
    if (process.env.DEEP_MODEL) args.push('--model', process.env.DEEP_MODEL);
    const child = spawn(claudeBin(), args, { cwd: tmpdir(), env, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`claude -p 시간 초과 ${TIMEOUT_MS / 1000}s`)); }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      // 실패해도 JSON(result에 'Not logged in' 같은 이유)이 오는 경우가 있다. 앞머리(duration·usage…)만 자르면 이유가 잘려
      // 로그인 만료가 'other'로 분류됐다(12/20 로그아웃 동안 매시 '일부 실패'). result를 먼저 꺼내 메시지 앞에 둔다.
      if (code !== 0) {
        let why = '';
        try { const j = JSON.parse(out); why = String(j.result || j.error || ''); } catch { /* JSON 아님 */ }
        return reject(new Error(`claude -p 종료 코드 ${code}: ${(why || err || out).slice(0, 300)}`));
      }
      try {
        const res = JSON.parse(out);
        if (res.is_error) return reject(new Error(`claude -p 오류: ${String(res.result).slice(0, 300)}`));
        log?.(`   심층분석 claude -p 완료 ${Math.round((res.duration_ms || 0) / 1000)}s`);
        resolve(String(res.result || ''));
      } catch (e) { reject(new Error(`claude -p 출력 파싱 실패: ${out.slice(0, 200)}`)); }
    });
    child.stdin.end(prompt);
  });
}

function extractJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('심층분석 결과에 JSON 없음');
  return JSON.parse(text.slice(a, b + 1));
}

const cachePath = (gmTs) => new URL(`${gmTs}.json`, DEEP_DIR);
export function loadCache(gmTs) { try { return JSON.parse(readFileSync(cachePath(gmTs), 'utf8')); } catch { return {}; } }
function saveCache(gmTs, c) { mkdirSync(DEEP_DIR, { recursive: true }); writeFileSync(cachePath(gmTs), JSON.stringify(c, null, 1)); }

/**
 * 후보 레그 → 경기별 심층분석. 캐시에 있고 그 레그 판정까지 있으면 재사용, 없으면 CHUNK경기씩 claude -p.
 * 넘긴 순서대로 분석한다(살 후보를 앞에). 한 묶음이 실패해도 나머지는 계속, 로그인·사용량 한도 오류면 거기서 멈춘다.
 * @param {Array<{game, pick_idx, odds, prob}>} legs
 * @returns {Promise<Map<string, object>>} matchKey → {key, form, news, …, legs:[{game_id,pick_idx,stance,delta,why}], ts}
 *   Map에 .fresh(이번에 새로 분석한 matchKey Set) · .errors(Error[], e.kind = login|limit|other)를 붙인다.
 */
export async function deepAnalyze(gmTs, legs, { now = Date.now(), log } = {}) {
  const cache = loadCache(gmTs);
  const byMatch = new Map();
  for (const l of legs) {
    const key = matchKey(l.game);
    const m = byMatch.get(key) || { key, game: l.game, legs: [] };
    if (!m.legs.some((x) => x.game.id === l.game.id && x.pick_idx === l.pick_idx)) m.legs.push(l);
    byMatch.set(key, m);
  }
  const fresh = (c) => c && now - c.ts < TTL_H * 3600e3;
  const need = [...byMatch.values()].filter((m) => {
    const c = cache[m.key];
    return !fresh(c) || m.legs.some((l) => !c.legs?.some((v) => v.game_id === l.game.id && v.pick_idx === l.pick_idx));
  });
  const fresh_ = new Set(); const errors = [];
  for (let i = 0; i < need.length; i += CHUNK) {
    const part = need.slice(i, i + CHUNK);
    log?.(`   심층분석 요청: ${part.map((m) => `${m.game.home} vs ${m.game.away}`).join(' · ')} (${part.reduce((a, m) => a + m.legs.length, 0)}레그)`);
    let parsed;
    try { parsed = extractJson(await runClaude(buildPrompt(part), log)); } catch (e) {
      e.kind = errorKind(e.message); errors.push(e);
      log?.(`   심층분석 실패(${e.kind}): ${e.message}`);
      if (e.kind !== 'other') break; // 로그인 만료·사용량 한도면 다음 묶음도 실패한다
      continue;
    }
    for (const m of parsed.matches || []) {
      const want = part.find((x) => x.key === m.key) || part.find((x) => x.legs.some((l) => (m.legs || []).some((v) => Number(v.game_id) === l.game.id)));
      if (!want) continue;
      cache[want.key] = {
        key: want.key, home: want.game.home, away: want.game.away, ts: now,
        form: m.form || '정보 부족', news: m.news || '정보 부족', absences: m.absences || '정보 부족', motivation: m.motivation || '정보 부족',
        derby: m.derby || '정보 부족', h2h: m.h2h || '정보 부족', summary: m.summary || '', sources: (m.sources || []).filter((u) => /^https?:\/\//.test(u)).slice(0, 4),
        legs: (m.legs || []).map((v) => {
          const src = want.legs.find((l) => l.game.id === Number(v.game_id) && l.pick_idx === Number(v.pick_idx));
          return { game_id: Number(v.game_id), pick_idx: Number(v.pick_idx), ...normVerdict(v), odds: src?.odds ?? null, prob: src?.prob ?? null, ...(src?.main ? { main: true } : {}) };
        }),
      };
      fresh_.add(want.key);
    }
    saveCache(gmTs, cache);
  }
  const res = new Map();
  for (const key of byMatch.keys()) if (fresh(cache[key])) res.set(key, cache[key]);
  res.fresh = fresh_; res.errors = errors;
  return res;
}

/** 이 레그의 분석 상태: 'fresh'(캐시가 TTL 안이고 레그 판정 있음) | 'stale'(분석했지만 오래됨·레그 없음) | 'none'(처음) */
export function legState(cache, l, now = Date.now()) {
  const c = cache[matchKey(l.game)];
  if (!c) return 'none';
  const has = c.legs?.some((v) => v.game_id === l.game.id && v.pick_idx === l.pick_idx);
  return has && now - c.ts < TTL_H * 3600e3 ? 'fresh' : 'stale';
}

/** 경기별 분석 Map → applyDeep용 레그 판정 Map */
export function verdictMap(analyses) {
  const v = new Map();
  for (const a of analyses.values()) for (const l of a.legs || []) v.set(legKey(l.game_id, l.pick_idx), l);
  return v;
}
