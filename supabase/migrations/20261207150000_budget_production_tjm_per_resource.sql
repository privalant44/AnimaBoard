-- Le TJM cible est celui de la personne, plus celui de l’année.
-- Un TJM déjà saisi pour l’année est recopié sur chaque ligne existante.

alter table public.budget_production_resources
  add column if not exists target_tjm numeric(12,2);

alter table public.budget_production_resources
  drop constraint if exists budget_production_resources_target_tjm_check;

alter table public.budget_production_resources
  add constraint budget_production_resources_target_tjm_check
  check (target_tjm is null or (target_tjm >= 0 and target_tjm <= 100000));

do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'public'
      and table_name = 'budget_production_settings'
  ) then
    update public.budget_production_resources as resource
    set target_tjm = settings.target_tjm
    from public.budget_production_settings as settings
    where resource.year = settings.year
      and resource.target_tjm is null;

    drop table public.budget_production_settings;
  end if;
end $$;

notify pgrst, 'reload schema';
