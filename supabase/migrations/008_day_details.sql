-- Suitcase · database update 008: day details — stays and transfers you can add from a day (Nov 28, 2026)
-- Paste into Supabase → SQL Editor → New query → Run, once, after 007_idea_places.sql.
-- Runs as one transaction: if anything fails, nothing changes. Safe to run twice.
--
-- What changes:
--   • A stay or transfer can belong to a trip that has no dates yet: it's pinned to the day it starts (day_id) and,
--     for a stay, how many nights it covers. Dates stay optional and are filled in when the trip has a start date.
--   • Stays say how they were booked (kind): a booking site, a home rental, direct, camping or other,
--     and where the hotel is on the map (lat, lng) for the day's map.
--   • "On arrival" stays (status 'on arrival', no name) cover a stop you'll find a bed in when you get there.
--   • Transfers can be a short free text (label), like "Taxi to the airport 08:00".
--   • The listing link, the phone or email, and notes for a stay are private (booking_private), like confirmation
--     numbers: never in the Carryon feed or a public page.

begin;

-- ───────────────────────── stays ─────────────────────────

alter table public.stays add column if not exists day_id uuid references public.days (id) on delete set null;
alter table public.stays add column if not exists nights int check (nights is null or nights between 1 and 120);
alter table public.stays add column if not exists kind text check (kind is null or kind in ('site', 'rental', 'direct', 'camping', 'other'));
alter table public.stays add column if not exists lat double precision check (lat is null or lat between -90 and 90);
alter table public.stays add column if not exists lng double precision check (lng is null or lng between -180 and 180);
alter table public.stays alter column check_in_date drop not null;
alter table public.stays alter column check_out_date drop not null;
alter table public.stays drop constraint if exists stay_dates;
alter table public.stays add constraint stay_dates check (check_in_date is null or check_out_date is null or check_out_date > check_in_date);
alter table public.stays drop constraint if exists stay_when;
alter table public.stays add constraint stay_when check ((day_id is not null and nights is not null) or (check_in_date is not null and check_out_date is not null)) not valid;
alter table public.stays drop constraint if exists stay_text;
alter table public.stays add constraint stay_text check (length(coalesce(name, '')) <= 200 and length(coalesce(address, '')) <= 300 and length(coalesce(booked_via, '')) <= 60 and length(coalesce(place, '')) <= 120);
create index if not exists stays_day on public.stays (day_id);

-- ───────────────────────── transfers ─────────────────────────

alter table public.transfers add column if not exists day_id uuid references public.days (id) on delete cascade;
alter table public.transfers add column if not exists label text check (label is null or length(label) <= 120);
alter table public.transfers alter column date drop not null;
alter table public.transfers drop constraint if exists transfer_when;
alter table public.transfers add constraint transfer_when check (day_id is not null or date is not null) not valid;
create index if not exists transfers_day on public.transfers (day_id);

-- ───────────────────────── private details ─────────────────────────

alter table public.booking_private add column if not exists listing_url text check (listing_url is null or (listing_url ~* '^https?://' and length(listing_url) <= 2000));
alter table public.booking_private add column if not exists contact text check (contact is null or length(contact) <= 200);
alter table public.booking_private drop constraint if exists private_notes_len;
alter table public.booking_private add constraint private_notes_len check (notes is null or length(notes) <= 2000);

commit;

-- Check it worked: this should list day_id, nights, kind, lat, lng.
-- select column_name from information_schema.columns where table_name = 'stays' and column_name in ('day_id', 'nights', 'kind', 'lat', 'lng');
