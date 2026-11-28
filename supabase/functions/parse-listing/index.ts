// Suitcase · parse-listing: "Auto fill" in a day's Stay form. Reads a hotel or rental listing page and returns what it says
// about itself: name, address, map position and check-in/check-out times. No AI, no database, nothing stored.
// The app reads the link itself first (site, dates, a name from the path); this only adds what's on the page.
// Only signed-in people can call it, and only for the booking sites below, so it can't be used to fetch anything else.
// Pages that block servers (it happens) just come back empty, and the person fills in the rest.
import { createClient } from 'npm:@supabase/supabase-js@2';

const ALLOWED = ['https://packing.boringcase.com', 'http://localhost:8000'];
const SITES = ['booking.com', 'hostelworld.com', 'agoda.com', 'expedia.com', 'expedia.ca', 'hotels.com', 'trip.com', 'airbnb.com', 'airbnb.ca', 'vrbo.com'];
const MAX_BYTES = 1_500_000;

function cors(origin: string | null) {
  return { 'Access-Control-Allow-Origin': origin && ALLOWED.includes(origin) ? origin : ALLOWED[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
}

const clean = (v: unknown, n = 200) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
// "15:00", "T15:00", "15:00:00", "3:00 PM", "PT15H" → "15:00"
function hhmm(v: unknown): string {
  const s = clean(v, 40).toUpperCase(); if (!s) return '';
  let m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/); if (m) { let h = +m[1] % 12; if (m[3] === 'PM') h += 12; return String(h).padStart(2, '0') + ':' + (m[2] || '00'); }
  m = s.match(/(\d{1,2}):(\d{2})/); if (m && +m[1] < 24) return m[1].padStart(2, '0') + ':' + m[2];
  m = s.match(/PT(\d{1,2})H/); if (m && +m[1] < 24) return m[1].padStart(2, '0') + ':00';
  return '';
}
function address(a: any): string {
  if (!a) return '';
  if (typeof a === 'string') return clean(a, 300);
  const country = typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name;
  return clean([a.streetAddress, a.addressLocality, a.addressRegion, country].filter(Boolean).join(', '), 300);
}
const LODGING = /hotel|hostel|lodging|accommodation|apartment|house|resort|motel|bedandbreakfast|campground|vacationrental|suite|room|place/i;
function fromJsonLd(html: string) {
  const out: any = {};
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: any; try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const items: any[] = []; const walk = (x: any) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { items.push(x); if (x['@graph']) walk(x['@graph']); } };
    walk(data);
    for (const x of items) {
      const type = [].concat(x['@type'] || []).join(' ');
      if (!LODGING.test(type)) continue;
      out.name ||= clean(x.name, 200);
      out.address ||= address(x.address);
      out.cin ||= hhmm(x.checkinTime);
      out.cout ||= hhmm(x.checkoutTime);
      const g = x.geo; if (g && out.lat == null && isFinite(+g.latitude) && isFinite(+g.longitude)) { out.lat = +g.latitude; out.lng = +g.longitude; }
    }
  }
  return out;
}
function meta(html: string, prop: string) {
  const m = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]*content=["\']([^"\']*)["\']', 'i'))
    || html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + prop + '["\']', 'i'));
  return m ? decode(m[1]) : '';
}

Deno.serve(async (req) => {
  const head = cors(req.headers.get('Origin'));
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...head, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: head });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: who } = await sb.auth.getUser();
  if (!who?.user) return reply(401, { error: 'Sign in first.' });

  let b: any; try { b = await req.json(); } catch { return reply(400, { error: 'Bad request.' }); }
  let u: URL; try { u = new URL(String(b.url || '')); } catch { return reply(400, { error: 'That isn’t a link.' }); }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (u.protocol !== 'https:' || !SITES.some(s => host === s || host.endsWith('.' + s))) return reply(200, { found: false, reason: 'site' });

  let html = '';
  try {
    const res = await fetch(u.toString(), { redirect: 'follow', signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'en' } });
    const final = new URL(res.url).hostname.toLowerCase().replace(/^www\./, '');
    if (!res.ok || !SITES.some(s => final === s || final.endsWith('.' + s))) return reply(200, { found: false, reason: 'blocked' });
    // read at most MAX_BYTES, then stop (listing pages can be huge)
    const reader = res.body!.getReader(), parts: Uint8Array[] = []; let size = 0;
    while (size < MAX_BYTES) { const { done, value } = await reader.read(); if (done) break; parts.push(value); size += value.byteLength; }
    reader.cancel().catch(() => {});
    const all = new Uint8Array(size); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
    html = new TextDecoder().decode(all.subarray(0, MAX_BYTES));
  } catch { return reply(200, { found: false, reason: 'blocked' }); }

  const ld = fromJsonLd(html);
  const lat = ld.lat ?? (isFinite(+meta(html, 'place:location:latitude')) && meta(html, 'place:location:latitude') ? +meta(html, 'place:location:latitude') : null);
  const lng = ld.lng ?? (isFinite(+meta(html, 'place:location:longitude')) && meta(html, 'place:location:longitude') ? +meta(html, 'place:location:longitude') : null);
  const out = {
    name: ld.name || clean(meta(html, 'og:title').split(/\s[|–-]\s/)[0], 200),
    address: ld.address || '',
    cin: ld.cin || '', cout: ld.cout || '',
    lat: lat != null && Math.abs(lat) <= 90 ? lat : null, lng: lng != null && Math.abs(lng) <= 180 ? lng : null,
  };
  return reply(200, { found: !!(out.name || out.address || out.cin), ...out });
});
