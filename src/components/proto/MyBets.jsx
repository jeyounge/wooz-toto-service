"use client";
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ResponsibleNotice from '@/components/ResponsibleNotice';
import { settleBet, summarizeBets, slipSignature, copyState, COPY_STAKE_DEFAULT } from '@/lib/proto/bets';
import { deleteProtoBet, setProtoBetPayout, copyBotBet } from '@/app/proto/actions';
import { BOT_RULES_TEXT, isOfflineBet } from '@/lib/proto/bot';
import { MAIN_RULES_TEXT, isMainBet } from '@/lib/proto/mainline';
import DeepPanel, { DEEP_MARK, DEEP_TEXT, DEEP_BG } from './DeepPanel';
import ReviewPanel from './ReviewPanel';
import { closingProb } from '@/lib/proto/review';

const won = (x) => (x == null ? '-' : `${Math.round(x).toLocaleString('ko-KR')}원`);
const signed = (x) => (x == null ? '-' : `${x > 0 ? '+' : ''}${Math.round(x).toLocaleString('ko-KR')}원`);
const pct = (x, d = 1) => (x == null ? '-' : `${(x * 100).toFixed(d)}%`);
const spct = (x, d = 1) => (x == null ? '-' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const roundLabel = (gmTs) => (gmTs ? `${String(gmTs).slice(0, 2)}년 ${Number(String(gmTs).slice(2))}회차` : '-');
const fmtTs = (ts) => (ts ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)) : '-');
const STATUS = {
  won: { label: '적중', cls: 'bg-pine/10 text-pine' },
  lost: { label: '낙첨', cls: 'bg-away/10 text-away' },
  pending: { label: '대기', cls: 'bg-paper text-sub' },
  void: { label: '적중특례', cls: 'bg-draw/10 text-draw' },
};
const LEG = { hit: '✓', miss: '✗', pending: '…', void: '특례' };
const LEG_CLS = { hit: 'text-pine', miss: 'text-away', pending: 'text-sub', void: 'text-draw' };

function Stat({ label, value, sub, tone }) {
  return (
    <div className="rounded-lg bg-paper p-3">
      <div className="text-[11px] text-sub">{label}</div>
      <div className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${tone || 'text-ink'}`}>{value}</div>
      {sub && <div className="font-mono text-[10px] tabular-nums text-sub">{sub}</div>}
    </div>
  );
}

function SummaryTable({ title, rows, keyLabel }) {
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <div className="mb-1 text-xs font-semibold text-ink">{title}</div>
      <table className="w-full min-w-[560px] text-xs">
        <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
          <th className="px-2 py-1.5">{keyLabel}</th><th className="px-2 py-1.5 text-right">장수</th><th className="px-2 py-1.5 text-right">구매</th>
          <th className="px-2 py-1.5 text-right">적중금</th><th className="px-2 py-1.5 text-right">손익</th><th className="px-2 py-1.5 text-right">수익률</th>
          <th className="px-2 py-1.5 text-right">슬립 적중</th><th className="px-2 py-1.5 text-right">게임 적중</th>
        </tr></thead>
        <tbody className="font-mono tabular-nums">
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line/50">
              <td className="px-2 py-1.5 font-sans text-ink">{keyLabel === '회차' ? roundLabel(r.key) : r.key}</td>
              <td className="px-2 py-1.5 text-right text-sub">{r.n}{r.pending ? <span className="text-[10px]"> (대기 {r.pending})</span> : null}</td>
              <td className="px-2 py-1.5 text-right">{won(r.stake)}</td>
              <td className="px-2 py-1.5 text-right">{won(r.payout)}</td>
              <td className={`px-2 py-1.5 text-right ${r.profit > 0 ? 'text-pine' : r.profit < 0 ? 'text-away' : ''}`}>{signed(r.profit)}</td>
              <td className={`px-2 py-1.5 text-right ${r.roi > 0 ? 'text-pine' : r.roi < 0 ? 'text-away' : ''}`}>{spct(r.roi)}</td>
              <td className="px-2 py-1.5 text-right">{pct(r.hitRate, 0)} <span className="text-sub">({r.won}/{r.settled})</span></td>
              <td className="px-2 py-1.5 text-right">{pct(r.legRate, 0)} <span className="text-sub">({r.legHit}/{r.legN})</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Claude 슬립 → 내 배팅 복사 버튼. 담았으면 '담음', 킥오프 지났으면 '마감'. */
function CopyButton({ bet, copied }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);
  const [msg, setMsg] = useState('');
  const open = copyState(bet) === 'open';
  if (copied || done) return <span className="rounded border border-pine/30 bg-pine/10 px-2 py-0.5 text-[11px] font-semibold text-pine" title="내 배팅에 담긴 조합">✓ 담음</span>;
  if (!open) return <span className="rounded border border-line px-2 py-0.5 text-[11px] text-sub" title="이미 시작했거나 결과가 난 게임이 있음">마감</span>;
  const go = () => start(async () => {
    const res = await copyBotBet(bet.id, COPY_STAKE_DEFAULT);
    if (res?.ok) { setDone(true); router.refresh(); } else setMsg(res?.message || '담기 실패');
  });
  return (
    <span className="flex items-center gap-1">
      {msg && <span className="text-[10px] text-away">{msg}</span>}
      <button onClick={go} disabled={pending} title={`같은 게임·선택지·배당으로 ${won(COPY_STAKE_DEFAULT)} 내 배팅에 기록 (기록용 — 실제 구매는 베트맨에서 직접)`}
        className="rounded border border-pine bg-pine px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-pine/90 disabled:opacity-60">
        {pending ? '담는 중…' : '나도 배팅하기'}
      </button>
    </span>
  );
}

/** 레그 확률: 구매 시점 → 마감(킥오프 직전 마지막 예측). 킥오프 전이면 '지금'. 2%p 넘게 움직였을 때만 색을 칠한다. */
function ClvTag({ buy, close, started }) {
  if (buy == null || close == null) return null;
  const d = close - Number(buy);
  const cls = d < -0.02 ? 'text-away' : d > 0.02 ? 'text-pine' : 'text-sub';
  return (
    <span className={`font-mono text-[10px] tabular-nums ${cls}`} title="구매 시점 모델 확률 → 킥오프 직전 마지막 확률(마감 가격). 마감 쪽이 더 정확한 확률이라, 내려갔으면 산 가격이 나빴다는 뜻">
      {Math.round(Number(buy) * 100)}%→{started ? '마감' : '지금'} {Math.round(close * 100)}%
    </span>
  );
}

function BetCard({ bet, readOnly = false, copied = null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editPay, setEditPay] = useState(false);
  const [pay, setPay] = useState(bet.payout_actual ?? '');
  const s = settleBet(bet);
  const st = STATUS[s.status];
  const ev = bet.model_prob != null ? Number(bet.model_prob) * Number(bet.total_odds) : null;
  const del = () => { if (window.confirm('이 배팅 기록을 삭제할까요?')) start(async () => { await deleteProtoBet(bet.id); router.refresh(); }); };
  const savePay = () => start(async () => { await setProtoBetPayout(bet.id, pay); setEditPay(false); router.refresh(); });
  return (
    <div className="rounded-xl border border-line bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>
        <Link href={`/proto/${bet.round_gm_ts}`} className="font-mono text-[11px] text-sub hover:text-pine">{roundLabel(bet.round_gm_ts)}</Link>
        {bet.deep && <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${DEEP_BG} ${DEEP_TEXT}`} title="Claude가 최근 경기·뉴스·결장자 등을 심층분석한 기록. v7~v8은 분석으로 확률을 보정해 샀고, v9부터는 기록만 하고 배당 기준으로 삼">{DEEP_MARK} 심층분석</span>}
        {readOnly && isMainBet(bet) && <span className="rounded bg-pine/10 px-1.5 py-0.5 text-[11px] font-semibold text-pine" title="정배 · 배당 1.35~2.10 · 기대값 0.90 이상 · 해외 배당 게임 2폴 (Claude v9와 따로 기록)">메인 라인</span>}
        {readOnly && isOfflineBet(bet) && <span className="rounded bg-draw/10 px-1.5 py-0.5 text-[11px] font-semibold text-draw" title="주말 온라인 한도(10만원)를 넘는 몫 — 판매점 구매로 기록">오프라인 구매</span>}
        <span className="font-mono text-xs tabular-nums text-ink">{bet.legs.length}게임 · 배당 {Number(bet.total_odds).toFixed(2)} · {won(bet.stake)}</span>
        {ev != null && <span className={`font-mono text-[10px] ${ev >= 1 ? 'text-pine' : 'text-sub'}`} title="구매 시점 모델 확률 × 배당">기대 {ev.toFixed(2)} · 모델 {pct(Number(bet.model_prob), 0)}</span>}
        <span className={`ml-auto font-mono text-sm font-bold tabular-nums ${s.profit > 0 ? 'text-pine' : s.profit < 0 ? 'text-away' : 'text-sub'}`}>{s.status === 'pending' ? '대기' : signed(s.profit)}</span>
        {copied != null && <CopyButton bet={bet} copied={copied} />}
      </div>
      <ul className="divide-y divide-line/50 px-3">
        {s.legs.map((l) => {
          const g = l.game || {};
          return (
            <li key={l.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5 text-xs">
              <span className={`w-6 font-mono font-bold ${LEG_CLS[l.result]}`}>{LEG[l.result]}</span>
              <span className="rounded bg-paper px-1.5 py-0.5 font-mono text-[10px] text-sub">{g.league_short || g.league}</span>
              <span className="font-medium text-ink">{g.home} vs {g.away}</span>
              <span className="text-sub">{String(g.bet_type || '').replace('일반 ', '')}{g.handi != null && Number(g.handi) !== 0 ? ` ${g.handi}` : ''}</span>
              <span className="font-semibold text-ink">{[g.txt_w, g.txt_d, g.txt_l][l.pick_idx]} {Number(l.odds).toFixed(2)}</span>
              <ClvTag buy={l.model_prob} close={closingProb(g, l.pick_idx)} started={new Date(g.game_ts).getTime() <= Date.now()} />
              <span className="ml-auto font-mono text-[10px] text-sub">{g.result_score || fmtTs(g.game_ts)}</span>
            </li>
          );
        })}
      </ul>
      {bet.deep && (
        <details className="border-t border-line/60 px-3 py-1.5">
          <summary className={`cursor-pointer text-[11px] font-semibold ${DEEP_TEXT}`}>{DEEP_MARK} 심층분석 보기 ({(bet.deep.matches || []).length}경기)</summary>
          <div className="mt-1.5 space-y-1.5">
            {(bet.deep.matches || []).map((m) => {
              const gOf = (id) => (bet.legs.find((l) => l.game_id === id) || {}).game || {};
              return <DeepPanel key={m.key} m={m} pickText={(v) => { const g = gOf(v.game_id); return `${String(g.bet_type || '').replace('일반 ', '')}${g.handi != null && Number(g.handi) !== 0 ? ` ${g.handi}` : ''} ${[g.txt_w, g.txt_d, g.txt_l][v.pick_idx] || v.pick_idx}`; }} />;
            })}
          </div>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line/60 px-3 py-1.5 text-[11px] text-sub">
        <span>{fmtTs(bet.placed_ts)} {readOnly ? '자동 구매' : '기록'}</span>
        {bet.note && <span className="text-ink">· {bet.note}</span>}
        {!readOnly && s.status !== 'lost' && s.status !== 'pending' && (
          editPay ? (
            <span className="flex items-center gap-1">
              <input type="number" value={pay} onChange={(e) => setPay(e.target.value)} placeholder="실제 적중금" className="w-24 rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[11px]" />
              <button onClick={savePay} disabled={pending} className="text-pine">저장</button>
            </span>
          ) : (
            <button onClick={() => setEditPay(true)} className="hover:text-pine">적중금 {won(s.payout)}{bet.payout_actual != null ? ' (직접 입력)' : ''} · 수정</button>
          )
        )}
        {!readOnly && <button onClick={del} disabled={pending} className="ml-auto hover:text-away">삭제</button>}
      </div>
    </div>
  );
}

/** 나 vs Claude: 같은 회차 필터로 나란히 */
function CompareTable({ mine, bot, botOn, botOff, botMain, showRounds }) {
  // 주말 오프라인 칸(+10만원)·메인 라인(정배 2폴, 12/22~)이 있으면 Claude를 칸별로 나눠 보여 준다 — 같은 10만원 한도로 비교하려면 온라인 줄
  const split = botOff.total.n || botMain.total.n;
  const rows = [['나', mine.total], ['Claude', bot.total], ...(split ? [['└ 온라인(v9)', botOn.total], ...(botOff.total.n ? [['└ 오프라인(주말)', botOff.total]] : []), ...(botMain.total.n ? [['└ 메인 라인(정배)', botMain.total]] : [])] : [])];
  const roundKeys = [...new Set([...mine.byRound, ...bot.byRound].map((r) => r.key))].sort((a, b) => Number(b) - Number(a));
  const mOf = new Map(mine.byRound.map((r) => [r.key, r])), bOf = new Map(bot.byRound.map((r) => [r.key, r]));
  const tone = (x) => (x > 0 ? 'text-pine' : x < 0 ? 'text-away' : '');
  const cell = (r) => (r ? <><span className={tone(r.profit)}>{signed(r.profit)}</span> <span className={`text-[10px] ${tone(r.roi)}`}>{spct(r.roi)}</span>{r.pending ? <span className="text-[10px] text-sub"> · 대기 {r.pending}</span> : null}</> : <span className="text-sub">-</span>);
  return (
    <section className="mt-6 space-y-4 rounded-xl border border-line bg-card p-4">
      <div>
        <div className="text-xs font-semibold text-ink">나 vs Claude</div>
        <p className="mt-0.5 text-[11px] text-sub">{BOT_RULES_TEXT}</p>
        <p className="mt-1 text-[11px] text-sub"><b className="text-pine">메인 라인</b> · {MAIN_RULES_TEXT}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs">
          <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
            <th className="px-2 py-1.5"></th><th className="px-2 py-1.5 text-right">장수</th><th className="px-2 py-1.5 text-right">구매</th>
            <th className="px-2 py-1.5 text-right">손익</th><th className="px-2 py-1.5 text-right">수익률</th><th className="px-2 py-1.5 text-right">모델 기대</th>
            <th className="px-2 py-1.5 text-right">슬립 적중</th><th className="px-2 py-1.5 text-right">게임 적중</th>
          </tr></thead>
          <tbody className="font-mono tabular-nums">
            {rows.map(([who, t]) => (
              <tr key={who} className={`border-b border-line/50 ${who.startsWith('└') ? 'text-sub' : ''}`}>
                <td className={`px-2 py-1.5 font-sans ${who.startsWith('└') ? 'pl-4 text-[11px] text-sub' : 'font-semibold text-ink'}`}>{who}</td>
                <td className="px-2 py-1.5 text-right text-sub">{t.n}{t.pending ? <span className="text-[10px]"> (대기 {t.pending})</span> : null}</td>
                <td className="px-2 py-1.5 text-right">{won(t.stake)}</td>
                <td className={`px-2 py-1.5 text-right ${tone(t.profit)}`}>{signed(t.profit)}</td>
                <td className={`px-2 py-1.5 text-right ${tone(t.roi)}`}>{spct(t.roi)}</td>
                <td className="px-2 py-1.5 text-right text-sub">{spct(t.expRoi)}</td>
                <td className="px-2 py-1.5 text-right">{pct(t.hitRate, 0)} <span className="text-sub">({t.won}/{t.settled})</span></td>
                <td className="px-2 py-1.5 text-right">{pct(t.legRate, 0)} <span className="text-sub">({t.legHit}/{t.legN})</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showRounds && roundKeys.length > 0 && (
        <div className="overflow-x-auto">
          <div className="mb-1 text-xs font-semibold text-ink">회차별 손익 · 수익률</div>
          <table className="w-full min-w-[420px] text-xs">
            <thead><tr className="border-b border-line text-left font-mono text-[10px] text-sub">
              <th className="px-2 py-1.5">회차</th><th className="px-2 py-1.5 text-right">나</th><th className="px-2 py-1.5 text-right">Claude</th>
            </tr></thead>
            <tbody className="font-mono tabular-nums">
              {roundKeys.map((k) => (
                <tr key={k} className="border-b border-line/50">
                  <td className="px-2 py-1.5 font-sans text-ink">{roundLabel(k)}</td>
                  <td className="px-2 py-1.5 text-right">{cell(mOf.get(k))}</td>
                  <td className="px-2 py-1.5 text-right">{cell(bOf.get(k))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function MyBets({ bets, botBets = null }) {
  const [round, setRound] = useState('all');
  const [view, setView] = useState('mine');
  const bots = useMemo(() => botBets || [], [botBets]);
  const rounds = useMemo(() => [...new Set([...bets, ...bots].map((b) => b.round_gm_ts))].sort((a, b) => b - a), [bets, bots]);
  const shown = useMemo(() => (round === 'all' ? bets : bets.filter((b) => String(b.round_gm_ts) === String(round))), [bets, round]);
  const botShown = useMemo(() => (round === 'all' ? bots : bots.filter((b) => String(b.round_gm_ts) === String(round))), [bots, round]);
  const sum = useMemo(() => summarizeBets(shown), [shown]);
  const botSum = useMemo(() => summarizeBets(botShown), [botShown]);
  const botOnSum = useMemo(() => summarizeBets(botShown.filter((b) => !isOfflineBet(b) && !isMainBet(b))), [botShown]);
  const botMainSum = useMemo(() => summarizeBets(botShown.filter(isMainBet)), [botShown]);
  const botOffSum = useMemo(() => summarizeBets(botShown.filter(isOfflineBet)), [botShown]);
  const t = sum.total;
  // 내 배팅 조합 서명 — Claude 슬립과 같은 조합이 이미 있으면 '담음' 표시 (게임 id가 회차별이라 회차 구분 불필요)
  const mySigs = useMemo(() => new Set(bets.map((b) => slipSignature(b.legs))), [bets]);

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-24">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-widest text-pine">프로토 승부식 · 내 기록</p>
          <h1 className="mt-1 font-display text-2xl font-bold text-ink">내 배팅 기록</h1>
          <p className="mt-1 text-xs text-sub">승부식 화면에서 선택지를 눌러 담고 기록하면 결과가 나오는 대로 자동 정산됩니다.</p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="my-round" className="font-mono text-xs text-sub">회차</label>
          <select id="my-round" value={round} onChange={(e) => setRound(e.target.value)}
            className="rounded-lg border border-line bg-card px-3 py-2 font-mono text-sm text-ink focus:border-pine focus:outline-none">
            <option value="all">전체</option>
            {rounds.map((r) => <option key={r} value={r}>{roundLabel(r)}</option>)}
          </select>
        </div>
      </div>
      <div className="mt-4"><ResponsibleNotice variant="inline" /></div>

      {botBets && (bets.length > 0 || bots.length > 0) && <CompareTable mine={sum} bot={botSum} botOn={botOnSum} botOff={botOffSum} botMain={botMainSum} showRounds={round === 'all'} />}

      {(bets.length > 0 || bots.length > 0) && (
        <div className="mt-6 flex gap-1 rounded-lg bg-paper p-1 text-xs font-semibold" role="tablist">
          {[['mine', `내 배팅 ${shown.length}`], ...(bots.length ? [['bot', `Claude 배팅 ${botShown.length}`]] : []), ['review', '복기']].map(([k, label]) => (
            <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
              className={`flex-1 rounded-md px-3 py-1.5 ${view === k ? 'bg-card text-ink shadow-sm' : 'text-sub hover:text-ink'}`}>{label}</button>
          ))}
        </div>
      )}

      {view === 'review' ? (
        <ReviewPanel mine={shown} bot={botShown} botAll={bots} />
      ) : view === 'bot' && bots.length > 0 ? (
        <section className="mt-4 space-y-3">
          {botShown.length === 0 && <div className="rounded-xl border border-line bg-card p-6 text-center text-sm text-sub">이 회차에는 아직 Claude가 산 슬립이 없습니다. (기준 미달이거나 예산이 아직 풀리지 않음)</div>}
          {botShown.map((b) => <BetCard key={b.id} bet={b} readOnly copied={mySigs.has(slipSignature(b.legs))} />)}
        </section>
      ) : bets.length === 0 ? (
        <div className="mt-8 rounded-xl border border-line bg-card p-6 text-center text-sm text-sub">
          아직 기록이 없습니다. <Link href="/proto" className="text-pine underline">승부식 화면</Link>에서 선택지를 눌러 담아 보세요.
        </div>
      ) : (
        <>
          <section className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="손익 (확정)" value={signed(t.profit)} sub={`구매 ${won(t.stake)} → 적중금 ${won(t.payout)}`} tone={t.profit > 0 ? 'text-pine' : t.profit < 0 ? 'text-away' : ''} />
            <Stat label="수익률" value={spct(t.roi)} sub={t.expRoi == null ? '' : `모델 기대 ${spct(t.expRoi)}`} tone={t.roi > 0 ? 'text-pine' : t.roi < 0 ? 'text-away' : ''} />
            <Stat label="슬립 적중률" value={pct(t.hitRate)} sub={`${t.won}/${t.settled}장 · 대기 ${t.pending}`} />
            <Stat label="게임 적중률" value={pct(t.legRate)} sub={`${t.legHit}/${t.legN}게임`} />
          </section>
          <section className="mt-4 space-y-4 rounded-xl border border-line bg-card p-4">
            {round === 'all' && <SummaryTable title="회차별" keyLabel="회차" rows={sum.byRound} />}
            <SummaryTable title="폴더 수별 (몇 게임 조합)" keyLabel="폴더" rows={sum.byLegs} />
            <p className="text-[11px] text-sub">수익률 = (적중금 − 구매) ÷ 구매, 확정된 장만. 모델 기대 = 구매 시점 모델 확률 × 배당 − 1. 실제 수익률이 기대보다 계속 낮으면 모델 확률이 과대평가된 것입니다. 표본 30장 미만은 운의 영향이 큽니다.</p>
          </section>
          <section className="mt-6 space-y-3">
            {shown.map((b) => <BetCard key={b.id} bet={b} />)}
          </section>
        </>
      )}
    </div>
  );
}
