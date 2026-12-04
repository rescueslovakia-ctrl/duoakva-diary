begin;

create table public.ro_measurements (
  id uuid primary key default gen_random_uuid(),
  aquarium_id uuid not null references public.aquariums(id) on delete cascade,
  measured_at timestamptz not null default now(),
  sampling_point text not null check (sampling_point in ('inlet', 'membrane', 'di', 'remineralized')),
  tds numeric check (tds between 0 and 1000000),
  ec numeric check (ec between 0 and 1000000),
  gh numeric check (gh between 0 and 1000000),
  kh numeric check (kh between 0 and 1000000),
  sio2 numeric check (sio2 between 0 and 1000000),
  no3 numeric check (no3 between 0 and 1000000),
  po4 numeric check (po4 between 0 and 1000000),
  ph numeric check (ph between 0 and 14),
  chlorine numeric check (chlorine between 0 and 1000000),
  notes text check (length(notes) <= 2000),
  check (num_nonnulls(tds, ec, gh, kh, sio2, no3, po4, ph, chlorine) > 0)
);

create index ro_measurements_aquarium_time_idx
  on public.ro_measurements (aquarium_id, measured_at desc, id);
create index ro_measurements_aquarium_point_time_idx
  on public.ro_measurements (aquarium_id, sampling_point, measured_at desc, id);

create table public.ro_production (
  id uuid primary key default gen_random_uuid(),
  aquarium_id uuid not null references public.aquariums(id) on delete cascade,
  produced_on date not null,
  created_at timestamptz not null default now(),
  product_l numeric not null check (product_l > 0 and product_l <= 1000000),
  waste_l numeric check (waste_l between 0 and 1000000),
  tds numeric check (tds between 0 and 1000000),
  pressure_bar numeric check (pressure_bar between 0 and 1000000),
  duration_min numeric check (duration_min > 0 and duration_min <= 1000000),
  notes text check (length(notes) <= 2000)
);

create index ro_production_aquarium_date_idx
  on public.ro_production (aquarium_id, produced_on desc, created_at desc, id);

create table public.ro_filter_stages (
  id uuid primary key default gen_random_uuid(),
  aquarium_id uuid not null references public.aquariums(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  manufacturer text check (length(manufacturer) <= 120),
  model text check (length(model) <= 120),
  position integer not null check (position between 1 and 500),
  installed_on date not null,
  last_replaced_on date check (last_replaced_on >= installed_on),
  interval_months integer check (interval_months between 1 and 120),
  capacity_l numeric check (capacity_l > 0 and capacity_l <= 1000000),
  replacement_cost numeric check (replacement_cost between 0 and 1000000),
  remind boolean not null default true,
  archived boolean not null default false,
  due_on date generated always as (
    (coalesce(last_replaced_on, installed_on) + make_interval(months => interval_months))::date
  ) stored,
  unique (aquarium_id, id)
);

create index ro_filter_stages_aquarium_position_idx
  on public.ro_filter_stages (aquarium_id, position, id);

create table public.ro_service (
  id uuid primary key default gen_random_uuid(),
  aquarium_id uuid not null,
  stage_id uuid not null,
  stage_name text not null check (length(btrim(stage_name)) between 1 and 120),
  replaced_on date not null,
  notes text check (length(notes) <= 2000),
  foreign key (aquarium_id, stage_id) references public.ro_filter_stages(aquarium_id, id) on delete cascade,
  unique (stage_id, replaced_on)
);

create index ro_service_aquarium_date_idx on public.ro_service (aquarium_id, replaced_on desc, id);

create table public.ro_quality_limits (
  aquarium_id uuid not null references public.aquariums(id) on delete cascade,
  sampling_point text not null check (sampling_point in ('inlet', 'membrane', 'di', 'remineralized')),
  parameter text not null check (parameter in ('tds', 'ec', 'gh', 'kh', 'sio2', 'no3', 'po4', 'ph', 'chlorine')),
  max_value numeric not null check (max_value between 0 and 1000000 and (parameter <> 'ph' or max_value <= 14)),
  primary key (aquarium_id, sampling_point, parameter)
);

do $$
declare
  relation text;
begin
  foreach relation in array array['ro_measurements', 'ro_production', 'ro_filter_stages', 'ro_service', 'ro_quality_limits'] loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on table public.%I from public, anon, authenticated', relation);
    execute format('grant select, insert on table public.%I to authenticated', relation);
    execute format(
      'create policy own_aquarium on public.%I for all to authenticated
       using (exists (select 1 from public.aquariums a where a.id = aquarium_id and a.user_id = (select auth.uid())))
       with check (exists (select 1 from public.aquariums a where a.id = aquarium_id and a.user_id = (select auth.uid())))',
      relation
    );
  end loop;
end
$$;

grant update, delete on public.ro_quality_limits to authenticated;
grant update (name, manufacturer, model, position, installed_on, last_replaced_on, interval_months,
  capacity_l, replacement_cost, remind, archived) on public.ro_filter_stages to authenticated;

alter table public.aquarium_tasks
  add column ro_filter_stage_id uuid unique,
  add constraint aquarium_tasks_ro_stage_fk foreign key (aquarium_id, ro_filter_stage_id)
    references public.ro_filter_stages(aquarium_id, id) on delete cascade;

create function public.sync_ro_replacement_task()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.archived or not new.remind or new.due_on is null then
    delete from public.aquarium_tasks where ro_filter_stage_id = new.id and status = 'open';
  else
    insert into public.aquarium_tasks as task (aquarium_id, ro_filter_stage_id, title, notes, due_at)
    values (new.aquarium_id, new.id, 'RO · Výmena filtra: ' || new.name,
      'Výmenu zaznamenaj v Merania → Reverzná osmóza.',
      (new.due_on + time '12:00') at time zone 'Europe/Bratislava')
    on conflict (ro_filter_stage_id) do update
      set title = excluded.title, notes = excluded.notes, due_at = excluded.due_at,
          status = case when task.due_at is distinct from excluded.due_at
                        or (tg_op = 'UPDATE' and (not old.remind or old.archived))
                        then 'open' else task.status end,
          completed_at = case when task.due_at is distinct from excluded.due_at
                              or (tg_op = 'UPDATE' and (not old.remind or old.archived))
                              then null else task.completed_at end;
  end if;
  return new;
end
$$;

create trigger sync_ro_replacement_task after insert or update on public.ro_filter_stages
  for each row execute function public.sync_ro_replacement_task();

create function public.record_ro_service()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update public.ro_filter_stages
     set last_replaced_on = greatest(last_replaced_on, new.replaced_on)
   where id = new.stage_id and aquarium_id = new.aquarium_id
     and not archived and new.replaced_on >= installed_on;
  if not found or new.replaced_on > (now() at time zone 'Europe/Bratislava')::date then
    raise exception 'Invalid RO service date or filter stage' using errcode = '23514';
  end if;
  select name into new.stage_name from public.ro_filter_stages where id = new.stage_id;
  return new;
end
$$;

create trigger record_ro_service before insert on public.ro_service
  for each row execute function public.record_ro_service();

revoke all on function public.sync_ro_replacement_task() from public, anon, authenticated;
revoke all on function public.record_ro_service() from public, anon, authenticated;

commit;
