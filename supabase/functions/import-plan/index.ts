// Suitcase · import-plan: "Import a plan" from a public link or a PDF / CSV file. Claude reads whatever the plan is
// (a shared Google Sheet or Doc, a blog post, a tour page, a PDF itinerary, a messy spreadsheet) and returns it as
// phases → stops with nights, a start date if there is one, and a line per day. The app shows it for checking first.
// Needs the secret ANTHROPIC_API_KEY. Only signed-in people can call it, up to DAILY_LIMIT imports a day.
// Links are fetched here, not in the browser; only public http(s) pages, never local or private network addresses.
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = 'claude-haiku-5-5';
const DAILY_LIMIT = 20;
const MAX_BYTES = 4_000_000;        // a fetched page or file
const MAX_TEXT = 80_000;            // characters of text sent to Claude
const ALLOWED = ['https://packing.boringcase.com', 'http://localhost:8000'];

function cors(origin: string | null) {
  return { 'Access-Control-Allow-Origin': origin && ALLOWED.includes(origin) ? origin : ALLOWED[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
}

// Why a plan couldn't be read; the app turns each into a message with what to do instead.
type Why = 'private' | 'not_found' | 'not_a_plan' | 'too_big' | 'blocked' | 'bad_link' | 'scanned';
const no = (why: Why) => ({ found: false, why });

// Google Sheets and Docs links read as their plain export (CSV or text), which works when shared with "anyone with the link".
function exportUrl(u: URL): string {
  const m = u.pathname.match(/^\/(spreadsheets|document)\/d\/([\w-]+)/);
  if (u.hostname === 'docs.google.com' && m) {
    if (m[1] === 'spreadsheets') { const gid = u.searchParams.get('gid') || (u.hash.match(/gid=(\d+)/) || [])[1]; return `https://docs.google.com/spreadsheets/d/${m[2]}/export?format=csv${gid ? '&gid=' + gid : ''}`; }
    return `https://docs.google.com/document/d/${m[2]}/export?format=txt`;
  }
  return u.toString();
}
// Only public internet hosts: no localhost, IP literals in private ranges, or bare names.
function publicHost(h: string) {
  h = h.toLowerCase();
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) { const [a, b] = h.split('.').map(Number); return !(a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224); }
  if (h.includes(':') || h.startsWith('[')) return false;   // IPv6 literals
  return true;
}
async function readCapped(res: Response): Promise<Uint8Array | null> {
  const reader = res.body!.getReader(), parts: Uint8Array[] = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX_BYTES) { reader.cancel(); return null; } parts.push(value); }
  const out = new Uint8Array(size); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
// Page text without scripts, styles and tags; tables keep their rows.
function htmlText(html: string) {
  return html.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|tr|h\d|br|section|article)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
const b64 = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

const SYSTEM = `You read travel plans that people already have (a spreadsheet, a doc, a blog post, a tour itinerary, a PDF) and turn
them into a trip: phases, each with its stops in order, each stop with its nights. Only use what the plan says; don't add places.
- A stop is one base, usually a town or city, under its common English name. A multi-day trek where they sleep along the
  trail (the W Trek, the Huayhuash Circuit) is one stop named after the trek, with a night per night on the trail.
- Nights: from the plan's dates or day numbers, or "3 nights", "Day 4-6". A stop with no nights given gets 1.
  Day-by-day plans: consecutive days in the same place are one stop.
- Phases: the plan's own sections, regions or legs when it has them ("Patagonia", "Week 2: the lakes"); otherwise group the
  stops by country, in order. Name each phase in a few words.
- plans: one short line per night, what the plan says they do that day, under 10 words; leave a night's line empty if it says nothing.
- start: the first day's date (YYYY-MM-DD) only if the plan gives real dates.
- arrive: how they get to this stop from the one before, only if the plan says (mode, company or airline, flight or train
  number, departure time HH:MM, and booked true if the plan says it's booked or shows a ticket). Not for the first stop.
- stay: where they sleep at this stop, only if the plan names it (name, the site it was booked on, booked true if booked).
- Never copy confirmation or booking numbers, PINs, passwords, prices paid or personal details: leave them out entirely.
- unplaced: up to 5 lines from the plan that sound like trip plans but don't fit a stop or night (maybes, open questions), word for word, short.
- If this isn't a travel plan at all, or it's only a sign-in or error page, set is_plan to false and leave phases empty.`;
const TOOL = {
  name: 'save_plan', description: 'The trip found in the plan.',
  input_schema: { type: 'object', required: ['is_plan', 'phases'], properties: {
    is_plan: { type: 'boolean', description: 'False if this is not a travel plan (or is a sign-in / error page).' },
    title: { type: 'string', description: 'A short name for the trip, if the plan has one.' },
    start: { type: 'string', description: 'YYYY-MM-DD of the first day, only if the plan gives dates.' },
    phases: { type: 'array', items: { type: 'object', required: ['name', 'stops'], properties: {
      name: { type: 'string' },
      stops: { type: 'array', items: { type: 'object', required: ['place', 'nights'], properties: {
        place: { type: 'string' }, country: { type: 'string' }, nights: { type: 'integer', minimum: 1 },
        lat: { type: 'number' }, lng: { type: 'number' },
        plans: { type: 'array', items: { type: 'string' }, description: 'One line per night, in order.' },
        arrive: { type: 'object', description: 'How they get here from the stop before, if the plan says.', properties: {
          mode: { type: 'string', enum: ['flight', 'bus', 'train', 'car', 'boat', 'other'] }, company: { type: 'string' }, number: { type: 'string', description: 'Flight or train number, e.g. LA 97. Never a booking code.' },
          departs: { type: 'string', description: 'HH:MM' }, booked: { type: 'boolean' } } },
        stay: { type: 'object', description: 'Where they sleep here, if the plan names it.', properties: {
          name: { type: 'string' }, site: { type: 'string', description: 'Where it was booked, e.g. Booking.com, Airbnb, direct.' }, booked: { type: 'boolean' } } } } } } } } },
    unplaced: { type: 'array', items: { type: 'string' } } } },
};

Deno.serve(async (req) => {
  const head = cors(req.headers.get('Origin'));
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...head, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: head });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: who } = await sb.auth.getUser();
  if (!who?.user) return reply(401, { error: 'Sign in first.' });

  let b: any; try { b = await req.json(); } catch { return reply(400, { error: 'Bad request.' }); }

  // What to read: a link, a PDF (base64), or text from a file the browser couldn't make sense of.
  let content: any[] = [], source = '';
  if (typeof b.url === 'string' && b.url.trim()) {
    let u: URL; try { u = new URL(b.url.trim()); } catch { return reply(200, no('bad_link')); }
    if (!/^https?:$/.test(u.protocol) || !publicHost(u.hostname)) return reply(200, no('bad_link'));
    let res: Response;
    try {
      res = await fetch(exportUrl(u), { redirect: 'follow', signal: AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'en' } });
    } catch { return reply(200, no('blocked')); }
    const final = new URL(res.url);
    if (!publicHost(final.hostname)) return reply(200, no('bad_link'));
    if (res.status === 401 || res.status === 403 || /accounts\.google\.com|login|signin|sign-in/i.test(final.hostname + final.pathname)) return reply(200, no('private'));
    if (res.status === 404 || res.status === 410) return reply(200, no('not_found'));
    if (!res.ok) return reply(200, no('blocked'));
    const bytes = await readCapped(res); if (!bytes) return reply(200, no('too_big'));
    const type = res.headers.get('content-type') || '';
    if (/pdf/i.test(type)) content = [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64(bytes) } }];
    else { const raw = new TextDecoder().decode(bytes); const text = /html/i.test(type) ? htmlText(raw) : raw; if (text.trim().length < 40) return reply(200, no('not_a_plan'));
      content = [{ type: 'text', text: 'The plan, from ' + final.hostname + ':\n\n' + text.slice(0, MAX_TEXT) }]; }
    source = 'link';
  } else if (typeof b.pdf === 'string' && b.pdf) {
    if (b.pdf.length > MAX_BYTES * 1.4) return reply(200, no('too_big'));
    content = [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b.pdf } }]; source = 'pdf';
  } else if (typeof b.text === 'string' && b.text.trim()) {
    content = [{ type: 'text', text: 'The plan, from a file called "' + String(b.name || 'plan').slice(0, 80) + '":\n\n' + b.text.slice(0, MAX_TEXT) }]; source = 'file';
  } else return reply(400, { error: 'Nothing to read.' });

  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const { count } = await sb.from('ai_drafts').select('id', { count: 'exact', head: true }).gte('created_at', since).eq('kind', 'paste');
  if ((count ?? 0) >= DAILY_LIMIT) return reply(429, { error: `That's ${DAILY_LIMIT} imports today. Try again tomorrow.` });
  await sb.from('ai_drafts').insert({ kind: 'paste' });

  const key = Deno.env.get('ANTHROPIC_API_KEY');
  if (!key) return reply(500, { error: 'The AI key isn\'t set up yet.' });
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 12000, system: SYSTEM, tools: [TOOL], tool_choice: { type: 'tool', name: TOOL.name },
      messages: [{ role: 'user', content: content.concat([{ type: 'text', text: 'Read this plan and save it with save_plan.' }]) }] }),
  });
  if (!res.ok) { const t = await res.text(); console.error('anthropic', res.status, t);
    if (source === 'pdf' && /pdf|document/i.test(t)) return reply(200, no('scanned'));
    return reply(502, { error: 'Couldn\'t read the plan just now. Try again in a minute.' }); }
  const out = await res.json();
  const got = (out.content ?? []).find((c: any) => c.type === 'tool_use')?.input;
  if (!got || got.is_plan === false) return reply(200, no(source === 'pdf' ? 'scanned' : 'not_a_plan'));

  // Tidy: whole nights, short lines, sane coordinates; empty phases and stops dropped.
  const s = (v: unknown, n = 120) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const phases = (Array.isArray(got.phases) ? got.phases : []).slice(0, 20).map((p: any) => ({ name: s(p?.name, 60) || null,
    stops: (Array.isArray(p?.stops) ? p.stops : []).slice(0, 60).filter((x: any) => s(x?.place)).map((x: any) => {
      const nights = Math.min(120, Math.max(1, Math.round(+x.nights) || 1)), st: any = { place: s(x.place, 80), nights, country: s(x.country, 60) || null };
      st.plans = Array.from({ length: nights }, (_, k) => s(Array.isArray(x.plans) ? x.plans[k] : '', 120));
      if (Math.abs(+x.lat) <= 90 && Math.abs(+x.lng) <= 180 && (+x.lat || +x.lng)) { st.lat = +x.lat; st.lng = +x.lng; }
      // how they get here, and where they sleep: booked or to book. Never a booking code (a "number" that isn't a flight / train number is dropped).
      const ar = x.arrive;
      if (ar && typeof ar === 'object' && ['flight', 'bus', 'train', 'car', 'boat', 'other'].includes(ar.mode)) {
        const num = s(ar.number, 12).toUpperCase();
        st.arrive = { mode: ar.mode, company: s(ar.company, 60) || null, number: /^[A-Z0-9]{2}\s?\d{1,5}[A-Z]?$/.test(num) ? num : null,
          departs: /^([01]?\d|2[0-3]):[0-5]\d$/.test(s(ar.departs, 5)) ? s(ar.departs, 5).padStart(5, '0') : null, booked: ar.booked === true };
      }
      if (x.stay && typeof x.stay === 'object' && s(x.stay.name)) st.stay = { name: s(x.stay.name, 120), site: s(x.stay.site, 40) || null, booked: x.stay.booked === true };
      return st; }) })).filter((p: any) => p.stops.length);
  if (!phases.length) return reply(200, no('not_a_plan'));
  const days = phases.reduce((a: number, p: any) => a + p.stops.reduce((b: number, x: any) => b + x.nights, 0), 0);
  return reply(200, { found: true, plan: { phases, days, start: /^\d{4}-\d{2}-\d{2}$/.test(got.start || '') ? got.start : null, title: s(got.title, 80) || null,
    unplaced: (Array.isArray(got.unplaced) ? got.unplaced : []).map((x: unknown) => s(x, 80)).filter(Boolean).slice(0, 5) } });
});
