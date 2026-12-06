-- Bookings an imported plan mentions come in booked but marked to check: the day card asks "Is this booked?"
-- until you answer. Yes keeps it booked; Not yet turns it back into something to book.
alter table public.stays     add column if not exists needs_check boolean not null default false;
alter table public.transfers add column if not exists needs_check boolean not null default false;
