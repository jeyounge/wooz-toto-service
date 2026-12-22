"use client";
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import ResponsibleNotice from '@/components/ResponsibleNotice';
import { BET_GROUPS, roundSummary, typeLabel } from '@/lib/proto/accuracy';
import { TAGS, VERDICTS, verdictOf, roundRetro } from '@/lib/proto/retro';
import BetSlip from '@/components/proto/BetSlip';
import { recommendCombos } from '@/lib/proto/combos';
import { mainLineLeg, mainLineLegs, mainLinePairs, mainDeadline, MAIN_POLICY } from '@/lib/proto/mainline';
import { contrarianIdx } from '@/lib/proto/analysis';
import DeepPanel, { DEEP_MARK, DEEP_TEXT, SKIP_MARK, SKIP_TEXT } from './DeepPanel';
import DeepStats from './DeepStats';

const SPORT_ORDER = ['SC', 'BK', 'VL', 'BS'];
const SPORT_LABEL = { SC: '축구', BK: '농구', VL: '배구', BS: '야구' };
const COL = ['text-home', 'text-draw', 'text-away'];
const FILTERS = [
  { id: 'all', label: '전체' },
  { id: 'deep', label: '◈ Claude 배팅', test: (g) => !!g.deep },
  { id: 'deepSkip', label: '◇ 분석·제외', test: (g) => !!g.deepSkip },
  { id: 'overheat', label: '국내과열', test: (g) => g.pred?.flags?.includes('국내과열') },
  { id: 'value', label: '가치(EV≥1)', test: (g) => g.pred?.flags?.includes('가치') },
  // 국내 배당 디빅만으로 만든 확률은 모든 선택지 EV가 같아(=환급률) 가치 판단이 안 된다 → 해외 확률이 있는 것만 후보
  { id: 'contra', label: '과열 반대(실험)', test: (g) => contrarianIdx(g) != null },
  { id: 'main', label: '메인 라인 정배', test: (g) => g.result_idx == null && !!mainLineLeg(g) },
  { id: 'cand', label: '배팅 후보', test: (g) => g.pred && g.pred.prob_source !== 'domestic' && Number(g.pred.value_ev) >= 1.02 },
  { id: 'ext', label: '해외배당', test: (g) => g.pred && g.pred.prob_source !== 'domestic' },
  { id: 'settled', label: '결과확정', test: (g) => g.result_idx != null },
  { id: 'miss', label: '오답', test: (g) => g.pred?.miss_tags != null && g.pred.retro_note != null },
  { id: 'read', label: '판단 실패', test: (g) => g.pred?.retro_note != null && verdictOf(g.pred.miss_tags) === 'read' },
];

const VERDICT_CLS = { luck: 'bg-draw/10 text-draw', close: 'bg-paper text-sub', read: 'bg-away/10 text-away' };
/** 중복 선택 토글: '전체'는 비우기, 마지막 하나를 끄면 전체 */
const toggle = (list, id) => (id === 'all' ? [] : list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const pct = (x, d = 0) => (x == null ? '-' : `${(Number(x) * 100).toFixed(d)}%`);
const fmtTs = (ts) => (ts ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)) : '-');
const roundLabel = (gmTs) => `${String(gmTs).slice(0, 2)}년 ${Number(String(gmTs).slice(2))}회차`;
const handiLabel = (g) => {
  if (g.handi == null || Number(g.handi) === 0) return '';
  if (g.bet_type_id === '7') return ` ${g.handi}`;
  return ` ${Number(g.handi) > 0 ? '+' : ''}${g.handi}`;
};

/** 칩 선택. value가 배열이면 중복 선택(빈 배열 = 전체), 아니면 단일 선택 */
function Chips({ items, value, onChange, label }) {
  const multi = Array.isArray(value);
  const isOn = (id) => (multi ? (id === 'all' ? value.length === 0 : value.includes(id)) : value === id);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {label && <span className="mr-1 font-mono text-[10px] text-sub">{label}</span>}
      {items.map((it) => (
        <button key={it.id} onClick={() => onChange(it.id)} aria-pressed={isOn(it.id)}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${isOn(it.id) ? 'border-pine bg-pine text-white' : 'border-line bg-card text-sub hover:text-pine'}`}>
          {it.label}{it.count != null && <span className="ml-1 font-mono opacity-70">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** 선택지 셀: 표기·국내배당·우리확률·국내구매 + 픽/가치/결과 표시 */
function OptionCell({ g, i, onPick, inSlip }) {
  const txt = [g.txt_w, g.txt_d, g.txt_l][i];
  const odds = Number([g.odds_w, g.odds_d, g.odds_l][i]);
  if (!txt || !(odds > 1)) return <td className="px-2 py-1.5 text-center text-xs text-line">—</td>;
  const p = g.pred ? Number([g.pred.p_w, g.pred.p_d, g.pred.p_l][i]) : null;
  const bets = [g.bets_w, g.bets_d, g.bets_l]; const tot = bets.every((b) => b != null) ? bets[0] + bets[1] + bets[2] : 0;
  const crowd = tot ? bets[i] / tot : null;
  const isPick = g.pred?.pick_idx === i;
  const isValue = g.pred?.value_idx === i && Number(g.pred?.value_ev) >= 0.95;
  const isContra = contrarianIdx(g) === i;
  const deepPick = g.deep?.picks?.find((x) => x.pick_idx === i) || null; // Claude가 심층분석 후 실제로 산 선택지
  const skipPick = !deepPick ? g.deepSkip?.picks?.find((x) => x.pick_idx === i) || null : null; // 분석했지만 배팅에서 뺀 후보
  const decided = g.result_idx != null && g.result_idx !== 4;
  const isResult = decided && g.result_idx === i;
  const ring = isPick ? (decided ? (isResult ? 'ring-2 ring-pine bg-pine/10' : 'ring-2 ring-away/60 bg-away/5') : 'ring-2 ring-pine bg-pine/5') : isResult ? 'bg-paper' : '';
  return (
    <td className="px-1 py-1">
      <button type="button" onClick={() => onPick?.(g, i, odds)} title="눌러서 배팅 기록에 담기/빼기" aria-pressed={!!inSlip}
        className={`block w-full rounded-lg px-2 py-1 text-left transition-colors hover:bg-pine/5 ${ring} ${inSlip ? 'outline outline-2 outline-offset-1 outline-draw' : ''} ${deepPick ? 'border-l-4 border-[#6D4AE0]' : skipPick ? 'border-l-4 border-dashed border-[#0E7490]' : ''}`}>
        <div className="flex items-baseline justify-between gap-1">
          <span className={`text-xs font-bold ${COL[i]}`}>{txt}{isValue && <span className="ml-0.5 text-draw" title={`가치 픽 · 기대값 ${g.pred.value_ev}`}>★</span>}{isContra && <span className="ml-0.5 text-away" title="국내과열 반대(차선) — 실험 전략, 전략 장부에서 검증 중">◆</span>}{isResult && <span className="ml-0.5 text-ink">✓</span>}{deepPick && <span className={`ml-0.5 ${DEEP_TEXT}`} title={`Claude 심층분석 배팅 · ${deepPick.stance}${deepPick.why ? ` — ${deepPick.why}` : ''} · ${deepPick.total_odds}배 ${deepPick.stake.toLocaleString('ko-KR')}원`}>{DEEP_MARK}</span>}{skipPick && <span className={`ml-0.5 ${SKIP_TEXT}`} title={`Claude 심층분석 후 배팅 제외 · ${skipPick.stance}${skipPick.why ? ` — ${skipPick.why}` : ''}`}>{SKIP_MARK}</span>}</span>
          <span className="font-mono text-xs tabular-nums text-ink">{odds.toFixed(2)}</span>
        </div>
        <div className="mt-0.5 flex justify-between gap-1 font-mono text-[10px] tabular-nums text-sub">
          <span title="우리 예측 확률">{p != null ? pct(p) : '-'}</span>
          <span title="국내 구매 비중">{crowd != null ? `구매 ${pct(crowd)}` : ''}</span>
        </div>
      </button>
    </td>
  );
}

/** 회차 적중 요약: 유형군 카드(현재 종목·리그) + 종목 × 유형군 표(회차 전체) */
function RoundSummary({ scoped, scopeLabel, games, sports }) {
  const s = roundSummary(scoped);
  const cards = [{ id: 'all', label: '전체', desc: '예측한 모든 게임' }, ...BET_GROUPS];
  const bySport = sports.map((c) => ({ c, s: roundSummary(games.filter((g) => g.sport_code === c)) }));
  const total = roundSummary(games);
  const cell = (o) => {
    if (!o || !o.pred) return <span className="text-line">—</span>;
    if (!o.settled) return <span className="text-sub">대기 {o.pending}</span>;
    return <><b className="text-ink">{pct(o.rate)}</b> <span className="text-sub">({o.hit}/{o.settled})</span></>;
  };
  return (
    <section className="mt-6 rounded-xl border border-line bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">이번 회차 적중 요약</h2>
        <span className="font-mono text-[11px] text-sub">{scopeLabel}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {cards.map((c) => {
          const o = s[c.id];
          const diff = o?.rate != null && o?.exp != null ? o.rate - o.exp : null;
          return (
            <div key={c.id} className={`rounded-lg p-3 ${c.id === 'all' ? 'bg-pine/5 ring-1 ring-pine/20' : 'bg-paper'}`} title={c.desc}>
              <div className="text-xs font-semibold text-ink">{c.label}</div>
              {!o?.pred ? (
                <div className="mt-1 font-mono text-lg text-line">—</div>
              ) : o.settled ? (
                <>
                  <div className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">{pct(o.rate, 1)}</div>
                  <div className="font-mono text-[11px] tabular-nums text-sub">적중 {o.hit}/{o.settled}</div>
                  <div className={`font-mono text-[10px] tabular-nums ${diff >= 0 ? 'text-pine' : 'text-away'}`}>예상 {pct(o.exp, 1)} ({diff >= 0 ? '+' : ''}{(diff * 100).toFixed(1)}%p)</div>
                </>
              ) : (
                <div className="mt-1 font-mono text-lg text-sub">대기</div>
              )}
              {o?.pending > 0 && <div className="mt-0.5 font-mono text-[10px] text-sub">결과 대기 {o.pending}</div>}
            </div>
          );
        })}
      </div>
      {sports.length > 1 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] text-xs">
            <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
              <th className="px-2 py-1.5">회차 전체</th><th className="px-2 py-1.5">전체</th>
              {BET_GROUPS.map((b) => <th key={b.id} className="px-2 py-1.5">{b.label}</th>)}
            </tr></thead>
            <tbody className="font-mono tabular-nums">
              {bySport.map(({ c, s: ss }) => (
                <tr key={c} className="border-b border-line/50">
                  <td className="px-2 py-1.5 font-sans font-medium text-ink">{SPORT_LABEL[c] || c}</td>
                  <td className="px-2 py-1.5">{cell(ss.all)}</td>
                  {BET_GROUPS.map((b) => <td key={b.id} className="px-2 py-1.5">{cell(ss[b.id])}</td>)}
                </tr>
              ))}
              <tr>
                <td className="px-2 py-1.5 font-sans font-semibold text-ink">합계</td>
                <td className="px-2 py-1.5">{cell(total.all)}</td>
                {BET_GROUPS.map((b) => <td key={b.id} className="px-2 py-1.5">{cell(total[b.id])}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[11px] text-sub">적중 = 예측 픽(최고 확률 선택지)이 베트맨 공식 결과와 일치. 예상 = 예측 확률 평균. 적중특례·예측 전 시작 경기는 제외.</p>
    </section>
  );
}

/** 자동 복기: 오답을 변수/근소/판단 실패로 나누고, 예상보다 덜·더 맞은 구간과 판단 실패 상위를 보여준다 */
function RetroPanel({ scoped, scopeLabel }) {
  const r = roundRetro(scoped);
  const tagRows = Object.entries(r.tags).sort((a, b) => b[1] - a[1]);
  return (
    <section className="mt-4 rounded-xl border border-line bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">자동 복기</h2>
        <span className="font-mono text-[11px] text-sub">{scopeLabel} · 오답 {r.misses} · 복기 {r.done}</span>
      </div>
      {r.done === 0 ? (
        <p className="mt-2 text-sm text-sub">{r.misses ? '오답 복기는 다음 배치에서 붙습니다.' : '아직 확정된 오답이 없습니다.'}</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {Object.entries(VERDICTS).map(([k, v]) => (
              <div key={k} className={`rounded-lg p-3 ${k === 'read' ? 'bg-away/5 ring-1 ring-away/20' : 'bg-paper'}`} title={v.desc}>
                <div className="text-xs font-semibold text-ink">{v.label}</div>
                <div className="mt-1 font-mono text-xl font-bold tabular-nums text-ink">{r.verdict[k]}</div>
                <div className="font-mono text-[10px] tabular-nums text-sub">오답의 {pct(r.verdict[k] / r.done)} · {v.desc}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {tagRows.map(([k, n]) => (
              <span key={k} title={TAGS[k]?.desc} className={`rounded-full px-2.5 py-0.5 text-[11px] ${VERDICT_CLS[TAGS[k]?.verdict] || 'bg-pine/10 text-pine'}`}>
                {TAGS[k]?.label || k} <b className="font-mono">{n}</b>
              </span>
            ))}
          </div>
          {(r.weak.length > 0 || r.strong.length > 0) && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {[['예상보다 덜 맞은 구간', r.weak, 'text-away'], ['예상보다 잘 맞은 구간', r.strong, 'text-pine']].map(([title, list, cls]) => (
                <div key={title} className="rounded-lg bg-paper p-3">
                  <div className="text-xs font-semibold text-ink">{title}</div>
                  {list.length === 0 ? <div className="mt-1 text-[11px] text-sub">없음 (표본 10+ · ±8%p 기준)</div> : (
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px] tabular-nums">
                      {list.slice(0, 5).map((w) => <li key={w.key} className="flex justify-between gap-2"><span className="font-sans text-ink">{w.key}</span><span className={cls}>{pct(w.rate)} vs {pct(w.exp)} ({w.hit}/{w.n})</span></li>)}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
          {r.worst.length > 0 && (
            <div className="mt-3">
              <div className="text-xs font-semibold text-ink">판단 실패 — 확률 높았던 순</div>
              <ul className="mt-1 divide-y divide-line/60">
                {r.worst.map((g) => (
                  <li key={g.match_seq} className="flex flex-wrap items-baseline gap-x-2 py-1.5 text-xs">
                    <span className="rounded bg-paper px-1.5 py-0.5 font-mono text-[10px] text-sub">{g.league_short || g.league}</span>
                    <span className="font-medium text-ink">{g.home} vs {g.away}</span>
                    <span className="text-sub">{typeLabel(g)}{handiLabel(g)}</span>
                    <span className="basis-full font-mono text-[11px] text-sub sm:basis-auto">{g.pred.retro_note}</span>
                    {g.pred.miss_tags.map((k) => <span key={k} className="rounded bg-away/10 px-1 font-mono text-[9px] text-away">{TAGS[k]?.label || k}</span>)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <p className="mt-2 text-[11px] text-sub">규칙 기반 자동 분류. 변수 = 막판골·PK·퇴장·내용 우세·기회 무산(해외 리그 축구는 ESPN 경기 기록으로 확인), 근소 = 기준선 1골(농구 3점) 이내·확률 55% 미만 픽. 나머지가 판단 실패 — 다음 규칙 개선은 여기서 찾습니다.</p>
    </section>
  );
}

/**
 * 메인 라인 후보 (mainline.js): 정배 · 배당 1.35~2.10 · 기대값 0.90+ · 해외 확률. 경기당 1개, 2폴 2.2~3.6배.
 * 심층분석 판정이 있으면 같이 보여 준다(Claude가 산 레그 ◈ / 분석만 한 레그 ◇).
 */
function MainLinePanel({ games, round, onLoad }) {
  const [now] = useState(() => Date.now());
  const legs = useMemo(() => mainLineLegs(games, { now }), [games, now]);
  const pairs = useMemo(() => {
    const used = new Map(); const out = [];
    for (const p of mainLinePairs(legs)) { // 한 레그는 상위 목록에 2번까지
      if (p.legs.some((l) => (used.get(l.key) || 0) >= 2)) continue;
      out.push(p); p.legs.forEach((l) => used.set(l.key, (used.get(l.key) || 0) + 1));
      if (out.length >= 5) break;
    }
    return out;
  }, [legs]);
  const legTxt = (l) => [l.game.txt_w, l.game.txt_d, l.game.txt_l][l.pick_idx];
  const verdict = (l) => l.game.deep?.picks?.find((x) => x.pick_idx === l.pick_idx) || l.game.deepSkip?.picks?.find((x) => x.pick_idx === l.pick_idx) || null;
  const STANCE_CLS = { 유리: 'bg-pine/10 text-pine', 중립: 'bg-paper text-sub', 불리: 'bg-away/10 text-away' };
  const hm = (t) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t));
  const Leg = ({ l }) => {
    const v = verdict(l);
    return (
      <li className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="rounded bg-card px-1.5 font-mono text-[10px] text-sub">{l.game.league_short || l.game.league}</span>
        <span className="text-ink">{l.game.home} vs {l.game.away}</span>
        <span className="text-sub">{typeLabel(l.game)}{handiLabel(l.game)}</span>
        <b className="text-ink">{legTxt(l)} {l.odds.toFixed(2)}</b>
        <span className="font-mono text-[10px] text-sub">확률 {pct(l.prob)} · 기대 {l.ev.toFixed(2)} · 마감 {hm(mainDeadline(l.game.game_ts, round?.sale_end_ts))}</span>
        {v && <span className={`rounded px-1.5 font-mono text-[10px] ${STANCE_CLS[v.stance] || ''}`} title={v.why}>심층 {v.stance}</span>}
      </li>
    );
  };
  return (
    <section className="mt-4 rounded-xl border border-pine/30 bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">메인 라인 후보 <span className="font-mono text-xs font-normal text-sub">정배 {legs.length}경기</span></h2>
        <span className="font-mono text-[10px] text-sub">정배 · 배당 {MAIN_POLICY.legOddsMin}~{MAIN_POLICY.legOddsMax.toFixed(2)} · 기대값 {MAIN_POLICY.minEv.toFixed(2)}+ · 해외 배당</span>
      </div>
      {!legs.length ? (
        <p className="mt-2 text-sm text-sub">지금 남은 경기 중 기준을 넘는 정배가 없습니다. 기대값 0.90 미만 정배는 확정 경기 기준 1만원당 7,900~8,400원만 돌아왔습니다.</p>
      ) : (
        <>
          <ul className="mt-3 space-y-1 rounded-lg bg-paper p-3 text-xs">{legs.map((l) => <Leg key={l.game.id} l={l} />)}</ul>
          {pairs.length > 0 && (
            <ul className="mt-3 space-y-2">
              {pairs.map((c, n) => (
                <li key={n} className="rounded-lg bg-paper p-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
                    <span className="text-ink">2폴 배당 <b>{c.odds.toFixed(1)}</b></span>
                    <span className="text-sub">적중확률 <b className="text-ink">{pct(c.prob, 1)}</b></span>
                    <span className={c.ev >= 1 ? 'text-pine' : 'text-sub'}>기대 회수율 <b>{c.ev.toFixed(2)}</b></span>
                    <button onClick={() => onLoad(c.legs)} className="ml-auto rounded-full border border-pine px-3 py-0.5 font-sans text-[11px] font-semibold text-pine hover:bg-pine hover:text-white">슬립에 담기</button>
                  </div>
                  <ul className="mt-1.5 space-y-0.5 text-xs">{c.legs.map((l) => <Leg key={l.game.id} l={l} />)}</ul>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="mt-2 text-[11px] text-sub">확정 4,155경기 백테스트에서 이 기준의 정배는 적중 58%, 1만원당 약 1만원이 돌아왔습니다(2폴도 약 1만원). 본전 근처라는 뜻이지 수익 보장이 아니며, 표본이 쌓이기 전까지는 운의 영향이 큽니다. 마감 = 게임 마감과 회차 발매 마감 중 이른 쪽.</p>
    </section>
  );
}

/** 추천 조합: 해외 확률 + 기대값 1.02 이상 후보로 만든 2폴·3폴. '담기'로 배팅 슬립에 바로 */
function ComboPanel({ games, onLoad }) {
  const [now] = useState(() => Date.now());
  const r = useMemo(() => recommendCombos(games, { now }), [games, now]);
  const [tab, setTab] = useState('pairs');
  const list = r[tab];
  const legTxt = (l) => [l.game.txt_w, l.game.txt_d, l.game.txt_l][l.pick_idx];
  return (
    <section className="mt-4 rounded-xl border border-line bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">추천 조합</h2>
        <Chips items={[{ id: 'pairs', label: '2폴' }, { id: 'triples', label: '3폴' }]} value={tab} onChange={setTab} />
      </div>
      {r.candidates.length < 2 ? (
        <p className="mt-2 text-sm text-sub">지금은 조건(킥오프 전 · 해외 확률 있음 · 배당×확률 1.02 이상 · 확률 30% 이상)에 맞는 게임이 {r.candidates.length}개라 조합을 만들지 않습니다. 억지로 사지 않는 것도 전략입니다.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {list.map((c, n) => (
            <li key={n} className="rounded-lg bg-paper p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
                <span className="text-ink">배당 <b>{c.odds.toFixed(2)}</b></span>
                <span className="text-sub">적중확률 <b className="text-ink">{pct(c.prob, 1)}</b></span>
                <span className={c.ev >= 1 ? 'text-pine' : 'text-sub'}>기대 회수율 <b>{c.ev.toFixed(2)}</b></span>
                <button onClick={() => onLoad(c.legs)} className="ml-auto rounded-full border border-pine px-3 py-0.5 font-sans text-[11px] font-semibold text-pine hover:bg-pine hover:text-white">슬립에 담기</button>
              </div>
              <ul className="mt-1.5 space-y-0.5 text-xs">
                {c.legs.map((l) => (
                  <li key={l.game.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="rounded bg-card px-1.5 font-mono text-[10px] text-sub">{l.game.league_short || l.game.league}</span>
                    <span className="text-ink">{l.game.home} vs {l.game.away}</span>
                    <span className="text-sub">{typeLabel(l.game)}{handiLabel(l.game)}</span>
                    <b className="text-ink">{legTxt(l)} {l.odds.toFixed(2)}</b>
                    <span className="font-mono text-[10px] text-sub">확률 {pct(l.prob)} · EV {l.ev.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[11px] text-sub">해외 배당 기준 확률로 고른 참고 조합입니다. 게임끼리 독립이라고 가정했고, 레그가 늘수록 기대값보다 운의 폭이 훨씬 커집니다. 수익을 보장하지 않습니다.</p>
    </section>
  );
}

/** 전략 장부: 확정 경기 전체에서 전략별로 단폴 1단위씩 샀다고 가정한 누적 성적 (돈 없이 검증) */
function StrategyPanel({ list }) {
  if (!list?.length) return null;
  const verdict = (s) => {
    if (s.n < 30 || s.roi == null || s.se == null) return { t: '표본 부족', c: 'text-sub' };
    const lo = s.roi - 1.96 * s.se;
    if (lo > 0) return { t: '수익 (유의)', c: 'text-pine font-semibold' };
    if (s.roi > 0) return { t: '수익 쪽 (아직 운일 수 있음)', c: 'text-pine' };
    if (s.roi + 1.96 * s.se < 0) return { t: '손실 (유의)', c: 'text-away' };
    return { t: '판단 보류', c: 'text-sub' };
  };
  return (
    <section className="mt-6 rounded-xl border border-line bg-card p-5">
      <h2 className="font-display text-base font-bold text-ink">전략 장부</h2>
      <p className="mt-1 text-xs text-sub">결과가 확정된 모든 게임에서, 전략마다 단폴 1단위씩 샀다고 가정한 누적 성적입니다. 실제로 돈을 걸기 전에 전략이 통하는지 확인하는 용도입니다. 95% 범위가 0을 넘어야 운이 아니라고 볼 수 있습니다.</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[620px] text-xs">
          <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
            <th className="px-2 py-1.5">전략</th><th className="px-2 py-1.5 text-right">건수</th><th className="px-2 py-1.5 text-right">적중률</th>
            <th className="px-2 py-1.5 text-right">수익률</th><th className="px-2 py-1.5 text-right">95% 범위</th><th className="px-2 py-1.5 text-right">모델 기대</th><th className="px-2 py-1.5">판정</th>
          </tr></thead>
          <tbody className="font-mono tabular-nums">
            {list.map((s) => {
              const v = verdict(s);
              const sp = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
              return (
                <tr key={s.name} className="border-b border-line/50">
                  <td className="px-2 py-1.5 font-sans text-ink">{s.name}</td>
                  <td className="px-2 py-1.5 text-right text-sub">{s.n}</td>
                  <td className="px-2 py-1.5 text-right">{pct(s.rate, 1)}</td>
                  <td className={`px-2 py-1.5 text-right ${s.roi > 0 ? 'text-pine' : s.roi < 0 ? 'text-away' : ''}`}>{s.roi == null ? '-' : sp(s.roi)}</td>
                  <td className="px-2 py-1.5 text-right text-sub">{s.se == null || s.roi == null ? '-' : `${sp(s.roi - 1.96 * s.se)} ~ ${sp(s.roi + 1.96 * s.se)}`}</td>
                  <td className="px-2 py-1.5 text-right text-sub">{s.expRoi == null ? '-' : sp(s.expRoi)}</td>
                  <td className={`px-2 py-1.5 font-sans ${v.c}`}>{v.t}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-sub">◆ = 국내과열 반대(차선) 선택지. 여러 전략을 동시에 보면 하나쯤은 우연히 좋아 보이므로, 실험 전략은 표본 300건 이상에서 판단하세요. 수익을 보장하지 않습니다.</p>
    </section>
  );
}

function AccuracyPanel({ acc }) {
  const [axis, setAxis] = useState('sport');
  const AXES = [{ id: 'sport', label: '종목' }, { id: 'league', label: '리그' }, { id: 'group', label: '유형군' }, { id: 'type', label: '세부유형' }, { id: 'flag', label: '플래그' }, { id: 'source', label: '확률원천' }];
  const total = acc?.total?.['전체'];
  if (!total) return (
    <section className="mt-10 rounded-xl border border-line bg-card p-5">
      <h2 className="font-display text-base font-bold text-ink">누적 적중률</h2>
      <p className="mt-2 text-sm text-sub">아직 결과가 확정된 예측이 없습니다. 경기 다음 날 배치가 결과를 마킹하면 여기에 쌓입니다.</p>
    </section>
  );
  const rows = Object.entries(acc[axis] || {});
  const SRC = { domestic: '국내배당', espn: '해외배당', espn_spread: '해외 스프레드', espn_line: '해외 라인(농구)' };
  return (
    <section className="mt-10 rounded-xl border border-line bg-card p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-ink">누적 적중률</h2>
          <p className="mt-1 text-xs text-sub">예측 픽 = 최고 확률 선택지. 예상 = 평균 예측확률(적중률과 비슷할수록 확률이 잘 맞는 것). 가치 픽 회수율 = 1씩 걸었다고 가정한 환급/건수(1.00 = 본전).</p>
        </div>
        <Chips items={AXES} value={axis} onChange={setAxis} />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-lg bg-paper p-3"><div className="font-mono text-xl font-bold tabular-nums text-ink">{pct(total.rate, 1)}</div><div className="text-[11px] text-sub">적중률 ({total.hit}/{total.n})</div></div>
        <div className="rounded-lg bg-paper p-3"><div className="font-mono text-xl font-bold tabular-nums text-ink">{pct(total.exp, 1)}</div><div className="text-[11px] text-sub">예상 적중률</div></div>
        <div className="rounded-lg bg-paper p-3"><div className="font-mono text-xl font-bold tabular-nums text-ink">{total.valueRoi == null ? '-' : total.valueRoi.toFixed(2)}</div><div className="text-[11px] text-sub">가치 픽 회수율 ({total.valueN}건)</div></div>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left font-mono text-[11px] text-sub">
            <th className="px-2 py-2">구분</th><th className="px-2 py-2 text-right">경기</th><th className="px-2 py-2 text-right">적중률</th><th className="px-2 py-2 text-right">예상</th><th className="px-2 py-2 text-right">차이</th><th className="px-2 py-2 text-right">가치 회수율</th>
          </tr></thead>
          <tbody>
            {rows.map(([k, a]) => {
              const diff = a.rate != null && a.exp != null ? a.rate - a.exp : null;
              return (
                <tr key={k} className="border-b border-line/60">
                  <td className="px-2 py-1.5 text-xs text-ink">{axis === 'source' ? SRC[k] || k : k}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{a.n}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-ink">{pct(a.rate, 1)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{pct(a.exp, 1)}</td>
                  <td className={`px-2 py-1.5 text-right font-mono text-xs tabular-nums ${diff == null ? '' : diff >= 0 ? 'text-pine' : 'text-away'}`}>{diff == null ? '-' : `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}%p`}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{a.valueRoi == null ? '-' : `${a.valueRoi.toFixed(2)} (${a.valueN})`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && rows.some(([, a]) => a.n < 30) && <p className="mt-2 text-[11px] text-sub">표본 30경기 미만 구분은 우연의 영향이 큽니다.</p>}
    </section>
  );
}

export default function ProtoBoard({ round, games, rounds, accuracy, deepStats }) {
  const router = useRouter();
  const sports = useMemo(() => SPORT_ORDER.filter((c) => games.some((g) => g.sport_code === c)), [games]);
  const [sport, setSport] = useState(sports[0] || 'SC');
  const [league, setLeague] = useState([]); // 빈 배열 = 전체 리그
  const [type, setType] = useState([]);
  const [filter, setFilter] = useState('all');
  const [slip, setSlip] = useState([]); // [{game, pick_idx, odds}]
  // 같은 게임을 다시 누르면 선택지 교체, 같은 선택지면 빼기
  const onPick = (g, i, odds) => setSlip((cur) => {
    const k = cur.findIndex((l) => l.game.id === g.id);
    if (k < 0) return [...cur, { game: g, pick_idx: i, odds }];
    if (cur[k].pick_idx === i) return cur.filter((_, x) => x !== k);
    return cur.map((l, x) => (x === k ? { game: g, pick_idx: i, odds } : l));
  });
  const slipOf = useMemo(() => new Map(slip.map((l) => [l.game.id, l.pick_idx])), [slip]);

  const inSport = useMemo(() => games.filter((g) => g.sport_code === sport), [games, sport]);
  const leagues = useMemo(() => {
    const m = new Map(); inSport.forEach((g) => m.set(g.league_code, { id: g.league_code, label: g.league_short || g.league, count: (m.get(g.league_code)?.count || 0) + 1 }));
    return [{ id: 'all', label: '전체', count: inSport.length }, ...[...m.values()].sort((a, b) => b.count - a.count)];
  }, [inSport]);
  const inLeague = useMemo(() => inSport.filter((g) => !league.length || league.includes(g.league_code)), [inSport, league]);
  const types = useMemo(() => {
    const m = new Map(); inLeague.forEach((g) => { const k = typeLabel(g); m.set(k, { id: k, label: k, ord: Number(g.bet_type_id) + (k.startsWith('전반') ? 100 : 0), count: (m.get(k)?.count || 0) + 1 }); });
    return [{ id: 'all', label: '전체', count: inLeague.length }, ...[...m.values()].sort((a, b) => a.ord - b.ord)];
  }, [inLeague]);
  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter);
    // 리그를 바꿔 사라진 유형은 무시하고, 남은 선택이 없으면 전체
    const on = type.filter((t) => types.some((x) => x.id === t));
    return inLeague.filter((g) => (!on.length || on.includes(typeLabel(g))) && (!f?.test || f.test(g)));
  }, [inLeague, types, type, filter]);

  // 경기별 묶음 (홈·원정·킥오프)
  const groups = useMemo(() => {
    const m = new Map();
    for (const g of shown) { const k = `${g.home}|${g.away}|${g.game_ts}`; if (!m.has(k)) m.set(k, []); m.get(k).push(g); }
    return [...m.values()];
  }, [shown]);

  const stat = useMemo(() => {
    const pred = shown.filter((g) => g.pred);
    const settled = pred.filter((g) => g.result_idx != null && g.result_idx !== 4);
    const hit = settled.filter((g) => g.result_idx === g.pred.pick_idx).length;
    const exp = settled.reduce((s, g) => s + Number(g.pred.pick_prob), 0);
    return { n: shown.length, pred: pred.length, settled: settled.length, hit, rate: settled.length ? hit / settled.length : null, exp: settled.length ? exp / settled.length : null };
  }, [shown]);
  // 아래 통계 줄은 현재 종목·리그·유형·보기 기준이라, 회차 전체 표와 숫자가 다를 수 있다 → 범위를 같이 보여준다.
  const roundSettled = useMemo(() => roundSummary(games).all?.settled || 0, [games]);

  const pickSport = (c) => { setSport(c); setLeague([]); setType([]); };
  const pickLeague = (c) => setLeague((l) => toggle(l, c));
  const pickType = (c) => setType((t) => toggle(t, c));
  const scopeLabel = `${SPORT_LABEL[sport] || sport} · ${!league.length ? '전체 리그' : league.map((id) => leagues.find((l) => l.id === id)?.label).filter(Boolean).join('·')}`;

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-24">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-widest text-pine">프로토 승부식 · {roundLabel(round.gm_ts)}</p>
          <h1 className="mt-1 font-display text-2xl font-bold text-ink">승부식 예측 · 적중 기록</h1>
          <p className="mt-1 text-xs text-sub">발매 마감 {fmtTs(round.sale_end_ts)} · {round.status === 'settled' ? '결과 확정' : round.status === 'closed' ? '발매 마감 · 결과 대기' : '발매 중'} · 게임 {games.length}개</p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="proto-round" className="font-mono text-xs text-sub">회차</label>
          <select id="proto-round" value={round.gm_ts} onChange={(e) => router.push(`/proto/${e.target.value}`)}
            className="rounded-lg border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-pine focus:outline-none">
            {rounds.map((r) => <option key={r.gm_ts} value={r.gm_ts}>{roundLabel(r.gm_ts)}</option>)}
          </select>
        </div>
      </div>

      <div className="mt-4"><ResponsibleNotice variant="inline" /></div>

      {/* 종목 탭 */}
      <div className="mt-6 flex gap-1 border-b border-line">
        {sports.map((c) => {
          const n = games.filter((g) => g.sport_code === c).length;
          return (
            <button key={c} onClick={() => pickSport(c)}
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${sport === c ? 'border-pine text-pine' : 'border-transparent text-sub hover:text-ink'}`}>
              {SPORT_LABEL[c] || c}<span className="ml-1 font-mono text-[11px] opacity-70">{n}</span>
            </button>
          );
        })}
      </div>

      <RoundSummary
        scoped={inLeague}
        scopeLabel={scopeLabel}
        games={games}
        sports={sports}
      />

      <RetroPanel
        scoped={inLeague}
        scopeLabel={scopeLabel}
      />

      <MainLinePanel games={games} round={round} onLoad={(legs) => setSlip(legs.map((l) => ({ game: l.game, pick_idx: l.pick_idx, odds: l.odds })))} />

      <ComboPanel games={games} onLoad={(legs) => setSlip(legs.map((l) => ({ game: l.game, pick_idx: l.pick_idx, odds: l.odds })))} />

      <div className="mt-4 space-y-2">
        <Chips label="리그 · 중복" items={leagues} value={league} onChange={pickLeague} />
        <Chips label="유형 · 중복" items={types} value={type} onChange={pickType} />
        <Chips label="보기" items={FILTERS} value={filter} onChange={setFilter} />
      </div>

      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 rounded-lg bg-card px-4 py-2.5 font-mono text-xs text-sub">
        <span className="font-sans font-semibold text-ink">{scopeLabel}{(type.length > 0 || filter !== 'all') ? ' · 필터 적용' : ''} 기준</span>
        <span>게임 <b className="text-ink">{stat.n}</b></span>
        <span>예측 <b className="text-ink">{stat.pred}</b></span>
        <span>결과확정 <b className="text-ink">{stat.settled}</b>{stat.settled === 0 && roundSettled > 0 && <span className="ml-1 font-sans text-[11px]">(회차 전체 {roundSettled})</span>}</span>
        <span>적중 <b className="text-ink">{stat.hit}</b> ({pct(stat.rate, 1)} · 예상 {pct(stat.exp, 1)})</span>
        <span className="text-[11px]">테두리 = 예측 픽 · ★ = 가치 픽(기대값 0.95+) · ◆ = 과열 반대(실험) · <span className={DEEP_TEXT}>◈ = Claude가 심층분석 후 실제로 산 선택지</span> · <span className={SKIP_TEXT}>◇ = 분석했지만 배팅 제외</span> · ✓ = 결과 · 선택지를 누르면 배팅 기록에 담김</span>
      </div>

      <div className="mt-4 space-y-3">
        {groups.length === 0 && <p className="py-10 text-center text-sm text-sub">조건에 맞는 게임이 없습니다.</p>}
        {groups.map((gs) => {
          const h = gs[0];
          const deepG = gs.find((g) => g.deep?.match);
          const skipG = !deepG ? gs.find((g) => g.deepSkip?.match) : null;
          return (
            <div key={`${h.home}|${h.away}|${h.game_ts}`} className="rounded-xl border border-line bg-card">
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <span className="rounded bg-paper px-1.5 py-0.5 font-mono text-[10px] text-sub">{h.league_short || h.league}</span>
                <span className="text-sm font-semibold text-ink">{h.home} <span className="font-normal text-sub">vs</span> {h.away}</span>
                {skipG && <span className={`rounded bg-[#0E7490]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold ${SKIP_TEXT}`}>{SKIP_MARK} 분석·배팅 제외</span>}
                {deepG && <span className={`rounded bg-[#6D4AE0]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold ${DEEP_TEXT}`}>{DEEP_MARK} Claude 배팅</span>}
                <span className="ml-auto font-mono text-[11px] text-sub">{fmtTs(h.game_ts)}</span>
              </div>
              {skipG && (
                <div className="border-b border-line px-3 py-2">
                  <DeepPanel m={skipG.deepSkip.match} compact skipped pickText={(v) => { const g = gs.find((x) => x.id === v.game_id) || {}; return `${typeLabel(g)}${handiLabel(g)} ${[g.txt_w, g.txt_d, g.txt_l][v.pick_idx] || v.pick_idx}`; }} />
                </div>
              )}
              {deepG && (
                <div className="border-b border-line px-3 py-2">
                  <DeepPanel m={deepG.deep.match} compact pickText={(v) => { const g = gs.find((x) => x.id === v.game_id) || {}; return `${typeLabel(g)}${handiLabel(g)} ${[g.txt_w, g.txt_d, g.txt_l][v.pick_idx] || v.pick_idx}`; }} />
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px]">
                  <tbody>
                    {gs.map((g) => [
                      <tr key={g.match_seq} className={`${g.pred?.retro_note ? '' : 'border-b border-line/50 last:border-0'}`}>
                        <td className="w-36 px-3 py-1.5 align-middle">
                          <div className="text-xs font-medium text-ink">{typeLabel(g)}{handiLabel(g)}</div>
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            <span className="font-mono text-[10px] text-sub">#{g.match_seq}</span>
                            {(g.pred?.flags || []).filter((f) => f !== '가치').map((f) => (
                              <span key={f} className={`rounded px-1 font-mono text-[9px] ${f === '국내과열' ? 'bg-away/10 text-away' : f === '저평가무' ? 'bg-draw/10 text-draw' : 'bg-pine/10 text-pine'}`}>{f}</span>
                            ))}
                            {g.result_idx === 4 && <span className="rounded bg-paper px-1 font-mono text-[9px] text-sub">적중특례</span>}
                            {g.pred?.retro_note && <span className={`rounded px-1 font-mono text-[9px] ${VERDICT_CLS[verdictOf(g.pred.miss_tags)]}`} title={g.pred.retro_note}>{VERDICTS[verdictOf(g.pred.miss_tags)].label}</span>}
                          </div>
                        </td>
                        {[0, 1, 2].map((i) => <OptionCell key={i} g={g} i={i} onPick={onPick} inSlip={slipOf.get(g.id) === i} />)}
                        <td className="w-20 px-2 text-right font-mono text-[10px] text-sub">{g.result_score || ''}</td>
                      </tr>,
                      g.pred?.retro_note && (
                        <tr key={`${g.match_seq}-r`} className="border-b border-line/50 last:border-0">
                          <td colSpan={5} className="px-3 pb-1.5 pt-0">
                            <div className="flex flex-wrap items-center gap-1 text-[10px] text-sub">
                              <span className="font-mono">{g.pred.retro_note}</span>
                              {g.pred.miss_tags.map((k) => <span key={k} title={TAGS[k]?.desc} className={`rounded px-1 font-mono text-[9px] ${VERDICT_CLS[TAGS[k]?.verdict] || 'bg-pine/10 text-pine'}`}>{TAGS[k]?.label || k}</span>)}
                            </div>
                          </td>
                        </tr>
                      ),
                    ])}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>

      <AccuracyPanel acc={accuracy} />

      <DeepStats stats={deepStats} />

      <StrategyPanel list={accuracy?.strategies} />

      <BetSlip round={round} legs={slip} onChange={setSlip} />

      <section className="mt-8 rounded-xl border border-line bg-card p-5 text-xs leading-relaxed text-sub">
        <h2 className="font-display text-sm font-bold text-ink">예측 방법 (v1)</h2>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          <li>확률은 해외 배당(ESPN · DraftKings)을 우선하고, 없으면 국내 배당에서 마진을 걷어낸 값을 씁니다. 배당은 가격이고 구매 쏠림은 아니기 때문입니다.</li>
          <li>농구(NBA) 핸디·언오버는 해외 스프레드·토탈 라인을 정규분포(점수차 σ12, 총점 σ18)로 옮겨 베트맨 기준점의 확률을 계산합니다. 기준점이 해외 라인과 가까울수록 정확합니다.</li>
          <li>1골 핸디는 해외 승무패만으로 정확히 계산합니다(홈 −1 패 = 홈 못 이김, 홈 +1 승 = 홈 안 짐). 2골 차 확률은 해외 ±1.5 스프레드가 있을 때만 씁니다.</li>
          <li><b className="text-away">국내과열</b>: 예측 픽의 국내 구매 비중이 확률보다 15%p 이상 높을 때. 토토 승무패 복기에서 이런 정배가 자주 깨졌습니다.</li>
          <li><b className="text-draw">저평가무</b>: 무의 국내 배당 × 확률이 0.95 이상. <b className="text-ink">★ 가치 픽</b>: 확률 20% 이상 선택지 중 국내 배당 × 확률이 가장 큰 것.</li>
          <li>예측은 킥오프 전까지만 갱신되고 이후에는 고정됩니다. 결과는 경기 다음 날 배치가 베트맨 공식 결과로 마킹합니다.</li>
          <li><b className="text-ink">자동 복기</b>: 결과가 나오면 배치가 오답마다 원인 태그를 붙입니다(규칙 기반). 해외 리그 축구는 ESPN 경기 기록(골 시간·PK·퇴장·슈팅)으로 ‘85분 이후 골이 없었다면 적중’ 같은 변수를 확인하고, 변수·근소가 아닌 오답을 판단 실패로 따로 모읍니다. 전반전 마켓은 전반 스코어 기준으로 따로 봅니다.</li>
        </ul>
      </section>
    </div>
  );
}
