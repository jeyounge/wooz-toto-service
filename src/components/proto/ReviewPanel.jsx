"use client";
import { useMemo, useState } from 'react';
import { reviewBets, reviewInsights } from '@/lib/proto/review';
import { slipSignature } from '@/lib/proto/bets';
import { isMainBet } from '@/lib/proto/mainline';

const signed = (x) => (x == null ? '-' : `${x > 0 ? '+' : ''}${Math.round(x).toLocaleString('ko-KR')}원`);
const pct = (x, d = 0) => (x == null ? '-' : `${(x * 100).toFixed(d)}%`);
const spct = (x, d = 1) => (x == null ? '-' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const tone = (x) => (x > 0 ? 'text-pine' : x < 0 ? 'text-away' : '');
const TH = 'px-2 py-1.5 text-right';
/** 적중률이 모델보다 3%p 넘게 높으면 초록, 낮으면 빨강 */
const gapTone = (rate, exp) => (rate == null || exp == null || Math.abs(rate - exp) < 0.03 ? '' : tone(rate - exp));

/** 슬립 단위 표: 장수 · 손익 · 수익률 · 모델 기대 · 슬립 적중 · 게임 적중 vs 모델 */
function SlipTable({ title, rows, note }) {
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <div className="mb-1 text-xs font-semibold text-ink">{title}</div>
      <table className="w-full min-w-[560px] text-xs">
        <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
          <th className="px-2 py-1.5"></th><th className={TH}>확정</th><th className={TH}>손익</th><th className={TH}>수익률</th>
          <th className={TH}>모델 기대</th><th className={TH}>슬립 적중</th><th className={TH}>게임 적중 / 모델</th>
        </tr></thead>
        <tbody className="font-mono tabular-nums">
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line/50">
              <td className="px-2 py-1.5 font-sans text-ink">{r.key}</td>
              <td className="px-2 py-1.5 text-right text-sub">{r.settled}{r.pending ? <span className="text-[10px]"> (+대기 {r.pending})</span> : null}</td>
              <td className={`px-2 py-1.5 text-right ${tone(r.profit)}`}>{signed(r.profit)}</td>
              <td className={`px-2 py-1.5 text-right ${tone(r.roi)}`}>{spct(r.roi)}</td>
              <td className="px-2 py-1.5 text-right text-sub">{spct(r.expRoi)}</td>
              <td className="px-2 py-1.5 text-right">{pct(r.hitRate)} <span className="text-sub">({r.won}/{r.settled})</span></td>
              <td className="px-2 py-1.5 text-right">
                <span className={gapTone(r.legRate, r.legExp)}>{pct(r.legRate)}</span>
                <span className="text-sub"> / {pct(r.legExp)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {note && <p className="mt-1 text-[10px] text-sub">{note}</p>}
    </div>
  );
}

/** 게임(레그) 단위 표: 게임 수 · 적중 vs 모델 · 단폴 회수 */
function LegTable({ title, rows, note, limit = 12 }) {
  if (!rows.length) return null;
  const shown = rows.slice(0, limit);
  return (
    <div className="overflow-x-auto">
      <div className="mb-1 text-xs font-semibold text-ink">{title}</div>
      <table className="w-full min-w-[460px] text-xs">
        <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
          <th className="px-2 py-1.5"></th><th className={TH}>게임</th><th className={TH}>적중</th><th className={TH}>모델</th>
          <th className={TH}>차이</th><th className={TH} title="그 게임만 1씩 단폴로 샀다면 돌아왔을 비율 (1.00 = 본전)">단폴 회수</th>
        </tr></thead>
        <tbody className="font-mono tabular-nums">
          {shown.map((r) => {
            const gap = r.rate != null && r.exp != null ? r.rate - r.exp : null;
            return (
              <tr key={r.key} className={`border-b border-line/50 ${r.n < 10 ? 'text-sub' : ''}`}>
                <td className="px-2 py-1.5 font-sans text-ink">{r.key}</td>
                <td className="px-2 py-1.5 text-right text-sub">{r.n}</td>
                <td className="px-2 py-1.5 text-right">{pct(r.rate)} <span className="text-sub">({r.hit})</span></td>
                <td className="px-2 py-1.5 text-right text-sub">{pct(r.exp)}</td>
                <td className={`px-2 py-1.5 text-right ${gapTone(r.rate, r.exp) || 'text-sub'}`}>{gap == null ? '-' : `${gap > 0 ? '+' : ''}${(gap * 100).toFixed(1)}%p`}</td>
                <td className={`px-2 py-1.5 text-right ${r.singleReturn == null ? '' : r.singleReturn >= 1 ? 'text-pine' : r.singleReturn < 0.85 ? 'text-away' : ''}`}>{r.singleReturn == null ? '-' : r.singleReturn.toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > limit && <p className="mt-1 text-[10px] text-sub">게임 수 많은 순 {limit}개만 표시 (전체 {rows.length}개)</p>}
      {note && <p className="mt-1 text-[10px] text-sub">{note}</p>}
    </div>
  );
}

/** 산 뒤 마감까지 확률 변화 (CLV) */
function ClvBox({ c }) {
  if (!c.n) return null;
  return (
    <div className="rounded-lg bg-paper p-3">
      <div className="text-xs font-semibold text-ink">산 뒤 마감까지 확률 변화</div>
      <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums sm:grid-cols-4">
        <div><div className={`text-base font-bold ${c.avg < -0.005 ? 'text-away' : c.avg > 0.005 ? 'text-pine' : 'text-ink'}`}>{c.avg == null ? '-' : `${c.avg > 0 ? '+' : ''}${(c.avg * 100).toFixed(1)}%p`}</div><div className="text-sub">평균 ({c.n}게임)</div></div>
        <div><div className="text-base font-bold text-ink">{pct(c.downShare)}</div><div className="text-sub">2%p 넘게 불리해짐</div></div>
        <div><div className="text-base font-bold text-ink">{pct(c.upShare)}</div><div className="text-sub">2%p 넘게 유리해짐</div></div>
        <div><div className="text-base font-bold text-ink">{pct(c.downRate)} <span className="text-[11px] font-normal text-sub">vs {pct(c.restRate)}</span></div><div className="text-sub">불리해진 게임 적중 vs 나머지</div></div>
      </div>
      <p className="mt-2 text-[10px] leading-snug text-sub">구매 시점 모델 확률 → 킥오프 직전 마지막 확률(마감 가격). 마감 가격은 라인업·부상 소식까지 반영된 가장 정확한 확률이라, 평균이 0보다 낮으면 산 가격이 마감보다 나빴다는 뜻입니다. 손익보다 적은 표본으로 실력을 보여 주는 지표입니다.</p>
    </div>
  );
}

/**
 * 복기 탭: 폴더 수·배당 구간·마켓·따라 사기·마감 확률 변화. 같은 회차 필터를 따른다.
 * @param {{mine:Array, bot:Array, botAll:Array}} props mine/bot = 회차 필터된 슬립, botAll = 따라 사기 판정용 Claude 전체 슬립
 */
export default function ReviewPanel({ mine, bot, botAll }) {
  const [who, setWho] = useState(mine.length ? 'mine' : 'bot');
  const botSigs = useMemo(() => new Set(botAll.map((b) => slipSignature(b.legs))), [botAll]);
  const botLegKeys = useMemo(() => new Set(botAll.flatMap((b) => (b.legs || []).map((l) => `${Number(l.game_id)}:${Number(l.pick_idx)}`))), [botAll]);
  const rMine = useMemo(() => reviewBets(mine, { botSigs, botLegKeys }), [mine, botSigs, botLegKeys]);
  const rBot = useMemo(() => reviewBets(bot), [bot]);
  const mainBets = useMemo(() => bot.filter(isMainBet), [bot]);
  const rMain = useMemo(() => reviewBets(mainBets), [mainBets]);
  const r = who === 'mine' ? rMine : who === 'main' ? rMain : rBot;
  const name = who === 'mine' ? '나' : who === 'main' ? 'Claude 메인 라인' : 'Claude';
  const lines = reviewInsights(r, name);

  return (
    <section className="mt-4 space-y-4">
      <div className="flex gap-1 rounded-lg bg-paper p-1 text-xs font-semibold">
        {[['mine', `나 ${mine.length}장`], ['bot', `Claude ${bot.length}장`], ...(mainBets.length ? [['main', `└ 메인 라인 ${mainBets.length}장`]] : [])].map(([k, label]) => (
          <button key={k} onClick={() => setWho(k)} aria-pressed={who === k}
            className={`flex-1 rounded-md px-3 py-1.5 ${who === k ? 'bg-card text-ink shadow-sm' : 'text-sub hover:text-ink'}`}>{label}</button>
        ))}
      </div>
      {!r.total.settled ? (
        <div className="rounded-xl border border-line bg-card p-6 text-center text-sm text-sub">결과가 확정된 슬립이 아직 없습니다.</div>
      ) : (
        <>
          <div className="rounded-xl border border-pine/30 bg-pine/5 p-4">
            <div className="text-xs font-semibold text-pine">요약 — {name}</div>
            <ul className="mt-1.5 space-y-1 text-[12px] leading-relaxed text-ink">
              {lines.map((s) => <li key={s} className="flex gap-1.5"><span className="text-pine">·</span><span>{s}</span></li>)}
            </ul>
            {r.total.settled < 30 && <p className="mt-1.5 text-[11px] text-sub">확정 {r.total.settled}장 — 30장 미만은 운의 영향이 커서 방향만 참고하세요.</p>}
          </div>
          <div className="space-y-5 rounded-xl border border-line bg-card p-4">
            <SlipTable title="폴더 수별" rows={r.byLegs}
              note="폴마다 환급률(약 0.88)이 곱해집니다. 레그 기대 회수율이 0.94여도 2폴 0.88 · 3폴 0.83 · 4폴 0.78이라, 게임 적중률이 모델과 같아도 폴이 늘수록 손해 폭이 커집니다." />
            <SlipTable title="조합 배당 구간별" rows={r.byOdds} />
            {who === 'mine' && <SlipTable title="따라 사기" rows={r.byCopy} note="Claude 슬립 그대로 = 같은 게임·선택지 조합. Claude 레그 일부 = Claude가 산 게임·선택지가 하나 이상 섞인 내 조합. 독자 조합 = Claude 레그가 하나도 없음." />}
            <ClvBox c={r.clv} />
            <LegTable title="마켓·선택별 (게임 단위)" rows={r.byMarket}
              note={`적중은 확정된 게임만, 모델은 구매 시점 확률 평균. 10게임 미만은 흐리게 표시합니다.${r.legs.z != null ? ` 전체 게임 적중 ${pct(r.legs.rate)} vs 모델 ${pct(r.legs.exp)} (${r.legs.n}게임, ${r.legs.z.toFixed(1)}σ — 같은 날 경기끼리 상관이 있어 실제 의미는 이보다 약함).` : ''}`} />
            <LegTable title="게임 배당 구간별" rows={r.byLegOdds} />
          </div>
          <p className="text-[11px] text-sub">개인 분석·기록용 복기입니다. 모델 확률은 배당에서 뽑은 추정치라 수익을 보장하지 않으며, 환급률 때문에 장기 기대 수익은 음수입니다.</p>
        </>
      )}
    </section>
  );
}
