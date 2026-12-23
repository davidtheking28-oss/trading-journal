-- SNAPSHOT of the live schema, recorded 2026-12-23 from pg_catalog. DOCUMENTATION ONLY.
-- These tables were created before the migration files existed and were never saved.
-- Everything here is already applied to the live database: do not run it there.
-- It exists so the schema of the journal's core tables can be rebuilt from the repo.
-- Dependencies defined in other migrations: journal_access_allowed(), require_journal_member_write(),
-- enforce_admin_only_flex_confirm().

create sequence if not exists public.trades_id_seq;
create sequence if not exists public.missed_opportunities_id_seq;

create table if not exists public.trades (
  id bigint not null default nextval('trades_id_seq'::regclass),
  user_id uuid not null,
  type text not null,
  entry_date text,
  ls text,
  symbol text,
  entry_price numeric,
  shares numeric,
  stop numeric,
  targets jsonb default '[]'::jsonb,
  close_date text default ''::text,
  closed_shares numeric default 0,
  exit_price numeric default 0,
  ecn numeric default 0,
  commission numeric default 2.5,
  notes_keep text default ''::text,
  notes_improve text default ''::text,
  entry_reason text default ''::text,
  setup_type text default ''::text,
  market_cond text default ''::text,
  process_score integer default 0,
  archived boolean default false,
  created_at timestamp with time zone default now(),
  deleted boolean not null default false,
  deleted_at timestamp with time zone,
  mood text,
  ibkr_id text,
  bybit_id text,
  last_close_dt text,
  constraint trades_close_date_iso CHECK (((close_date IS NULL) OR (close_date = ''::text) OR (close_date ~ '^\d{4}-\d{2}-\d{2}$'::text))),
  constraint trades_entry_date_iso CHECK ((entry_date ~ '^\d{4}-\d{2}-\d{2}$'::text)),
  constraint trades_pkey PRIMARY KEY (id),
  constraint trades_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
alter table public.trades enable row level security;
create unique index if not exists trades_user_ibkr_id on public.trades using btree (user_id, ibkr_id) where (deleted is not true);
create index if not exists trades_user_id_entry_date_idx on public.trades using btree (user_id, entry_date desc);
create unique index if not exists trades_user_bybit_id on public.trades using btree (user_id, bybit_id);
create policy journal_members_only on public.trades as restrictive for all to authenticated
  using ((select journal_access_allowed()))
  with check ((select journal_access_allowed()));
create policy own_trades on public.trades as permissive for all
  using (((select auth.uid()) = user_id))
  with check (((select auth.uid()) = user_id));
create trigger journal_member_write before insert or delete or update on public.trades for each row execute function require_journal_member_write();

-- Column order must match public.trades plus archived_at: purge_old_deleted_trades() depends on it.
create table if not exists public.trades_archive (
  id bigint not null default nextval('trades_id_seq'::regclass),
  user_id uuid not null,
  type text not null,
  entry_date text,
  ls text,
  symbol text,
  entry_price numeric,
  shares numeric,
  stop numeric,
  targets jsonb default '[]'::jsonb,
  close_date text default ''::text,
  closed_shares numeric default 0,
  exit_price numeric default 0,
  ecn numeric default 0,
  commission numeric default 2.5,
  notes_keep text default ''::text,
  notes_improve text default ''::text,
  entry_reason text default ''::text,
  setup_type text default ''::text,
  market_cond text default ''::text,
  process_score integer default 0,
  archived boolean default false,
  created_at timestamp with time zone default now(),
  deleted boolean not null default false,
  deleted_at timestamp with time zone,
  mood text,
  ibkr_id text,
  bybit_id text,
  archived_at timestamp with time zone not null default now(),
  last_close_dt text,
  constraint trades_archive_pkey PRIMARY KEY (id),
  constraint trades_close_date_iso CHECK (((close_date IS NULL) OR (close_date = ''::text) OR (close_date ~ '^\d{4}-\d{2}-\d{2}$'::text))),
  constraint trades_entry_date_iso CHECK ((entry_date ~ '^\d{4}-\d{2}-\d{2}$'::text))
);
alter table public.trades_archive enable row level security;
create unique index if not exists trades_archive_user_id_bybit_id_idx on public.trades_archive using btree (user_id, bybit_id);
create unique index if not exists trades_archive_user_id_ibkr_id_idx on public.trades_archive using btree (user_id, ibkr_id);
create policy "own archived trades" on public.trades_archive as permissive for select
  using (((select auth.uid()) = user_id));

create table if not exists public.user_settings (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  groq_api_key text,
  finnhub_key text,
  flex_token text,
  flex_query_id text,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  fmp_key text,
  av_key text,
  groq_inv_key text,
  portfolio_total numeric,
  bybit_api_key text,
  bybit_api_secret text,
  tab_intros_dismissed boolean default false,
  flex_confirm_query_id text,
  onboarding_done boolean not null default false,
  order_id_notice_seen boolean default false,
  constraint user_settings_pkey PRIMARY KEY (id),
  constraint user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint user_settings_user_id_key UNIQUE (user_id)
);
alter table public.user_settings enable row level security;
create policy own_settings on public.user_settings as permissive for all
  using (((select auth.uid()) = user_id))
  with check (((select auth.uid()) = user_id));
create trigger trg_enforce_admin_only_flex_confirm before insert or update on public.user_settings for each row execute function enforce_admin_only_flex_confirm();

create table if not exists public.missed_opportunities (
  id bigint not null default nextval('missed_opportunities_id_seq'::regclass),
  user_id uuid not null,
  symbol text not null,
  date text,
  price numeric,
  sector text default ''::text,
  note text default ''::text,
  created_at timestamp with time zone default now(),
  constraint missed_opportunities_pkey PRIMARY KEY (id),
  constraint missed_opportunities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
alter table public.missed_opportunities enable row level security;
create index if not exists missed_opportunities_user_id_idx on public.missed_opportunities using btree (user_id);
create policy journal_members_only on public.missed_opportunities as restrictive for all to authenticated
  using ((select journal_access_allowed()))
  with check ((select journal_access_allowed()));
create policy own_missed on public.missed_opportunities as permissive for all
  using (((select auth.uid()) = user_id))
  with check (((select auth.uid()) = user_id));
create trigger journal_member_write before insert or delete or update on public.missed_opportunities for each row execute function require_journal_member_write();
