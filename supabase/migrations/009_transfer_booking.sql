-- Suitcase · database update 009: booking transfers from a day (Nov 28, 2026)
-- Paste into Supabase → SQL Editor → New query → Run, once, after 008_day_details.sql.
-- Runs as one transaction: if anything fails, nothing changes. Safe to run twice.
--
-- What changes:
--   • from_route: the transfer is the route's own leg into a stop (or the rental car that covers its drives). A route leg
--     you remove is kept as status 'cancelled', so it doesn't come back.
--   • ref: a flight number (or a train or bus number).
--   • arrive_days: how many days after it leaves it arrives (an overnight bus is 1; a car rental: the days until drop-off).

begin;

alter table public.transfers add column if not exists from_route boolean not null default false;
alter table public.transfers add column if not exists ref text check (ref is null or length(ref) <= 40);
alter table public.transfers add column if not exists arrive_days int not null default 0 check (arrive_days between 0 and 120);
alter table public.transfers drop constraint if exists transfer_text;
alter table public.transfers add constraint transfer_text check (length(coalesce(company, '')) <= 120 and length(coalesce(from_place, '')) <= 120 and length(coalesce(to_place, '')) <= 120 and length(kind) <= 40);

commit;

-- Check it worked: this should list from_route, ref, arrive_days.
-- select column_name from information_schema.columns where table_name = 'transfers' and column_name in ('from_route', 'ref', 'arrive_days');
