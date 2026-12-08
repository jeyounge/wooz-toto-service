/** Claude 배팅 심층분석(◈) 표시 — 경기별 최근 경기·뉴스·결장자·동기부여·더비·상대전적 + 레그 판정. 서버/클라이언트 공용(상태 없음). */
export const DEEP_MARK = '◈';
export const DEEP_TEXT = 'text-[#6D4AE0]';
export const DEEP_BG = 'bg-[#6D4AE0]/10';
// 분석했지만 Claude 배팅에서 뺀 후보 (복기 비교용)
export const SKIP_MARK = '◇';
export const SKIP_TEXT = 'text-[#0E7490]';
export const SKIP_BG = 'bg-[#0E7490]/10';
const ROWS = [['form', '최근 경기'], ['news', '뉴스'], ['absences', '결장자'], ['motivation', '동기부여'], ['derby', '더비'], ['h2h', '상대전적']];
const STANCE_CLS = { 유리: 'bg-pine/10 text-pine', 중립: 'bg-paper text-sub', 불리: 'bg-away/10 text-away' };

/** m: 경기 분석 1건, pickText(v): 레그 판정 → 선택지 이름 */
export default function DeepPanel({ m, pickText, compact = false, skipped = false }) {
  if (!m) return null;
  return (
    <div className={`rounded-lg border ${skipped ? `border-[#0E7490]/30 ${SKIP_BG}` : `border-[#6D4AE0]/30 ${DEEP_BG}`} px-3 py-2 text-[11px] leading-relaxed text-ink`}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className={`font-semibold ${skipped ? SKIP_TEXT : DEEP_TEXT}`}>{skipped ? `${SKIP_MARK} Claude 심층분석 · 배팅 제외` : `${DEEP_MARK} Claude 심층분석`}</span>
        {!compact && <span className="text-sub">{m.home} vs {m.away}</span>}
        {m.summary && <span className="text-ink">{m.summary}</span>}
      </div>
      <dl className="mt-1 grid gap-x-3 gap-y-0.5 sm:grid-cols-[5.5rem_1fr]">
        {ROWS.map(([k, label]) => (
          <div key={k} className="contents">
            <dt className="font-mono text-[10px] text-sub">{label}</dt>
            <dd className="text-[11px]">{m[k] || '정보 부족'}</dd>
          </div>
        ))}
      </dl>
      {(m.legs || []).length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {m.legs.map((v) => (
            <span key={`${v.game_id}:${v.pick_idx}`} title={v.why} className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${STANCE_CLS[v.stance] || STANCE_CLS.중립}`}>
              {pickText ? pickText(v) : `#${v.pick_idx}`} · {v.stance}{v.delta ? ` ${v.delta > 0 ? '+' : ''}${Math.round(v.delta * 100)}%p` : ''}{v.why ? ` — ${v.why}` : ''}
            </span>
          ))}
        </div>
      )}
      {(m.sources || []).length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-sub">
          출처 {m.sources.map((u, i) => <a key={u} href={u} target="_blank" rel="noopener noreferrer nofollow" className="underline hover:text-pine">{i + 1}</a>)}
        </div>
      )}
    </div>
  );
}
