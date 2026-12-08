-- 0011 · Claude 배팅 심층분석 기록 (v7)
-- 배당으로 뽑은 후보 레그마다 Claude가 웹 검색으로 분석한 결과(유리/중립/불리·보정·근거)를 남긴다.
-- 실제로 산 레그(bought=true)와 분석만 하고 뺀 레그(bought=false)를 같이 쌓아 복기 때 비교한다.
-- 여러 번 실행해도 안전(idempotent).
create table if not exists wooz_toto_proto_deep (
  id           bigint generated always as identity primary key,
  round_id     bigint not null references wooz_toto_proto_rounds(id) on delete cascade,
  game_id      bigint not null references wooz_toto_proto_games(id) on delete cascade,
  pick_idx     smallint not null check (pick_idx in (0, 1, 2)),
  odds         numeric,                 -- 분석 시점 국내 배당
  model_prob   numeric,                 -- 분석 시점 배당 기준 확률
  stance       text not null check (stance in ('유리', '중립', '불리')),
  delta        numeric not null default 0,  -- 확률 보정(±0.08)
  why          text,
  match        jsonb,                   -- 경기 분석: form/news/absences/motivation/derby/h2h/summary/sources
  bought       boolean not null default false,  -- Claude 슬립에 들어갔는지
  bot          text,
  analyzed_ts  timestamptz not null default now(),
  unique (game_id, pick_idx)
);
create index if not exists idx_wooz_toto_proto_deep_round on wooz_toto_proto_deep(round_id);

alter table wooz_toto_proto_deep enable row level security;
drop policy if exists "public_read" on wooz_toto_proto_deep;
create policy "public_read" on wooz_toto_proto_deep for select to anon, authenticated using (true);
