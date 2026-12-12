/** Claude 심층분석 성적 — 판정(유리/중립/불리)·배팅 여부별 적중률 vs 배당 기준 예상, 회수율. 서버/클라이언트 공용(상태 없음). */
import { DEEP_MARK, DEEP_TEXT, SKIP_MARK, SKIP_TEXT } from './DeepPanel';

const pct = (x, d = 1) => (x == null ? '-' : `${(Number(x) * 100).toFixed(d)}%`);
const LABEL = {
  전체: '전체',
  유리: '유리 판정',
  중립: '중립 판정',
  불리: '불리 판정',
  배팅함: <span className={DEEP_TEXT}>{DEEP_MARK} 배팅에 넣음</span>,
  '배팅 안 함': <span className={SKIP_TEXT}>{SKIP_MARK} 분석만(제외)</span>,
};

export default function DeepStats({ stats }) {
  if (!stats?.length) return null;
  const all = stats.find((r) => r.key === '전체');
  if (!all?.n) return null;
  return (
    <section className="mt-6 rounded-xl border border-line bg-card p-5">
      <h2 className="font-display text-base font-bold text-ink"><span className={DEEP_TEXT}>{DEEP_MARK}</span> Claude 심층분석 성적</h2>
      <p className="mt-1 text-xs text-sub">
        Claude가 웹 검색(최근 경기·뉴스·결장자·동기부여·더비·상대전적)으로 분석한 선택지 {all.n}개, 결과 확정 {all.settled}개.
        예상 = 분석 전 배당 기준 확률 평균, 보정 후 = Claude 판정(±8%p)을 더한 값. 판정이 쓸모 있다면 유리는 예상보다 높게, 불리는 낮게 맞아야 합니다.
        회수율 = 선택지마다 1씩 샀다고 가정한 환급/확정 수(1.00 = 본전, 단폴 기준).
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left font-mono text-[11px] text-sub">
            <th className="px-2 py-2">구분</th><th className="px-2 py-2 text-right">분석</th><th className="px-2 py-2 text-right">확정</th>
            <th className="px-2 py-2 text-right">적중률</th><th className="px-2 py-2 text-right">예상</th><th className="px-2 py-2 text-right">보정 후</th>
            <th className="px-2 py-2 text-right">차이(실제−예상)</th><th className="px-2 py-2 text-right">회수율</th>
          </tr></thead>
          <tbody>
            {stats.map((r) => {
              const diff = r.rate != null && r.exp != null ? r.rate - r.exp : null;
              return (
                <tr key={r.key} className={`border-b border-line/60 ${r.key === '배팅함' ? 'border-t-2 border-t-line' : ''}`}>
                  <td className="px-2 py-1.5 text-xs text-ink">{LABEL[r.key] || r.key}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{r.n}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{r.settled}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-ink">{pct(r.rate)}{r.settled ? <span className="text-sub"> ({r.hit})</span> : null}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{pct(r.exp)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-sub">{pct(r.adjExp)}</td>
                  <td className={`px-2 py-1.5 text-right font-mono text-xs tabular-nums ${diff == null ? '' : diff >= 0 ? 'text-pine' : 'text-away'}`}>{diff == null ? '-' : `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)}%p`}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-ink">{r.roi == null ? '-' : r.roi.toFixed(2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {stats.some((r) => r.settled > 0 && r.settled < 30) && <p className="mt-2 text-[11px] text-sub">확정 30개 미만 구분은 우연의 영향이 큽니다. 판정의 효과는 표본이 쌓인 뒤에 봐야 합니다.</p>}
    </section>
  );
}
