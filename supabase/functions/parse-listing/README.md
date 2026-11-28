# parse-listing

"Auto fill" in a day's Stay form. Given the link to the hotel or rental someone booked, it reads the listing page and
returns what the page says about itself: name, address, map position, check-in and check-out times.

- No AI and no database: nothing is stored or logged, and it costs nothing per call.
- Only signed-in people can call it, and only for these sites: Booking.com, Hostelworld, Agoda, Expedia, Hotels.com,
  Trip.com, Airbnb, VRBO. Any other link gets `{ found: false }` without being fetched.
- The app reads the link itself first (which site, the dates in it, a name from the path), so Auto fill still does
  something when a site blocks the page or the function isn't deployed.
- Airbnb and VRBO pages only show an area, not the address, until close to check-in, so those come back without one.

## Set up

Deploy the function, either way:
- Dashboard: **Edge Functions → Deploy a new function → Via editor**, name it `parse-listing`, paste `index.ts`, deploy.
- Command line: `supabase functions deploy parse-listing --project-ref uebwqwyecdlbtmuxnwdm`

It needs no secrets of its own.
