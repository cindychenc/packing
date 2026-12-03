-- Suitcase 013: Bookings page, part 2.
--
-- * Activities: tickets, tours, classes, experiences, restaurants. Each sits on a day of the trip (day_id) at a stop,
--   with a type, a name, where it is and a start time. Booked or not, it keeps its details. When its day is removed it
--   stays, not on a day, with its date.
-- * Their price and notes live with the private details, like every other booking.
-- * Transfers get the address at the other end (the drop-off office for a rental car, the arrival station).
begin;

create table if not exists public.activities (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips (id) on delete cascade,
  day_id      uuid references public.days (id) on delete set null,
  status      public.booking_status not null default 'to book',
  kind        text not null default 'Tickets' check (kind in ('Tickets', 'Tour', 'Class', 'Experience', 'Restaurant', 'Other')),
  name        text check (name is null or length(name) <= 200),
  place       text check (place is null or length(place) <= 120),      -- the stop
  location    text check (location is null or length(location) <= 300), -- where it is: the venue, the meeting point
  date        date,
  starts      time,
  booked_via  text check (booked_via is null or length(booked_via) <= 120),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint activity_when check (day_id is not null or date is not null) not valid
);
create index if not exists activities_trip on public.activities (trip_id);
create index if not exists activities_day on public.activities (day_id);

drop trigger if exists touch on public.activities;
create trigger touch before update on public.activities for each row execute function public.touch_updated_at();
drop trigger if exists activities_private_cleanup on public.activities;
create trigger activities_private_cleanup after delete on public.activities for each row execute function public.delete_booking_private('activity');

alter table public.activities enable row level security;
drop policy if exists "members read" on public.activities;
drop policy if exists "editors write" on public.activities;
drop policy if exists "editors update" on public.activities;
drop policy if exists "editors delete" on public.activities;
create policy "members read" on public.activities for select to authenticated using (public.is_trip_member(trip_id));
create policy "editors write" on public.activities for insert to authenticated with check (public.is_trip_editor(trip_id));
create policy "editors update" on public.activities for update to authenticated using (public.is_trip_editor(trip_id)) with check (public.is_trip_editor(trip_id));
create policy "editors delete" on public.activities for delete to authenticated using (public.is_trip_editor(trip_id));
revoke all on public.activities from anon;
grant select, insert, update, delete on public.activities to authenticated;

alter table public.booking_private drop constraint if exists booking_private_booking_type_check;
alter table public.booking_private add constraint booking_private_booking_type_check check (booking_type in ('stay', 'flight', 'car', 'transfer', 'activity'));

alter table public.transfers add column if not exists to_address text check (to_address is null or length(to_address) <= 300);

commit;
