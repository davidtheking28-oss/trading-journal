create or replace function public.accept_legal_documents(p_terms_version text, p_privacy_version text, p_age_18 boolean, p_method text default null)
returns timestamp with time zone
language plpgsql
security definer
set search_path to ''
as $function$
declare receipt timestamptz;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_age_18 is distinct from true then raise exception 'Age confirmation required' using errcode = '22023'; end if;
  if p_terms_version is distinct from p_privacy_version or p_terms_version not in ('2026-10-12', '2026-12-07', '2026-12-23') then
    raise exception 'Unsupported legal document version' using errcode = '22023';
  end if;
  if p_method is not null and p_method not in ('signup_checkbox', 'gate_checkbox') then
    raise exception 'Unsupported consent method' using errcode = '22023';
  end if;
  insert into public.legal_acceptances(user_id, subject_id, email, terms_version, privacy_version, age_18_confirmed, consent_method)
    values(auth.uid(), auth.uid(), (select email from auth.users where id = auth.uid()), p_terms_version, p_privacy_version, true, p_method)
    on conflict (user_id, terms_version, privacy_version) do nothing;
  select accepted_at into receipt from public.legal_acceptances
    where user_id = auth.uid() and terms_version = p_terms_version and privacy_version = p_privacy_version;
  return receipt;
end; $function$;
