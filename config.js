// Public settings for the Suitcase manager. The publishable key is meant to be in client code:
// row-level security in the database decides what each signed-in person can read or change.
// Never put the secret / service_role key here.
window.SUITCASE_CONFIG = {
  supabaseUrl: 'https://uebwqwyecdlbtmuxnwdm.supabase.co',
  supabaseKey: 'sb_publishable_sbJpxl4SAAQzNxpggX3_cQ_oDQjGm1c',
  carryonUrl: 'https://carryon.boringcase.com/',
  // Mapbox public token (pk.), limited in the Mapbox account to packing.boringcase.com and localhost:8000.
  // The pastel base map uploaded to Mapbox Studio from map/suitcase-pastel.json, e.g. 'mapbox://styles/<username>/<style id>'.
  // Empty: Mapbox light-v11, recoloured in the browser (the still images stay plain light-v11).
  mapStyle: 'mapbox://styles/voila1990/cmxaogvtm009401sq0nn9aaxf',
  // The planner's big map only, designed in Mapbox Studio and shown as is. Empty: the big map uses mapStyle like the others.
  bigMapStyle: 'mapbox://styles/voila1990/cmxaogvtm009401sq0nn9aaxf',
  mapboxToken: 'pk.eyJ1Ijoidm9pbGExOTkwIiwiYSI6ImNtd3R1a3hhZjA0aG0yenB5aXMyYXRqcGwifQ.IpheDelKiOjeK05YeXXKiA'
};
