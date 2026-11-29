-- Suitcase 011: removing stops, days and phases keeps what's booked.
--
-- * A phase can have no days (all its stops were removed): it stays, empty, until a stop is added.
-- * When days go, what they held goes with them, except booked items that have dates: those keep their dates and are
--   no longer on a day ("not on a day" in the planner). They come back onto a day when one with their date returns.
-- * Booked items need dates. Older trips have some booked items without dates: those count as not booked.
begin;

-- Transfers stay when their day is deleted (stays already do: 008).
alter table public.transfers drop constraint if exists transfers_day_id_fkey;
alter table public.transfers add constraint transfers_day_id_fkey foreign key (day_id) references public.days (id) on delete set null;

create or replace function public.apply_layout(p_trip uuid, p_expect timestamptz, p_phases jsonb, p_days jsonb)
returns timestamptz
language plpgsql security invoker set search_path = public as $$
declare
  v_updated timestamptz;
  n int := jsonb_array_length(p_days);
begin
  if not is_trip_editor(p_trip) then
    raise exception 'NOT_ALLOWED';
  end if;
  select updated_at into v_updated from trips where id = p_trip for update;
  if not found then
    raise exception 'TRIP_NOT_FOUND';
  end if;
  if p_expect is not null and v_updated <> p_expect then
    raise exception 'LAYOUT_CHANGED' using hint = 'This trip was changed somewhere else. Reload it.';
  end if;
  if n < 1 or n > 731 then
    raise exception 'BAD_LAYOUT: a trip is 1 to 731 days';
  end if;

  if (select count(*) <> n or count(distinct idx) <> n or min(idx) <> 0 or max(idx) <> n - 1 or count(distinct id) <> n
      or bool_or(id is null) from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text)) then
    raise exception 'BAD_LAYOUT: days must be numbered 0 to %', n - 1;
  end if;
  if (select count(distinct id) <> count(*) or count(distinct sort) <> count(*) or bool_or(id is null) from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int)) then
    raise exception 'BAD_LAYOUT: phases need unique ids and sort values';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) where phase_id is not null and phase_id not in (select id from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int))) then
    raise exception 'BAD_LAYOUT: a day points to a phase that is not in the layout';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) join days d on d.id = _d.id where d.trip_id <> p_trip)
     or exists (select 1 from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int) join phases p on p.id = _p.id where p.trip_id <> p_trip) then
    raise exception 'BAD_LAYOUT: rows from another trip';
  end if;
  -- a phase's days are next to each other (a phase may have none)
  if exists (select 1 from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int) join jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) on _d.phase_id = _p.id group by _p.id
             having max(_d.idx) - min(_d.idx) + 1 <> count(_d.id)) then
    raise exception 'BAD_LAYOUT: every phase needs days that are next to each other';
  end if;
  -- phases with days are in sort order
  if exists (select 1 from (select _p.sort, min(_d.idx) as a from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int) join jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) on _d.phase_id = _p.id group by _p.id, _p.sort) x
             join (select _p.sort, min(_d.idx) as a from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int) join jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) on _d.phase_id = _p.id group by _p.id, _p.sort) y
             on x.sort < y.sort and x.a > y.a) then
    raise exception 'BAD_LAYOUT: phases are not in sort order';
  end if;
  -- days without a phase come last
  if (select min(idx) from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) where phase_id is null) < (select max(idx) from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text) where phase_id is not null) then
    raise exception 'BAD_LAYOUT: days without a phase must come after the phases';
  end if;

  insert into phases (id, trip_id, name, colour, photo_url, photo_credit, sort)
  select id, p_trip, nullif(trim(name), ''), colour, photo_url, photo_credit, sort from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int)
  on conflict (id) do update set name = excluded.name, colour = excluded.colour, photo_url = excluded.photo_url,
    photo_credit = excluded.photo_credit, sort = excluded.sort;

  -- days that go: what isn't booked (with dates) goes with them; booked items stay, not on a day (day_id set null)
  with t as (delete from transfers where trip_id = p_trip and day_id in (select id from days where trip_id = p_trip and id not in (select id from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text)))
                and not (status = 'booked' and date is not null) returning id)
  delete from booking_private where trip_id = p_trip and booking_type = 'transfer' and booking_id in (select id from t);
  with s as (delete from stays where trip_id = p_trip and day_id in (select id from days where trip_id = p_trip and id not in (select id from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text)))
                and not (status = 'booked' and check_in_date is not null and check_out_date is not null) returning id)
  delete from booking_private where trip_id = p_trip and booking_type = 'stay' and booking_id in (select id from s);
  delete from days where trip_id = p_trip and id in (select id from days where trip_id = p_trip and id not in (select id from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text)));

  insert into days (id, trip_id, idx, phase_id, location, plan, notes)
  select id, p_trip, idx, phase_id, location, plan, notes from jsonb_to_recordset(p_days) as _d(id uuid, idx int, phase_id uuid, location text, plan text, notes text)
  on conflict (id) do update set idx = excluded.idx, phase_id = excluded.phase_id, location = excluded.location,
    plan = excluded.plan, notes = excluded.notes;

  delete from phases where trip_id = p_trip and id not in (select id from jsonb_to_recordset(p_phases) as _p(id uuid, name text, colour text, photo_url text, photo_credit text, sort int));

  update trips set length_days = n where id = p_trip returning updated_at into v_updated;
  return v_updated;
end $$;

revoke execute on function public.apply_layout(uuid, timestamptz, jsonb, jsonb) from public, anon;
grant execute on function public.apply_layout(uuid, timestamptz, jsonb, jsonb) to authenticated;

-- Older booked items without dates count as not booked: transfers keep their details as "to book"; a stay's name goes
-- into its day's notes (as an imported plan's unbooked stays do) and the stay is removed.
update public.transfers set status = 'to book' where status = 'booked' and date is null;
update public.days d set notes = concat_ws(E'\n', nullif(d.notes, ''), 'Stay from your plan, not booked yet: ' || s.name)
  from public.stays s where s.day_id = d.id and s.status = 'booked' and s.check_in_date is null and coalesce(s.name, '') <> '';
delete from public.booking_private where booking_type = 'stay' and booking_id in (select id from public.stays where status = 'booked' and check_in_date is null);
delete from public.stays where status = 'booked' and check_in_date is null;

commit;
