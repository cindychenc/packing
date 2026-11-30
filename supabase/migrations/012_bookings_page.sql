-- Suitcase 012: the Bookings page.
--
-- * A booking's price (CA$ for now, one currency per trip) lives with its private details.
-- * Transfers get where they were booked, an address (the station, terminal or rental office) and, for flights,
--   the airport codes.
-- * Everyone on the trip sees the private details (confirmation numbers, manage links, prices) for now; only
--   editors change them. They still never go into Carryon or the shared pages.
begin;

alter table public.booking_private add column if not exists price numeric(12, 2) check (price is null or (price >= 0 and price < 10000000));

alter table public.transfers add column if not exists booked_via text check (booked_via is null or length(booked_via) <= 120);
alter table public.transfers add column if not exists address text check (address is null or length(address) <= 300);
alter table public.transfers add column if not exists from_code text check (from_code is null or from_code ~ '^[A-Z0-9]{3,4}$');
alter table public.transfers add column if not exists to_code text check (to_code is null or to_code ~ '^[A-Z0-9]{3,4}$');

drop policy if exists "editors manage private details" on public.booking_private;
drop policy if exists "members read private details" on public.booking_private;
drop policy if exists "editors add private details" on public.booking_private;
drop policy if exists "editors change private details" on public.booking_private;
drop policy if exists "editors delete private details" on public.booking_private;
create policy "members read private details" on public.booking_private
  for select to authenticated using (public.is_trip_member(trip_id));
create policy "editors add private details" on public.booking_private
  for insert to authenticated with check (public.is_trip_editor(trip_id));
create policy "editors change private details" on public.booking_private
  for update to authenticated using (public.is_trip_editor(trip_id)) with check (public.is_trip_editor(trip_id));
create policy "editors delete private details" on public.booking_private
  for delete to authenticated using (public.is_trip_editor(trip_id));

commit;
