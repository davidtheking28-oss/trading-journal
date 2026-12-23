-- SNAPSHOT of the live legal_acceptances state, recorded 2026-12-23. DOCUMENTATION ONLY: already applied.
-- 20261012_legal_acceptances.sql created the table; later changes were applied to the database
-- without files (history names: 084_legal_acceptances_drop_foreign_member_trigger,
-- 085_legal_acceptances_drop_foreign_restrictive_policy, legal_acceptances_keep_7_years,
-- legal_version_2026_12_07, legal_acceptance_method). This file records the resulting state.
-- The table is shared with another app on the same Supabase project.

alter table public.legal_acceptances
  add column if not exists subject_id uuid,
  add column if not exists email text,
  add column if not exists account_deleted_at timestamp with time zone,
  add column if not exists consent_method text;

-- user_id is nullable and set null on account deletion: acceptances are kept as a record.
-- constraint legal_acceptances_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
-- constraint legal_acceptances_consent_method_check CHECK (consent_method IS NULL OR consent_method = ANY (ARRAY['signup_checkbox','gate_checkbox']))
-- constraint legal_acceptances_age_18_confirmed_check CHECK (age_18_confirmed)
-- unique (user_id, terms_version, privacy_version)

create or replace function public.legal_acceptances_mark_deleted()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if old.user_id is not null and new.user_id is null then
    new.account_deleted_at := now();
  end if;
  return new;
end; $function$;

create trigger legal_acceptances_mark_deleted before update of user_id on public.legal_acceptances
  for each row execute function legal_acceptances_mark_deleted();

-- Grants: authenticated has SELECT only; service_role and postgres have full access.
-- Policy "read own legal acknowledgement" (select): user_id = (select auth.uid())
-- accept_legal_documents(text,text,boolean,text) accepts versions 2026-10-12, 2026-12-07, 2026-12-23:
-- see 20261223_legal_version_2026_12_23.sql. Any later migration redefining it must keep all three.
