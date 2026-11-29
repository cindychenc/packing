-- Suitcase 010: mark a stop's map pin as approximate (the map didn't find that exact name, so Claude's rough spot or a
-- far-off match was used). The day panel highlights its "Edit stop location" button until someone picks the right place.
begin;
alter table public.places add column if not exists approx boolean not null default false;
commit;
