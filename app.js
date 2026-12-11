/* Suitcase manager · v1 (sign-in, My trips, New trip, trip page with Itinerary + Phases)
 * Plain JS, no build step. Data lives in Supabase; row-level security decides what each person sees.
 */
(function () {
  'use strict';

  const CFG = window.SUITCASE_CONFIG;
  const LAYOUT = window.SuitcaseLayout;
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true }
  });

  const PALETTE = LAYOUT.PAIRS.map(p => [p.name, p.dark]);   // the phase colours (layout.js), as [name, colour]
  const DAY_FIELDS = ['location', 'plan', 'notes'];
  const MAX_DAYS = 731;

  const app = document.getElementById('app');
  let session = null;
  let authReady = false;
  let view = null;           // what is on screen, for cleanup
  let tripData = null;       // { trip, days, phases } for the open trip

  /* ───────────── tiny DOM helper ───────────── */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') for (const p in v) { if (p.startsWith('--')) el.style.setProperty(p, v[p]); else el.style[p] = v[p]; }   // --custom properties too
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'html') el.innerHTML = v;   // only ever used with our own SVG strings
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const svg = s => h('span', { html: s, style: { display: 'contents' } });
  const ICON = {
    suitcase: '<svg viewBox="0 0 32 32" fill="none"><rect x="3" y="9" width="26" height="19" rx="5" fill="#F0FA69"/><rect x="3" y="9" width="26" height="19" rx="5" stroke="#111" stroke-width="2"/><path d="M12 9V6.5A2.5 2.5 0 0 1 14.5 4h3A2.5 2.5 0 0 1 20 6.5V9" stroke="#111" stroke-width="2"/><path d="M10 9v19M22 9v19" stroke="#111" stroke-width="2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
    map: '<svg viewBox="0 0 64 64" fill="none" stroke="#111" stroke-width="2.5" stroke-linejoin="round"><rect x="8" y="18" width="48" height="36" rx="9" fill="#F0FA69"/><path d="M24 18v-4a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v4M20 18v36M44 18v36"/></svg>'
  };

  /* ───────────── dates (all as 'YYYY-MM-DD', handled in UTC) ───────────── */
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const iso = d => d.toISOString().slice(0, 10);
  const todayIso = () => { const n = new Date(); return iso(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); };
  const diffDays = (a, b) => Math.round((pd(b) - pd(a)) / 86400000);
  const md = s => { const d = pd(s); return MON[d.getUTCMonth()] + ' ' + d.getUTCDate(); };
  const wd = s => WD[pd(s).getUTCDay()];
  function range(a, b) {
    const A = pd(a), B = pd(b), sameYear = A.getUTCFullYear() === B.getUTCFullYear();
    const thisYear = A.getUTCFullYear() === new Date().getFullYear() && sameYear;
    return md(a) + (sameYear ? '' : ', ' + A.getUTCFullYear()) + ' → ' + md(b) + (thisYear ? '' : ', ' + B.getUTCFullYear());
  }
  const plural = (n, w, p) => n + ' ' + (n === 1 ? w : (p || w + 's'));
  // A day's label: "Apr 6" when the trip has dates, otherwise "Day 6".
  const dayName = d => (d.date ? md(d.date) : 'Day ' + (d.idx + 1));

  /* ───────────── toast + modal ───────────── */
  let toastTimer;
  // toast(msg) · toast(msg, true) for errors · toast(msg, false, undoFn) adds an Undo button (shown longer)
  function toast(msg, bad, undo) {
    const t = document.getElementById('toast');
    t.replaceChildren(h('span', null, msg));
    if (undo) t.append(h('button', { type: 'button', onclick: () => { t.className = ''; undo(); } }, 'Undo'));
    t.className = 'show' + (bad ? ' bad' : '') + (undo ? ' has-undo' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, bad ? 5000 : undo ? 7000 : 2600);
  }
  function modal(build) {
    const scrim = h('div', { class: 'scrim', onmousedown: e => { if (e.target === scrim) close(); } });
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' });
    const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey); if (box.onClose) box.onClose(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    build(box, close);
    scrim.append(box); document.body.append(scrim);
    const first = box.querySelector('input, select, textarea, button.primary');
    if (first) setTimeout(() => first.focus(), 30);
    return close;
  }
  function confirmBox(title, text, okLabel, onOk, danger) {
    modal((box, close) => {
      const ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: async () => { ok.disabled = true; await onOk(); close(); } }, okLabel);
      box.append(h('h2', null, title), h('p', { class: 'lead' }, text),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), ok));
    });
  }
  function errText(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (/fetch|network/i.test(m)) return 'Couldn\'t reach Suitcase. Check your connection and try again.';
    return m;
  }

  /* ───────────── layout ───────────── */
  function topbar(crumbs) {
    return h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/' }, svg(ICON.suitcase), 'Suitcase'),
      crumbs ? [h('span', { class: 'crumb-sep' }, '/'), crumbs] : null,
      h('div', { class: 'spacer' }),
      session ? h('span', { class: 'user-chip' }, session.user.email) : null,
      session ? h('button', { class: 'btn ghost small', onclick: signOut }, 'Sign out') : null);
  }
  function show(...nodes) { app.replaceChildren(...nodes); window.scrollTo(0, 0); delete app.dataset.trip; if (!nodes[0] || !nodes[0].classList || !nodes[0].classList.contains('tbar')) document.body.classList.remove('fs'); }
  function loading() { show(topbar(), h('div', { class: 'loading' }, 'Loading…')); }

  /* ───────────── sign in ───────────── */
  function signInView(notice) {
    let sending = false;
    const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', placeholder: 'you@example.com', required: true,
      value: localStorage.getItem('suitcase:lastEmail') || '' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Email me a sign-in link');
    const err = h('div', { class: 'notice warn hidden' });
    const form = h('form', { novalidate: true, onsubmit: async e => {
      e.preventDefault();
      if (sending) return;
      const addr = email.value.trim();
      if (!/^\S+@\S+\.\S+$/.test(addr)) { err.textContent = 'That doesn\'t look like an email address.'; err.classList.remove('hidden'); return; }
      sending = true; btn.disabled = true; btn.textContent = 'Sending…'; err.classList.add('hidden');
      const { error } = await sb.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: location.origin + location.pathname } });
      sending = false; btn.disabled = false; btn.textContent = 'Email me a sign-in link';
      if (error) {
        err.textContent = /rate|seconds|too many/i.test(error.message)
          ? 'Too many sign-in emails just now. Wait a minute and try again.' : errText(error);
        err.classList.remove('hidden'); return;
      }
      localStorage.setItem('suitcase:lastEmail', addr);
      sentView(addr);
    } },
      h('label', { class: 'field' }, h('span', null, 'Email'), email), err, btn);
    show(h('div', { class: 'signin' }, h('div', { class: 'signin-card' },
      h('div', { class: 'brand' }, svg(ICON.suitcase), 'Suitcase'),
      h('h1', null, 'Plan your trips'),
      h('p', null, 'Sign in with your email. We\'ll send you a link, no password needed.'),
      notice ? h('div', { class: 'notice warn' }, notice) : null,
      form,
      h('div', { class: 'signin-note' }, 'New here? The same link creates your account.'))));
    setTimeout(() => email.focus(), 30);
  }
  function sentView(addr) {
    let wait = 60;
    const resend = h('button', { class: 'btn', disabled: true }, 'Resend in 60 s');
    const tick = setInterval(() => {
      wait--; if (!document.body.contains(resend)) return clearInterval(tick);
      if (wait <= 0) { clearInterval(tick); resend.disabled = false; resend.textContent = 'Resend link'; }
      else resend.textContent = 'Resend in ' + wait + ' s';
    }, 1000);
    resend.onclick = async () => {
      resend.disabled = true;
      const { error } = await sb.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: location.origin + location.pathname } });
      if (error) { toast(errText(error), true); resend.disabled = false; } else { toast('Sent again'); sentView(addr); }
    };
    show(h('div', { class: 'signin' }, h('div', { class: 'signin-card' },
      h('div', { class: 'sent-icon' }, svg(ICON.mail)),
      h('h1', null, 'Check your email'),
      h('p', null, 'We sent a sign-in link to ', h('strong', null, addr), '. Open it on this computer and you\'re in.'),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: () => signInView() }, 'Use a different email'), resend),
      h('div', { class: 'signin-note' }, 'Not there? Check spam. The link works once and expires after an hour.'))));
  }
  async function signOut() {
    await sb.auth.signOut();
    tripData = null; location.hash = '#/';
  }

  /* ───────────── My trips ─────────────
     Board "1 · My trips": each trip a folder (a punched sheet, its phases as tabs down the right edge, a coloured slip of
     facts clipped on, a few round stickers); Create new trip is a typed sheet and a date slip in a vellum sleeve. */
  function homeBar() {
    const you = h('div', { class: 'menu hidden you-menu' }, session ? h('span', { class: 'you-mail' }, session.user.email) : null, h('button', { onclick: signOut }, 'Sign out'));
    const av = session ? h('button', { class: 'tb-av', 'aria-label': 'You: ' + session.user.email, onclick: e => { e.stopPropagation(); you.classList.toggle('hidden'); } }, (session.user.email || '?').slice(0, 1).toUpperCase()) : null;
    document.addEventListener('click', () => you.classList.add('hidden'), { once: true });
    return h('header', { class: 'mt-top' }, h('a', { class: 'mt-word', href: '#/', 'aria-label': 'Suitcase, my trips' }, 'suitcase', h('i', { 'aria-hidden': 'true' }, '✶')),
      h('div', { class: 'spacer' }), av ? h('div', { class: 'menu-wrap' }, av, you) : null);
  }
  const STICKERS = [[[5, 4], [87, 16], [8, 84]], [[88, 4], [6, 70], [84, 88]], [[50, 3], [86, 60], [7, 90]]];
  const SLIPS = [['#F1E3B4', -2.5, '#A9CDE0'], ['#D6E4DC', 2, '#E9B9A4'], ['#EADCE6', -1.5, '#B9D3B0']];
  async function tripsView() {
    loading();
    const [t, p, d] = await Promise.all([
      sb.from('trips').select('*').order('start_date', { ascending: true, nullsFirst: false }),
      sb.from('phases').select('id, trip_id, name, colour, sort'),
      sb.from('days').select('trip_id, phase_id, idx, location')
    ]);
    const err = t.error || p.error || d.error;
    if (err) { show(homeBar(), h('main', { class: 'mt' }, h('div', { class: 'notice warn' }, 'Couldn\'t load your trips: ' + errText(err)))); return; }
    const trips = t.data, today = todayIso();
    const pdark = c => { try { return LAYOUT.pairOf(c).dark; } catch (e) { return c || '#6E685E'; } };
    const stars = n => '* '.repeat(n).trim();
    const folder = (trip, k) => {
      const total = trip.length_days;
      const days = d.data.filter(x => x.trip_id === trip.id).sort((a, b) => a.idx - b.idx);
      const phases = p.data.filter(x => x.trip_id === trip.id).sort((a, b) => a.sort - b.sort);
      const stops = [];   // a stop is a run of days in one place
      days.forEach(x => { const l = (x.location || '').trim(); if (l && stops[stops.length - 1] !== l) stops.push(l); });
      const short = l => l.split(',')[0].trim();
      let when;
      if (!trip.start_date) when = 'Dates open, about ' + plural(total, 'day');
      else when = range(trip.start_date, trip.end_date);
      let soon = null;
      if (trip.start_date && today < trip.start_date) { const n = diffDays(today, trip.start_date); soon = n === 1 ? 'tomorrow' : 'in ' + n + ' days'; }
      else if (trip.start_date && today <= trip.end_date) soon = 'day ' + (diffDays(trip.start_date, today) + 1) + ' of ' + total;
      const facts = [plural(total, 'day'), [phases.length ? plural(phases.length, 'phase') : null, stops.length ? plural(stops.length, 'stop') : null].filter(Boolean).join(' · ') || null,
        stops.length > 1 ? short(stops[0]) + ' → ' + short(stops[stops.length - 1]) : null, soon].filter(Boolean);
      const [sl, tilt, dot] = SLIPS[k % SLIPS.length];
      const label = (trip.name || 'Untitled trip') + ', ' + when + ', ' + facts.join(', ') + '. Open';
      return h('a', { class: 'fold', href: '#/trip/' + trip.id, 'aria-label': label, style: { '--dot': dot } },
        h('span', { class: 'dots', 'aria-hidden': 'true' }, ...STICKERS[k % STICKERS.length].map(([x, y]) => h('i', { style: { left: x + '%', top: y + '%' } }))),
        h('div', { class: 'board' }),
        phases.length ? h('div', { class: 'tabs', 'aria-hidden': 'true' }, ...phases.slice(0, 6).map((ph, i) =>
          h('span', { class: 'tab', style: { '--tc': pdark(ph.colour) } }, h('b', null, String(i + 1).padStart(2, '0')), (ph.name || 'Phase ' + (i + 1)).split(/[\s,]+/)[0]))) : null,
        h('div', { class: 'sheet' + (k % 2 ? ' alt' : '') }, h('div', { class: 'stars t' }, stars(14)), h('h2', { class: 'tt' }, trip.name || 'Untitled trip'),
          h('div', { class: 'when' }, when), h('div', { class: 'stars b' }, stars(14))),
        h('div', { class: 'slip', style: { '--sl': sl, transform: 'translateY(-50%) rotate(' + tilt + 'deg)' } },
          h('span', { class: 'sdots', 'aria-hidden': 'true' }, h('i', { style: { right: '14px', top: '-6px' } }), h('i', { style: { left: '58%', bottom: '-7px' } })),
          h('span', { class: 'pclip', 'aria-hidden': 'true', html: '<svg viewBox="0 0 16 44" fill="none"><path d="M5 16V6a3 3 0 0 1 6 0v28a5 5 0 0 1-10 0V10" stroke="#8E887D" stroke-width="1.8" stroke-linecap="round"/></svg>' }),
          h('div', { class: 'facts' }, ...facts.map(f => h('span', null, f)))));
    };
    // Create new trip: today circled on the date slip, as a place to start
    const envelope = () => {
      const now = new Date(), m = now.getMonth() + 1, dd = now.getDate(), wd = now.getDay(), yy = String(now.getFullYear()).slice(2);
      const row = (items, on, cls) => h('span', { class: 'dv ' + cls }, ...items.map((x, i) => h('span', { class: on(x, i) }, x)));
      return h('button', { class: 'env', type: 'button', onclick: newTripModal, 'aria-label': 'Create new trip' },
        h('div', { class: 'env-paper' }, h('div', { class: 'stars t' }, stars(11)), h('h2', { class: 'tt' }, 'Create', h('br'), 'New Trip'), h('div', { class: 'stars b' }, stars(11))),
        h('div', { class: 'env-card', 'aria-hidden': 'true' },
          h('span', { class: 'bclip', html: '<svg viewBox="0 0 44 50" fill="none"><path d="M4 2h36v22l-4 4H8l-4-4z" fill="#1F1D1A"/><path d="M12 26c-3 8-3 14 2 18s10 2 8-4M32 26c3 8 3 14-2 18s-10 2-8-4" stroke="#B5AFA4" stroke-width="2" stroke-linecap="round"/></svg>' }),
          h('div', { class: 'dform' },
            h('span', { class: 'dl' }, 'Year'), h('span', { class: 'dv yr' }, '20 ', h('b', null, yy[0]), h('b', null, yy[1])),
            h('span', { class: 'dl' }, 'Month'), row([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], x => x === m ? 'o' : '', 'mo'),
            h('span', { class: 'dl' }, 'Date'), row(Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0')), (x, i) => i + 1 === dd ? 'o' : '', 'dt'),
            h('span', { class: 'dl' }, 'Day'), row(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], (x, i) => i === wd ? 'u' : '', 'dy')),
          h('span', { class: 'holes' }, h('i'), h('i'), h('i'), h('i'))),
        h('div', { class: 'env-sleeve' }));
    };
    const live = trips.filter(x => !x.archived && (!x.end_date || x.end_date >= today));
    const past = trips.filter(x => !x.archived && x.end_date && x.end_date < today).reverse();
    const archived = trips.filter(x => x.archived);
    let n = 0; const fold = x => folder(x, n++);
    const body = [
      h('div', { class: 'shelf' }, live.map(fold), envelope()),
      past.length ? [h('div', { class: 'section-label' }, 'Past trips'), h('div', { class: 'shelf' }, past.map(fold))] : null,
      archived.length ? h('details', { class: 'archived' },
        h('summary', { class: 'section-label' }, 'Archived · ' + archived.length),
        h('div', { class: 'shelf' }, archived.map(fold))) : null
    ];
    const soonN = live.filter(x => x.start_date && x.start_date > today).length;
    show(homeBar(), h('main', { class: 'mt' },
      h('div', { class: 'mt-hd' }, h('h1', null, 'My trips'),
        trips.length ? h('span', { class: 'sub' }, plural(trips.filter(x => !x.archived).length, 'trip') + (soonN ? ' · ' + soonN + ' coming up' : '')) : h('span', { class: 'sub' }, 'Your first trip starts here'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'mt-new', onclick: newTripModal }, '+ New trip')),
      body));
  }

  /* ───────────── new trip pop-up ─────────────
     Canvas "Design · New trip prototype", frames 1a–1d:
     1 · where + dates → 2 · finish the sentence → 3 · three routes on a map → Customize this plan.
     Or, from step 1: Import a plan you have (rows pasted from a sheet, or a .csv / .xlsx file). */
  const NT = window.SuitcaseNewTrip;
  const ROUGH = [['weekend', 'Weekend', 3], ['w1', '1 week', 7], ['w2', '2 weeks', 14], ['w3', '3 weeks', 21]];
  let pendingStop = null;   // first stop to put in "Let's get started." once the new trip opens

  // Icons for highlight types (the KINDS list in supabase/functions/draft-trip/prompt.ts). 24×24, stroked.
  const HL_ICONS = {
    hike: 'M3 19l6-10 4 6 2-3 6 7H3zM8 11l1.5 1.5L11 11', kayak: 'M4 20L20 4M3 21l2-2M19 5l2-2M7 13c1.5 1.5 2.5 2.5 4 4M13 7c1.5 1.5 2.5 2.5 4 4', bike: 'M6 17m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M18 17m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0M6 17l4-8h5l3 8M9 6h3M12 9l-2 8', mountain: 'M2 20l7-12 4 6 3-4 6 10z', volcano: 'M4 19l5-8h6l5 8zM10 11l.8-3M14 11l-.8-3M12 3.5v2M9 5l1 1.2M15 5l-1 1.2',
    glacier: 'M3 18l5-8 3 4 3-6 7 10zM9 12l1.5 1.5M14.5 9.5L16 12', valley: 'M2 19l5-11 3 6 2-8 3 8 2-4 5 9zM2 19h20',
    lake: 'M3 15c2 0 2-1.5 4.5-1.5S10 15 12 15s2-1.5 4.5-1.5S19 15 21 15M3 19c2 0 2-1.5 4.5-1.5S10 19 12 19s2-1.5 4.5-1.5S19 19 21 19M8 10l4-6 4 6',
    beach: 'M4 20h16M7 20c0-5 2-9 5-11M12 9c-2-3-6-3-8-1 3 0 5 .5 8 1zm0 0c2-3 6-3 8-1-3 0-5 .5-8 1z', island: 'M3 18c3-2 15-2 18 0M12 16V8M12 8c-2-2-5-2-6 0M12 8c2-2 5-2 6 0',
    wildlife: 'M5 12a2 2 0 1 0 0-.1M9 7a2 2 0 1 0 0-.1M15 7a2 2 0 1 0 0-.1M19 12a2 2 0 1 0 0-.1M8 18c0-3 2-5 4-5s4 2 4 5c0 1.5-2 2-4 2s-4-.5-4-2z',
    food: 'M7 3v8a2 2 0 0 0 4 0V3M9 11v10M16 3c-1.7 0-3 2.2-3 5s1.3 4 3 4v9', wine: 'M8 3h8l-1 6a3 3 0 0 1-6 0zM12 12v8M8 21h8',
    city: 'M3 21V9l6-3v15M9 21V4l8 3v14M17 21v-9l4 2v7M2 21h20', culture: 'M4 10h16L12 4zM6 10v8M10 10v8M14 10v8M18 10v8M3 21h18',
    history: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 8v4l2.5 2', ruins: 'M3 21h18M5 21V11h3v10M10 21V8h4v13M16 21V13h3v8M4 8l3-3M14 5l4 3',
    museum: 'M4 10h16L12 4zM6 10v8M10 10v8M14 10v8M18 10v8M3 21h18', market: 'M4 9l1-5h14l1 5M4 9h16v11H4zM4 9c0 2 3.5 2 4 0 .5 2 3.5 2 4 0 .5 2 3.5 2 4 0 .5 2 4 2 4 0',
    nightlife: 'M8 3h8l-4 7zM12 10v9M8 21h8', hot_springs: 'M4 18c3 2 13 2 16 0M8 14c0-2 1-2 1-4s-1-2-1-4M12 14c0-2 1-2 1-4s-1-2-1-4M16 14c0-2 1-2 1-4s-1-2-1-4',
    stay: 'M3 18V8M3 14h18v4M21 14c0-2-1-4-4-4H9v4M6 12a1.5 1.5 0 1 0 0-.1', festival: 'M4 21L9 7l8 8zM14 4c1 1 1 2 0 3M18 6c1 .5 2 .5 3 0M17 2v2',
    drive: 'M12 12m-8.5 0a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M3.8 10.5h6.3M13.9 10.5h6.3M12 14v6.3',
    boat: 'M3 16l2 4h14l2-4zM6 16V9h12v7M12 9V4M12 4l4 3', train: 'M6 3h12a1 1 0 0 1 1 1v11a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V4a1 1 0 0 1 1-1zM5 10h14M8 21l2-3M16 21l-2-3',
    flight: 'M3 13l7-2 4-7h2l-2 7 5 1 1-2h2l-1 4 1 4h-2l-1-2-5 1 2 7h-2l-4-7-7-2z', time: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 8v4l2.5 2',
    other: 'M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0'
  };
  const hlIcon = (k, size) => '<svg viewBox="0 0 24 24" width="' + (size || 20) + '" height="' + (size || 20) + '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (HL_ICONS[k] || HL_ICONS.other) + '"/></svg>';

  /* Mapbox GL JS, loaded the first time a route map is shown (it's ~2 MB). Tests set SUITCASE_MAP_FAKE to skip it. */
  let glReady = null;
  function loadGL() {
    if (window.SUITCASE_MAP_FAKE) return Promise.reject(new Error('fake'));
    if (!glReady) glReady = new Promise((res, rej) => {
      const css = h('link', { rel: 'stylesheet', href: 'lib/mapbox-gl-3.35.2.css' });
      const js = h('script', { src: 'lib/mapbox-gl-3.35.2.js' });
      js.onload = () => (window.mapboxgl ? res(window.mapboxgl) : rej(new Error('no mapboxgl')));
      js.onerror = () => { glReady = null; rej(new Error('Mapbox didn\'t load')); };
      document.head.append(css, js);
    });
    return glReady;
  }

  function newTripModal() {
    const st = { step: 'where', dest: '', picks: [], mode: null, unit: null, months: 1, start: '', end: '', cal: null, seasons: [],
      ans: { loves: [], who: null, pace: null, fitness: null, transport: null, noFly: false, shape: 'any', from: '', to: '', must: '', avoid: '' }, more: false, fopen: null,
      busy: false, routes: null, cur: 0, view: 'map', tw: null, twText: '', redraw: null, imp: { url: '', file: null, plan: null, msg: null, why: null, busy: null } };
    modal((box, close) => {
      box.classList.add('newtrip');
      const err = h('div', { class: 'notice warn hidden', role: 'alert' });
      const showErr = m => { err.textContent = m; err.classList.remove('hidden'); };
      const hideErr = () => err.classList.add('hidden');
      const lengthOf = () => st.mode === 'exact' ? (st.start && st.end ? NT.daysIncl(st.start, st.end) : 0)
        : st.unit === 'month' ? st.months * 30 : (ROUGH.find(r => r[0] === st.unit) || [0, 0, 0])[2];
      const unitLabel = () => st.mode === 'exact' ? null : st.unit === 'month' ? plural(st.months, 'month') : (ROUGH.find(r => r[0] === st.unit) || [])[1];
      const datesOk = () => st.mode === 'exact' ? !!(st.start && st.end) : !!st.unit;
      const destOk = () => !!st.dest.trim();
      const destName = () => st.dest.split(',').map(x => x.trim()).filter(Boolean).join(', ');

      /* ── frame: label, body (scrolls), footer (pinned) ── */
      const lbl = h('span', { class: 'nt-lbl' });
      const body = h('div', { class: 'nt-body' });
      const foot = h('div', { class: 'nt-foot' });
      const x = h('button', { type: 'button', class: 'nt-x', 'aria-label': 'Close', onclick: () => close() }, '×');
      const setFoot = (left, right) => foot.replaceChildren(h('div', { class: 'nt-fl' }, left), h('div', { class: 'nt-fr' }, right));

      /* ── step 1: where (static, so the cursor survives redraws) ── */
      const dest = h('input', { class: 'input big-name dest-in', placeholder: 'Cities, countries or regions', maxlength: 200, autocomplete: 'off',
        role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-label': 'Where are you going?' });
      const acList = h('div', { class: 'ac hidden', role: 'listbox' });
      let items = [], acI = 0, seq = 0, timer = null, focused = false;
      const lastPart = () => { const parts = dest.value.split(','); return parts[parts.length - 1].trim(); };
      function paintAc() {
        const open = focused && items.length > 0;
        acList.classList.toggle('hidden', !open); dest.setAttribute('aria-expanded', String(open));
        acList.replaceChildren(...items.map((it, k) => h('button', { type: 'button', class: 'ac-i' + (k === acI ? ' on' : ''), role: 'option', 'aria-selected': String(k === acI),
          onmousedown: e => { e.preventDefault(); choose(it); } }, h('strong', null, it.name), it.label ? h('span', { class: 'muted' }, it.label) : null)));
      }
      function syncPicks() { const names = st.dest.split(',').map(x => x.trim().toLowerCase()); st.picks = st.picks.filter(p => names.indexOf(p.name.toLowerCase()) >= 0); }
      function choose(it) {
        const parts = dest.value.split(','); parts[parts.length - 1] = (parts.length > 1 ? ' ' : '') + it.name;
        dest.value = parts.join(','); st.dest = dest.value;
        st.picks = st.picks.filter(p => p.name !== it.name).concat([it]); syncPicks();
        items = []; paintAc(); draw();
      }
      dest.addEventListener('input', () => {
        st.dest = dest.value; syncPicks(); hideErr(); drawFoot1();
        clearTimeout(timer); const my = ++seq;
        timer = setTimeout(async () => { const r = await PLACES.suggest(lastPart()); if (my !== seq) return; items = r; acI = 0; paintAc(); }, 250);
      });
      dest.addEventListener('keydown', e => {
        const open = !acList.classList.contains('hidden');
        if (e.key === 'ArrowDown' && open) { e.preventDefault(); acI = (acI + 1) % items.length; paintAc(); }
        else if (e.key === 'ArrowUp' && open) { e.preventDefault(); acI = (acI - 1 + items.length) % items.length; paintAc(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (open) choose(items[acI]); }
        else if (e.key === 'Escape' && open) { e.stopPropagation(); items = []; paintAc(); }
      });
      dest.addEventListener('focus', () => { focused = true; paintAc(); });
      dest.addEventListener('blur', () => setTimeout(() => { focused = false; paintAc(); }, 150));
      const where = h('div', { class: 'nt-where' }, h('div', { class: 'nt-ttl' }, 'Where are you going?'), h('span', { class: 'ac-wrap' }, dest, acList));
      const datesBox = h('div', { class: 'nt-dates' });

      const stepper = (label, onMinus, onPlus, minusOff, plusOff) => h('span', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': 'Less', disabled: minusOff, onclick: e => { e.stopPropagation(); onMinus(); } }, '–'),
        h('strong', null, label), h('button', { type: 'button', 'aria-label': 'More', disabled: plusOff, onclick: e => { e.stopPropagation(); onPlus(); } }, '+'));
      const seg = (key, label) => h('button', { type: 'button', class: 'seg-btn' + (st.mode === key ? ' on' : ''), 'aria-pressed': String(st.mode === key),
        onclick: () => { st.mode = key; if (key === 'exact' && !st.start) st.cal = { pickEnd: false, hover: null, month: null }; draw(); } }, label);

      /* the range calendar: first tap = first day, second tap = last day */
      const fmtD = v => v ? new Date(v + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
      function rangePart() {
        const c = st.cal, pickEnd = !!(c && c.pickEnd);
        const endV = pickEnd ? (c.hover && c.hover >= st.start ? c.hover : null) : st.end;
        const n = st.start && endV ? NT.daysIncl(st.start, endV) : 0;
        const btn = h('button', { type: 'button', class: 'rp-btn', 'aria-expanded': String(!!c), 'aria-haspopup': 'dialog',
          onclick: () => { st.cal = st.cal ? null : { pickEnd: false, hover: null, month: null }; draw(); } },
          svg('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>'),
          h('span', { class: 'rp-v' + (c && !pickEnd ? ' act' : '') + (st.start ? '' : ' none') }, h('small', null, 'Start'), st.start ? fmtD(st.start) : 'Add date'),
          h('span', { class: 'rp-arr', 'aria-hidden': 'true' }, '→'),
          h('span', { class: 'rp-v rp-end' + (pickEnd ? ' act' : '') + (endV ? '' : ' none') }, h('small', null, 'End'), h('span', null, endV ? fmtD(endV) : pickEnd ? 'Pick a day' : 'Add date')),
          h('span', { class: 'rp-len' }, n ? plural(n, 'day') : ''));
        if (!c) return h('div', { class: 'rp' }, btn);
        const base = c.month || (st.start || todayIso()).slice(0, 7);
        const [by, bm] = base.split('-').map(Number);
        const today = todayIso();
        const months = [0, 1].map(o => {
          const y = by + Math.floor((bm - 1 + o) / 12), m = (bm - 1 + o) % 12;
          const cells = NT.monthGrid(y, m).map(v => {
            if (!v) return h('span', { class: 'rp-x' });
            const off = v < today || (pickEnd && v < st.start);
            const isS = v === st.start, isE = !!endV && v === endV, inR = !!(st.start && endV && v > st.start && v < endV);
            return h('button', { type: 'button', class: 'rp-d' + (isS ? ' s' : '') + (isE ? ' e' : '') + (inR ? ' in' : '') + (isS && endV && endV > st.start ? ' ss' : '') + (isE && endV > st.start ? ' ee' : ''),
              disabled: off, 'aria-label': fmtD(v), 'aria-pressed': String(isS || isE),
              'data-v': v, onmouseenter: () => { if (st.cal && st.cal.pickEnd) hoverEnd(v); },
              onclick: () => {
                if (!pickEnd) { st.start = v; st.end = ''; c.pickEnd = true; c.hover = v; }
                else { st.end = v; st.cal = null; }
                hideErr(); draw();
                const again = body.querySelector(st.cal ? '.rp-d[data-v="' + v + '"]' : '.rp-btn'); if (again) again.focus();
              } }, String(+v.slice(8)));
          });
          return h('div', { class: 'rp-m' }, h('div', { class: 'rp-mt' }, new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })),
            h('div', { class: 'rp-g' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => h('span', { class: 'rp-dw', 'aria-hidden': 'true' }, d)), cells));
        });
        const shift = k => () => { const t = new Date(Date.UTC(by, bm - 1 + k, 1)); c.month = t.toISOString().slice(0, 7); draw(); };
        return h('div', { class: 'rp' }, btn, h('div', { class: 'rp-pop', role: 'dialog', 'aria-label': 'Pick your dates' },
          h('div', { class: 'rp-hd' }, h('button', { type: 'button', class: 'rp-nav', 'aria-label': 'Previous month', onclick: shift(-1) }, '‹'),
            h('span', { class: 'muted' }, pickEnd ? 'Now pick your last day' : 'Pick your first day'),
            h('button', { type: 'button', class: 'rp-nav', 'aria-label': 'Next month', onclick: shift(1) }, '›')),
          h('div', { class: 'rp-ms' }, months)));
      }
      /* While picking the last day, hovering only restyles the days and the End label (no redraw, so clicks land). */
      function hoverEnd(v) {
        const c = st.cal; c.hover = v; const endV = v >= st.start ? v : null;
        body.querySelectorAll('.rp-d[data-v]').forEach(b => { const d = b.dataset.v;
          b.classList.toggle('e', !!endV && d === endV); b.classList.toggle('ee', !!endV && d === endV && endV > st.start);
          b.classList.toggle('in', !!endV && d > st.start && d < endV); b.classList.toggle('ss', d === st.start && !!endV && endV > st.start); });
        const ev = body.querySelector('.rp-end'), len = body.querySelector('.rp-len');
        if (ev) { ev.lastChild.textContent = endV ? fmtD(endV) : 'Pick a day'; ev.classList.toggle('none', !endV); }
        if (len) len.textContent = endV ? plural(NT.daysIncl(st.start, endV), 'day') : '';
      }
      function datesPart() {
        let inner = null;
        if (st.mode === 'rough') {
          inner = h('div', { class: 'len-pills' },
            ROUGH.map(r => h('button', { type: 'button', class: 'len-pill' + (st.unit === r[0] ? ' on' : ''), 'aria-pressed': String(st.unit === r[0]),
              onclick: () => { st.unit = r[0]; draw(); } }, r[1])),
            st.unit === 'month'
              ? h('span', { class: 'len-pill on months' }, stepper(plural(st.months, 'month'),
                  () => { st.months = Math.max(1, st.months - 1); draw(); }, () => { st.months = Math.min(24, st.months + 1); draw(); }, st.months <= 1, st.months >= 24))
              : h('button', { type: 'button', class: 'len-pill', 'aria-pressed': 'false', onclick: () => { st.unit = 'month'; draw(); } }, 'Months'));
        } else if (st.mode === 'exact') inner = rangePart();
        const when = st.mode === 'rough' ? [h('div', { class: 'q nt-when' }, 'Roughly when?'),
          h('div', { class: 'fpills' }, NT.FORM.seasons.map(([v, label]) => pill(label, FI[v], st.seasons.indexOf(v) >= 0, () => { st.seasons = NT.pickSeason(st.seasons, v); draw(); })))] : [];
        return [h('div', { class: 'q' }, 'Do you know your dates yet?'), h('div', { class: 'seg' }, seg('rough', 'Not yet'), seg('exact', 'Yes, I do')), inner, ...when];
      }
      function drawFoot1() {
        const ready = destOk() && datesOk();
        setFoot(h('button', { type: 'button', class: 'btn', onclick: () => go('import') }, 'Import a plan you have'),
          [h('span', { class: 'muted' }, !destOk() ? 'Add where you\'re going.' : !datesOk() ? (st.mode === 'exact' ? 'Pick your first and last day.' : 'Answer the dates question.') : ''),
            h('button', { type: 'button', class: 'btn primary', disabled: !ready, onclick: () => go('sentence') }, 'Next →')]);
      }

      /* ── step 2: the form (every answer optional) ── */
      const ctx = () => ({ dest: destName(), days: lengthOf(), start: st.mode === 'exact' ? st.start : null, exactDates: st.mode === 'exact', seasons: st.seasons });
      // icons for the pills and cards (24×24 line drawings)
      const FI = {
        'outdoor adventure': 'M3 19l6-10 4 6 2-3 6 7H3zM8 11l1.5 1.5L11 11', 'city culture': 'M4 20V9l5-3v14M9 20V4h7v16M16 20v-9h4v9M3 20h18M12 8h1M12 11h1M12 14h1',
        'food scene': 'M7 3v8a2 2 0 0 0 4 0V3M9 11v10M16 3c-1.7 0-3 2.2-3 5s1.3 4 3 4v9',
        'local communities': 'M8 8m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M16 8m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M3 20c0-2.8 2.2-5 5-5s5 2.2 5 5M11 20c0-2.8 2.2-5 5-5s5 2.2 5 5',
        'remote landscapes': 'M2 19l5-11 3 6 2-8 3 8 2-4 5 9zM2 19h20', 'unusual historical sites': 'M3 21h18M5 21V11h3v10M10 21V8h4v13M16 21v-8h3v8M4 8l3-3M14 5l4 3',
        markets: 'M4 9l1-5h14l1 5M4 9h16v11H4zM4 9c0 2 3.5 2 4 0 .5 2 3.5 2 4 0 .5 2 3.5 2 4 0 .5 2 4 2 4 0M10 20v-5h4v5', cooking: 'M4 11h16v3a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6zM2 11h20M9 7c0-1.5 1-1.5 1-3M14 7c0-1.5 1-1.5 1-3',
        history: 'M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M6 4a2 2 0 0 0-2 2v1h3M9 9h7M9 13h7M9 17h4', architecture: 'M4 20V9l5-3v14M9 20V4h7v16M16 20v-9h4v9M3 20h18',
        photography: 'M4 8h3l2-3h6l2 3h3v11H4zM12 13.5m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0', 'off the beaten path': 'M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0M15.5 8.5l-2 5-5 2 2-5z',
        museums: 'M4 20h16M5 9h14M12 4l8 5H4zM7 9v11M12 9v11M17 9v11', 'beach days': 'M3 15c2 0 2-2 4.5-2S10 15 12 15s2-2 4.5-2S19 15 21 15M3 19c2 0 2-2 4.5-2S10 19 12 19s2-2 4.5-2S19 19 21 19M17 5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
        nightlife: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
        'Slow and immersive': 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0M12 8v4l2 2', Balanced: 'M3 12h4l2-4 4 8 2-4h6', 'Fast-paced': 'M4 17l5-5-5-5M11 17l5-5-5-5M18 7v10',
        'Casual walks': 'M13 4m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M10 21l2-6 2 2v4M12 15l-1-5 3-1 2 3h2M11 10l-3 2v3', 'Day hikes': 'M3 19l6-10 4 6 2-3 6 7H3zM8 11l1.5 1.5L11 11',
        'Multi-day treks': 'M3 20L12 5l9 15zM12 5v15M9 20l3-5 3 5', 'Big adventures': 'M2 20l7-13 3 5 2-3 8 11zM9 7l1.5 3M16 6V2l3 1-3 1',
        spring: 'M12 20v-8M12 12c-3 0-5-2-5-5 3 0 5 2 5 5zm0 0c3 0 5-2 5-5-3 0-5 2-5 5z', summer: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
        fall: 'M6 18C6 10 11 5 19 5c0 8-5 13-13 13zM6 18l6-6M6 18l-2 2', winter: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M10 4.5l2 2 2-2M10 19.5l2-2 2 2',
        unsure: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.5M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
        down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4'
      };
      const ico = (d, n) => svg('<svg viewBox="0 0 24 24" width="' + (n || 20) + '" height="' + (n || 20) + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (d || '') + '"/></svg>');
      const pill = (label, icon, on, fn) => h('button', { type: 'button', class: 'fp' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn }, icon ? ico(icon) : null, label);
      const segBtn = (label, on, fn) => h('button', { type: 'button', class: 'fsg' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn }, label);
      const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
      function formPart() {
        const a = st.ans, F = NT.FORM, set = (k, v) => { a[k] = v; draw(); };
        const shown = st.more ? F.loves : F.loves.filter((v, k) => k < F.shown || a.loves.indexOf(v) >= 0);
        const sec = (title, kids, extra) => h('div', { class: 'fsec' + (extra || '') }, title ? h('div', { class: 'fh' }, title) : null, kids);
        // text answers save as you type, without a redraw (keeps the cursor)
        const field = (k, label, ph, area) => h('label', { class: 'fxg' }, label ? h('span', { class: 'fxl' }, label) : null,
          h(area ? 'textarea' : 'input', { class: 'fin' + (area ? ' fta' : ''), placeholder: ph, 'aria-label': label || ph, maxlength: area ? 300 : 80, value: a[k] || '',
            oninput: e => { a[k] = e.target.value; } }));
        // start and end points: the same place suggestions as step 1
        const placeField = (k, label, ph) => {
          const inp = h('input', { class: 'fin', placeholder: ph, 'aria-label': label, maxlength: 80, value: a[k] || '', autocomplete: 'off',
            role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false' });
          const list = h('div', { class: 'ac hidden', role: 'listbox' });
          let items = [], i = 0, seq = 0, timer = null;
          const paint = () => { const open = document.activeElement === inp && items.length > 0;
            list.classList.toggle('hidden', !open); inp.setAttribute('aria-expanded', String(open));
            list.replaceChildren(...items.map((it, k2) => h('button', { type: 'button', class: 'ac-i' + (k2 === i ? ' on' : ''), role: 'option', 'aria-selected': String(k2 === i),
              onmousedown: e => { e.preventDefault(); pick(it); } }, h('strong', null, it.name), it.label ? h('span', { class: 'muted' }, it.label) : null))); };
          const pick = it => { inp.value = it.name; a[k] = it.name; items = []; paint(); };
          inp.addEventListener('input', () => { a[k] = inp.value; clearTimeout(timer); const my = ++seq;
            timer = setTimeout(async () => { const r = inp.value.trim() ? await PLACES.suggest(inp.value.trim()) : []; if (my !== seq) return; items = r; i = 0; paint(); }, 250); });
          inp.addEventListener('keydown', e => { const open = !list.classList.contains('hidden');
            if (e.key === 'ArrowDown' && open) { e.preventDefault(); i = (i + 1) % items.length; paint(); }
            else if (e.key === 'ArrowUp' && open) { e.preventDefault(); i = (i - 1 + items.length) % items.length; paint(); }
            else if (e.key === 'Enter' && open) { e.preventDefault(); pick(items[i]); }
            else if (e.key === 'Escape' && open) { e.stopPropagation(); items = []; paint(); } });
          inp.addEventListener('blur', () => setTimeout(paint, 150));
          return h('div', { class: 'fxg' }, h('span', { class: 'fxl' }, label), h('span', { class: 'ac-wrap' }, inp, list));
        };
        const clip = t => t.length > 34 ? t.slice(0, 33) + '…' : t;
        const fold = (id, title, summary, kids) => { const open = st.fopen === id;
          return h('div', { class: 'fsec fx' }, h('button', { type: 'button', class: 'fxh', 'aria-expanded': String(open), onclick: () => { st.fopen = open ? null : id; draw(); } },
            h('span', null, title, summary ? h('span', { class: 'fsum' }, ' · ' + clip(summary)) : null), ico(open ? FI.up : FI.down, 22)),
            open ? h('div', { class: 'fxb' }, kids) : null); };
        const shape = a.shape || 'any';
        const ends = [shape === 'loop' ? 'loop' : shape === 'open' ? 'open-jaw' : '', a.from && 'from ' + a.from.trim(), shape !== 'loop' && a.to && 'to ' + a.to.trim()].filter(Boolean).join(', ');
        return [h('div', { class: 'nt-ttl' }, 'Tell us about the trip'),
          sec([h('span', null, 'Interests'), h('span', { class: 'fsub' }, 'Pick any')], [
            h('div', { class: 'fpills' }, shown.map(v => pill(cap(v), FI[v], a.loves.indexOf(v) >= 0, () => set('loves', NT.toggle(a.loves, v))))),
            F.loves.length > F.shown ? h('button', { type: 'button', class: 'fmore', onclick: () => { st.more = !st.more; draw(); } }, st.more ? 'Show less' : 'Show more', ico(st.more ? FI.up : FI.down, 16)) : null]),
          sec('Who’s going', h('div', { class: 'fseg', role: 'group', 'aria-label': 'Who’s going' }, F.who.map(([label, v]) => segBtn(label, a.who === v, () => set('who', a.who === v ? null : v))))),
          sec('Pace', h('div', { class: 'fcards' }, F.pace.map(([label, desc, v]) => h('button', { type: 'button', class: 'fc' + (a.pace === v ? ' on' : ''), 'aria-pressed': String(a.pace === v),
            onclick: () => set('pace', a.pace === v ? null : v) }, ico(FI[label], 26), h('span', null, h('b', null, label), h('span', null, desc)))))),
          sec('How active?', h('div', { class: 'fpills' }, F.fitness.map(label => { const v = label.toLowerCase(); return pill(label, FI[label], a.fitness === v, () => set('fitness', a.fitness === v ? null : v)); }))),
          sec([h('span', null, 'Getting around'), h('span', { class: 'fsub' }, 'Pick one, or leave it')], [
            h('div', { class: 'fseg', role: 'group', 'aria-label': 'Getting around' }, F.transport.map(([label, v]) => segBtn(label, a.transport === v, () => set('transport', a.transport === v ? null : v)))),
            h('label', { class: 'fchk' }, h('input', { type: 'checkbox', checked: a.noFly, onchange: e => set('noFly', e.target.checked) }), 'No flights')]),
          fold('ends', 'Start and end points', ends, [
            h('div', { class: 'fxg' }, h('span', { class: 'fxl' }, 'Where it ends'), h('div', { class: 'fseg', role: 'group', 'aria-label': 'Route shape' }, F.shape.map(([v, label]) => segBtn(label, shape === v, () => set('shape', v))))),
            placeField('from', 'Starting in', 'A city, airport or border crossing'),
            shape === 'loop' ? null : placeField('to', 'Ending in', 'Where you fly home from')]),
          fold('must', 'Anything you must do?', (a.must || '').trim(), field('must', '', 'For example: a multi-day hike, a cooking class, one special night somewhere', true)),
          fold('avoid', 'Anything to avoid?', (a.avoid || '').trim(), field('avoid', '', 'For example: long bus days, big cities, early starts', true))];
      }
      function drawFoot2() {
        setFoot([h('button', { type: 'button', class: 'btn', onclick: () => go('where') }, '‹ Back'),
          h('button', { type: 'button', class: 'link-btn empty-start', onclick: () => createTrip({ empty: true }) }, 'Or start with an empty trip')],
          h('button', { type: 'button', class: 'btn primary', onclick: buildRoutes }, 'See my options →'));
      }

      /* ── step 3: three routes, compared in a table ── */
      async function buildRoutes() {
        hideErr(); st.busy = true; st.fopen = null; draw();
        const ask = NT.request(st.ans, ctx());
        const { data, error } = await sb.functions.invoke('draft-trip', { body: ask });
        if (!error && data && data.draft && Array.isArray(data.draft.routes) && data.draft.routes.length) {
          try { st.draft = data.draft; dropMaps(st.routes); st.routes = await prepareRoutes(data.draft.routes); st.busy = false; st.cur = 0; st.tw = null; go('routes'); return; }
          catch (e) { console.warn(e); }
        }
        st.busy = false; go('sentence');
        showErr(await errorOf(error, 'Couldn\'t make routes just now. Try again, or start with an empty trip.'));
      }
      async function errorOf(error, m) {
        try { const j = error && error.context && await error.context.json(); if (j && j.error) m = j.error; } catch (e) { /* keep the plain message */ }
        return m;
      }
      async function prepareRoutes(routes) {
        const want = {};
        routes.forEach(r => r.phases.forEach(p => (p.stops || []).forEach(s => { s.place = String(s.place || '').trim(); want[s.place + '|' + (s.country || '')] = s; })));
        const keys = Object.keys(want).slice(0, 40);
        const found = await Promise.all(keys.map(k => PLACES.lookup(want[k].place, want[k].country, { lat: want[k].lat, lng: want[k].lng })));
        const at = {}; keys.forEach((k, i) => { if (found[i]) at[k] = found[i]; });
        await checkLegs(routes, at);
        st.at = Object.assign(st.at || {}, at);
        return routes.map(r => buildRoute(r));
      }
      function buildRoute(r) {
        const total = lengthOf(), at = st.at || {};
        {
          const fit = NT.fitNights(r.phases, total, NT.paceCap(st.ans.pace));
          const L = LAYOUT.fromDraft(r.phases, total).layout;
          const cp = NT.crucialPlans(r.phases, (r.highlights || []).concat(st.draft.shared || []));   // only the fixed days; the rest become ideas
          fillDays(L, cp.days);
          const stops = [];
          r.phases.forEach((p, pi) => (p.stops || []).forEach(s => {
            const f = at[s.place + '|' + (s.country || '')] || {};
            const lp = L.phases[pi] || L.phases[L.phases.length - 1];
            const hl = (r.highlights || []).concat(st.draft.shared || []).filter(x => x && !x.skip && String(x.place || '').toLowerCase() === s.place.toLowerCase()).map(x => x.text);
            stops.push({ place: s.place, n: s.nights, why: s.why, next: s.next || null, colour: lp ? lp.colour : '#3F5675', phase: lp ? lp.id : null, acts: actsOf((s.plans || []).concat(hl)),
              lat: f.lat, lng: f.lng, country: f.country || s.country, label: f.label, approx: !!f.approx });
          }));
          return { r, layout: L, stops, left: fit.left, tweak: null, ideas: cp.ideas };
        }
      }
      /* Claude picks each leg's transport from what it knows, so the overland legs are checked against real roads (Mapbox
         Directions, the same account as the maps): no road means it needs a flight or a boat; very long or very far legs, and a
         border crossing on a one-night stop, are marked to check. What's found goes on the stop as leg_flag, which the
         route table lists and the trip's travel line carries ("check locally"). What's changed:
         - a leg too long to be a real bus or drive (over 1,500 km, or more than LONG_H on the road) becomes a flight,
           unless they said no flights;
         - a drive over SPLIT_H (8 h), or a bus or train too long for one overnight ride with no flights, gets a one-night stop
           at a town about halfway, the night taken from the longest stay in that phase. The route table says so, with Undo;
         - a bus or train of 12-20 h is one overnight ride ("overnight bus");
         - Claude's hours are replaced by the road's when they're far too short for the distance. */
      const TOO_FAR_KM = 1500, SPLIT_H = 8, LONG_H = { drive: 16, bus: 20, train: 20 };
      const toFlight = (s, km) => { s.next = 'fly'; s.hours = Math.round((km / 700 + 3) * 2) / 2; s.leg_note = 'check the nearest airport'; s.leg_flag = null; };
      const GROUND = { bus: 1.3, drive: 1, train: 1.1 };
      const roadCache = {};
      // { h: hours by car, mid: { lat, lng } about halfway along the road }, null when there's no road, undefined when it couldn't be checked
      async function roadOf(a, b) {
        const k = [a.lng, a.lat, b.lng, b.lat].map(v => (+v).toFixed(3)).join(',');
        if (!(k in roadCache)) roadCache[k] = (async () => {
          if (window.SUITCASE_ROAD_FAKE) return window.SUITCASE_ROAD_FAKE(a, b);
          if (window.SUITCASE_MAP_FAKE || !CFG.mapboxToken) return undefined;
          try {
            const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 6000);
            const res = await fetch('https://api.mapbox.com/directions/v5/mapbox/driving/' + a.lng + ',' + a.lat + ';' + b.lng + ',' + b.lat + '?overview=simplified&geometries=geojson&access_token=' + encodeURIComponent(CFG.mapboxToken), { signal: ctl.signal });
            clearTimeout(t);
            const j = await res.json();
            if (j.code === 'NoRoute' || j.code === 'NoSegment') return null;   // no road between them
            const r = j.routes && j.routes[0]; if (!r) return undefined;
            const pts = (r.geometry && r.geometry.coordinates || []).map(c => ({ lng: c[0], lat: c[1] }));
            let total = 0; const seg = pts.slice(1).map((q, i) => { const d = PLACES.km(pts[i], q); total += d; return d; });
            let acc = 0, mid = pts[Math.floor(pts.length / 2)] || null;
            for (let i = 0; i < seg.length; i++) { if (acc + seg[i] >= total / 2) { mid = pts[i + 1]; break; } acc += seg[i]; }
            return { h: r.duration / 3600, mid };
          } catch (e) { return undefined; }   // couldn't check
        })();
        return roadCache[k];
      }
      async function checkLegs(routes, at) {
        const jobs = [], splits = [];
        routes.forEach(r => {
          const list = []; r.phases.forEach(p => (p.stops || []).forEach(s => list.push(s)));
          list.forEach((s, i) => {
            const t = list[i + 1]; s.leg_flag = null; if (!t || !s.next) return; s.leg_to = t.place;
            const a = at[s.place + '|' + (s.country || '')], b = at[t.place + '|' + (t.country || '')];
            const ground = s.next in GROUND, crossing = (s.country || '') && (t.country || '') && s.country !== t.country;
            const flag = m => { if (!s.leg_flag) s.leg_flag = m; };
            if (ground && crossing && t.nights <= 1) flag('border crossing, then one night');
            if (!a || !b || a.lat == null || b.lat == null) return;
            const far = PLACES.km(a, b), canFly = !st.ans.noFly;
            if (ground && far > TOO_FAR_KM) { if (canFly) { toFlight(s, far); return; } flag(Math.round(far / 100) * 100 + ' km overland'); }
            if (ground && s.hours > 0 && far / s.hours > 90) s.hours = Math.round(far / 60 * 2) / 2;   // no bus covers 2,000 km in 5 h
            if (!ground) return;
            jobs.push(roadOf(a, b).then(rd => {
              if (rd === null) { s.leg_flag = 'no road found: may need a flight or boat'; return; }
              if (!rd) return;
              const by = rd.h * GROUND[s.next], word = s.next === 'drive' ? 'car' : s.next;
              if (by > LONG_H[s.next] && canFly) { toFlight(s, far); return; }
              if (!s.hours || s.hours < by * 0.6) s.hours = Math.round(by * 2) / 2;
              if (s.next === 'drive' ? by > SPLIT_H && by <= 2 * LONG_H.drive : by > LONG_H[s.next] && by <= 2 * LONG_H[s.next]) splits.push({ r, s, by, mid: rd.mid, word });
              else if (s.next !== 'drive' && by > 12 && by <= LONG_H[s.next]) { if (!s.leg_note) s.leg_note = 'overnight ' + s.next; }
              else if (by > 12) flag('about ' + Math.round(by) + ' h by ' + word);
            }));
          });
        });
        await Promise.all(jobs);
        // one night halfway: a town near the middle of the road, the night from the longest stay in that phase
        for (const x of splits) {
          const ph = x.r.phases.find(p => (p.stops || []).includes(x.s)), giver = ph && ph.stops.filter(o => o !== x.s && !o.split && o.nights > 1).sort((u, v) => v.nights - u.nights)[0];
          const town = giver && x.mid ? await PLACES.townNear(x.mid).catch(() => null) : null;
          if (!town || [x.s.place, x.s.leg_to].some(n => String(n).toLowerCase() === String(town.name).toLowerCase())) { x.s.leg_flag = x.s.leg_flag || 'about ' + Math.round(x.by) + ' h by ' + x.word; continue; }
          const half = Math.round(x.by / 2 * 2) / 2, k = ph.stops.indexOf(x.s);
          const lost = giver.plans && giver.plans.length >= giver.nights ? giver.plans.pop() : null; giver.nights--;
          const stop = { place: town.name, country: town.country || x.s.country, nights: 1, next: x.s.next, hours: half, leg_note: x.s.leg_note || null, leg_flag: null, leg_to: x.s.leg_to,
            plans: [], why: null, lat: town.lat, lng: town.lng,
            split: { by: x.by, word: x.word, from: x.s.place, to: x.s.leg_to, hours: x.s.hours, note: x.s.leg_note || null, giver, lost } };
          at[town.name + '|' + (stop.country || '')] = town;
          x.s.hours = half; x.s.leg_to = town.name; x.s.leg_note = null; x.s.leg_flag = null;
          ph.stops.splice(k + 1, 0, stop);
        }
      }
      // Undo an added night: the stop goes, the night goes back where it came from, and the long leg is flagged instead.
      function unsplit(r, stop) {
        const ph = r.phases.find(p => (p.stops || []).includes(stop)); if (!ph || !stop.split) return;
        const k = ph.stops.indexOf(stop), prev = ph.stops[k - 1], sp = stop.split;
        if (prev) { prev.hours = sp.hours; prev.leg_note = sp.note; prev.leg_to = stop.leg_to; prev.leg_flag = 'about ' + Math.round(sp.by) + ' h by ' + sp.word; }
        sp.giver.nights++; if (sp.lost != null && sp.giver.plans) sp.giver.plans.push(sp.lost);
        ph.stops.splice(k, 1);
      }
      // Put the day-by-day lines into a new layout's days, in order (days past the planned ones stay empty).
      function fillDays(L, lines) {
        let k = 0;
        L.phases.forEach(p => p.days.forEach(d => { const x = lines[k++]; if (x) { d.plan = x.plan; d.notes = x.notes; d.auto = !!(x.auto && x.plan); } }));
      }
      /* "Tweak this route": draft-trip redraws just that one route with the change typed in. */
      async function redraw(k) {
        const text = st.twText.trim(); if (!text) { st.tw = null; draw(); return; }
        const x = st.routes[k], r = x.r;
        const route = { name: r.name, tag: r.tag, pitch: r.pitch, shape: r.shape,
          phases: r.phases.map(p => ({ name: p.name, days: (p.stops || []).reduce((a, s) => a + s.nights, 0), stops: (p.stops || []).map(s => ({ place: s.place, nights: s.nights })) })) };
        hideErr(); st.redraw = k; st.tw = null; draw();
        const { data, error } = await sb.functions.invoke('draft-trip', { body: Object.assign(NT.request(st.ans, ctx()), { tweak: { text: text.slice(0, 300), route } }) });
        st.redraw = null;
        let got = !error && data && data.draft && Array.isArray(data.draft.routes) && data.draft.routes[0];
        // never swap a full route for one that covers much less of the trip
        const nights = r2 => (r2.phases || []).reduce((a, p) => a + (p.stops || []).reduce((b, s) => b + (+s.nights || 0), 0), 0);
        if (got && nights(got) < lengthOf() * 0.8) { console.warn('tweak came back short', nights(got), 'of', lengthOf()); got = null; st.twText = text; }
        if (got) {
          try { const [nx] = await prepareRoutes([got]); nx.tweak = text; dropMaps([st.routes[k]]); st.routes[k] = nx; st.twText = ''; if (st.step === 'routes') draw(); return; }
          catch (e) { console.warn(e); }
        }
        st.tw = k; draw(); showErr(await errorOf(error, 'Couldn\'t redraw that route just now. Try again in a minute.'));
      }
      function routesPart() {
        const R = st.routes;
        const col = (cls, fn) => R.map((x, k) => h('div', { class: 'cx-c ' + cls + (k === st.cur ? ' on' : ''), onclick: () => { if (st.cur !== k) { st.cur = k; if (st.tw !== k) st.tw = null; draw(); } } }, fn(x, k)));
        const row = (label, cls, fn) => [h('div', { class: 'cx-rl ' + cls }, label), ...col(cls, fn)];
        const busy = k => st.redraw === k;
        // each route's phases and stops, as their own row under the maps (no Map / List switch)
        const stopList = x => h('div', { class: 'cx-pl' }, NT.phaseList(x.r.phases, (x.r.highlights || []).concat(st.draft.shared || [])).map(g => h('div', null,
            h('div', { class: 'cx-pgh' }, g.name || 'Phase', h('span', null, plural(g.days, 'day'))),
            g.stops.map(t => h('div', { class: 'cx-ps' }, h('span', { class: 'pd' }, plural(t.nights, 'day')), h('span', null, h('b', null, t.place), t.what ? h('i', null, t.what) : null,
              t.split ? h('span', { class: 'cx-add' }, 'Stop for the night between ' + t.src.split.from + ' and ' + t.src.split.to + ' · ',
                h('button', { type: 'button', class: 'link-btn', onclick: e => { e.stopPropagation(); const k = st.routes.indexOf(x); unsplit(x.r, t.src); const nx = buildRoute(x.r); nx.tweak = x.tweak; dropMaps([x]); st.routes[k] = nx; draw(); } }, 'Undo')) : null))))));
        const tweakCell = (x, k) => {
          if (k !== st.cur) return null;
          if (busy(k)) return h('span', { class: 'muted' }, 'Redrawing this route…');
          if (st.tw !== k) return [h('button', { type: 'button', class: 'twb', onclick: e => { e.stopPropagation(); st.tw = k; draw(); setTimeout(() => { const t = body.querySelector('.twt'); if (t) t.focus(); }, 0); } }, ico(FI.pen, 16), 'Tweak this route'),
            x.tweak ? h('span', { class: 'twd' }, 'Changed: ' + x.tweak) : null];
          const ta = h('textarea', { class: 'twt', maxlength: 300, placeholder: 'For example: one more night in ' + (x.stops[1] || x.stops[0] || { place: 'the mountains' }).place + ', skip a stop, end somewhere else',
            'aria-label': 'What would you change?', value: st.twText, oninput: e => { st.twText = e.target.value; }, onclick: e => e.stopPropagation() });
          return h('div', { class: 'twbox', onclick: e => e.stopPropagation() }, h('span', { class: 'twl' }, 'What would you change?'), ta,
            h('div', { class: 'twa' }, h('button', { type: 'button', class: 'btn small', onclick: () => { st.tw = null; st.twText = ''; draw(); } }, 'Cancel'),
              h('button', { type: 'button', class: 'btn small primary', onclick: () => redraw(k) }, 'Redraw this route')));
        };
        const hls = x => (x.r.highlights || []).filter(hl => !hl.skip);
        const skips = x => (x.r.highlights || []).filter(hl => hl.skip).map(hl => NT.tidy(hl.text)).join('; ');
        return [h('div', { class: 'rhdr' }, h('div', { class: 'nt-ttl' }, 'Three ways through ' + destName()), st.draft.description ? h('p', { class: 'lead' }, NT.tidy(st.draft.description)) : null),
          h('div', { class: 'cx-tb' + (R.length === 2 ? ' two' : R.length === 1 ? ' one' : '') },
            row('', 'hd', (x, k) => [h('span', { class: 'cx-nm', role: 'radio', 'aria-checked': String(k === st.cur), tabindex: '0',
              onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); st.cur = k; draw(); } } }, h('span', { class: 'cx-radio', 'aria-hidden': 'true' }), NT.tidy(x.r.name)),
              x.r.tag ? h('span', null, h('span', { class: 'cx-tag' }, NT.tidy(x.r.tag))) : null]),
            row('', 'mp', x => busy(R.indexOf(x)) ? h('div', { class: 'cx-map none' }, h('div', { class: 'spinner', 'aria-hidden': 'true' })) : routeMap(x)),
            row('Only this one', '', x => h('span', { class: 'cx-only' }, NT.tidy(x.r.only || x.r.pitch))),
            row('Highlights', '', x => hls(x).map(hl => h('span', { class: 'cx-hl' }, svg(hlIcon(hl.kind, 18)), h('span', null, NT.tidy(hl.text))))),
            row('Leaves out', '', x => h('span', { class: 'cx-minus' }, skips(x) || '–')),
            row('Getting around', '', x => h('span', { class: 'cx-meta' }, plural(x.stops.reduce((a, s) => a + s.n, 0), 'night') + (x.left ? ' · ' + plural(x.left, 'day') + ' to plan' : ''),
              h('br'), NT.travelText(x.stops.map(s => ({ next: s.next }))) || 'One base',
              (() => { const fl = []; x.r.phases.forEach(p => (p.stops || []).forEach((s, i, a) => { if (s.leg_flag) fl.push(s); })); if (!fl.length) return null;
                return h('span', { class: 'cx-chk', title: 'Checked against real roads where possible. Worth confirming locally.' }, h('br'), '⚠ ' + plural(fl.length, 'leg') + ' to check: ',
                  fl.map(s => s.place + ' → ' + s.leg_to + ': ' + s.leg_flag).join('; ')); })(),
              h('br'), (() => { const a = x.stops[0], b = x.stops[x.stops.length - 1]; if (!a || !b) return '';
                return x.r.shape === 'loop' || a.place === b.place ? 'Loop from ' + a.place : 'Into ' + a.place + ', out of ' + b.place; })())),
            row('Stops', '', stopList),
            row('', 'ft', tweakCell))];
      }
      /* One Mapbox GL map per route, kept with the route so picking a column or switching Map/List doesn't rebuild it.
         Without GL (no WebGL, or the tests) each route gets a still image instead. */
      let glFailed = false;
      function routeMap(x) {
        if (x.mapEl) { if (x.gl) setTimeout(() => x.gl.resize(), 0); return x.mapEl; }
        const el = x.mapEl = h('div', { class: 'cx-map', 'aria-label': 'Map of ' + NT.tidy(x.r.name), role: 'img' });
        const still = () => { const url = PLACES.staticMap(x.stops, 360, 200, { curve: true });
          el.replaceChildren(url ? h('img', { class: 'cx-img', src: url, alt: 'Map of ' + NT.tidy(x.r.name), width: 360, height: 200, loading: 'lazy' }) : ''); };
        const pts = x.stops.filter(s => s.lat != null);
        if (glFailed || !pts.length) { still(); return el; }
        loadGL().then(mb => {
          if (!el.isConnected) { x.mapEl = null; return; }   // moved on before the map code arrived
          mb.accessToken = CFG.mapboxToken;
          const m = x.gl = new mb.Map({ container: el, style: CFG.mapStyle || 'mapbox://styles/mapbox/light-v11', bounds: boundsOf(pts), fitBoundsOptions: { padding: 50, maxZoom: 9 },
            dragRotate: false, pitchWithRotate: false, cooperativeGestures: true, attributionControl: false });
          // The pop-up grows to full width as step 3 opens, so the map is made while its cell is still narrow:
          // follow the cell's size, or the map stays drawn at that first width.
          if (window.ResizeObserver) { const ro = new ResizeObserver(() => { if (x.gl === m) m.resize(); }); ro.observe(el); m.on('remove', () => ro.disconnect()); }
          if (window.ResizeObserver) new ResizeObserver(() => { if (pmap.gl === m) m.resize(); }).observe(pmap.el);   // the box changes size (a day opens, the window resizes): keep the map filling it
      m.addControl(new mb.NavigationControl({ showCompass: false }), 'top-right');
          m.addControl(new mb.AttributionControl({ compact: true }), 'bottom-right');
          const legs = [];
          x.stops.forEach((s, i) => { const t = x.stops[i + 1]; if (t && s.lat != null && t.lat != null)
            legs.push({ type: 'Feature', properties: { mode: s.next || '' }, geometry: { type: 'LineString', coordinates: PLACES.curved([s, t]).map(p => [p[1], p[0]]) } }); });
          const pins = pts.map((s, i) => ({ type: 'Feature', properties: { c: s.colour, end: i === 0 || i === pts.length - 1, name: s.place }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } }));
          m.on('load', () => {
            warmMap(m); m.resize(); m.fitBounds(boundsOf(pts), { padding: 50, maxZoom: 9, duration: 0 });
            m.addSource('legs', { type: 'geojson', data: { type: 'FeatureCollection', features: legs } });
            m.addSource('pins', { type: 'geojson', data: { type: 'FeatureCollection', features: pins } });
            addLegLayers(m, 'legs', 'legs', '#3F5675', 2.5);
            mapDeco(mb, m, legs.map(f => ({ coords: f.geometry.coordinates, mode: f.properties.mode })), pts.map(s => ({ lng: s.lng, lat: s.lat, acts: s.acts })), '#3F5675', true);
            m.addLayer({ id: 'pins', type: 'circle', source: 'pins', paint: { 'circle-radius': ['case', ['get', 'end'], 6, 4.5], 'circle-color': ['get', 'c'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
            m.addLayer({ id: 'names', type: 'symbol', source: 'pins', layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
              paint: { 'text-color': '#333333', 'text-halo-color': '#F3EBDD', 'text-halo-width': 2 } });
          });
        }).catch(e => { glFailed = true; if (!/fake/.test(e.message || '')) console.warn('map', e); still(); });
        return el;
      }
      const boundsOf = pts => {
        let a = [180, 90], b = [-180, -90];
        pts.forEach(p => { a = [Math.min(a[0], p.lng), Math.min(a[1], p.lat)]; b = [Math.max(b[0], p.lng), Math.max(b[1], p.lat)]; });
        if (a[0] === b[0] && a[1] === b[1]) { a = [a[0] - 1, a[1] - 1]; b = [b[0] + 1, b[1] + 1]; }
        return [a, b];
      };
      const dropMaps = list => (list || []).forEach(x => { if (x.gl) { x.gl.remove(); x.gl = null; } x.mapEl = null; });
      box.onClose = () => dropMaps(st.routes);

      function drawFoot3() {
        const x = st.routes[st.cur], idle = st.tw !== st.cur && st.redraw === null;
        setFoot(h('button', { type: 'button', class: 'btn', onclick: () => { st.tw = null; go('sentence'); } }, '‹ Back to your answers'),
          idle ? [h('span', { class: 'muted' }, 'Picked: ', h('b', { class: 'ink' }, NT.tidy(x.r.name))),
            h('button', { type: 'button', class: 'btn primary', onclick: () => createTrip({ route: x }) }, 'Build my trip from this →')] : null);
      }

      /* ── import: a public link, or a PDF / CSV file. Claude reads it (import-plan); a neat .csv or .xlsx is read here first. ── */
      const fileIn = h('input', { type: 'file', accept: '.pdf,.csv,.tsv,.txt,.xlsx,application/pdf,text/csv', style: { display: 'none' },
        onchange: async () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) await readFile(f); } });
      // Why a plan couldn't be read, and what to do instead.
      const IMP_WHY = {
        private: ['Couldn\'t read that link', 'It looks private, so it needs a sign-in we don\'t have. You can:', ['Share it so anyone with the link can view it, then try again', 'Download it as a PDF or CSV and upload it here']],
        not_found: ['Couldn\'t find that page', 'The link may be mistyped or the page taken down. You can:', ['Check the link and try again', 'Download the plan as a PDF or CSV and upload it here']],
        blocked: ['Couldn\'t open that link', 'The site didn\'t let us in. You can:', ['Save the page as a PDF and upload it here', 'Try a different link to the same plan']],
        bad_link: ['That doesn\'t look like a web link', 'Paste the full address, starting with https://. You can also:', ['Upload the plan as a PDF or CSV']],
        too_big: ['That\'s too big to read', 'Files and pages up to about 4 MB work. You can:', ['Upload just the itinerary part as a PDF or CSV']],
        not_a_plan: ['No trip plan found there', 'We couldn\'t see places and days in it. You can:', ['Try the link or file that has the day-by-day plan', 'Upload it as a CSV with a place and nights on each row']],
        scanned: ['Couldn\'t read that PDF', 'It may be a scanned image with no text in it. You can:', ['Upload a PDF made from the original document', 'Use a link to the plan instead']],
        file: ['Couldn\'t read that file', 'Only PDF and CSV files (and Excel .xlsx) work. You can:', ['Save it as a PDF or CSV and upload it again', 'Use a link to the plan instead']]
      };
      async function readFile(f) {
        const im = st.imp; Object.assign(im, { plan: null, why: null, msg: null, file: f.name, url: '' });
        try {
          if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
            if (f.size > 4e6) { im.why = 'too_big'; draw(); return; }
            const bytes = new Uint8Array(await f.arrayBuffer()); let bin = '';
            for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            return await askAI({ pdf: btoa(bin), name: f.name }, 'Reading ' + f.name + '…');
          }
          let rows;
          if (/\.xlsx$/i.test(f.name)) rows = await NT.readXlsx(await f.arrayBuffer(), inflate);
          else if (/\.(csv|tsv|txt)$/i.test(f.name) || /text/.test(f.type)) rows = NT.parseDelimited(await f.text());
          else { im.why = 'file'; draw(); return; }
          const p = NT.planFromRows(rows);
          if (!p.error) return await planFrom(rows);
          // Not a neat place-and-nights table: Claude reads it instead.
          await askAI({ text: rows.map(r => r.join('\t')).join('\n').slice(0, 80000), name: f.name }, 'Reading ' + f.name + '…');
        } catch (e) { im.why = 'file'; draw(); }
      }
      async function readLink() {
        const im = st.imp, url = (im.url || '').trim(); if (!url || im.busy) return;
        Object.assign(im, { plan: null, why: null, msg: null, file: null });
        await askAI({ url: /^https?:\/\//i.test(url) ? url : 'https://' + url }, /docs\.google\.com\/spreadsheets/.test(url) ? 'Opening the shared sheet. This takes about 10 seconds.' : 'Opening the page. This takes about 10 seconds.');
      }
      async function askAI(body, note) {
        const im = st.imp; im.busy = note; draw();
        let data = null, error = null;
        try { ({ data, error } = await Promise.race([sb.functions.invoke('import-plan', { body }), new Promise(r => setTimeout(() => r({ error: { message: 'timeout' } }), 90000))])); }
        catch (e) { error = e; }
        im.busy = null;
        if (error || !data) { im.msg = await errorOf(error, 'Couldn\'t read the plan just now. Try again in a minute.'); draw(); return; }
        if (!data.found) { im.why = IMP_WHY[data.why] ? data.why : 'not_a_plan'; draw(); return; }
        const p = data.plan; p.ai = true;
        { let prev = null; p.phases.forEach(ph => ph.stops.forEach(t => { t.prev = prev; if (!prev) delete t.arrive; prev = t.place; })); }
        // Pin the places on the map: Claude's coordinates are rough, so each is looked up (in its country) like a typed stop.
        im.busy = 'Finding the places on the map…'; draw();
        const all = []; p.phases.forEach(ph => ph.stops.forEach(s => all.push(s)));
        const keyOf = s => s.place + (s.country ? ', ' + s.country : ''), uniq = Array.from(new Set(all.map(keyOf))).slice(0, 60);
        const found = await Promise.all(uniq.map(n => PLACES.lookup(n).catch(() => null)));
        const at = {}; uniq.forEach((n, i) => { if (found[i]) at[n] = found[i]; });
        all.forEach(s => { const f = at[keyOf(s)]; if (f && !f.approx) Object.assign(s, { lat: f.lat, lng: f.lng, country: f.country || s.country, label: f.label }); else s.approx = s.lat != null; });
        im.busy = null; im.plan = p; draw();
      }
      async function inflate(bytes) {
        const ds = new DecompressionStream('deflate-raw');
        const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
        return new Uint8Array(await out.arrayBuffer());
      }
      async function planFrom(rows) {
        const im = st.imp, p = NT.planFromRows(rows);
        if (p.error) { im.plan = null; im.msg = p.error; draw(); return; }
        // No phase column: find the places and group them by country, like stops typed into the Planner.
        if (!p.phases.some(ph => ph.name)) {
          const all = []; p.phases.forEach(ph => ph.stops.forEach(s => all.push(s)));
          const uniq = Array.from(new Set(all.map(s => s.place))).slice(0, 40);
          im.busy = 'Finding ' + plural(uniq.length, 'place') + ' on the map…'; draw();
          const found = await Promise.all(uniq.map(n => PLACES.lookup(n)));
          const at = {}; uniq.forEach((n, i) => { if (found[i]) at[n] = found[i]; });
          const phases = [];
          all.forEach(s => {
            const f = at[s.place]; if (f) Object.assign(s, { lat: f.lat, lng: f.lng, country: f.country, label: f.label });
            const name = (f && f.country) || null, last = phases[phases.length - 1];
            if (last && (last.name === name || !name)) last.stops.push(s); else phases.push({ name, stops: [s] });
          });
          p.phases = phases;
        }
        im.busy = null; im.plan = p; im.msg = null; draw();
      }
      function importPart() {
        const im = st.imp, p = im.plan;
        if (p) {   // what was found, listed like a route's stops, to check before importing
          const src = im.file || (im.url || '').replace(/^https?:\/\/(www\.)?/, '').split(/[/?#]/)[0];
          return [h('div', { class: 'nt-ttl' }, 'Bring in a plan you already have'), h('div', { class: 'imp-card' }, h('div', { class: 'imp-q' }, src ? 'Your plan from ' + src : 'Your plan'),
            h('p', { class: 'imp-when' }, plural(p.days, 'day') + (p.start ? ' from ' + fmtD(p.start) : '')),
            h('div', { class: 'cx-pl imp-pl' }, p.phases.map(ph => h('div', null, h('div', { class: 'cx-pgh' }, ph.name || 'Phase'),
              ph.stops.map(t => { const what = (t.plans || []).find(x => x), ar = t.arrive, sy = t.stay;
                const IMODE = { flight: ['fly', 'Flight'], bus: ['bus', 'Bus'], train: ['train', 'Train'], car: ['drive', 'Drive'], boat: ['boat', 'Ferry'], other: ['any', 'Travel'] };
                return h('div', { class: 'cx-ps' }, h('span', { class: 'pd' }, plural(t.nights, 'day')), h('span', null, h('b', null, t.place),
                  ar && t.prev ? h('span', { class: 'imx' }, svg(LEG_ICON[IMODE[ar.mode][0]]), [IMODE[ar.mode][1] + ' from ' + t.prev, [ar.company, ar.number].filter(Boolean).join(' '), ar.departs, ar.booked ? 'booked' : ''].filter(Boolean).join(' · ')) : null,
                  what ? h('i', null, what) : null,
                  sy ? h('span', { class: 'imx' }, svg(BED_ICON), sy.name + ' · ' + (sy.booked ? 'booked' : 'to book')) : null)); })))),
            p.phases.some(ph => ph.stops.some(t => t.stay || (t.arrive && t.prev))) ? h('p', { class: 'muted imp-help' }, 'Stays and transfers come in as the plan has them, booked or to book. Confirmation numbers aren\'t copied.') : null,
            (p.unplaced || []).length ? h('p', { class: 'imp-warn' }, 'Couldn\'t place ' + plural(p.unplaced.length, 'line') + ': ' + p.unplaced.map(x => '“' + x + '”').join(', ') + '. They\'re added to the notes on day 1.') : null),
            h('button', { type: 'button', class: 'link-btn imp-another', onclick: () => { Object.assign(im, { plan: null, file: null, why: null, msg: null }); draw(); } }, 'Use another file or link'),
            h('p', { class: 'muted imp-help' }, 'Check it before importing. You can change anything after.')];
        }
        const busy = !!im.busy, why = im.why ? IMP_WHY[im.why] : null;
        const link = h('input', { class: 'input imp-link', type: 'text', inputmode: 'url', autocomplete: 'off', placeholder: 'A shared Google Sheet or Doc, or a web page', 'aria-label': 'Link to your plan', value: im.url || '', disabled: busy,
          oninput: e => { im.url = e.target.value; const b = body.querySelector('.imp-read'); if (b) b.disabled = !im.url.trim(); },
          onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); readLink(); } } });
        const read = h('button', { type: 'button', class: 'btn imp-read', disabled: busy || !(im.url || '').trim(), onclick: readLink }, busy && !im.file ? 'Reading…' : why && !im.file ? 'Try again' : 'Read link');
        const drop = h('button', { type: 'button', class: 'impdrop' + (im.file ? ' has' : ''), disabled: busy, onclick: () => fileIn.click(),
          ondragover: e => { e.preventDefault(); }, ondrop: e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) readFile(f); } },
          svg('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>'),
          h('span', null, im.file ? im.file + ' · choose another' : 'Upload a PDF or CSV'));
        return [h('div', { class: 'nt-ttl' }, 'Bring in a plan you already have'),
          h('label', { class: 'imp-q' }, 'Paste a public link'), h('div', { class: 'imp-row' }, link, read),
          h('div', { class: 'imp-or' }, h('span', null, 'or')), drop, fileIn,
          busy ? h('div', { class: 'imp-box imp-busy' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('div', null, h('strong', null, 'Reading your plan…'), h('div', { class: 'muted' }, im.busy))) : null,
          why ? h('div', { class: 'imp-box', role: 'alert' }, h('strong', null, why[0]), h('div', { class: 'muted' }, why[1]),
            h('ul', null, why[2].map(t => h('li', null, t)), h('li', null, h('button', { type: 'button', class: 'link-btn', onclick: () => createTrip({ empty: true }) }, 'Start with an empty trip'), ' and add the places yourself'))) : null,
          im.msg ? h('div', { class: 'notice' }, im.msg) : null,
          !busy && !why && !im.msg ? h('p', { class: 'muted imp-help' }, 'We read the plan for you: places, nights, dates and what you do each day. You can check it before anything is added.') : null];
      }
      function drawFoot4() {
        setFoot(h('button', { type: 'button', class: 'btn', onclick: () => go('where') }, '‹ Back'),
          h('button', { type: 'button', class: 'btn primary', disabled: !st.imp.plan || !!st.imp.busy, onclick: () => createTrip({ plan: st.imp.plan }) }, 'Import plan →'));
      }

      /* ── drawing ── */
      function go(step) { st.step = step; hideErr(); body.scrollTop = 0; draw(); if (step === 'where') setTimeout(() => dest.focus(), 30); }
      function draw() {
        const big = st.step === 'routes' && !st.busy;
        box.classList.toggle('big', big);
        lbl.textContent = st.step === 'import' ? 'New trip · Import a plan' : 'New trip · ' + ({ where: 1, sentence: 2, routes: 3 }[st.step]) + ' of 3';
        if (st.busy) {
          body.replaceChildren(h('div', { class: 'busy' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('strong', null, 'Drawing up three routes…'),
            h('span', { class: 'muted' }, destName() + ', ' + plural(lengthOf(), 'day') + (lengthOf() > 45 ? '. Long trips take a minute or two.' : lengthOf() > 20 ? '. This takes up to a minute.' : '. This takes about 20 seconds.'))));
          foot.replaceChildren(); return;
        }
        if (st.step === 'where') {
          datesBox.replaceChildren(...datesPart().filter(Boolean));
          if (where.parentNode !== body || body.children.length !== 2) body.replaceChildren(where, datesBox);
          if (st.cal) { const p = body.querySelector('.rp-pop'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'nearest' }); }
          drawFoot1();
        } else if (st.step === 'sentence') { body.replaceChildren(...formPart().filter(Boolean)); drawFoot2(); }
        else if (st.step === 'routes') { body.replaceChildren(...routesPart().filter(Boolean)); drawFoot3(); }
        else { const had = document.activeElement && document.activeElement.classList.contains('imp-link'); const pos = had && document.activeElement.selectionStart;
          body.replaceChildren(...importPart().filter(Boolean)); drawFoot4();
          if (had) { const t = body.querySelector('.imp-link'); t.focus(); t.setSelectionRange(pos, pos); } }
      }

      /* ── save: the trip, then its phases and days in one apply_layout, and the places found ── */
      async function createTrip(o) {
        hideErr();
        const btns = box.querySelectorAll('button'); btns.forEach(b => { b.disabled = true; });
        const fail = m => { btns.forEach(b => { b.disabled = false; }); draw(); showErr(m); };
        let layout = null, stops = [], name = destName(), start = st.mode === 'exact' ? st.start : null, days = lengthOf(), subtitle = null;
        if (o.route) { layout = o.route.layout; stops = o.route.stops; subtitle = NT.tidy(o.route.r.pitch); }
        if (o.plan) {
          days = o.plan.days; start = o.plan.start || null;
          layout = LAYOUT.fromDraft(o.plan.phases, days).layout;
          fillDays(layout, NT.dayPlans(o.plan.phases, [], { travel: false }));
          // lines the plan had that didn't fit a stop or night go in day 1's notes
          const un = (o.plan.unplaced || []).filter(Boolean), d1 = layout.phases[0] && layout.phases[0].days[0];
          if (un.length && d1) d1.notes = [d1.notes, 'From your plan, not placed: ' + un.join('; ')].filter(Boolean).join('\n');
          o.plan.phases.forEach(ph => ph.stops.forEach(s => stops.push(s)));
          if (!name) name = o.plan.title ? o.plan.title : st.imp.file ? st.imp.file.replace(/\.[^.]+$/, '') : (o.plan.phases[0].name || o.plan.phases[0].stops[0].place);
        }
        const fields = { name: (name || 'New trip').slice(0, 80), start_date: start, length_days: days, owner_id: session.user.id,
          destination: destName() || null, destination_places: st.picks.map(p => ({ name: p.name, kind: p.kind, country: p.country, cc: p.cc, lat: p.lat, lng: p.lng })) };
        if (subtitle) fields.subtitle = subtitle.slice(0, 300);
        let { data, error } = await sb.from('trips').insert(fields).select().single();
        if (error && /destination/.test(error.message || '')) {   // before migration 004
          delete fields.destination; delete fields.destination_places;
          ({ data, error } = await sb.from('trips').insert(fields).select().single());
        }
        if (error) { fail(errText(error)); return; }
        // what they said they like, for "For you" ideas later (needs migration 006; skipped before it)
        const ask = NT.request(st.ans, ctx()), prefs = { loves: ask.loves || [], fitness: ask.fitness || null, who: ask.who || null, pace: ask.pace || null, transport: ask.transport, noFly: ask.noFly };
        // Saved after the plan: apply_layout checks the trip hasn't changed since it was made, and this update would change it.
        // Awaited, so the planner then loads the trip as it now stands.
        const savePrefs = async () => { if (!(prefs.loves.length || prefs.fitness || prefs.transport || prefs.noFly)) return;
          const x = await sb.from('trips').update({ prefs }).eq('id', data.id); if (x && x.error) console.warn('preferences not saved', x.error.message); };
        if (!layout) await savePrefs();
        if (layout) {
          const rows = LAYOUT.toRows(layout);
          const r = await sb.rpc('apply_layout', { p_trip: data.id, p_expect: data.updated_at, p_phases: rows.phases, p_days: rows.days });
          if (r.error) { fail('The trip was made, but its plan couldn\'t be saved: ' + errText(r.error)); return; }
          await savePrefs();
          const seen = {};
          const places = stops.filter(s => s.lat != null && !seen[s.place] && (seen[s.place] = 1))
            .map(s => ({ trip_id: data.id, name: s.place, lat: s.lat, lng: s.lng, country: s.country || null, found_as: s.label || null, approx: !!s.approx }));
          // approx (migration 010) marks a pin the map wasn't sure of; before it, the places are saved without it
          if (places.length) sb.from('places').upsert(places, { onConflict: 'trip_id,name' }).then(x => x && x.error && /approx/.test(x.error.message || '') ? sb.from('places').upsert(places.map(q => { const c = Object.assign({}, q); delete c.approx; return c; }), { onConflict: 'trip_id,name' }) : x)
            .then(x => { if (x && x.error) console.warn('places not saved', x.error.message); });
          if (o.plan && o.plan.ai) await importBookings(data.id, layout, o.plan, start);
          // Prefilled days are marked (the planner shows an icon until someone edits them), and Claude's other lines are kept as ideas.
          // Both need migration 005; before it they're skipped with a warning and the trip still works.
          const autoIds = layout.phases.flatMap(p => p.days).filter(d => d.auto).map(d => d.id);
          if (autoIds.length) await sb.from('days').update({ plan_auto: true }).in('id', autoIds).then(x => { if (x && x.error) console.warn('prefilled marks not saved', x.error.message); });
          const ideas = (o.route && o.route.ideas || []).slice(0, 400).map((x, i) => ({ trip_id: data.id, place: x.place, text: x.text.slice(0, 300), source: 'route', sort: i, where_name: x.where ? x.where.slice(0, 120) : null,
            phase_id: x.phase != null && layout.phases[x.phase] ? layout.phases[x.phase].id : null }));
          // where_name needs migration 007; before it, the ideas are saved without it
          if (ideas.length) sb.from('stop_ideas').insert(ideas).then(x => { if (x && x.error && /where_name|phase_id/.test(x.error.message || '')) return sb.from('stop_ideas').insert(ideas.map(i => { const c = Object.assign({}, i); delete c.where_name; delete c.phase_id; return c; })); return x; })
            .then(x => { if (x && x.error) console.warn('ideas not saved', x.error.message); });
        } else {
          const one = st.picks.length === 1 && st.picks[0].kind === 'place' && st.dest.split(',').filter(x => x.trim()).length === 1 ? st.picks[0] : null;
          pendingStop = one;
        }
        close(); location.hash = '#/trip/' + data.id;   // close() also removes the route maps
      }

      /* An imported plan's stays and transfers, on each stop's first day. With a start date, every stay the plan names and
         every transfer it gives details for (booked, or a company or number) comes in booked but marked to check
         (needs_check, migration 014): the day card asks "Is this booked?". Without a start date nothing can be booked:
         stays go into the day's notes and transfers come in to book. Before migration 014 the old way: the plan's booked
         ones booked, the rest to book, unbooked stay names in the notes. */
      async function importBookings(tripId, layout, plan, start) {
        const days = layout.phases.flatMap(q => q.days), stays = [], xfers = [], notes = [];
        const dateOf = i => start ? LAYOUT.dateAt(start, i) : null;
        const KIND = { flight: 'flight', bus: 'bus', train: 'train', car: 'car', boat: 'boat', other: 'other' };
        let at = 0;
        const check = !!start, hasDetail = a => !!(a && (a.booked || a.company || a.number));
        plan.phases.forEach(ph => ph.stops.forEach(t => {
          const d = days[at], first = at; at += t.nights; if (!d) return;
          if (t.stay && (t.stay.booked || check) && start) stays.push({ trip_id: tripId, status: 'booked', kind: /airbnb|vrbo/i.test(t.stay.site || '') ? 'rental' : t.stay.site ? (/direct/i.test(t.stay.site) ? 'direct' : 'site') : 'other',
            name: t.stay.name.slice(0, 200), booked_via: (t.stay.site || 'Other').slice(0, 60), place: t.place, day_id: d.id, nights: t.nights, check_in_date: dateOf(first), check_out_date: dateOf(first + t.nights), needs_check: true, _was: !!t.stay.booked, lat: null, lng: null });
          else if (t.stay) notes.push({ id: d.id, text: 'Stay from your plan, not booked yet: ' + t.stay.name });
          if (t.arrive && t.prev) xfers.push({ trip_id: tripId, day_id: d.id, from_route: true, kind: KIND[t.arrive.mode] || 'other', from_place: t.prev, to_place: t.place,
            company: t.arrive.company, ref: t.arrive.number, departs: t.arrive.departs, status: hasDetail(t.arrive) && start ? 'booked' : 'to book', needs_check: hasDetail(t.arrive) && !!start, date: dateOf(first), arrive_days: 0, _was: !!t.arrive.booked });
        }));
        const warn = (what, r) => { if (r && r.error) console.warn(what + ' not imported', r.error.message); };
        const was = xfers.map(x => x._was), swas = stays.map(x => x._was); xfers.forEach(x => delete x._was); stays.forEach(x => delete x._was);
        const old = /needs_check/;   // migration 014 not run yet: the old way
        if (stays.length) { let r = await sb.from('stays').insert(stays);
          if (r && r.error && old.test(r.error.message || '')) {
            const keep = stays.filter((x, k) => swas[k]);
            stays.filter((x, k) => !swas[k]).forEach(x => notes.push({ id: x.day_id, text: 'Stay from your plan, not booked yet: ' + x.name }));
            r = keep.length ? await sb.from('stays').insert(keep.map(x => { const c = Object.assign({}, x); delete c.needs_check; return c; })) : null; }
          warn('stays', r); }
        if (xfers.length) { let r = await sb.from('transfers').insert(xfers);
          if (r && r.error && old.test(r.error.message || '')) r = await sb.from('transfers').insert(xfers.map((x, k) => { const c = Object.assign({}, x); delete c.needs_check; if (!was[k]) c.status = 'to book'; return c; }));
          warn('transfers', r); }
        for (const n of notes) { const d = days.find(x => x.id === n.id); const text = [d && d.notes, n.text].filter(Boolean).join('\n'); warn('notes', await sb.from('days').update({ notes: text }).eq('id', n.id)); }
      }

      // Escape closes the calendar or the tweak box before it closes the pop-up.
      box.addEventListener('keydown', e => { if (e.key === 'Escape' && (st.cal || st.tw !== null)) { e.stopPropagation(); st.cal = null; st.tw = null; draw(); } }, true);
      draw();
      box.append(x, lbl, body, err, foot);
    });
  }

  /* ───────────── trip page ───────────── */
  async function loadTrip(id) {
    const [t, d, p, pl, si, st, tr, pv, ac] = await Promise.all([
      sb.from('trips').select('*').eq('id', id).maybeSingle(),
      sb.from('days').select('*').eq('trip_id', id).order('idx', { ascending: true }),
      sb.from('phases').select('*').eq('trip_id', id).order('sort', { ascending: true }),
      sb.from('places').select('*').eq('trip_id', id),
      sb.from('stop_ideas').select('*').eq('trip_id', id).order('sort', { ascending: true }),
      sb.from('stays').select('*').eq('trip_id', id),
      sb.from('transfers').select('*').eq('trip_id', id),
      sb.from('booking_private').select('*').eq('trip_id', id),
      sb.from('activities').select('*').eq('trip_id', id)
    ]);
    const err = t.error || d.error || p.error;
    if (err) throw err;
    if (!t.data) return null;
    datesFor(t.data, d.data);
    return { trip: t.data, days: d.data, phases: p.data, places: pl.error ? [] : (pl.data || []), ideas: si.error ? [] : (si.data || []),
      stays: st.error ? [] : (st.data || []), transfers: tr.error ? [] : (tr.data || []), priv: pv.error ? [] : (pv.data || []), activities: ac.error ? [] : (ac.data || []) };   // no stop_ideas table yet (migration 005 not run): no ideas
  }
  // Each day's date (only on the client): the trip's start date + its position. None while the trip has no dates.
  function datesFor(trip, days) {
    days.forEach(d => { d.date = LAYOUT.dateAt(trip.start_date, d.idx); });
  }

  async function tripView(id, tab) {
    if (!tripData || tripData.trip.id !== id) {
      loading(); editingDates = false; settingStart = false; curPhase = 0; lastPhase = 0; allOn = false; allFull = false; allBig = false; addingPhase = false; selDay = null; selIdea = null; ideasOpen = false; bkMenu = false; stayForm = null; rngOpen = false; xChoose = null; xBk = null; xForm = null; resetDraft(); if (pendingStop) { draft.text = pendingStop.name; draft.pick = pendingStop; pendingStop = null; }
      try { tripData = await loadTrip(id); }
      catch (e) { show(topbar(), h('main', null, h('div', { class: 'notice warn' }, 'Couldn\'t load this trip: ' + errText(e)))); return; }
      if (!tripData) {
        show(topbar(), h('main', null, h('div', { class: 'empty' }, h('h2', null, 'Trip not found'),
          h('p', null, 'It may have been deleted, or it belongs to someone else.'),
          h('a', { class: 'btn primary', href: '#/' }, 'Back to My trips'))));
        return;
      }
    }
    renderTrip(tab);
  }

  const phaseById = id => tripData.phases.find(p => p.id === id);
  const pname = p => (p && p.name) || 'Unnamed phase';
  function phaseSpan(phase) {
    const days = tripData.days.filter(d => d.phase_id === phase.id);
    if (!days.length) return null;
    return { start: days[0].date, end: days[days.length - 1].date, first: days[0].idx, last: days[days.length - 1].idx, n: days.length };
  }
  function orderedPhases() {
    return tripData.phases.slice().sort((a, b) => {
      const sa = phaseSpan(a), sb2 = phaseSpan(b);
      if (sa && sb2 && sa.first !== sb2.first) return sa.first - sb2.first;
      if (sa && !sb2) return -1;
      if (!sa && sb2) return 1;
      return (a.sort || 0) - (b.sort || 0);
    });
  }
  const dot = c => 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="' + (c || '#C9C9C9') + '"/></svg>') + '")';

  function renderTrip(tab) {
    // Redrawing the same trip keeps the page (and the phase columns) where they were scrolled to.
    const same = app.dataset.trip === tripData.trip.id && app.dataset.tab === tab;
    const sy = window.scrollY, pb = document.querySelector('.pcard.live .pc-body'), sx = pb ? pb.scrollTop : 0, samePhase = pb && pb.closest('.pcard').dataset.phase;
    drawTrip(tab);
    app.dataset.trip = tripData.trip.id; app.dataset.tab = tab;
    if (tab === 'planner' && bkGoDay) { const id = bkGoDay; bkGoDay = null; selectDay(id); window.scrollTo(0, 0); return; }   // Open day from the Bookings page
    if (same) { window.scrollTo(0, sy); const pb2 = document.querySelector('.pcard.live .pc-body'); if (pb2 && pb2.closest('.pcard').dataset.phase === samePhase) pb2.scrollTop = sx; }
  }
  function drawTrip(tab) {
    const { trip, days } = tripData;
    const total = days.length, today = todayIso();
    let when;
    if (!trip.start_date) when = 'No dates yet';
    else if (today < trip.start_date) { const n = diffDays(today, trip.start_date); when = n === 1 ? 'Starts tomorrow' : 'Starts in ' + n + ' days'; }
    else if (today <= trip.end_date) when = 'Day ' + (diffDays(trip.start_date, today) + 1) + ' today';
    else when = 'Finished';

    const menuBox = h('div', { class: 'menu hidden' },
      h('button', { onclick: () => { hideMenu(); renameModal(); } }, 'Rename'),
      h('button', { onclick: () => { hideMenu(); editingDates = true; renderTrip(currentTab()); } }, trip.start_date ? 'Edit dates' : 'Add dates'),
      h('button', { onclick: () => { hideMenu(); toggleArchive(); } }, trip.archived ? 'Unarchive' : 'Archive'),
      h('hr'),
      h('button', { class: 'danger', onclick: () => { hideMenu(); deleteTrip(); } }, 'Delete trip'));
    // board A3: "Edit trip" opens the trip's own actions; it sits by the title on the Overview, else in the header
    const ic = d => h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>' });
    const PEN = '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>';
    const tactM = h('div', { class: 'tact-m', role: 'menu', 'aria-label': 'Trip options' },
      h('button', { role: 'menuitem', onclick: () => { hideMenu(); editingDates = true; renderTrip(currentTab()); } }, ic('<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'), trip.start_date ? 'Edit trip dates' : 'Add trip dates'),
      h('button', { role: 'menuitem', onclick: () => { hideMenu(); renameModal(); } }, ic(PEN), 'Rename trip'),
      h('button', { role: 'menuitem', onclick: () => { hideMenu(); toggleArchive(); } }, ic('<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"/>'), trip.archived ? 'Unarchive trip' : 'Archive trip'),
      h('button', { class: 'del', role: 'menuitem', onclick: () => { hideMenu(); deleteTrip(); } }, ic('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'), 'Delete trip'));
    const tactB = h('button', { class: 'tact-b', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: e => { e.stopPropagation(); const on = !tact.classList.contains('open'); hideMenu(); if (on) { tact.classList.add('open'); tactB.setAttribute('aria-expanded', 'true'); } } },
      ic(PEN), h('span', { class: 'tact-l' }, 'Edit trip'), h('span', { class: 'tact-ch', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>' }));
    tactM.addEventListener('click', e => e.stopPropagation());
    const tact = h('div', { class: 'tact', onkeydown: e => { if (e.key === 'Escape' && tact.classList.contains('open')) { hideMenu(); tactB.focus(); } } }, tactB, tactM,
      editingDates ? h('div', { class: 'tb-trip' }, datesEditor()) : null);
    const hideMenu = () => { menuBox.classList.add('hidden'); tact.classList.remove('open'); tactB.setAttribute('aria-expanded', 'false'); };
    const menuBtn = h('button', { class: 'icon-btn', 'aria-label': 'Trip menu', onclick: e => { e.stopPropagation(); menuBox.classList.toggle('hidden'); } }, svg(ICON.more));
    document.onclick = () => { hideMenu(); document.querySelectorAll('.tsw-menu').forEach(m => { m.classList.add('hidden'); m.parentNode.classList.remove('open'); const b = m.previousElementSibling; if (b) b.setAttribute('aria-expanded', 'false'); }); if (bkPop && tab === 'bookings') { bkPop = null; renderTrip('bookings'); return; } if (openMenu) { openMenu = null; document.querySelectorAll('.pmenu').forEach(m => m.classList.add('hidden')); } };

    const counts = [];
    days.forEach(d => { const last = counts[counts.length - 1]; if (last && last.id === (d.phase_id || '')) last.n++; else counts.push({ id: d.phase_id || '', n: 1 }); });
    const used = orderedPhases().filter(p => phaseSpan(p));



    // the trip's name and dates: big on Itinerary and Bookings, a compact label in the top bar on the Planner
    const tripHead = compact => h('div', { class: 'trip-head' + (compact ? ' tb-trip' : '') },
      h('div', null, h('h1', null, trip.name),
        h('div', { class: 'sub' }, h('span', { class: 'meta' }, metaText(trip)),
          editingDates ? null : h('button', { class: 'link-btn', onclick: () => { editingDates = true; renderTrip(currentTab()); } }, 'Edit dates'),
          trip.start_date && !compact ? h('span', { class: 'pill' + (when.startsWith('Day') ? ' now dot' : '') }, when) : null,
          trip.archived ? h('span', { class: 'pill' }, 'Archived') : null,
          compact ? saveState : null),
        editingDates ? datesEditor() : null,
        trip.subtitle && !compact ? h('div', { class: 'muted', style: { marginTop: '4px' } }, trip.subtitle) : null),
      compact ? null : h('div', { class: 'spacer' }),
      compact ? null : h('div', { class: 'menu-wrap' }, menuBtn, menuBox));
    const planner = tab === 'planner';
    if (planner) { saveState = h('span', { class: 'save-state saved svd', role: 'status' }); setSave('saved'); }
    document.body.classList.toggle('fs', planner);
    const sw = tripSwitch(trip, metaText(trip));
    // on the Overview, Edit trip sits by the title; elsewhere (and before the trip has phases) it is in the header
    tripActs = planner && phaseCount() ? tact : null;
    show(tripBar(trip, tab, [planner ? saveState : null, sw, tab !== 'itinerary' && !tripActs ? tact : null]),
      tab === 'bookings' ? h('main', { class: 'bk-main' }, bookingsTab()) : planner ? h('main', { class: 'fs-main' }, plannerTab()) : h('main', null,
        tripHead(false),
        used.length ? [
          h('div', { class: 'phase-bar', 'aria-hidden': 'true' }, counts.map(c => {
            const p = c.id && phaseById(c.id);
            return h('span', { style: { flex: c.n, background: p ? (p.colour ? LAYOUT.pairOf(p.colour).dark : '#C9C9C9') : 'transparent' }, title: p ? pname(p) : '' });
          }))
        ] : null,
        itineraryTab()));
  }

  /* ───────────── Itinerary tab ───────────── */
  let saveState;
  const TICK_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function setSave(state, text) {
    if (!saveState) return;
    saveState.className = 'save-state ' + state + (saveState.classList.contains('svd') ? ' svd' : '');
    if (state === 'saved') saveState.replaceChildren(h('span', { 'aria-hidden': 'true', html: TICK_ICON }), 'Saved');
    else saveState.textContent = text;
  }
  let pending = 0;
  async function saveDays(rows) {
    pending++; setSave('saving', 'Saving…');
    const { error } = await sb.from('days').upsert(rows, { onConflict: 'id' });
    pending--;
    if (error) { setSave('error', 'Not saved'); toast('Couldn\'t save: ' + errText(error), true); return false; }
    if (!pending) setSave('saved', 'All changes saved');
    return true;
  }
  // Save one or two fields of a day (the Planner's typing). Never touches its position or phase.
  async function saveDayField(id, patch) {
    pending++; setSave('saving', 'Saving…');
    const { error } = await sb.from('days').update(patch).eq('id', id);
    pending--;
    if (error) { setSave('error', 'Not saved'); toast('Couldn\'t save: ' + errText(error), true); return false; }
    if (!pending) setSave('saved', 'All changes saved');
    return true;
  }
  const dayRow = d => ({ id: d.id, trip_id: d.trip_id, idx: d.idx, phase_id: d.phase_id || null,
    location: d.location || null, plan: d.plan || null, notes: d.notes || null });

  // Itinerary (wireframe frames 8–9): every day in a sheet-like grid, grouped by phase.
  function itineraryTab() {
    const L = currentLayout(), t = tripData.trip;
    saveState = h('span', { class: 'save-state' });
    const shortDay = idx => (t.start_date ? md(LAYOUT.dateAt(t.start_date, idx)) : 'Day ' + (idx + 1));
    const span = (a, b) => (a === b ? shortDay(a) : shortDay(a) + ' – ' + shortDay(b));

    if (!L.phases.length) {
      return h('section', { class: 'itin-empty' },
        h('h2', null, 'Nothing on the itinerary yet'),
        h('p', null, plural(t.length_days, 'day') + (t.start_date ? ' · ' + span(0, t.length_days - 1) : ' · no dates yet')),
        h('div', { class: 'ghosts', 'aria-hidden': 'true' }, [0.6, 0.45, 0.3].map((o, k) => h('div', { class: 'ghost', style: { opacity: o } },
          h('span', { class: 'g-box' }), h('span', { class: 'g-bar', style: { width: [70, 55, 62][k] + '%' } }), h('span', { class: 'g-bar', style: { width: [85, 65, 40][k] + '%' } })))),
        h('a', { class: 'btn primary', href: '#/trip/' + t.id }, 'Start planning'),
        h('div', { class: 'muted', style: { marginTop: '10px', fontSize: '13px' } }, 'Your days show up here as soon as they\'re in a phase.'));
    }

    const autosize = ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    const timers = {};
    const fieldSave = (row, field, ta, now) => {
      clearTimeout(timers[row.id + field]);
      const run = () => {
        const v = ta.value.replace(/\s+$/, '') || null;
        if ((row[field] || null) === v) { if (!pending) setSave('saved', 'All changes saved'); return; }
        row[field] = v; saveDayField(row.id, { [field]: v });
      };
      if (now) run(); else { setSave('saving', 'Editing…'); timers[row.id + field] = setTimeout(run, 700); }
    };

    const body = h('tbody');
    const order = [];            // day rows in screen order, for multi-row paste
    const boxes = {};            // `${order index}:${field}` -> textarea
    L.phases.forEach((p, i) => {
      const start = LAYOUT.startIdx(L, i), n = p.days.length;
      const name = h('input', { class: 'gname', value: p.name || '', placeholder: LAYOUT.suggestion(i), maxlength: 60, 'aria-label': 'Phase ' + (i + 1) + ' name' });
      name.addEventListener('change', async () => {
        const v = name.value.trim() || null, row = tripData.phases.find(x => x.id === p.id);
        if (row) row.name = v;
        addBtn.textContent = '+ Add a day to ' + (v || LAYOUT.suggestion(i));
        const { error } = await sb.from('phases').update({ name: v }).eq('id', p.id);
        if (error) toast('Couldn\'t save the name: ' + errText(error), true);
      });
      name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
      const addBtn = h('button', { class: 'add-row-btn', onclick: () => tryLayout(LAYOUT.addDayToPhase(currentLayout(), i)) }, '+ Add a day to ' + LAYOUT.nameOf(L, i));
      body.append(h('tr', { class: 'ghead', 'data-phase': p.id }, h('td', { colspan: 4 }, h('div', { class: 'ghead-in' },
        h('i', { class: 'pdot', style: { background: p.colour ? LAYOUT.pairOf(p.colour).dark : '#C9C9C9' } }), name, h('span', { class: 'gspan' }, span(start, start + n - 1) + ' · ' + plural(n, 'day'))))));
      p.days.forEach((d, j) => {
        const idx = start + j, row = tripData.days.find(x => x.id === d.id), date = LAYOUT.dateAt(t.start_date, idx), k = order.length;
        order.push(row);
        const cells = DAY_FIELDS.map((f, c) => {
          const ta = h('textarea', { class: 'edit' + (f === 'location' ? ' loc' : ''), rows: 1, spellcheck: f !== 'location',
            'aria-label': f[0].toUpperCase() + f.slice(1) + ' for ' + shortDay(idx), placeholder: f === 'location' ? 'Where are you?' : '' });
          ta.value = row[f] || '';
          boxes[k + ':' + f] = ta;
          ta.addEventListener('input', () => { autosize(ta); fieldSave(row, f, ta, false); });
          ta.addEventListener('blur', () => fieldSave(row, f, ta, true));
          ta.addEventListener('keydown', e => { if (e.key === 'Escape') ta.blur(); });
          ta.addEventListener('paste', e => pasteRows(e, k, c));
          return h('td', { class: f === 'notes' ? 'notes-col' : null }, ta);
        });
        body.append(h('tr', { 'data-id': d.id, class: date && date === todayIso() ? 'today' : null },
          h('td', null, h('div', { class: 'dtile' }, date ? [h('span', null, wd(date).toUpperCase()), h('strong', null, pd(date).getUTCDate())] : [h('span', null, 'DAY'), h('strong', null, idx + 1)])),
          ...cells));
      });
      body.append(h('tr', { class: 'addrow' }, h('td', null), h('td', { colspan: 3 }, addBtn)));
    });

    // Several rows copied from a spreadsheet: fill down from this cell (and across Location → Plan → Notes).
    function pasteRows(e, k, c) {
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return;   // a single value: normal paste
      e.preventDefault();
      const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
      const changed = new Map();
      lines.forEach((line, r) => {
        const row = order[k + r]; if (!row) return;
        line.split('\t').forEach((val, cc) => {
          const field = DAY_FIELDS[c + cc]; if (!field) return;
          row[field] = val.trim() || null;
          const box = boxes[(k + r) + ':' + field];
          if (box) { box.value = row[field] || ''; autosize(box); }
          changed.set(row.id, Object.assign(changed.get(row.id) || {}, { [field]: row[field] }));
        });
      });
      const skipped = Math.max(0, k + lines.length - order.length);
      Promise.all([...changed].map(([id, patch]) => saveDayField(id, patch))).then(oks => {
        if (oks.every(Boolean)) toast('Pasted into ' + plural(changed.size, 'day') + (skipped ? ' · ' + plural(skipped, 'row') + ' past the last planned day left out' : ''));
      });
    }

    let free = null;
    if (L.free.length) {
      const fs = LAYOUT.startIdx(L, L.phases.length);
      free = h('div', { class: 'freebox' },
        h('div', null, h('strong', null, plural(L.free.length, 'more day') + ' to plan'), h('div', { class: 'muted' }, span(fs, fs + L.free.length - 1) + ' · not in a phase yet')),
        h('button', { class: 'btn primary', onclick: () => {
          if (tryLayout(LAYOUT.insertPhaseAt(currentLayout(), currentLayout().phases.length, 1)))
            setTimeout(() => { const all = document.querySelectorAll('.gname'); if (all.length) all[all.length - 1].focus(); }, 30);
        } }, '+ Add new phase'));
    }

    const table = h('table', { class: 'itin grouped' },
      h('colgroup', null, h('col', { class: 'c-tile' }), h('col', { class: 'c-loc' }), h('col'), h('col', { class: 'c-notes' })),
      h('thead', null, h('tr', null, h('th', null, 'Day'), h('th', null, 'Location'), h('th', null, 'Plan'), h('th', { class: 'notes-col' }, 'Notes'))), body);
    requestAnimationFrame(() => body.querySelectorAll('textarea').forEach(autosize));
    return h('section', { class: 'itin-wrap' },
      h('div', { class: 'grid-tools' }, h('span', { class: 'muted' }, 'Paste rows from a spreadsheet into Location, Plan or Notes.'), h('div', { class: 'spacer' }), saveState),
      h('div', { class: 'itin-card' }, table, free));
  }

  /* ───────────── Planner tab (wireframe frames 4–7) ─────────────
     The trip as phases (columns) + days not planned yet (the tray). Structural changes go through layout.js and
     apply_layout() in one call, with an Undo toast; typing in a day saves that day only. */
  let layoutQueue = Promise.resolve();
  let openMenu = null;      // phase id whose ••• menu is open

  function currentLayout() { return LAYOUT.fromRows(tripData.phases, tripData.days); }

  // Put a layout into tripData (so the screen updates at once) and save it with apply_layout().
  function commitLayout(next, msg, opts) {
    opts = opts || {};
    const prev = currentLayout();
    const t = tripData.trip, tripId = t.id;
    const rows = LAYOUT.toRows(next);
    const oldPhases = tripData.phases;
    tripData.phases = rows.phases.map(p => Object.assign({}, oldPhases.find(o => o.id === p.id) || {}, p, { trip_id: tripId }));
    tripData.days = rows.days.map(d => Object.assign({ trip_id: tripId }, d));
    t.length_days = tripData.days.length;
    t.end_date = t.start_date ? LAYOUT.dateAt(t.start_date, t.length_days - 1) : null;
    datesFor(t, tripData.days);
    renderTrip(currentTab());
    layoutQueue = layoutQueue.then(async () => {
      if (!tripData || tripData.trip.id !== tripId) return;
      setSave('saving', 'Saving…');
      if (opts.before) { try { await opts.before(); } catch (e) { console.warn('bookings not moved', e); } }
      const { data, error } = await sb.rpc('apply_layout', { p_trip: tripId, p_expect: tripData.trip.updated_at, p_phases: rows.phases, p_days: rows.days });
      if (error) {
        setSave('error', 'Not saved');
        if (/LAYOUT_CHANGED/.test(error.message)) {
          toast('This trip was changed somewhere else, so it was reloaded.', true);
          tripData = null; tripView(tripId, currentTab());
        } else {
          toast('Couldn\'t save: ' + errText(error), true);
          commitLayout(prev, '', { quiet: true, noUndo: true });
        }
        return;
      }
      tripData.trip.updated_at = data;
      // the bookings: put back as they were (Undo), then the ones not on a day go back onto the day with their date
      if (opts.restore) await restoreBookings(opts.restore);
      if (opts.bookings || opts.restore || (tripData.stays || []).length || (tripData.transfers || []).length || (tripData.activities || []).length) {
        const before = new Set(LAYOUT.toRows(prev).days.map(d => d.id)), added = new Set(rows.days.map(d => d.id).filter(id => !before.has(id)));
        await reloadBookings(); if (added.size && await attachUnplaced(added)) await reloadBookings();
        if (tripData && tripData.trip.id === tripId) renderTrip(currentTab());
      }
      setSave('saved', 'All changes saved');
    });
    if (!opts.quiet && msg) toast(msg, false, opts.noUndo ? null : () => commitLayout(prev, 'Undone', { noUndo: true, restore: opts.undoRestore }));
  }
  async function restoreBookings(snap) {
    const clean = r => { const c = Object.assign({}, r); delete c.__patch; return c; };
    const jobs = [];
    if (snap.stays.length) jobs.push(sb.from('stays').upsert(snap.stays.map(clean)));
    if (snap.transfers.length) jobs.push(sb.from('transfers').upsert(snap.transfers.map(clean)));
    if (snap.priv.length) jobs.push(sb.from('booking_private').upsert(snap.priv.map(clean), { onConflict: 'booking_type,booking_id' }));
    if ((snap.activities || []).length) jobs.push(sb.from('activities').upsert(snap.activities.map(clean)));
    (await Promise.all(jobs)).forEach(r => { if (r && r.error) console.warn('bookings not put back', r.error.message); });
  }
  function tryLayout(res) {
    if (res.error) { toast(res.error, true); return null; }
    commitLayout(res.layout, res.msg);
    return res;
  }

  /* ───────────── Planner: phase tabs + the picked phase's card + its map ("5b" on the canvas) ─────────────
     The tabs are the phase list (click = pick), each as wide as its phase is long. The picked phase is a card
     with its stops and days; a map of its stops sits on the right. Stops are runs of days with the same place (layout.js). */
  const PLACES = window.SuitcasePlaces;
  const LISTING = window.LISTING;
  let curPhase = 0;          // index of the phase card in focus
  let allOn = false, allBig = false, allFull = false;   // the Overview tab; its route map opened; the full itinerary opened from it
  let lastPhase = 0;         // for the slide-in direction
  let addingPhase = false;   // the blank "Add a phase" card is in focus
  let nightsOpen = null;
  let selDay = null;         // the day in focus: the map zooms to its stop and shows that stop's ideas
  let selIdea = null;        // the idea whose details are open in the map card     // the stop whose nights are being changed: phaseId + ':' + its first day
  const draft = { text: '', pick: null, nights: 2 };   // the "Add next stop" / first stop input
  const resetDraft = () => { draft.text = ''; draft.pick = null; draft.nights = 2; };

  const PIN = c => '<svg viewBox="0 0 24 24" width="20" height="20" fill="' + (c || '#888') + '" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.6" fill="#fff"/></svg>';
  const PIN_ADD = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#9A9A9A" stroke-width="1.8" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><path d="M12 7v6M9 10h6" stroke-linecap="round"/></svg>';
  const LEG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#3F5675" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v16M6 14l6 6 6-6"/></svg>';

  function plannerTab() {
    const L = currentLayout(), t = tripData.trip, n = L.phases.length;
    const dateAt = idx => LAYOUT.dateAt(t.start_date, idx);
    const shortDay = idx => (t.start_date ? md(dateAt(idx)) : 'Day ' + (idx + 1));
    const span = (a, b) => (a === b ? shortDay(a) : shortDay(a) + ' – ' + shortDay(b));
    const fmt = { dateAt, shortDay, span, freeStart: LAYOUT.total(L) - L.free.length };
    if (curPhase > n - 1) curPhase = Math.max(0, n - 1);
    if (!L.free.length) addingPhase = false;
    const blankOn = !n || addingPhase;
    const pick = i => { allOn = false; allBig = false; allFull = false; lastPhase = curPhase; curPhase = i; selDay = null; selIdea = null; addingPhase = false; openMenu = null; renderTrip('planner'); };

    /* the phases as folder tabs: a number and the name, in the phase's colour */
    const pc = i => LAYOUT.pairOf(L.phases[i] && L.phases[i].colour);
    if (!n) allOn = false;
    const tl = h('div', { class: 'tl', role: 'tablist', 'aria-label': 'Phases' },
      h('a', { class: 'fall', href: '#/', role: 'link', title: 'View all trips', 'aria-label': 'View all trips', html: GRID_ICON }),
      n ? h('button', { class: 'tl-all ftab' + (allOn ? ' on' : ''), role: 'tab', 'aria-selected': String(allOn), title: 'The trip at a glance',
        onclick: () => { if (allOn && !allFull) return; allOn = true; allFull = false; allBig = false; selDay = null; selIdea = null; addingPhase = false; openMenu = null; renderTrip('planner'); } }, h('b', null, 'Overview')) : null,
      L.phases.map((p, i) => {
        const st = LAYOUT.startIdx(L, i), on = i === curPhase && !blankOn && !allOn, c = pc(i);
        return h('button', { class: 'tl-ph ftab' + (on ? ' on' : ''), role: 'tab', style: { '--tc': c.dark, '--tl': c.light },
          title: LAYOUT.nameOf(L, i) + ' · ' + (p.days.length ? span(st, st + p.days.length - 1) : 'no days yet'), 'aria-selected': String(on), onclick: () => pick(i) },
          h('small', null, String(i + 1).padStart(2, '0')), h('b', null, LAYOUT.nameOf(L, i)), h('span', { class: 'vh' }, plural(p.days.length, 'day')));
      }),
      L.free.length ? h('button', { class: 'tl-free ftab' + (blankOn && !allOn ? ' on' : ''), role: 'tab', 'aria-selected': String(blankOn && !allOn),
        onclick: () => { if (!n) return; allOn = false; lastPhase = curPhase; curPhase = n - 1; addingPhase = true; renderTrip('planner'); } },
        h('small', null, '+'), h('b', null, plural(L.free.length, 'day') + ' to plan')) : null);
    fitTabs(tl);

    if (allOn) return allView(L, fmt, tl);
    /* the open phase on a sheet in the folder; the map takes the rest of the screen, the open day's card sits on it */
    const main = blankOn ? startCard(L, fmt) : phaseCard(L, curPhase, fmt, true);
    lastPhase = blankOn ? n : curPhase;
    const c = blankOn ? LAYOUT.pairOf(LAYOUT.nextColour(L)) : pc(curPhase);
    return h('section', { class: 'planner fs' + (selDay ? ' dayopen' : ''), style: { '--pc': c.dark, '--pl': c.light, '--pt': c.pale } },
      h('div', { class: 'pfold' }, tl,
        h('div', { class: 'fpage' }, h('div', { class: 'fpaper' }, h('div', { class: 'planner-meta' }, unplacedLine()), main))),
      phaseMap(blankOn ? null : L.phases[curPhase], blankOn ? [] : LAYOUT.stopsOf(L.phases[curPhase]).filter(s => s.place)));
  }

  /* All: the whole trip as one itinerary. The folder takes the full width, a sheet-like grid holds a row a day, view only;
     clicking a day opens it in its phase. A small route map is clipped to the folder; it opens to the whole trip's route. */
  function allView(L, fmt, tl) {
    const t = tripData.trip, total = LAYOUT.total(L) - L.free.length, rowsOf = [];
    const stopsN = L.phases.reduce((a, p) => a + LAYOUT.stopsOf(p).filter(x => x.place).length, 0);
    const keyT = {};   // day index → its key times (check-out, departures, check-in)
    const addK = (k, txt) => { (keyT[k] = keyT[k] || []).push(txt); };
    let prev = null;
    L.phases.forEach((p, i) => {
      const st = LAYOUT.startIdx(L, i), c = LAYOUT.pairOf(p.colour).dark;
      LAYOUT.stopsOf(p).forEach(s0 => {
        let leg = null;
        if (s0.place) { if (prev && prev !== s0.place) leg = { from: prev, to: s0.place }; prev = s0.place; }
        const stays = s0.place ? stopStays({ p, s: s0 }) : [], G = tailGap(stays, s0.n);
        stays.filter(isBooked).forEach(x => { addK(st + s0.start + x.off, 'Check-in ' + (hm5(x.check_in_time) || '14:00') + (x.name ? ' · ' + x.name : ''));
          addK(st + s0.start + x.off + x.n, 'Check-out ' + (hm5(x.check_out_time) || '11:00') + (x.name ? ' · ' + x.name : '')); });
        for (let j = s0.start; j < s0.start + s0.n; j++) {
          const d = p.days[j], idx = st + j, row = tripData.days.find(r => r.id === d.id) || {}, off = j - s0.start, date = fmt.dateAt(idx);
          (tripData.transfers || []).filter(x => x.day_id === d.id && isBooked(x) && x.departs).forEach(x => addK(idx, 'Departs ' + hm5(x.departs) + (x.from_place ? ' · ' + x.from_place : '')));
          // where you sleep: the stay on its first night (and its address), then ↳ on the nights after
          let stay = '-', scls = 'none', adr = '';
          if (s0.place) {
            const x = stayOn(stays, off), issue = x && isBooked(x) ? stayIssue(st + s0.start + x.off, s0.place, x) : '';
            if (issue || (G.n && x === G.booked)) { stay = 'Dates don’t match'; scls = 'todo'; }
            else if (G.n && !x && off >= G.first) { stay = 'No stay this night'; scls = 'todo'; }
            else if (x && toCheck(x)) { stay = x.off === off ? 'Check booking' : '↳ ' + (x.name || 'Check booking'); scls = x.off === off ? 'chk' : 'cont'; }
            else if (x && isBooked(x)) { stay = (x.off === off ? '' : '↳ ') + (x.name || 'Booked'); scls = x.off === off ? '' : 'cont'; adr = x.off === off && x.address ? x.address : ''; }
            else if (x) { stay = x.off === off ? 'Book on arrival' : '↳ Night ' + (off - x.off + 1) + ' of ' + x.n; scls = 'cont'; }
            else { let k = off; while (k > 0 && !stayOn(stays, k - 1)) k--; let e = off; while (e + 1 < s0.n && !stayOn(stays, e + 1)) e++;
              stay = k === off ? 'Book a stay' : '↳ Night ' + (off - k + 1) + ' of ' + (e - k + 1); scls = k === off ? 'todo' : 'cont'; }
          }
          // getting there: booked, on arrival, or to book (in red, as its Book button says)
          const xs = xfersOf(L, i, j, d, j === s0.start ? leg : null, true);
          const rd = rentalDay(idx);   // every day inside a rental says so, drive or not
          const xt = xs.map(x => { if (x.chk) return { t: 'Check booking', c: 'chk' }; if (x.status === 'covered') return { t: rd || 'In your rental car', c: 'cont' }; const bk = x.status === 'booked', arr = x.status === 'on arrival', mode = MODE_WORD[x.icon] || 'Transfer';
            return x.issue ? { t: mode + (/booked for /i.test(x.issue) ? ' booked on a different day' : ' booked for a different route'), c: 'todo' }
              : bk ? { t: mode + ' booked', c: '' } : arr ? { t: mode + ' · book on arrival', c: 'cont' } : { t: x.icon === 'drive' ? 'Book a car' : 'Book a transfer', c: 'todo' }; });
          if (!xt.length && rd) xt.push({ t: rd, c: 'cont' });
          rowsOf.push({ idx, i, d, c, phase: LAYOUT.nameOf(L, i), place: s0.place, date, plan: d.plan, notes: row.notes, stay, scls, adr, xt, phs: rowsOf.length && rowsOf[rowsOf.length - 1].i !== i });
        }
      });
    });
    const open = r => { allOn = false; allBig = false; curPhase = r.i; locEdit = null; selDay = r.d.id; selIdea = null; selCat = null; ideasOpen = false; bkMenu = false; stayForm = null; rngOpen = false; xChoose = null; xBk = null; xForm = null; renderTrip('planner'); };
    const dash = v => v ? v : h('span', { class: 'none' }, '-');
    const metaL = (t.start_date ? md(fmt.dateAt(0)) + ' – ' + md(fmt.dateAt(Math.max(0, total - 1))) + ' · ' : '') + plural(total, 'day') + ' · ' + plural(stopsN, 'stop');
    const datesL = (t.start_date ? md(fmt.dateAt(0)) + ' – ' + md(fmt.dateAt(Math.max(0, total - 1))) + ' · ' : '') + plural(total, 'day');
    if (!allFull) return overview(L, tl, rowsOf, open, dash, datesL, plural(stopsN, 'stop'));
    const body = h('tbody', null, ...rowsOf.map(r => {
      const tr = h('tr', { class: r.phs ? 'phs' : '', style: { '--pc': r.c }, tabindex: '0', 'aria-label': 'Open ' + (r.date ? md(r.date) : 'day ' + (r.idx + 1)) + ' in ' + r.phase, onclick: () => open(r),
          onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(r); } } },
        // Date column: "Apr 4 · Sun", with "Day 1" under it; Stop column: the phase in its colour · the stop
        h('td', { class: 'idt' }, r.date ? [md(r.date), h('span', { class: 'iwd' }, wd(r.date)), h('span', { class: 'idn' }, 'Day ' + (r.idx + 1))] : 'Day ' + (r.idx + 1)),   // no start date yet: just the day
        h('td', { class: 'stp' }, h('span', { class: 'phc' }, r.phase), r.place ? h('span', { class: 'loc' }, r.place) : null),
        h('td', { class: 'pln' }, r.plan ? String(r.plan).split(' · ').filter(Boolean).map((t, k) => h('span', { class: k ? 'pp more' : 'pp' }, t)) : dash('')),
        h('td', { class: 'sty' }, h('span', { class: 'tg ' + r.scls }, r.stay), r.adr ? h('span', { class: 'adr' }, r.adr) : null),
        h('td', { class: 'xfr' }, r.xt.length ? r.xt.map(x => h('span', { class: 'tg ' + x.c }, x.t)) : dash('')),
        h('td', { class: 'nte' }, dash(r.notes)),
        h('td', { class: 'ktm' }, keyT[r.idx] ? keyT[r.idx].map(k => h('span', null, k)) : dash('')));
      return tr; }));
    const table = h('div', { class: 'itw' }, h('table', { class: 'itg' },
      h('thead', null, h('tr', null, ...['Date', 'Stop', 'Plan', 'Stay', 'Getting there', 'Notes', 'Key times'].map((x, k) => h('th', { class: k === 0 ? 'idt' : '', scope: 'col' }, x)))), body));
    const meta = (t.start_date ? md(fmt.dateAt(0)) + ' – ' + md(fmt.dateAt(Math.max(0, total - 1))) + ' · ' : '') + plural(total, 'day') + ' · ' + plural(stopsN, 'stop');
    const head = h('div', { class: 'all-head' }, h('button', { class: 'all-back', onclick: () => { allFull = false; renderTrip('planner'); } }, '‹ Overview'),
      h('h1', { class: 'all-t' }, 'Full itinerary'), h('div', { class: 'all-meta' }, (t.name || 'Trip') + ' · ' + meta),
      h('p', { class: 'all-note' }, 'This table is view only. Click a day to open it in its phase, where you can change it.'));
    return h('section', { class: 'planner fs all' + (allBig ? ' bigmap' : ''), style: { '--pc': '#4A453D', '--pl': '#ECE8DF', '--pt': '#F6F3EC' } },
      h('div', { class: 'pfold' }, tl, h('div', { class: 'fpage' }, h('div', { class: 'fpaper' }, head, table)), tripRoute(L)));
  }

  /* Overview (board A3): the trip's name and story on the left, its bookings and checklist tucked into a kraft pocket;
     on the right a grid sheet with the full itinerary on a punched card; the route map clipped to the top corner. */
  function overview(L, tl, rowsOf, open, dash, datesL, stopsL) {
    const t = tripData.trip;
    const row = r => h('tr', { class: r.phs ? 'phs' : '', style: { '--pc': r.c }, tabindex: '0', 'aria-label': 'Open ' + (r.date ? md(r.date) : 'day ' + (r.idx + 1)) + ' in ' + r.phase, onclick: () => open(r),
        onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(r); } } },
      h('td', { class: 'idt' }, r.date ? [md(r.date), h('span', { class: 'iwd' }, wd(r.date)), h('span', { class: 'idn' }, 'Day ' + (r.idx + 1))] : 'Day ' + (r.idx + 1)),
      h('td', { class: 'stp' }, h('span', { class: 'phc' }, r.phase), r.place ? h('span', { class: 'loc' }, r.place) : null),
      h('td', { class: 'pln' }, r.plan ? String(r.plan).split(' · ').filter(Boolean).map((x, k) => h('span', { class: k ? 'pp more' : 'pp' }, x)) : dash('')),
      h('td', { class: 'nte' }, r.notes ? h('span', { class: 'clamp' }, r.notes) : dash('')));
    const card = h('div', { class: 'ov-it' },
      h('div', { class: 'ov-k' }, h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>' }), 'Full itinerary'),
      h('div', { class: 'itw' }, h('table', { class: 'itg' },
        h('thead', null, h('tr', null, ...['Date', 'Stop', 'Plan', 'Notes'].map((x, k) => h('th', { class: k === 0 ? 'idt' : '', scope: 'col' }, x)))), h('tbody', null, ...rowsOf.map(row)))),
      h('button', { class: 'ov-go', onclick: () => { allFull = true; renderTrip('planner'); } }, 'Open the itinerary ', h('span', { 'aria-hidden': 'true' }, '→')));
    const left = h('div', { class: 'ov-l' },
      // the trip's details as a ticket: a perforated sheet with ruled rows, the dates and stops and the story handwritten
      h('div', { class: 'ov-hd tk' }, h('div', { class: 'tk-sh', 'aria-hidden': 'true' }, h('div', { class: 'tk-bg' })),
        h('div', { class: 'tk-top' }, h('h1', { class: 'tk-t' }, t.name || 'Trip'), tripActs),
        h('dl', { class: 'tk-row' }, h('div', null, h('dt', null, 'From'), h('dd', null, datesL)), h('div', null, h('dt', null, 'To'), h('dd', null, stopsL))),
        t.subtitle ? h('p', { class: 'tk-msg', title: t.subtitle }, t.subtitle) : null,
        h('div', { class: 'tk-row tk-ft' }, h('span', null, 'boringcase'), h('span', null, 'trip planner'))),
      ovPocket());
    return h('section', { class: 'planner fs all ov' + (allBig ? ' bigmap' : ''), style: { '--pc': '#4A453D', '--pl': '#ECE8DF', '--pt': '#F6F3EC' } },
      h('div', { class: 'pfold' }, tl, h('div', { class: 'fpage' }, h('div', { class: 'fpaper' }, h('div', { class: 'ovw' }, left, h('div', { class: 'ov-r' }, card))))), tripRoute(L));
  }
  // the pocket: a checklist sheet (coming soon) and the bookings on one form sheet, a box for each kind; it opens Bookings
  function ovPocket() {
    const stats = bookingStats(bookingRows()).filter(x => x.n);
    const short = { stays: 'Stays', flights: 'Flights', other: 'Trains & buses', cars: 'Car rental', acts: 'Activities' };
    const fv = (r, k) => (r.f && r.f[k] && (r.f[k].show || r.f[k].v)) || '';
    const lab = r => r.sec === 'stays' ? [r.stop, fv(r, 'name') || r.nn].filter(Boolean).join(' · ')
      : r.sec === 'acts' ? (fv(r, 'name') || (r.ty && r.ty.label) || 'Activity')
      : [r.x && r.x.from_place, r.x && r.x.to_place].filter(Boolean).join(' → ') || (r.ty && r.ty.label) || '';
    const when = r => r.d1 && r.d1.date ? md(r.d1.date) : r.d1 && r.d1.day != null ? 'Day ' + (r.d1.day + 1) : '';
    const yes = r => r.st === 'ok' || r.st === 'att';
    const box = x => h('div', { class: 'bx' },
      h('div', { class: 'bl' }, h('span', { class: 'bt' }, short[x.key] || x.name), h('span', { class: 'bn' }, x.b + ' of ' + x.n + ' booked'),
        h('span', { class: 'dots', 'aria-hidden': 'true' }, ...x.rows.slice(0, 8).map(r => h('span', { class: 'o' + (yes(r) ? ' y' : '') })))),
      h('ul', { class: 'br' }, ...x.rows.slice(0, 2).map(r => h('li', null, h('b', null, lab(r)), h('i', null, when(r)))),
        x.n > 2 ? h('li', { class: 'more' }, h('b', null, '+ ' + (x.n - 2) + ' more')) : null));
    const b = stats.reduce((a, x) => a + x.b, 0), n = stats.reduce((a, x) => a + x.n, 0);
    return h('div', { class: 'pkt' },
      h('div', { class: 'csheet', title: 'The checklist is coming soon' }, h('h4', null, 'Checklist'), h('span', { class: 'soonst' }, 'Soon'),
        h('ul', { class: 'cl', 'aria-hidden': 'true' }, ...[0, 1, 2, 3, 4, 5].map(() => h('li', null, h('span', { class: 'cb' }))))),
      h('a', { class: 'bsheet', href: bkHash(), 'aria-label': 'Bookings: ' + b + ' of ' + n + ' booked. Open bookings' },
        h('h4', null, 'Bookings'), stats.length ? stats.map(box) : h('p', { class: 'bnone' }, 'Nothing to book yet. Stays and transfers show here once the trip has stops.')),
      h('div', { class: 'pkw', 'aria-hidden': 'true' }, h('div', { class: 'pocket' })));
  }

  /* The whole trip's route: a small square map clipped to the folder; clicked, it opens over the sheet; × closes it. */
  function tripRoute(L) {
    const at = placeAt(), legs = [];
    let last = null;
    L.phases.forEach((p, i) => { const c = LAYOUT.pairOf(p.colour).dark; LAYOUT.stopsOf(p).forEach(s0 => { const x = s0.place && at[s0.place]; if (!x) return;
      if (!last || last.place !== s0.place) { legs.push({ c, lat: x.lat, lng: x.lng, place: s0.place, from: last }); last = { place: s0.place, lat: x.lat, lng: x.lng }; } }); });
    if (!legs.length) return null;
    const lo = Math.min(...legs.map(x => x.lng)), hi = Math.max(...legs.map(x => x.lng)), la = Math.min(...legs.map(x => x.lat)), lb = Math.max(...legs.map(x => x.lat));
    const sketch = (W, H, pad, big) => {   // the route drawn to fit, longitude across and latitude up
      const sx = (hi - lo) || 1, sy = (lb - la) || 1, k = Math.min((W - 2 * pad) / sx, (H - 2 * pad) / sy), ox = (W - sx * k) / 2, oy = (H - sy * k) / 2;
      const P = x => [ox + (x.lng - lo) * k, H - oy - (x.lat - la) * k];
      const NS = 'http://www.w3.org/2000/svg', el = (n, a) => { const e = document.createElementNS(NS, n); Object.entries(a).forEach(([q, v]) => e.setAttribute(q, v)); return e; };
      const g = el('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'tr-svg', 'aria-hidden': 'true' });
      legs.forEach(x => { if (!x.from) return; const a = P(x.from), b = P(x); g.append(el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: x.c, 'stroke-width': big ? 4 : 2.5, 'stroke-linecap': 'round' })); });
      legs.forEach((x, n) => { const a = P(x); g.append(el('circle', { cx: a[0], cy: a[1], r: big ? 9 : 3.5, fill: '#FCFBF8', stroke: '#333', 'stroke-width': big ? 1.6 : 1.2 }));
        if (big) { const tx = el('text', { x: a[0], y: a[1] + 3.5, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 700, fill: '#333', 'font-family': '"Crimson Pro", Georgia, serif' }); tx.textContent = String(n + 1).padStart(2, '0'); g.append(tx); } });
      return g; };
    const clip = h('span', { class: 'tr-clip', 'aria-hidden': 'true', html: '<svg viewBox="0 0 18 46" width="20" height="52" fill="none" stroke="#8E887D" stroke-width="2" stroke-linecap="round"><path d="M12 16V7a3.5 3.5 0 0 0-7 0v30a5.5 5.5 0 0 0 11 0V11"/></svg>' });
    if (allBig) {
      // the real map when Mapbox loads (each phase's legs in its colour, numbered stops); the sketch until then, or without it
      const bm = h('div', { class: 'tr-bm' }, sketch(860, 520, 50, true));
      if (CFG.mapboxToken) loadGL().then(mb => {
        if (!bm.isConnected) return;
        mb.accessToken = CFG.mapboxToken;
        const el = h('div', { class: 'tr-gl' }); bm.replaceChildren(el);
        const m = new mb.Map({ container: el, style: CFG.mapStyle || 'mapbox://styles/mapbox/light-v11', bounds: [[lo, la], [hi, lb]], fitBoundsOptions: { padding: 60, maxZoom: 8 }, dragRotate: false, attributionControl: false });
        m.addControl(new mb.NavigationControl({ showCompass: false }), 'top-right'); m.addControl(new mb.AttributionControl({ compact: true }), 'bottom-right');
        m.on('load', () => { warmMap(m);
          legs.forEach((x, k) => { if (!x.from) return; m.addSource('leg' + k, { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: PLACES.curved([x.from, x]).map(c => [c[1], c[0]]) } } });
            m.addLayer({ id: 'leg' + k, type: 'line', source: 'leg' + k, paint: { 'line-color': x.c, 'line-width': 4 }, layout: { 'line-cap': 'round' } }); });
          legs.forEach((x, k) => new mb.Marker({ element: h('span', { class: 'tr-pin', title: x.place }, String(k + 1).padStart(2, '0')) }).setLngLat([x.lng, x.lat]).addTo(m)); });
      }).catch(() => {});
      return h('div', { class: 'tr-big', role: 'dialog', 'aria-label': 'The whole trip’s route' },
        h('div', { class: 'tr-bh' }, h('b', null, 'Trip route'), h('span', { class: 'muted' }, legs.map(x => x.place).join(' → ')),
          h('button', { class: 'tr-x', 'aria-label': 'Close the route', onclick: () => { allBig = false; renderTrip('planner'); } }, '×')), bm);
    }
    // small: a still of the route when Mapbox can draw one, else the sketch
    const url = PLACES.staticMap(legs.map(x => ({ lat: x.lat, lng: x.lng, colour: x.c })), 225, 225, { curve: true });
    const pic = url ? h('img', { class: 'tr-img', src: url, alt: '' }) : sketch(225, 225, 22, false);
    if (url) pic.addEventListener('error', () => pic.replaceWith(sketch(225, 225, 22, false)));
    return h('button', { class: 'tr-mini', 'aria-label': 'Show the whole trip’s route', title: 'Show the whole trip’s route', onclick: () => { allBig = true; renderTrip('planner'); } },
      pic, h('span', { class: 'tr-lab' }, 'Trip route'), clip);
  }

  /* A phase card. live = the one in focus (editable); the side cards are read-only previews. */
  function phaseCard(L, i, fmt, live) {
    const p = L.phases[i], st = LAYOUT.startIdx(L, i), stops = LAYOUT.stopsOf(p);
    const nStops = stops.filter(s => s.place).length;
    let name;
    if (live) {
      name = h('input', { class: 'pc-name', value: p.name || '', placeholder: LAYOUT.suggestion(i), maxlength: 60, 'aria-label': 'Phase name' });
      name.addEventListener('change', () => renamePhase(p.id, name.value.trim() || null));
      name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
    } else name = h('strong', { class: 'pc-name' }, LAYOUT.nameOf(L, i));
    const head = h('div', { class: 'pc-head' },
      h('i', { class: 'pc-sw', style: { background: LAYOUT.pairOf(p.colour).dark } }), name,
      h('span', { class: 'pc-meta' }, (p.days.length ? span3(fmt, st, p.days.length) : 'No days yet') + (nStops ? ' · ' + plural(nStops, 'stop') : '')),
      live ? phaseMenu(L, i, p) : null);
    const flow = h('div', { class: 'flow' });
    // the stop before this phase, so its first stop can show how you get there
    let prev = null;
    for (let k = i - 1; k >= 0 && !prev; k--) { const ss = LAYOUT.stopsOf(L.phases[k]).filter(x => x.place); if (ss.length) prev = ss[ss.length - 1].place; }
    stops.forEach(s => {
      let leg = null;
      if (s.place) {
        if (prev && prev !== s.place) leg = { from: prev, to: s.place };
        prev = s.place;
        const key = p.id + ':' + s.start, editing = live && nightsOpen === key;
        const setN = v => stopNights(i, s, v);
        const n2 = !live ? h('span', { class: 'f-nn muted' }, plural(s.n, 'night'))
          : editing ? h('span', { class: 'n-edit nights ed' },
              h('button', { class: 'mini', 'aria-label': 'One night less in ' + s.place, disabled: s.n <= 0, onclick: () => setN(s.n - 1) }, '−'),
              h('button', { class: 'n-btn n-done', 'aria-label': 'Done changing nights in ' + s.place, onclick: () => { nightsOpen = null; renderTrip('planner'); } }, plural(s.n, 'Night')),
              h('button', { class: 'mini', 'aria-label': 'One night more in ' + s.place, onclick: () => setN(s.n + 1) }, '+'))
          : h('span', { class: 'nights' }, h('button', { class: 'n-btn', title: 'Change nights', 'aria-label': 'Change nights in ' + s.place + ' (' + plural(s.n, 'night') + ')',
              onclick: () => { nightsOpen = key; renderTrip('planner'); } }, plural(s.n, 'Night')));
        flow.append(h('div', { class: 'f-stop' },
          h('span', { class: 'f-lbl-w' }, h('span', { class: 'f-lbl', style: { '--lc': LAYOUT.pairOf(p.colour).dark } }, s.place)), n2));
      }
      // each empty day at a stop gets a different one of the stop's unplanned ideas to pick with one click
      const mineI = s.place ? ideasFor(s.place, p.id) : [], recI = mineI.filter(REC);
      const pool = (recI.length ? recI : mineI.filter(x => x.source === 'top')).filter(x => !planIdx(p, s).has(normIdea(x.text)));   // Top visited stands in when the route gave none
      let emptyN = 0;
      const sStays = s.place ? stopStays({ p, s }) : [];
      for (let j = s.start; j < s.start + s.n; j++) {
        const sugg = live && s.place && !p.days[j].plan && pool.length ? pool[emptyN++ % pool.length] : null;
        flow.append(flowDay(L, i, j, st + j, fmt, live, !s.place, j === s.start ? leg : null, { place: s.place, sugg, first: j === s.start, stays: sStays, off: j - s.start, n: s.n }));
      }
    });
    if (!p.days.length) flow.append(h('div', { class: 'ph-empty' }, h('b', null, 'No days in ' + LAYOUT.nameOf(L, i) + ' yet'),
      h('span', { class: 'muted' }, live ? 'Add where it starts. Each stop’s nights become the phase’s days.' : 'No stops yet')));
    const lastPl = (stops.filter(x => x.place).slice(-1)[0] || {}).place, fromD = fmt.dateAt(st + p.days.length);
    if (live) flow.append(stopRow({ placeholder: p.days.length ? 'Search a place, e.g. ' + (lastPl === 'Almaty' ? 'Bishkek' : 'Almaty') : 'Where does ' + LAYOUT.nameOf(L, i) + ' start?', ghostFrom: st + p.days.length, fmt, lastPhase: i === L.phases.length - 1,
      fold: p.days.length > 0, lab: 'Next stop',
      next: i < L.phases.length - 1 ? { name: LAYOUT.nameOf(L, i + 1), colour: LAYOUT.pairOf(L.phases[i + 1].colour).dark, go: () => { lastPhase = curPhase; curPhase = i + 1; selDay = null; selIdea = null; nextOpen = false; renderTrip('planner'); } } : null, hint: lastPl ? 'After ' + lastPl + (fromD ? ' · from ' + md(fromD) : '') + '. Press Enter to add.' : null,
      onAdd: (place, pk, nn) => addStopTo(i, place, pk, nn) }));
    return h('section', { class: 'pcard' + (live ? ' live' : ''), 'data-phase': p.id, inert: live ? null : true }, head, h('div', { class: 'pc-body' }, flow));
  }
  /* tabs wider than the list: the ones not open show only their number (the name stays in the tooltip) */
  // board T: once the tabs at full width would pass half the folder, the closed phase tabs tuck under the one before,
  // showing only their number; each sits above the one to its left, the open one included. Hover or focus widens a tab to show its name.
  function fitTabs(tl) {
    requestAnimationFrame(() => tuckTabs(tl));
    if (!fitTabs.on) { fitTabs.on = true; window.addEventListener('resize', () => { const t = document.querySelector('.planner.fs .tl'); if (t) tuckTabs(t); }); }
  }
  function tuckTabs(tl) {
    if (!tl.isConnected) return;
    const fold = tl.parentNode, tabs = [...tl.querySelectorAll('.ftab')];
    tl.classList.remove('tuck', 'short');
    tabs.forEach(t => { t.style.zIndex = ''; });
    if (!tabs.length || !fold || innerWidth < 720) return;
    const left = tl.getBoundingClientRect().left, right = tabs[tabs.length - 1].getBoundingClientRect().right + 31;
    if (right - left <= fold.clientWidth / 2) return;
    tl.classList.add('tuck');
    tabs.forEach((t, k) => { t.style.zIndex = 10 + k; });   // the open tab keeps its place in the stack too
  }
  const span3 = (fmt, st, len) => fmt.span(st, st + len - 1) + ' · ' + plural(len, 'day');

  const legMode = t => /^hike from\b/i.test(t || '') ? 'hike' : /\b(fly|flight|plane)\b/i.test(t || '') ? 'fly' : /\btrain\b/i.test(t || '') ? 'train' : /\b(bus|coach)\b/i.test(t || '') ? 'bus'
    : /\b(drive|car)\b/i.test(t || '') ? 'drive' : /\b(ferry|boat)\b/i.test(t || '') ? 'boat' : 'any';
  /* How a leg looks on a map, by how you travel it: roads and the rest solid, flights long dashes, trains short dashes, hikes dotted. */
  function addLegLayers(m, id, src, colour, w) {
    const mode = ['coalesce', ['get', 'mode'], ''], isLine = ['==', ['geometry-type'], 'LineString'];
    m.addLayer({ id, type: 'line', source: src, filter: ['all', isLine, ['!', ['in', mode, ['literal', ['fly', 'hike', 'train']]]]], paint: { 'line-color': colour, 'line-width': w }, layout: { 'line-cap': 'round' } });
    m.addLayer({ id: id + '-fly', type: 'line', source: src, filter: ['all', isLine, ['==', mode, 'fly']], paint: { 'line-color': colour, 'line-width': w * .8, 'line-dasharray': [2.5, 2] } });
    m.addLayer({ id: id + '-train', type: 'line', source: src, filter: ['all', isLine, ['==', mode, 'train']], paint: { 'line-color': colour, 'line-width': w, 'line-dasharray': [1, 1.2] } });   // short dashes, rails
    m.addLayer({ id: id + '-hike', type: 'line', source: src, filter: ['all', isLine, ['==', mode, 'hike']], paint: { 'line-color': colour, 'line-width': w * 1.2, 'line-dasharray': [0, 2] }, layout: { 'line-cap': 'round' } });   // zero dashes with round caps draw dots
  }
  const setLegColour = (m, id, c) => ['', '-fly', '-train', '-hike'].forEach(x => m.setPaintProperty(id + x, 'line-color', c));

  /* What a stop's days are for, as map icons: a day hike there (out and back to the same place) is drawn as a small
     dotted loop off its pin, the other activities as icons beside it. Read from the day lines; travel lines don't count. */
  const ACTS = [['hike', /\b(hikes?|hiking|treks?|trail|walk|summit|circuit|laguna|mirador)\b/i], ['kayak', /\b(kayak|paddl|canoe|raft)/i], ['glacier', /\bglaciers?\b/i],
    ['boat', /\b(boat|cruise|sail)/i], ['hot_springs', /hot springs?|thermal|termas/i], ['wildlife', /\b(penguins?|wildlife|whales?|condors?|birds?)\b/i], ['bike', /\b(bikes?|cycl)/i], ['wine', /\b(wine|vineyards?|winery)\b/i]];
  function actsOf(lines) {
    const out = [];
    (lines || []).forEach(t => String(t || '').split(' · ').forEach(x => { if (!x || /^(hike from|arrive|fly|bus|drive|train|boat from|ferry from|travel|last night)\b/i.test(x.trim())) return;
      const a = ACTS.find(([, re]) => re.test(x)); if (a && !out.includes(a[0])) out.push(a[0]); }));
    return out;
  }
  // Icons beside a map's legs (how you travel) and stops (what you do there), as markers so they keep their size when zooming.
  // legs: [{ coords: [[lng, lat]…], mode }]; stops: [{ lng, lat, acts }]. Returns the markers, to remove on the next draw.
  function mapDeco(mb, m, legs, stops, colour, small) {
    const merc = c => [c[0], -Math.log(Math.tan(Math.PI / 4 + c[1] * Math.PI / 360)) * 180 / Math.PI];
    const unit = (a, b) => { const p = merc(a), q = merc(b), dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; };
    const out = [], add = (el, at, off) => out.push(new mb.Marker({ element: el, offset: off }).setLngLat(at).addTo(m));
    const icon = (path, cls, label) => { const el = h('span', { class: 'mdeco ' + cls, title: label, 'aria-hidden': 'true' }); el.innerHTML = '<svg viewBox="0 0 24 24" width="' + (small ? 15 : 19) + '" height="' + (small ? 15 : 19) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>'; return el; };
    const HIKER = 'M14 4.5m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0M13 8l-2.5 5 3 3v5M10.5 13L8 21M13 8l2.5 3.5 2.5.5M18.5 10L20 21M11 9l-3 1v4';   // a walker with a pole
    const MODE_PATH = { fly: HL_ICONS.flight, train: HL_ICONS.train, boat: HL_ICONS.boat, hike: HIKER };   // no icon on bus or drive legs: they're most legs, a plain line says it
    const NAME = { fly: 'Flight', bus: 'Bus', train: 'Train', drive: 'Drive', boat: 'Boat', hike: 'Hike' };
    legs.forEach(g => {
      const path = MODE_PATH[g.mode]; if (!path || g.coords.length < 3) return;
      const k = Math.floor(g.coords.length / 2), d = unit(g.coords[k - 1], g.coords[k + 1]), o = small ? 11 : 15;
      add(icon(path, 'leg', NAME[g.mode]), g.coords[k], [Math.round(-d[1] * o), Math.round(d[0] * o)]);
    });
    stops.forEach((s, i) => {
      if (!s.acts || !s.acts.length) return;
      // point away from the legs at this stop (up when there are none)
      let vx = 0, vy = 0; [stops[i - 1], stops[i + 1]].forEach(t => { if (t && (t.lng !== s.lng || t.lat !== s.lat)) { const d = unit([s.lng, s.lat], [t.lng, t.lat]); vx += d[0]; vy += d[1]; } });
      const th = vx || vy ? Math.atan2(-vy, -vx) : -Math.PI / 2, deg = th * 180 / Math.PI + 90, R = small ? 26 : 50;
      if (s.acts.includes('hike')) {
        const el = h('span', { class: 'mdeco-loop act', 'aria-hidden': 'true' });
        el.innerHTML = '<svg viewBox="-60 -60 120 120" width="120" height="120"><path transform="rotate(' + deg.toFixed(1) + ')" d="M-3 -9C-22 -' + Math.round(R * .45) + ' -13 -' + R + ' 0 -' + R + 'C13 -' + R + ' 22 -' + Math.round(R * .45) + ' 3 -9" fill="none" stroke="' + colour + '" stroke-width="' + (small ? 2.5 : 3) + '" stroke-linecap="round" stroke-dasharray="0 ' + (small ? 4.5 : 5.5) + '"/></svg>';
        add(el, [s.lng, s.lat], [0, 0]);
        add(icon(HIKER, 'act', 'Day hikes'), [s.lng, s.lat], [Math.round(Math.cos(th) * (R + 9)), Math.round(Math.sin(th) * (R + 9))]);
      }
      s.acts.filter(a => a !== 'hike').slice(0, 2).forEach((a, j) => {
        const t = th + (j ? -1 : 1) * 0.9, r2 = R - 6;
        add(icon(HL_ICONS[a] || HL_ICONS.other, 'act', a.replace('_', ' ')), [s.lng, s.lat], [Math.round(Math.cos(t) * r2), Math.round(Math.sin(t) * r2)]);
      });
    });
    return out;
  }
  const LI = d => '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  const BED_ICON = LI('M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 15h18M7 10V7h4v3');
  const LEG_ICON = { fly: LI('M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z'),
    bus: LI('M8 6v6M15 6v6M2 12h19.6M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2s-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3M9 18h5M7 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0'),
    train: LI('M8 3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM5 11h14M8 21l2-3M16 21l-2-3M9 15h.01M15 15h.01'),
    drive: LI('M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 14v7M10 12L3.3 10M14 12l6.7-2'),
    boat: LI('M2 18h20a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4zM21 14L10 2 3 14h18zM10 2v16'),
    hike: LI('M8 3l4 8 5-5 5 15H2L8 3z'),
    any: LI('M5 12h14M13 6l6 6-6 6') };

  /* Ideas for a stop: the route's other suggestions (stop_ideas), by place. A day's plan can hold several, joined with " · ". */
  const normIdea = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  // a stop's ideas: its place, and its phase when the idea has one that still exists (a place visited twice keeps them apart)
  const ideasFor = (place, phaseId) => { const live = new Set((tripData.phases || []).map(p => p.id));
    return (tripData.ideas || []).filter(x => x.place === place && (!phaseId || !x.phase_id || x.phase_id === phaseId || !live.has(x.phase_id))); };
  const planParts = t => String(t || '').split(' · ').map(normIdea).filter(Boolean);
  const planIdx = (p, s) => { const set = new Set(); for (let j = s.start; j < s.start + s.n; j++) planParts(p.days[j].plan).forEach(x => set.add(x)); return set; };
  // "Grey Glacier boat — best on a clear morning (½ day)" → a title, a note and how long it takes
  function ideaParts(t) {
    let x = String(t || '').trim(), len = ''; const m = x.match(/\s*\(([^()]{1,24})\)\s*$/); if (m) { len = m[1]; x = x.slice(0, m.index); }
    const k = x.search(/\s[—–-]\s|:\s/);
    return k > 0 ? { title: x.slice(0, k).trim(), why: x.slice(k).replace(/^\s*[—–:-]\s*/, '').trim(), len } : { title: x, why: '', len };
  }
  const selDayName = idx => (tripData.trip.start_date ? md(LAYOUT.dateAt(tripData.trip.start_date, idx)) : 'Day ' + (idx + 1));
  function setDayPlan(id, v) {
    const row = tripData.days.find(x => x.id === id); if (!row) return;
    row.plan = v || null; const patch = { plan: row.plan };
    if (row.plan_auto) { row.plan_auto = false; patch.plan_auto = false; }
    saveDayField(id, patch); renderTrip('planner');
  }
  // the selected day's phase, stop and position (null when it isn't a day at a stop in the open phase)
  function selInfo() {
    if (!selDay) return null;
    const L = currentLayout(), p = L.phases[curPhase]; if (!p) return null;
    const j = p.days.findIndex(x => x.id === selDay); if (j < 0) return null;
    const s = LAYOUT.stopsOf(p).find(x => j >= x.start && j < x.start + x.n); if (!s || !s.place) return null;
    return { L, p, j, s, st: LAYOUT.startIdx(L, curPhase) };
  }
  function selectDay(id) {
    if (selDay === id) { closeDay(); return; }   // clicking the open day again closes it
    locEdit = null; if (pmap.box) pmap.box.classList.remove('drop', 'tall'); selDay = id; selIdea = null; selCat = null; ideasOpen = false; bkMenu = false; stayForm = null; rngOpen = false; xChoose = null; xBk = null; xForm = null;
    markSel(id);
    paintSel();
  }
  const placeAt = () => { const at = {}; (tripData.places || []).forEach(x => { if (x.lat != null) at[x.name] = x; }); return at; };

  /* Map of the picked phase's stops, right of the card, with the rest of the trip as muted lines. One Mapbox GL map,
     kept across renders and redrawn when the stops change; a still image without GL (no WebGL, or the tests).
     Selecting a day zooms to its stop and shows the stop's ideas: lettered markers around it and a card to add them. */
  const pmap = { el: null, gl: null, mb: null, key: null, still: false, marks: [], deco: [], bounds: null, zoomed: false, card: null, tag: null };
  function phaseMap(p, stops) {
    if (!p) return h('div', { class: 'pmap empty' }, h('span', { class: 'muted' }, 'Add a stop to see it on the map.'));
    const at = placeAt(), L = currentLayout();
    // each point carries how you get there, read from its stop's first day ("Fly from …", "Hike from …")
    const p0 = LAYOUT.startIdx(L, L.phases.indexOf(p));
    const pts = []; stops.forEach(s => { const x = at[s.place], last = pts[pts.length - 1];
      if (x && last && last.place === s.place) last.n += s.n;   // the same place twice in a row is one pin
      else if (x) pts.push({ place: s.place, lat: x.lat, lng: x.lng, mode: legMode(p.days[s.start] && p.days[s.start].plan), a0: p0 + s.start, n: s.n }); });
    // what's done at each place this phase, for the map's activity icons (a day hike draws a loop)
    pts.forEach(x => { const lines = []; stops.forEach(s => { if (s.place === x.place) for (let j = s.start; j < s.start + s.n; j++) lines.push(p.days[j].plan); }); x.acts = actsOf(lines); });
    if (!pts.length) return h('div', { class: 'pmap empty' }, h('span', { class: 'muted' }, stops.length ? 'These stops aren’t on the map yet.' : 'Add a stop to see it on the map.'));
    // the whole trip in order, to draw the other phases (and the legs into and out of this one) muted
    const all = []; L.phases.forEach((q, i) => LAYOUT.stopsOf(q).forEach(s => { const x = at[s.place]; if (x && !(all.length && all[all.length - 1].place === s.place)) all.push({ i, place: s.place, lat: x.lat, lng: x.lng, mode: legMode(q.days[s.start] && q.days[s.start].plan) }); }));
    const key = p.id + '|' + p.colour + '|' + pts.map(x => x.place).join('>') + '|' + all.map(x => x.i + x.place + x.mode).join('>') + '|' + pts.map(x => x.acts.join(',')).join('>');
    if (!pmap.el) {
      pmap.el = h('div', { class: 'pmap-in', role: 'img' });
      pmap.tag = h('span', { class: 'pmap-tag' });
      pmap.card = h('div', { class: 'pmi hidden', role: 'region' });
      pmap.panel = h('div', { class: 'pmap-panel' });
    }
    pmap.el.setAttribute('aria-label', 'Map of the stops in this phase: ' + pts.map(x => x.place).join(', '));
    pmap.phaseTag = LAYOUT.nameOf(L, curPhase);
    pmap.nStops = stops.length;
    const box = pmap.box = h('div', { class: 'pmap' + (selInfo() ? ' wp' : '') }, pmap.el, pmap.tag, pmap.panel);
    const bounds = () => { let a = [180, 90], b = [-180, -90]; pts.forEach(x => { a = [Math.min(a[0], x.lng), Math.min(a[1], x.lat)]; b = [Math.max(b[0], x.lng), Math.max(b[1], x.lat)]; });
      if (a[0] === b[0] && a[1] === b[1]) { a = [a[0] - 1, a[1] - 1]; b = [b[0] + 1, b[1] + 1]; } return [a, b]; };
    pmap.bounds = bounds();
    if (pmap.key === key) { if (pmap.gl) setTimeout(() => pmap.gl.resize(), 0); setTimeout(paintSel, 0); return box; }
    pmap.key = key; pmap.zoomed = false;
    const colour = LAYOUT.pairOf(p.colour).dark;
    const still = () => { const url = PLACES.staticMap(pts.map(x => Object.assign({ colour }, x)), 380, 560, { curve: true });
      pmap.el.replaceChildren(url ? h('img', { class: 'pmap-img', src: url, alt: '' }) : ''); };
    const line = (a, b) => ({ type: 'Feature', properties: { mode: b.mode }, geometry: { type: 'LineString', coordinates: PLACES.curved([a, b]).map(c => [c[1], c[0]]) } });
    const data = () => ({
      legs: { type: 'FeatureCollection', features: pts.slice(1).map((x, k) => line(pts[k], x)) },
      other: { type: 'FeatureCollection', features: all.slice(1).map((x, k) => (all[k].i === curPhase && x.i === curPhase) || all[k].place === x.place ? null : line(all[k], x)).filter(Boolean)
        .concat(all.filter(x => x.i !== curPhase).map(x => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [x.lng, x.lat] } }))) },
      pins: { type: 'FeatureCollection', features: pts.map((x, k) => ({ type: 'Feature', properties: { n: String(k + 1), name: x.place }, geometry: { type: 'Point', coordinates: [x.lng, x.lat] } })) }
    });
    setTimeout(paintSel, 0);
    if (pmap.still) { still(); return box; }
    loadGL().then(mb => {
      pmap.mb = mb;
      const paint = m => { const d = data(); m.getSource('legs').setData(d.legs); m.getSource('pins').setData(d.pins); m.getSource('other').setData(d.other);
        setLegColour(m, 'legs', colour); stopPins(mb, m);
        m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.resize();   // the box's size now, before fitting to it
        if (!selInfo()) m.fitBounds(pmap.bounds, { padding: mapPad(), maxZoom: 9, duration: pmap.drawn ? 500 : 0 });
        deco(m); pmap.drawn = true; paintSel(); };
      // each stop: a pin in the phase's colour, its name and its dates ("Jan 4–7"), or its nights on a trip without dates
      const stopPins = (mb, m) => { (pmap.pins || []).forEach(x => x.remove());
        const when = x => { if (!tripData.trip.start_date) return 'Day ' + (x.a0 + 1) + '–' + (x.a0 + x.n + 1);   // no dates yet: the days, arrival to leaving, like "Jan 4–7"
          const a = LAYOUT.dateAt(tripData.trip.start_date, x.a0), b = LAYOUT.dateAt(tripData.trip.start_date, x.a0 + x.n);
          return a.slice(0, 7) === b.slice(0, 7) ? md(a) + '–' + +b.slice(8) : md(a) + ' – ' + md(b); };
        pmap.pins = pts.map(x => new mb.Marker({ element: h('div', { class: 'pmk-stop', style: { '--pc': colour }, title: x.place },
            h('span', { class: 'pmk-pin', 'aria-hidden': 'true', html: '<svg viewBox="0 0 28 36" width="28" height="36"><path d="M14 35C14 35 26 21.5 26 13A12 12 0 0 0 2 13C2 21.5 14 35 14 35Z" fill="currentColor" stroke="#fff" stroke-width="2"/><circle cx="14" cy="13" r="4.5" fill="#fff"/></svg>' }),
            h('b', null, x.place), h('span', null, when(x))), anchor: 'top', offset: [0, -36] }).setLngLat([x.lng, x.lat]).addTo(m)); };
      const deco = m => { pmap.deco.forEach(x => x.remove()); const d = data();
        pmap.deco = mapDeco(mb, m, d.legs.features.map((f, k) => ({ coords: f.geometry.coordinates, mode: pts[k + 1].mode })), pts, colour); };
      if (pmap.gl) { if (pmap.gl.loaded()) paint(pmap.gl); else pmap.gl.once('load', () => paint(pmap.gl)); setTimeout(() => pmap.gl.resize(), 0); return; }
      mb.accessToken = CFG.mapboxToken;
      const m = pmap.gl = new mb.Map({ container: pmap.el, style: CFG.bigMapStyle || CFG.mapStyle || 'mapbox://styles/mapbox/light-v11', bounds: pmap.bounds, fitBoundsOptions: { padding: mapPad(), maxZoom: 9 },
        dragRotate: false, pitchWithRotate: false, cooperativeGestures: true, attributionControl: false });
      m.addControl(new mb.NavigationControl({ showCompass: false }), 'top-right');
      m.addControl(new mb.AttributionControl({ compact: true }), 'bottom-right');
      if (window.ResizeObserver) new ResizeObserver(() => m.resize()).observe(pmap.el);
      m.on('load', () => {
        if (!CFG.bigMapStyle) warmMap(m);   // a style made in Mapbox Studio is shown as designed
        const d = data();
        m.addSource('other', { type: 'geojson', data: d.other }); m.addSource('legs', { type: 'geojson', data: d.legs }); m.addSource('pins', { type: 'geojson', data: d.pins });
        addLegLayers(m, 'other', 'other', '#B9C4CC', 2);
        m.addLayer({ id: 'other-dots', type: 'circle', source: 'other', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#B9C4CC' } });
        addLegLayers(m, 'legs', 'legs', colour, 2.5);
        stopPins(mb, m); deco(m); pmap.drawn = true; m.resize(); paintSel();
      });
    }).catch(e => { pmap.still = true; if (!/fake/.test(e.message || '')) console.warn('map', e); still(); });
    return box;
  }

  // Room the map keeps clear on its left for what sits over it: the folder with the list, and the open day's card.
  function mapPad(withCard) {
    const box = pmap.el && pmap.el.getBoundingClientRect(), over = [document.querySelector('.planner.fs .pfold')];   // the map's own box: only what lies over it pads it
    if (withCard) over.push(pmap.panel && pmap.panel.firstChild ? pmap.panel : null);
    let left = 0;
    if (box && box.width) over.forEach(el => { if (!el) return; const r = el.getBoundingClientRect(); if (r.width && r.top < box.bottom - 120 && r.right > box.left && r.right < box.right - 200) left = Math.max(left, r.right - box.left); });
    return { top: 70, bottom: 50, left: left + 50, right: 60 };
  }
  /* Every GL map gets the same base map: soft pastel land, water and parks, thin warm-white roads (mapstyle.js). */
  function warmMap(m) { if (window.SuitcaseMapStyle && !CFG.mapStyle) window.SuitcaseMapStyle.apply(m); }   // a Studio style (config mapStyle) is shown as designed   // the pastel atlas base map (mapstyle.js)


  // The map's label, its ideas card and markers, and its zoom, for the selected day (or the whole phase).
  /* "Find more" for a stop: For you (from the trip's saved interests) and Top visited. stop-ideas asks Claude once per
     place (shared cache), and the results are kept with the trip in stop_ideas, so opening them again costs nothing. */
  const CATS = { you: { label: 'For you', icon: '✦', sub: 'Picked from what you like' }, top: { label: 'Popular', icon: '★', sub: 'What most people see here' } };
  /* The ideas card's three lists, as words circled in ink like the other pickers (board I). */
  const SVG16 = d => '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>';
  const ITABS = [[null, 'Top pick', SVG16('M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z')],
    ['you', 'For you', SVG16('M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z')],
    ['top', 'Popular', SVG16('M12 21c-3.9 0-7-2.8-7-6.5 0-3 2-5 3.5-6.5.3 1.6 1.2 2.7 2.5 3 0-3.5 1.5-6.5 4-8 .2 3 1.7 4.8 3.2 6.6C19.4 11.1 19 12.6 19 14.5c0 3.7-3.1 6.5-7 6.5z')]];
  /* Each idea gets a sticker for its kind, read from its words (first match wins: a night market is food, not shopping). */
  const IKIND = [['religious', /temple|monaster|mosque|church|cathedral|shrine|pagoda|buddha|chapel|abbey|gompa|stupa/i],
    ['museum', /museum|mus[eé]e|cultural cent|ruin|\bfort|palace|histor|gallery|castle|archae|mausoleum|tomb|terracotta|citadel|old town/i],
    ['food', /food|\beat|restaurant|caf[eé]|noodle|dumpling|tasting|winery|wine|brewer|bakery|night market|dinner|lunch|breakfast|tea ?house|skewer/i],
    ['market', /market|bazaar|shop|souk/i],
    ['boat', /boat|cruise|kayak|ferry|\blake|river|fjord|sail|canoe|raft/i],
    ['hike', /hike|hiking|trek|trail|\bwalks?\b|climb|canyon|glacier|summit|scramble/i],
    ['viewpoint', /view|lookout|mirador|sunset|sunrise|panoram|landform|overlook|rainbow mountain/i],
    ['nature', /park|wildlife|wetland|bird|forest|garden|nature|reserve|beach|dune|hot spring|cave/i],
    ['tour', /tour|\bride|class|lesson|horse|bike|cycling|\bshow|festival|day trip/i]];
  const ideaKind = t => (IKIND.find(x => x[1].test(t)) || ['general'])[0];
  const IICON = k => 'icons/ideas/' + k + '.svg?v=3';   // bump when the sticker files change, so browsers don't keep the old ones
  // a sticker: its off-white cut-out edge, and the icon on top painted in the phase colour (or --ic)
  const stk = (k, cls, ic) => h('span', { class: 'stk' + (cls ? ' ' + cls : ''), 'data-kind': k, style: Object.assign({ '--ico': 'url("icons/ideas/' + k + '-ico.svg?v=3")' }, ic ? { '--ic': ic } : {}) },
    h('img', { src: 'icons/ideas/' + k + '-cut.svg?v=3', alt: '' }), h('span', { class: 'stk-i' }));
  const ICLOCK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const IPLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  const IMINUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/></svg>';
  const REC = x => !x.source || x.source === 'route' || x.source === 'mine' || x.source === 'claude';
  const prefLabels = () => { const p = tripData.trip.prefs || {}; const out = (p.loves || []).slice();
    fitList(p.fitness).filter(x => /hike|trek|adventure/.test(x)).forEach(x => out.push(x));
    return out.map(x => String(x).toLowerCase()).filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 8); };
  // how active: one or more, kept as "day hikes, multi-day treks" (a trip made with one keeps working)
  const fitList = v => (Array.isArray(v) ? v : String(v || '').split(/\s*,\s*/)).map(x => String(x).trim().toLowerCase()).filter(Boolean);
  /* For trips made before interests were saved (or without any): pick them here, once for the whole trip. */
  let prefDraft = null;
  function prefPicker() {
    const p = tripData.trip.prefs || {};
    if (!prefDraft) prefDraft = { loves: (p.loves || []).slice(), fit: fitList(p.fitness) };
    const NTF = window.SuitcaseNewTrip.FORM;
    // interests: plain words, the chosen ones circled in ink (board I2)
    const chip = (on, label, fn) => h('button', { type: 'button', class: 'xf-opt pmi-opt' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn }, steady(label), ringFor('pm:' + label, on));
    const save = async () => {
      const prefs = Object.assign({}, p, { loves: prefDraft.loves, fitness: prefDraft.fit.join(', ') || null });
      const { error } = await sb.from('trips').update({ prefs }).eq('id', tripData.trip.id);
      if (error) { console.warn('preferences not saved', error.message); }   // still used for this visit
      tripData.trip.prefs = prefs; prefDraft = null; paintSel();
    };
    const n = prefDraft.loves.length + prefDraft.fit.length;
    const any = prefDraft.loves.length || prefDraft.fit.some(x => /hike|trek|adventure/.test(x));
    // how active: ticked by hand, more than one if you like
    const tick = label => { const v = label.toLowerCase(), on = prefDraft.fit.includes(v);
      return h('label', { class: 'pmi-ck' }, h('input', { type: 'checkbox', checked: on, onchange: () => { const i = prefDraft.fit.indexOf(v); if (i < 0) prefDraft.fit.push(v); else prefDraft.fit.splice(i, 1); paintSel(); } }), label); };
    return [h('p', { class: 'pmi-intro' }, 'Choose a few things you enjoy. ', h('b', null, 'For you'), ' will suggest ideas to match at every stop on this trip.'),
      h('div', { class: 'pmi-psec' }, 'Interests'),
      h('div', { class: 'pmi-prefs', role: 'group', 'aria-label': 'Interests' }, ...NTF.loves.map(x => chip(prefDraft.loves.includes(x), x, () => { const i = prefDraft.loves.indexOf(x); if (i < 0) prefDraft.loves.push(x); else prefDraft.loves.splice(i, 1); paintSel(); }))),
      h('div', { class: 'pmi-psec' }, 'How active'),
      h('div', { class: 'pmi-chk', role: 'group', 'aria-label': 'How active' }, ...NTF.fitness.map(tick)),
      h('div', { class: 'pmi-pfoot' }, h('span', { class: 'pmi-pcount', 'aria-live': 'polite' }, n ? n + ' picked' : 'Nothing picked yet'),
        h('button', { class: 'pmi-pgo', disabled: !any, onclick: save }, 'Show ideas for me'))];
  }
  let selCat = null;            // the open "Find more" list (you / top), or null for the card's top view
  const moreBusy = {}, moreErr = {};
  async function findMore(S, cat) {
    const k = S.s.place + '|' + cat; if (moreBusy[k]) return;
    moreBusy[k] = true; delete moreErr[k]; paintSel();
    const at = placeAt()[S.s.place] || {}, d0 = LAYOUT.dateAt(tripData.trip.start_date, S.st + S.s.start);
    const have = ideasFor(S.s.place, S.p.id).map(x => x.text);
    const { data, error } = await sb.functions.invoke('stop-ideas', { body: { kind: cat, place: S.s.place, country: at.country || '', lat: at.lat != null ? at.lat : null, lng: at.lng != null ? at.lng : null, month: d0 ? +d0.slice(5, 7) - 1 : null, prefs: cat === 'you' ? prefLabels() : [], have } });
    delete moreBusy[k];
    if (error || !data || !Array.isArray(data.ideas)) {
      let m = 'Couldn’t find ideas just now. Try again in a minute.';
      try { const j = error && error.context && await error.context.json(); if (j && j.error) m = j.error; } catch (e) { /* keep the plain message */ }
      moreErr[k] = m; paintSel(); return;
    }
    const seen = new Set(have.map(normIdea));
    const rows = data.ideas.filter(x => x && x.title && !seen.has(normIdea(x.title)) && seen.add(normIdea(x.title))).map((x, i) => ({ trip_id: tripData.trip.id, place: S.s.place, text: x.title.slice(0, 300),
      note: x.note ? x.note.slice(0, 300) : null, len: x.len ? x.len.slice(0, 40) : null, reason: x.because ? ('You like ' + x.because).slice(0, 80) : null, source: cat, sort: 1000 + i, where_name: x.where ? String(x.where).slice(0, 120) : null, phase_id: S.p.id }));
    if (rows.length) {
      let ins = await sb.from('stop_ideas').insert(rows).select();
      if (ins.error && /where_name|phase_id/.test(ins.error.message || '')) ins = await sb.from('stop_ideas').insert(rows.map(x => { const c = Object.assign({}, x); delete c.where_name; delete c.phase_id; return c; })).select();   // before migration 007
      if (ins.error) { console.warn('ideas not saved', ins.error.message); rows.forEach((x, i) => { x.id = 'tmp-' + cat + '-' + Date.now() + '-' + i; }); }   // still shown this time
      (tripData.ideas = tripData.ideas || []).push(...(ins.error ? rows : ins.data));
    } else moreErr[k] = 'Nothing new turned up for ' + S.s.place + '.';
    paintSel();
  }

  // The map's label, its ideas card and markers, and its zoom, for the selected day (or the whole phase).
  /* Where each idea is: its place name (or, without one, its title) looked up near the stop. Only a match within 40 km
     (25 km by title) counts; the rest stay in the list without a pin. Saved with the idea (migration 007), so it's looked up once. */
  const geoBusy = {};
  async function placeIdeas(place) {
    const at = placeAt()[place]; if (!at || geoBusy[place]) return;
    const todo = ideasFor(place).filter(x => x.lat == null && !x.geo_tried); if (!todo.length) return;
    geoBusy[place] = true;
    for (const x of todo) {
      const q = x.where_name || ideaParts(x.text).title;
      const hit = await PLACES.findNear(q, at, x.where_name ? 40 : 25);
      x.geo_tried = true; if (hit) { x.lat = hit.lat; x.lng = hit.lng; }
      if (!String(x.id).startsWith('tmp-')) sb.from('stop_ideas').update({ lat: x.lat == null ? null : x.lat, lng: x.lng == null ? null : x.lng, geo_tried: true }).eq('id', x.id)
        .then(u => { if (u && u.error && !/geo_tried|lat|column/.test(u.error.message || '')) console.warn('idea place not saved', u.error.message); });
    }
    delete geoBusy[place];
    const S2 = selInfo(); if (S2 && S2.s.place === place) paintSel();
  }

  function paintSel() {
    if (!pmap.panel || !pmap.panel.isConnected) return;
    const S = selInfo(), all = S ? ideasFor(S.s.place, S.p.id) : [];
    const rec = all.filter(REC).slice(0, 6), cats = S ? ['you', 'top'] : [];
    if (S) setTimeout(() => placeIdeas(S.s.place), 0);
    if (selCat && !cats.includes(selCat)) selCat = null;
    if (S && !rec.length && !selCat) selCat = 'top';   // no ideas from the route here: no Top pick, Popular opens instead
    const whole = closeDay;
    // a day open: the pill on the map goes back to the whole phase (hidden while the stop's location is being edited)
    pmap.tag.replaceChildren(S ? h('button', { class: 'dp-crumb', onclick: whole }, '‹ ' + pmap.phaseTag + ' · whole phase') : pmap.phaseTag + ' · ' + plural(pmap.nStops, 'stop'));
    pmap.tag.classList.toggle('back', !!S); pmap.tag.hidden = !!(S && locEdit);
    let rows = [];
    if (S) {
      const day = S.p.days[S.j], mine = planParts(day.plan), dn = selDayName(S.st + S.j);
      let pin = 0;   // letters go to ideas with a place on the map, in list order
      const row = (x, k, onMap) => {
        const pinned = x.lat != null && x.lng != null;
        const n = normIdea(x.text), here = mine.includes(n), other = [];
        for (let jj = S.s.start; jj < S.s.start + S.s.n; jj++) if (jj !== S.j && planParts(S.p.days[jj].plan).includes(n)) other.push(selDayName(S.st + jj));
        const parts = x.note || x.len ? { title: x.text, why: x.note || '', len: x.len || '' } : ideaParts(x.text);
        return Object.assign({ id: x.id, kind: ideaKind(parts.title + ' ' + (parts.why || '')), text: x.text, lat: pinned ? x.lat : null, lng: pinned ? x.lng : null, letter: pinned ? 'ABCDEFGHIJ'[pin++] : '•', reason: x.reason || '', here, other, st: here ? 'here' : other.length ? 'else' : 'new',
          status: here ? 'In ' + dn : other.length ? 'Planned on ' + other.join(', ') : '' }, parts);
      };
      rows = rec.map((x, k) => row(x, k, true));
      // no ideas from the route for this stop: Top visited stands in (fetched once, shared by place, then kept with the trip)
      const fill = !rows.length && !selCat ? 'top' : null;
      const more = selCat || fill ? all.filter(x => x.source === (selCat || fill)).map((x, k) => row(x, k, false)) : [];
      pmap.morePins = more;   // an open Find more list pins its ideas too
      const add = x => { const cur = tripData.days.find(d => d.id === day.id) || day; if (planParts(cur.plan).includes(normIdea(x.text))) return;   // a double click adds it once
        setDayPlan(day.id, cur.plan ? cur.plan + ' · ' + x.text : x.text); };
      const remove = x => setDayPlan(day.id, String(day.plan || '').split(' · ').filter(t => normIdea(t) !== normIdea(x.text)).join(' · '));
      // why a For you idea is here, on the line above its name: "Day Hikes Picked For You"
      const forYou = r => { const k = String(r || '').replace(/^you like\s+/i, '').trim(); return k ? (k + ' picked for you').replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase()) : ''; };
      const pick = x => { selIdea = selIdea === x.id ? null : x.id; paintSel(); };
      const tag = x => x.reason ? h('span', { class: 'pmi-rs' }, h('span', { 'aria-hidden': 'true' }, '✦ '), x.reason) : null;
      const shut = h('button', { class: 'sf-x pmi-x', 'aria-label': 'Close ideas', onclick: () => { ideasOpen = false; selIdea = null; selCat = null; paintSel(); } }, '×');
      const gmaps = x => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(x.title + ', ' + S.s.place);
      const fallback = !rows.length && !selCat;
      const sub = selCat ? CATS[selCat].sub : fallback ? 'Most visited here' : 'Recommended from your route';
      const tabs = h('div', { class: 'pmi-tabs', role: 'group', 'aria-label': 'Which ideas to show' }, ...ITABS.filter(([c]) => c || rows.length).map(([c, t, ic]) => h('button', { type: 'button', class: 'xf-opt pmi-opt pmi-tab' + (selCat === c ? ' on' : ''), 'aria-pressed': String(selCat === c),
        title: c === 'you' && prefLabels().length ? 'From what you said you like: ' + prefLabels().join(', ') : '',
        onclick: () => { if (selCat === c) return; selCat = c; selIdea = null; paintSel(); } }, h('span', { class: 'pmi-ti', 'aria-hidden': 'true', html: ic }), steady(t), ringFor('itab:' + (c || 'rec'), selCat === c))));
      const head = [h('div', { class: 'pmi-h' }, h('span', { class: 'pmi-ht' }, 'Ideas for ' + dn + ' · ' + S.s.place), shut),
        h('div', { class: 'fc-t' }, h('h3', null, S.s.place)), tabs, h('div', { class: 'pmi-sub' }, sub)];   // the place, the lists, then where this list comes from
      // the whole idea picks it, except its two buttons
      const card = x => h('div', { class: 'pmi-r idea ' + x.st + (selIdea === x.id ? ' on' : ''), 'data-id': x.id, onclick: e => { if (!e.target.closest('.pmi-acts, .pmi-t, .pmi-n')) pick(x); } },
        h('button', { type: 'button', class: 'pmi-n', tabindex: '-1', 'aria-hidden': 'true', onclick: () => pick(x) }, stk(x.kind, 'pmi-stk')),
        h('div', { class: 'pmi-c' },
          x.status || x.reason ? h('em', { class: 'pmi-st' }, [x.status, forYou(x.reason)].filter(Boolean).join(' • ')) : null,
          h('button', { type: 'button', class: 'pmi-t', 'aria-pressed': String(selIdea === x.id), onclick: () => pick(x) }, x.title),
          x.why ? h('span', { class: 'pmi-w' }, x.why) : null,
          x.len ? h('small', { class: 'pmi-dur' }, h('span', { 'aria-hidden': 'true', html: ICLOCK }), x.len) : null,
          h('div', { class: 'pmi-acts' },
            h('a', { class: 'pmi-gm', href: gmaps(x), target: '_blank', rel: 'noopener', 'aria-label': 'See reviews of ' + x.title + ' on Google Maps' }, 'See Reviews'),
            h('button', { type: 'button', class: 'pmi-add' + (x.here ? ' in' : ''), 'aria-label': (x.here ? 'Remove ' + x.title + ' from ' : 'Add ' + x.title + (x.other.length ? ' to ' : ' to ')) + dn,
              onclick: e => { e.stopPropagation(); if (x.here) remove(x); else add(x); } }, h('span', { 'aria-hidden': 'true', html: x.here ? IMINUS : IPLUS }), x.here ? 'Remove from Plan' : 'Add to Plan'))));
      const tbl = xs => h('div', { class: 'pmi-tbl' }, ...xs.map(card));
      let kids;
      if (selCat === 'you' && !prefLabels().length) kids = [...head, ...prefPicker()];
      else if (selCat) {
        const k = S.s.place + '|' + selCat, busy = moreBusy[k], err = moreErr[k];
        if (!more.length && !busy && !err) setTimeout(() => findMore(S, selCat), 0);   // first time this list is opened for this stop
        kids = [...head,
          more.length ? tbl(more) : null,
          busy || (!more.length && !err) ? h('p', { class: 'pmi-why muted', role: 'status' }, 'Finding ideas…') : null,
          err ? h('p', { class: 'pmi-why', role: 'alert' }, err + ' ', h('button', { class: 'pmi-back', onclick: () => { delete moreErr[k]; findMore(S, selCat); } }, 'Try again')) : null];
      } else {
        const fk = S.s.place + '|top', fBusy = fill && moreBusy[fk], fErr = fill && moreErr[fk];
        if (fill && !more.length && !fBusy && !fErr) setTimeout(() => findMore(S, 'top'), 0);
        kids = [...head,
          (rows.length ? rows : more).length ? tbl(rows.length ? rows : more) : null,
          !rows.length && (fBusy || (!more.length && !fErr)) ? h('p', { class: 'pmi-why muted', role: 'status' }, 'Finding ideas…') : null,
          !rows.length && fErr ? h('p', { class: 'pmi-why', role: 'alert' }, fErr + ' ', h('button', { class: 'pmi-back', onclick: () => { delete moreErr[fk]; findMore(S, 'top'); } }, 'Try again')) : null];
      }
      pmap.card.replaceChildren(...kids.filter(Boolean));   // replaceChildren would print a null
      pmap.card.setAttribute('aria-label', 'Ideas for ' + dn + ' in ' + S.s.place);
      pmap.card.classList.remove('hidden');
      // the day's card sits on the map, beside the list; it keeps its scroll when it's redrawn
      const oldCard = pmap.panel.querySelector('.dp-card'), sc = oldCard ? oldCard.scrollTop : 0, same = pmap.panel.dataset.day === S.p.days[S.j].id;
      pmap.panel.replaceChildren(dayPanel(S)); pmap.panel.dataset.day = S.p.days[S.j].id;
      const newCard = pmap.panel.querySelector('.dp-card'); if (newCard && same) newCard.scrollTop = sc;
      if (pmap.box) pmap.box.classList.add('wp');
    } else { pmap.card.classList.add('hidden'); pmap.card.replaceChildren(); pmap.morePins = []; pmap.panel.replaceChildren(); delete pmap.panel.dataset.day; if (pmap.box) pmap.box.classList.remove('wp'); }
    const pv = document.querySelector('.planner.fs'); if (pv) pv.classList.toggle('dayopen', !!S);
    if (pmap.gl) pmap.gl.resize();   // the map's box narrows beside an open day: size it before moving the camera, so it centres in what shows
    camera(S, rows);
  }
  function camera(S, rows) {
    const m = pmap.gl; if (!m || !m.loaded() || !pmap.mb) return;
    pmap.marks.forEach(x => x.remove()); pmap.marks = [];
    const pt = S && placeAt()[S.s.place];
    if (!pt) {
      ideaGo(m, null);
      pmap.el.classList.remove('zoomed');
      if (pmap.zoomed) { pmap.zoomed = false; m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.fitBounds(pmap.bounds, { padding: mapPad(), maxZoom: 9, duration: 500 }); }
      return;
    }
    pmap.zoomed = true; pmap.el.classList.toggle('zoomed', rows.length > 0);
    // the stop and its pinned ideas fit in the top part of the map, above the ideas card
    // idea stickers only while the ideas are open (See ideas); the stay's home sticker always
    const pins = ideasOpen || selIdea ? rows.concat(pmap.morePins || []).filter(x => x.lat != null) : [];
    // where you sleep at this stop: booked stays with a place on the map, and the one being filled in
    const hotels = stopStays(S).filter(x => x.status === 'booked' && x.lat != null).map(x => ({ lat: x.lat, lng: x.lng, title: x.name }));
    if (stayForm && stayForm.lat != null && stayForm.day === selDay) hotels.push({ lat: stayForm.lat, lng: stayForm.lng, title: stayForm.name || 'Your stay' });
    const fit = pins.concat(hotels);
    const pad = mapPad(true);   // the folder and the day's card cover the left of the map
    const picked = pins.find(x => x.id === selIdea), home = picked && hotels[0];
    if (picked && home) {   // a picked idea with a stay: the stay, the idea and the line between them, centred
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      m.fitBounds([[Math.min(home.lng, picked.lng), Math.min(home.lat, picked.lat)], [Math.max(home.lng, picked.lng), Math.max(home.lat, picked.lat)]], { padding: pad, maxZoom: 14, duration: 600 });
    } else if (picked) {    // a picked idea alone: centred, no further out than now
      m.easeTo({ center: [picked.lng, picked.lat], zoom: Math.max(m.getZoom(), 12), padding: pad, duration: 600 });
    } else if (fit.length) {
      let a = [pt.lng, pt.lat], b = [pt.lng, pt.lat];
      fit.forEach(x => { a = [Math.min(a[0], x.lng), Math.min(a[1], x.lat)]; b = [Math.max(b[0], x.lng), Math.max(b[1], x.lat)]; });
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      m.fitBounds([a, b], { padding: pad, maxZoom: 12, duration: 600 });
    } else m.easeTo({ center: [pt.lng, pt.lat], zoom: 11, padding: pad, duration: 600 });
    // ideas as their stickers, the name underneath; the picked one larger, the rest faded
    pins.forEach(x => {
      const on = !!picked && picked.id === x.id;
      const el = h('button', { class: 'pmk-i ' + x.st + (on ? ' on' : picked ? ' dim' : ''), title: x.title, 'aria-label': 'Idea: ' + x.title + (x.status ? ' (' + x.status + ')' : ''), 'aria-pressed': String(on),
        onclick: e => { e.stopPropagation(); selIdea = selIdea === x.id ? null : x.id; paintSel(); } }, stk(x.kind), h('b', null, x.title));
      pmap.marks.push(new pmap.mb.Marker({ element: el, anchor: 'top', offset: [0, on ? -29 : -23] }).setLngLat([x.lng, x.lat]).addTo(m));
    });
    // where you sleep: the home sticker
    hotels.forEach(x => pmap.marks.push(new pmap.mb.Marker({ element: h('span', { class: 'pmk-i pmk-home', title: x.title, role: 'img', 'aria-label': 'Stay: ' + x.title }, stk('home', '', '#2B2B23'), h('b', null, x.title)),
      anchor: 'top', offset: [0, -25] }).setLngLat([x.lng, x.lat]).addTo(m)));
    // a picked idea and a stay with a place: a dotted line between them, and a rough drive time
    ideaGo(m, home ? [home, picked] : null);
    if (home) {
      const R = Math.PI / 180, dLat = (picked.lat - home.lat) * R, dLng = (picked.lng - home.lng) * R;
      const km = 6371 * 2 * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(home.lat * R) * Math.cos(picked.lat * R) * Math.sin(dLng / 2) ** 2)) * 1.3;   // roads wind: about a third longer than straight
      const mn = Math.max(5, Math.round(km / 50 * 60 / 5) * 5);   // about 50 km/h door to door
      const t = (mn < 60 ? mn + ' min' : Math.floor(mn / 60) + ' h' + (mn % 60 ? ' ' + (mn % 60) + ' min' : '')) + ' by car';
      pmap.marks.push(new pmap.mb.Marker({ element: h('span', { class: 'pmk-go', title: 'A rough guess from the distance' }, t) }).setLngLat([(home.lng + picked.lng) / 2, (home.lat + picked.lat) / 2]).addTo(m));
    }
  }


  // the dotted line from your stay to the picked idea (a map layer, so it sits under the stickers)
  function ideaGo(m, ab) {
    const data = ab ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ab.map(x => [x.lng, x.lat]) } } : { type: 'FeatureCollection', features: [] };
    const src = m.getSource && m.getSource('idea-go');
    if (src) { src.setData(data); return; }
    if (!ab || !m.isStyleLoaded || !m.isStyleLoaded()) return;
    m.addSource('idea-go', { type: 'geojson', data });
    m.addLayer({ id: 'idea-go', type: 'line', source: 'idea-go', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#333333', 'line-width': 2.5, 'line-dasharray': [0, 2.2] } });
  }

  /* ───────────── The day panel ("5b" A on the canvas) ─────────────
     Picking a day opens its details where the map was; the map shrinks to a strip on top, zoomed to the stop.
     Plan (fixed times from bookings, then your lines), ideas on demand, where you sleep, how you get around, notes.
     Stays and transfers are pinned to a day (day_id), so they work before the trip has dates. */
  let ideasOpen = false;     // the ideas card under the plan is open
  let bkMenu = false;        // the "Book a stay" menu is open
  let stayForm = null;       // the stay being added or edited (see stayFormFor)
  let rngOpen = false, rngPick = null, rngMo = 0;   // the stay's date calendar, its first click, and months moved from the one it opened on
  const BED = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 15h18M7 10V7h4v3"/></svg>';
  const LOCK = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const RING = '<svg class="sf-ring" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M14 9C34 2 80 2 93 13C103 22 90 35 55 37C22 39 3 32 4 21C5 11 30 5 58 5C78 5 90 8 95 12"/><path pathLength="1" d="M10 13C24 4 72 1 90 11C99 18 94 31 62 35C30 38 8 33 6 24"/></svg>';   // the hand-drawn ink circle round a chosen word
  // the ring draws itself once when a word is chosen; repaints after that show it already drawn
  const ringDrawn = new Map();   // key → when it was chosen; a repaint mid-stroke carries on from where it was
  const ringFor = (key, on) => { if (!on) { ringDrawn.delete(key); return null; } if (!ringDrawn.has(key)) ringDrawn.set(key, Date.now());
    const t = Date.now() - ringDrawn.get(key);
    return t < 400 ? h('span', { class: 'sf-rw draw', style: '--rd:-' + t + 'ms', html: RING }) : h('span', { class: 'sf-rw', html: RING }); };
  // a label that keeps its bold width, so choosing a word never shifts the others
  const steady = t => h('span', { class: 'sf-st', 'data-t': t }, t);
  const KSHORT = { site: 'Booking site', rental: 'Rental', direct: 'Direct', camping: 'Camping', other: 'Other' };
  const KINDS = [['site', 'Booking site'], ['rental', 'Home rental'], ['direct', 'Direct with the hotel'], ['camping', 'Camping'], ['other', 'Other']];
  const BOOK_SITES = ['Booking.com', 'Hostelworld', 'Agoda', 'Expedia', 'Hotels.com', 'Trip.com', 'Other site'];
  const RENT_SITES = ['Airbnb', 'VRBO', 'Other'];
  const MODES = [['train', 'Train'], ['bus', 'Bus'], ['drive', 'Shared taxi'], ['drive', '4WD'], ['fly', 'Flight'], ['boat', 'Ferry']];
  const hm5 = t => (t ? String(t).slice(0, 5) : '');
  // prices: one currency per trip, CA$ for now
  const CUR = 'CA$';
  const money = n => CUR + ' ' + Number(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const priceOf = v => { const n = parseFloat(String(v || '').replace(/[^0-9.]/g, '')); return isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 100) / 100 : null; };
  const priceIn = (cls, v) => h('input', { class: 'sf-in ' + cls, value: v || '', placeholder: '0', inputmode: 'decimal', 'aria-label': 'Price in ' + CUR });
  const codeOf = v => { const c = String(v || '').trim().toUpperCase(); return /^[A-Z0-9]{3,4}$/.test(c) ? c : null; };

  // the stop's days, and each stay at it as offsets into them (a stay pinned to a day outside this stop isn't here)
  function stopStays(S) {
    const ids = []; for (let j = S.s.start; j < S.s.start + S.s.n; j++) ids.push(S.p.days[j].id);
    return (tripData.stays || []).map(x => { const o = ids.indexOf(x.day_id); return o < 0 ? null : Object.assign({}, x, { off: o, n: Math.max(1, Math.min(x.nights || 1, ids.length - o)) }); })
      .filter(Boolean).sort((a, b) => a.off - b.off);
  }
  /* nights of a stop that no stay covers, when the stop has a booked stay: how many, the first, whether they're all at the end, the booking */
  function stayGap(S, stays) { return tailGap(stays, S.s.n); }
  // the nights after the stop's last booked stay that nothing covers: the booking ends before the stop does
  function tailGap(stays, n) {
    const bk = stays.filter(isBooked); if (!bk.length) return { n: 0 };
    const booked = bk[bk.length - 1], end = Math.max(...stays.map(x => x.off + x.n));
    if (end >= n || booked.off + booked.n < end) return { n: 0 };   // covered to the end, or something after the booking already
    return { n: n - end, first: end, atEnd: true, booked };
  }
  const gapRun = (stays, o, n) => { let e = o; while (e < n && !stayOn(stays, e)) e++; return Math.max(1, e - o); };
  const sticky = (head, text, btns) => h('div', { class: 'dp-sticky bk-warn', role: 'note' }, h('b', null, head), h('span', null, text), (btns || []).filter(Boolean).length ? h('span', { class: 'dp-fixes' }, ...btns.filter(Boolean)) : null);
  const stayOn = (list, o) => list.find(x => o >= x.off && o < x.off + x.n) || null;
  const dayDate = idx => LAYOUT.dateAt(tripData.trip.start_date, idx);
  const privFor = id => (tripData.priv || []).find(x => x.booking_type === 'stay' && x.booking_id === id) || {};

  // the transfer into a stop on its first day, from the route (the first day's plan says how: "Fly from …")
  function legInto(S) {
    if (S.j !== S.s.start) return null;
    let prev = null; const L = S.L;
    const stops = []; L.phases.forEach((q, i) => LAYOUT.stopsOf(q).forEach(s => { if (s.place) stops.push({ i, s, q }); }));
    const k = stops.findIndex(x => x.i === (S.i != null ? S.i : curPhase) && x.s.start === S.s.start);
    if (k > 0) prev = stops[k - 1].s.place;
    if (!prev || prev === S.s.place) return null;
    const plan = S.p.days[S.j].plan || '', mode = legMode(plan);
    return { from: prev, to: S.s.place, mode, label: (LEG_NAME[mode] || 'Travel') + ' · ' + prev + ' → ' + S.s.place };
  }
  const LEG_NAME = { fly: 'Flight', train: 'Train', bus: 'Bus', drive: 'Drive', boat: 'Ferry', hike: 'Hike', any: 'Travel' };
  const nextStopOf = S => { const L = S.L, all = []; L.phases.forEach((q, i) => LAYOUT.stopsOf(q).forEach(s => { if (s.place) all.push({ i, s }); }));
    const k = all.findIndex(x => x.i === curPhase && x.s.start === S.s.start); return k >= 0 && all[k + 1] ? all[k + 1].s.place : null; };

  /* Edit stop location: search for the place again (near it, in its country) or pick it on the map. The stop keeps its
     name; only its pin moves, so its days, map line and ideas follow. */
  let locEdit = null;   // { place, q, list, busy, drop }
  const PEN = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 9.5c0 4.5-6 9.5-6 9.5s-6-5-6-9.5a6 6 0 0 1 12 0z"/><circle cx="9" cy="9.5" r="2"/><path d="M14 22h8M19.2 13.8a1.4 1.4 0 0 1 2 2L15 22l-2.5.5.5-2.5z"/></svg>';   // a pin with a pencil: edit where the stop is
  function openLoc(S, pl) { locEdit = { place: S.s.place, q: S.s.place, list: null, busy: false, drop: false }; paintSel(); runLoc(pl); }
  async function runLoc(pl) {
    const L0 = locEdit; if (!L0) return;
    if (L0.list && L0.listQ === L0.q) return;   // the same words again: keep the list, and what's picked in it
    L0.busy = true; L0.sel = null;
    const near = pl && pl.lat != null ? pl : null, cc = PLACES.ccFor(pl && pl.country), q = L0.q;
    const list = await PLACES.search(q, near, cc);
    if (locEdit !== L0) return;
    L0.list = list; L0.listQ = q; L0.busy = false; paintSel();
  }
  /* Save a stop's new location. With a new name (the place picked, or a name typed for a dropped pin) the stop is renamed
     too: its days' location, the map's place, and its stays, transfers and ideas follow; its days and plans stay. */
  /* A stop's pin moved: ideas nobody has put into a day are dropped (they were for the old spot; asking again uses the new
     one), your own ideas stay, and the ideas that stay are pinned again near the new spot. */
  async function refreshIdeas(S, place) {
    const used = new Set(); for (let j = S.s.start; j < S.s.start + S.s.n; j++) planParts(S.p.days[j].plan).forEach(t => used.add(t));
    const mine = ideasFor(place, S.p.id), drop = mine.filter(x => x.source !== 'mine' && !used.has(normIdea(x.text))), keep = mine.filter(x => !drop.includes(x));
    const dropIds = drop.map(x => x.id).filter(id => !String(id).startsWith('tmp-')), keepIds = keep.map(x => x.id).filter(id => !String(id).startsWith('tmp-'));
    tripData.ideas = (tripData.ideas || []).filter(x => !drop.includes(x));
    keep.forEach(x => { x.lat = null; x.lng = null; x.geo_tried = false; });
    const jobs = [];
    if (dropIds.length) jobs.push(sb.from('stop_ideas').delete().in('id', dropIds));
    if (keepIds.length) jobs.push(sb.from('stop_ideas').update({ lat: null, lng: null, geo_tried: false }).in('id', keepIds));
    (await Promise.all(jobs)).forEach(x => { if (x && x.error) console.warn('ideas not refreshed', x.error.message); });
  }
  async function moveStop(S, pt, label, newName) {
    const place = S.s.place, name = String(newName || place).trim().slice(0, 120) || place, tid = tripData.trip.id;
    let L = null;
    if (name !== place) {
      L = currentLayout(); const p = L.phases[curPhase], stops = LAYOUT.stopsOf(p), k = stops.findIndex(x => x.start === S.s.start);
      const near = [stops[k - 1], stops[k + 1]].filter(Boolean);
      if (near.some(x => x.place === name)) { toast('The stop next to it is already called ' + name + '. Pick another name.', true); return; }
      for (let j = S.s.start; j < S.s.start + S.s.n; j++) p.days[j].location = name;
    }
    const row = { trip_id: tid, name, lat: +pt.lat, lng: +pt.lng, found_as: label || null, approx: false };
    const old = (tripData.places || []).find(x => x.name === place);
    const country = pt.country || (old && old.country); if (country) row.country = country;
    setSave('saving', 'Saving…');
    let r = await sb.from('places').upsert(row, { onConflict: 'trip_id,name' });
    if (r.error && /approx/.test(r.error.message || '')) { delete row.approx; r = await sb.from('places').upsert(row, { onConflict: 'trip_id,name' }); }
    if (r.error) { setSave('error', 'Not saved'); toast('Couldn’t move the stop: ' + errText(r.error), true); return; }
    const list = tripData.places || (tripData.places = []), cur = list.find(x => x.name === name);
    if (cur) Object.assign(cur, { lat: row.lat, lng: row.lng, found_as: row.found_as, approx: false, country: row.country || cur.country }); else list.push(Object.assign({}, row));
    locEdit = null; locPreview(null); pmap.key = null;
    if (pmap.box) pmap.box.classList.remove('drop', 'tall');
    await refreshIdeas(S, place);
    if (!L) { setSave('saved', 'All changes saved'); toast(place + ' moved on the map'); renderTrip('planner'); return; }
    // the rename: this stop's days, then what points at it by name
    const dayIds = S.p.days.slice(S.s.start, S.s.start + S.s.n).map(d => d.id);
    const allStops = []; currentLayout().phases.forEach(q => LAYOUT.stopsOf(q).forEach(x => { if (x.place) allStops.push({ x, q }); }));
    const k2 = allStops.findIndex(o => o.q.id === S.p.id && o.x.start === S.s.start), next = allStops[k2 + 1], nextDay = next ? next.q.days[next.x.start].id : null;
    const shared = allStops.filter(o => o.x.place === place).length > 1;   // the same place visited twice keeps its other visit's ideas
    const jobs = [sb.from('stays').update({ place: name }).eq('trip_id', tid).eq('place', place).in('day_id', dayIds),
      sb.from('transfers').update({ to_place: name }).eq('trip_id', tid).eq('to_place', place).in('day_id', dayIds)];
    if (nextDay) jobs.push(sb.from('transfers').update({ from_place: name }).eq('trip_id', tid).eq('from_place', place).eq('day_id', nextDay));
    if (!shared) jobs.push(sb.from('stop_ideas').update({ place: name }).eq('trip_id', tid).eq('place', place));
    commitLayout(L, place + ' is now ' + name, { noUndo: true });
    const res = await Promise.all(jobs); res.forEach(x => { if (x && x.error) console.warn('rename', x.error.message); });
    if (!shared) (tripData.ideas || []).forEach(x => { if (x.place === place) x.place = name; });
    await reloadBookings(); renderTrip('planner');
  }
  /* The place picked in Edit stop location, shown on the map as a pin of its own (the stop's pin stays where it is until Done),
     with the map moved so both are in view. null takes it away. */
  function locPreview(pt, from) {
    const m = pmap.gl, k = pt ? pt.lat + ',' + pt.lng : null;
    if (pmap.prevKey === k) return;
    if (pmap.preview) { pmap.preview.remove(); pmap.preview = null; }
    pmap.prevKey = k;
    if (!pt || !m || !pmap.mb) return;
    const el = h('div', { class: 'loc-newpin', 'aria-label': 'New location: ' + pt.name }, h('span', { class: 'loc-newtag' }, 'New'),
      svg('<svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 23s-8-6.5-8-13a8 8 0 0 1 16 0c0 6.5-8 13-8 13z" fill="#111" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg>'));
    pmap.preview = new pmap.mb.Marker({ element: el, anchor: 'bottom' }).setLngLat([pt.lng, pt.lat]).addTo(m);
    const far = from && from.lat != null && (Math.abs(from.lat - pt.lat) + Math.abs(from.lng - pt.lng)) > 0.002;
    if (far) m.fitBounds([[Math.min(from.lng, pt.lng), Math.min(from.lat, pt.lat)], [Math.max(from.lng, pt.lng), Math.max(from.lat, pt.lat)]], { padding: 70, maxZoom: 11, duration: 500 });
    else m.easeTo({ center: [pt.lng, pt.lat], zoom: Math.max(m.getZoom(), 10), duration: 500 });
  }
  function locPanel(S, pl) {
    const L0 = locEdit, cancel = () => { locEdit = null; locPreview(null); if (pmap.box) pmap.box.classList.remove('drop', 'tall'); pmap.key = null; paintSel(); };
    const pickName = x => x.coords ? S.s.place : x.name;   // typed coordinates keep the stop's name
    const sel = L0.sel != null && L0.list ? L0.list[L0.sel] : null;
    const done = () => sel ? moveStop(S, sel, [sel.name, sel.label].filter(Boolean).join(', '), pickName(sel)) : cancel();
    // as the other flows: an eyebrow with ×, the stop's name, the rows, and Done at the foot
    const head = h('div', { class: 'loc-top' }, h('span', { class: 'dp-bh' }, h('b', { class: 'dp-bn' }, 'Edit stop location'), h('button', { class: 'sf-x', 'aria-label': 'Close', onclick: cancel }, '×')),
      h('div', { class: 'fc-t' }, h('h3', null, S.s.place), h('div', { class: 'fc-s' }, pmap.phaseTag)));
    const foot = L0.drop ? null : h('div', { class: 'sf-acts loc-acts' }, h('span'), h('button', { class: 'btn primary loc-done', onclick: done }, 'Done'));
    if (pmap.box) { const was = pmap.box.classList.contains('tall'); pmap.box.classList.add('tall'); pmap.box.classList.toggle('drop', !!L0.drop);
      if (!was) setTimeout(() => { if (pmap.gl) { pmap.gl.resize(); if (pl && pl.lat != null) pmap.gl.jumpTo({ center: [pl.lng, pl.lat], zoom: Math.max(pmap.gl.getZoom(), 8) }); } }, 0); }   // a taller map while editing
    setTimeout(() => locPreview(L0.drop ? null : sel, pl), 0);
    if (L0.drop) {
      setTimeout(() => { if (pmap.gl && pl && pl.lat != null && !L0.centred) { L0.centred = true; pmap.gl.resize(); pmap.gl.jumpTo({ center: [pl.lng, pl.lat], zoom: Math.max(pmap.gl.getZoom(), 10) }); } }, 0);
      const dropHead = h('div', { class: 'loc-top' }, h('span', { class: 'dp-bh' }, h('button', { class: 'dp-ib loc-back', 'aria-label': 'Back to search', onclick: () => { L0.drop = false; L0.centred = false; paintSel(); } }, '‹'),
          h('b', { class: 'dp-bn' }, 'Pin on the map'), h('button', { class: 'sf-x', 'aria-label': 'Close', onclick: cancel }, '×')),
        h('div', { class: 'fc-t' }, h('h3', null, S.s.place), h('div', { class: 'fc-s' }, 'Move the map to adjust')));
      const pinFoot = h('div', { class: 'sf-acts loc-acts' }, h('span'), h('button', { class: 'btn primary loc-done', onclick: () => { const c = pmap.gl && pmap.gl.getCenter(); if (c) moveStop(S, { lat: c.lat, lng: c.lng }, 'Dropped pin', L0.dropName); } }, 'Pin here'));
      if (L0.dropName == null) L0.dropName = S.s.place;
      const nm = h('input', { class: 'loc-q', value: L0.dropName, 'aria-label': 'Stop name', placeholder: 'Name this stop', maxlength: 120, oninput: e => { L0.dropName = e.target.value; } });
      return h('div', { class: 'fc-body', 'aria-label': 'Pin on the map' }, dropHead,
        h('div', { class: 'dp-box loc-box' }, h('span', { class: 'loc-lab' }, 'Name the stop'), h('label', { class: 'sf-l loc-row' }, h('span', null, 'Stop name'), nm),
          h('span', { class: 'muted loc-hint' }, 'Keep it, or give the spot your own name, like “Yurt camp, north shore”.')), pinFoot);
    }
    const q = h('input', { class: 'loc-q', value: L0.q, 'aria-label': 'Search for the place', placeholder: 'A town, lake, trailhead or coordinates' });
    let t = null; q.addEventListener('input', () => { L0.q = q.value; clearTimeout(t); t = setTimeout(() => runLoc(pl), 350); });
    // "Current location" on the one result the pin is on (the closest, if a few sit on the same spot)
    const dist = x => pl && pl.lat != null ? Math.abs(x.lat - pl.lat) + Math.abs(x.lng - pl.lng) : Infinity;
    const curI = (L0.list || []).reduce((b, x, i, a) => dist(x) < 0.004 && (b < 0 || dist(x) < dist(a[b])) ? i : b, -1);
    const near = x => (L0.list || []).indexOf(x) === curI;
    const ic = d => h('span', { class: 'loc-ic' }, svg(LI(d)));
    const PIN_D = 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', MAP_D = 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14';
    const items = (L0.list || []).map((x, i) => h('button', { class: 'loc-r' + (L0.sel === i ? ' sel' : ''), 'aria-pressed': String(L0.sel === i), onclick: () => { L0.sel = L0.sel === i ? null : i; paintSel(); } }, ic(PIN_D),
      h('span', { class: 'loc-t' }, h('span', null, x.name), h('span', { class: 'muted' }, x.label)), near(x) ? h('span', { class: 'muted loc-now' }, 'Current location') : null));
    const box = h('div', { class: 'dp-box loc-box' },
      pl && pl.approx ? h('div', { class: 'loc-apx' }, 'Location is approximate: the map didn’t find this exact name, so the pin may be off.') : null,
      h('span', { class: 'loc-lab' }, 'Search for the place'),
      h('label', { class: 'sf-l loc-row' }, h('span', null, 'Place'), h('span', { class: 'loc-srch' }, svg(LI('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5')), q)),
      L0.busy && !L0.list ? h('span', { class: 'muted' }, 'Searching…') : (L0.list && !L0.list.length ? h('span', { class: 'muted' }, 'Nothing found. Try a nearby town, or pick it on the map.') : null),
      h('span', { class: 'loc-lab' }, 'Pick one'),
      h('div', { class: 'loc-list' }, ...items,
        h('button', { class: 'loc-r loc-drop', onclick: () => { L0.drop = true; paintSel(); } }, ic(MAP_D), h('span', { class: 'loc-t' }, h('span', null, 'Pick it on the map'), h('span', { class: 'muted' }, 'Not in the list? Move the map to the spot')), h('span', { class: 'loc-chev', 'aria-hidden': 'true' }, '›'))),
      h('span', { class: 'muted loc-hint' }, !sel ? 'The stop takes the name and pin of the place you pick. Its days and plans stay.'
        : pickName(sel) !== S.s.place ? 'The stop will be renamed to ' + pickName(sel) + ' and its pin moves. Its days and plans stay.' : 'Its pin moves. Its days and plans stay.'));
    setTimeout(() => { if (document.activeElement !== q && !L0.focused) { L0.focused = true; q.focus(); q.select(); } }, 30);
    return h('div', { class: 'fc-body', 'aria-label': 'Edit stop location' }, head, box, foot);
  }

  let dpFlow = null;   // a form for the open day (stay, transfer, choosing a transfer), shown as a card laid over the day's card
  function dayPanel(S) {
    const d = S.p.days[S.j], row = tripData.days.find(x => x.id === d.id) || d, idx = S.st + S.j, o = S.j - S.s.start, dn = selDayName(idx);
    const stays = stopStays(S), here = stayOn(stays, o);
    // ‹ › go through the trip's days at stops, on into the next or back to the last phase; only the trip's first and last day stop them
    const order = []; currentLayout().phases.forEach((q, pi) => LAYOUT.stopsOf(q).forEach(s => { if (s.place) for (let j = s.start; j < s.start + s.n; j++) order.push({ id: q.days[j].id, pi }); }));
    const at = order.findIndex(x => x.id === d.id);
    const go = t => { if (!t) return; locEdit = null; selDay = t.id; selIdea = null; selCat = null; ideasOpen = false; bkMenu = false; stayForm = null; rngOpen = false; xChoose = null; xBk = null; xForm = null;
      if (t.pi !== curPhase) { lastPhase = curPhase; curPhase = t.pi; renderTrip('planner'); return; }
      markSel(t.id); paintSel(); };
    const pl = (tripData.places || []).find(x => x.name === S.s.place), approx = !!(pl && pl.approx);
    const date = tripData.trip.start_date ? dayDate(idx) : null;
    const head = h('div', { class: 'dp-head' },
      h('button', { class: 'dp-ib', 'aria-label': 'Previous day', disabled: at <= 0, onclick: () => go(order[at - 1]) }, '‹'),
      h('span', { class: 'dp-date' }, date ? wd(date).toUpperCase() + ' ' + String(pd(date).getUTCDate()).padStart(2, '0') + ' ' + pd(date).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase() : 'DAY ' + (idx + 1)),
      h('button', { class: 'dp-ib', 'aria-label': 'Next day', disabled: at < 0 || at >= order.length - 1, onclick: () => go(order[at + 1]) }, '›'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'dp-ib dp-close', 'aria-label': 'Close this day', onclick: closeDay }, '×'));
    const title = h('div', { class: 'dp-t' },
      h('div', null, h('b', null, S.s.place), h('span', { class: 'dp-sub' }, plural(S.s.n, 'night') + ' in ' + S.s.place)),
      h('button', { class: 'dp-pin' + (approx ? ' warn' : ''), 'aria-label': approx ? 'Pin is approximate: check where this stop is' : 'Edit stop location',
        title: approx ? 'Pin is approximate: check where this stop is' : 'Edit stop location', onclick: () => openLoc(S, pl) }, approx ? '! Edit stop' : 'Edit stop'));
    dpFlow = null;
    const secs = [planSec(S, row, stays, o), staySec(S, stays, here, o), xferSec(S, row), notesSec(row)];
    const flow = locEdit && locEdit.place === S.s.place ? locPanel(S, pl) : dpFlow ? dpFlow : ideasOpen || selIdea ? pmap.card : null;
    const card = h('div', { class: 'dp-card' }, head, title, ...secs,
      h('div', { class: 'dp-foot' }, h('button', { class: 'dp-rm', title: S.s.n > 1 ? S.s.place + ' becomes ' + plural(S.s.n - 1, 'night') : 'This is the only night in ' + S.s.place + ', so the stop goes too', onclick: () => removeDayFlow(curPhase, S.j) },
        h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' }), 'Remove day')));
    return h('section', { class: 'dpan' + (flow ? ' hasflow' : ''), 'aria-label': 'Day details: ' + dn + ' in ' + S.s.place },
      card, flow ? h('div', { class: 'fcard' }, h('div', { class: 'fc-in' }, flow)) : null);
  }
  function markSel(id) { document.querySelectorAll('.pcard.live .f-row[data-day]').forEach(r => { r.classList.toggle('sel', r.dataset.day === id); if (r.hasAttribute('aria-expanded')) r.setAttribute('aria-expanded', String(r.dataset.day === id)); }); }
  function closeDay() { locEdit = null; if (pmap.box) pmap.box.classList.remove('drop', 'tall'); selDay = null; selIdea = null; selCat = null; ideasOpen = false; bkMenu = false; stayForm = null; rngOpen = false; xChoose = null; xBk = null; xForm = null;
    markSel(null); paintSel(); }

  /* Plan: what's fixed by a booking (check out, arrive, check in) can't be moved; your own lines can be edited,
     dragged into a new order or removed. */
  /* Reordering the plan, following drag-and-drop good practice: a handle with grab cursors; the row lifts (shadow, a slight tilt)
     and follows the pointer at once, leaving a dashed placeholder; the other rows slide aside as the dragged row's middle crosses theirs;
     the drop settles in 100ms; Undo in the toast; and the same moves from the keyboard, said aloud through a live region. */
  const say = t => { let r = document.getElementById('sr-live'); if (!r) { r = h('div', { id: 'sr-live', class: 'vh', 'aria-live': 'assertive', role: 'status' }); document.body.append(r); } r.textContent = ''; setTimeout(() => { r.textContent = t; }, 30); };
  function reorderPlan(parts, from, to, save) {
    if (from === to) return;
    const next = parts.slice(), [m] = next.splice(from, 1); next.splice(to, 0, m); save(next);
    toast('Moved “' + m + '”', false, () => save(parts));
  }
  function planDrag(e, el, i, parts, save) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const rows = [...el.parentNode.querySelectorAll('.dp-row[data-i]')], rects = rows.map(r => r.getBoundingClientRect()), me = rects[i];
    const x0 = e.clientX, y0 = e.clientY; let started = false, to = i, ghost = null;
    const start = () => {
      started = true;
      ghost = el.cloneNode(true); ghost.classList.add('dp-lift'); ghost.removeAttribute('data-i');
      // the day card is a transformed (tilted) sheet, so a fixed ghost inside it would be placed from the sheet, not the window:
      // place it inside the sheet, from the sheet's own corner and scroll
      const pan = el.closest('.dpan') || document.body, pr = pan.getBoundingClientRect();
      Object.assign(ghost.style, { position: 'absolute', left: (me.left - pr.left - pan.clientLeft + pan.scrollLeft) + 'px', top: (me.top - pr.top - pan.clientTop + pan.scrollTop) + 'px', width: me.width + 'px', height: me.height + 'px', margin: 0, zIndex: 100 });
      pan.append(ghost);
      el.classList.add('dp-ph'); document.body.classList.add('dp-grabbing'); say('Picked up ' + parts[i] + '.');
    };
    const move = ev => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!started) { if (Math.abs(dx) + Math.abs(dy) < 4) return; start(); }
      ghost.style.transform = 'translate(' + (dx * .15) + 'px,' + dy + 'px) rotate(-1.2deg)';
      // the dragged row's middle against the others' middles (as laid out when the drag began)
      // going up, a row is passed once the dragged row's top edge crosses its middle; going down, once the bottom edge does
      const top = me.top + dy, bot = top + me.height; let k = 0;
      rects.forEach((r, q) => { const c = r.top + r.height / 2; if (q < i ? top >= c : q > i && bot > c) k++; });
      if (k !== to) { to = k; rows.forEach((r, q) => { if (q === i) return; const shift = q > i && q <= to ? -me.height : q < i && q >= to ? me.height : 0; r.style.transform = shift ? 'translateY(' + shift + 'px)' : ''; });
        el.style.transform = to !== i ? 'translateY(' + (rects[to].top - me.top + (to > i ? rects[to].height - me.height : 0)) + 'px)' : ''; }
    };
    const end = ok => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', cancel);
      document.body.classList.remove('dp-grabbing');
      if (!started) return;
      const done = () => { if (ghost) ghost.remove(); rows.forEach(r => { r.style.transform = ''; }); el.classList.remove('dp-ph');
        if (ok && to !== i) { say('Dropped ' + parts[i] + ' at position ' + (to + 1) + ' of ' + parts.length + '.'); reorderPlan(parts, i, to, save); } else say('Move cancelled.'); };
      if (ok && ghost) { const t = el.getBoundingClientRect(); ghost.style.transition = 'transform .1s ease-out'; ghost.style.transform = 'translate(0,' + (t.top - me.top) + 'px)'; setTimeout(done, 110); } else done();
    };
    const up = () => end(true), cancel = () => end(false);
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', cancel);
  }
  let planHeld = null;   // keyboard: { from, at } while a plan line is picked up
  function planKey(e, i, parts, save) {
    const n = parts.length, focusAt = k => setTimeout(() => { const g = document.querySelector('.dpan .dp-row[data-i="' + k + '"] .dp-grip'); if (g) g.focus(); }, 30);
    const show = () => { document.querySelectorAll('.dpan .dp-row[data-i]').forEach(r => { const q = +r.dataset.i; r.classList.toggle('dp-held', planHeld && q === planHeld.from);
      r.style.transform = !planHeld ? '' : q === planHeld.from ? 'translateY(' + ((planHeld.at - planHeld.from) * r.offsetHeight) + 'px)'
        : q > planHeld.from && q <= planHeld.at ? 'translateY(-' + r.offsetHeight + 'px)' : q < planHeld.from && q >= planHeld.at ? 'translateY(' + r.offsetHeight + 'px)' : ''; }); };
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault();
      if (!planHeld) { planHeld = { from: i, at: i }; show(); say('Picked up ' + parts[i] + ', position ' + (i + 1) + ' of ' + n + '. Use the arrow keys to move it, Space to drop, Escape to cancel.'); }
      else { const h0 = planHeld; planHeld = null; show(); if (h0.at !== h0.from) { say('Dropped ' + parts[h0.from] + ' at position ' + (h0.at + 1) + ' of ' + n + '.'); reorderPlan(parts, h0.from, h0.at, save); focusAt(h0.at); } else say(parts[h0.from] + ' dropped where it was.'); } }
    else if (planHeld && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault();
      planHeld.at = Math.max(0, Math.min(n - 1, planHeld.at + (e.key === 'ArrowUp' ? -1 : 1))); show(); say(parts[planHeld.from] + ', position ' + (planHeld.at + 1) + ' of ' + n + '.'); }
    else if (planHeld && (e.key === 'Escape' || e.key === 'Tab')) { if (e.key === 'Escape') e.preventDefault(); planHeld = null; show(); say('Move cancelled.'); }
  }
  function planSec(S, row, stays, o) {
    const fixed = [], late = [];
    const prevStay = o > 0 ? stayOn(stays, o - 1) : null, nowStay = stayOn(stays, o);
    if (prevStay && prevStay.status === 'booked' && prevStay !== nowStay) fixed.push({ pre: 'by', time: hm5(prevStay.check_out_time) || '11:00', text: 'Check out · ' + prevStay.name });
    const tf = transferFixed(S); fixed.push(...tf.fixed); late.push(...tf.late);
    if (nowStay && nowStay.status === 'booked' && nowStay.off === o) late.push({ pre: 'from', time: hm5(nowStay.check_in_time) || '14:00', text: 'Check in · ' + nowStay.name });
    const lock = x => h('div', { class: 'dp-row fixed', title: 'Fixed by a booking · can’t be moved' }, h('span', { class: 'dp-lock' }, svg(LOCK)),
      h('span', { class: 'dp-ft' }, x.text), x.time ? h('span', { class: 'dp-tm' }, h('i', null, x.pre), ' ' + x.time) : null);
    const parts = String(row.plan || '').split(' · ').map(t => t.trim()).filter(Boolean);
    const save = list => setDayPlan(row.id, list.join(' · '));
    const lines = parts.map((t, i) => {
      const inp = h('input', { class: 'dp-in', value: t, 'aria-label': 'Plan item ' + (i + 1) });
      inp.addEventListener('change', () => { const v = inp.value.trim(), next = parts.slice(); if (v) next[i] = v; else next.splice(i, 1); save(next); });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
      // the handle: drag it with a mouse, finger or pen, or focus it and use the keyboard (Space to pick up, arrows to move, Space to drop, Esc to cancel)
      const grip = h('button', { type: 'button', class: 'dp-grip', title: 'Drag to reorder', 'aria-label': 'Move “' + t + '”', 'aria-describedby': 'dp-move-help' }, '⋮⋮');
      const el = h('div', { class: 'dp-row', 'data-i': String(i) }, grip, inp,
        row.plan_auto && i === 0 ? h('span', { class: 'f-auto', title: 'Filled in from your route', role: 'img', 'aria-label': 'Filled in from your route' }, svg(AUTO_ICON)) : null,
        h('button', { class: 'dp-x', 'aria-label': 'Remove ' + t, onclick: () => save(parts.filter((_, q) => q !== i)) }, '×'));
      grip.addEventListener('pointerdown', e => planDrag(e, el, i, parts, save));
      grip.addEventListener('keydown', e => planKey(e, i, parts, save));
      return el;
    });
    const add = h('input', { class: 'dp-in', placeholder: 'Add to the plan…', 'aria-label': 'Add to the plan for ' + selDayName(S.st + S.j) });
    add.addEventListener('keydown', e => { if (e.key === 'Enter' && add.value.trim()) { const v = add.value.trim(); add.value = ''; save(parts.concat([v])); setTimeout(() => { const a = document.querySelector('.dpan .dp-add .dp-in'); if (a) a.focus(); }, 30); } });
    const nIdeas = ideasFor(S.s.place, S.p.id).length;
    // See ideas: a blue sticker under the plan, typed, with an engraved pointing hand
    const see = h('div', { class: 'dp-idrow' }, h('button', { class: 'dp-see', 'aria-expanded': String(ideasOpen || !!selIdea), onclick: () => { ideasOpen = !(ideasOpen || selIdea); selIdea = null; selCat = null; paintSel(); } },
      h('span', { class: 'u' }, ideasOpen || selIdea ? 'hide ideas' : 'see ideas'), h('img', { class: 'hand', src: 'icons/hand.png', alt: '', width: '35', height: '16' })));
    return h('div', { class: 'dp-sec' }, h('div', { class: 'dp-sh' }, 'Plan', h('span', null, parts.length > 1 ? 'Drag ⋮⋮ to reorder' : '')),
      h('span', { id: 'dp-move-help', class: 'vh' }, 'Press Space to pick up, the arrow keys to move, Space again to drop, Escape to cancel.'),
      h('div', { class: 'dp-list' }, ...fixed.map(lock), ...lines, ...late.map(lock), h('div', { class: 'dp-row dp-add' }, h('span', { class: 'dp-grip', 'aria-hidden': 'true' }, '+'), add)), nIdeas || S.s.place ? see : null);
  }

  /* Where you sleep: nothing yet (search a site, mark it booked, or book on arrival), the form, or the stay with Edit. */
  function staySec(S, stays, here, o) {
    const sh = h('div', { class: 'dp-sh' }, 'Stay', h('span', null, here && here.status === 'booked' ? 'Night ' + (o - here.off + 1) + ' of ' + here.n : ''));
    const box = (cls, ...kids) => h('div', { class: 'dp-box ' + cls }, ...kids);
    const bed = on => h('span', { class: 'dp-bed' + (on ? ' on' : '') }, svg(BED));
    if (stayForm && stayForm.day === selDay) dpFlow = stayFormBox(S, stays);
    if (here && here.status === 'on arrival') return h('div', { class: 'dp-sec' }, sh, box('dp-empty arr tk', h('span', { class: 'dp-bh' }, bed(false),
      h('span', { class: 'dp-bt' }, h('b', { class: 'dp-bn' }, 'Book on arrival'), h('span', { class: 'dp-bd' }, 'You’ll find a place when you get to ' + S.s.place)),
      h('button', { class: 'dp-edit', onclick: () => delStay(here.id, 'Back to no stay') }, 'Change'))));
    // a booking that doesn't cover the whole stop: a sticky note on the stay, with the two ways to fix it
    const gap = stayGap(S, stays), iP = S.L.phases.indexOf(S.p);
    const fixes = () => [gap.atEnd ? h('button', { class: 'dp-fix', onclick: () => stopNights(iP, S.s, S.s.n - gap.n) }, 'Make the stop ' + plural(S.s.n - gap.n, 'night')) : null,
      here ? h('button', { class: 'dp-fix', onclick: () => { const id = S.p.days[S.s.start + gap.first].id; if (selDay !== id) selectDay(id); bkMenu = true; paintSel(); } }, 'Find a stay for ' + plural(gap.n, 'night')) : null];
    if (toCheck(here)) return h('div', { class: 'dp-sec' }, sh, box('bkd chk mis', h('span', { class: 'dp-bh' }, bed(true), h('span', { class: 'dp-bt' }, h('span', { class: 'dp-stamp chk' }, 'Check'),
        h('b', { class: 'dp-bn' }, here.name || 'Stay from your plan'), h('span', { class: 'dp-bd' }, rangeText(S, here.off, here.n)), checkNote('stay', here)),
      h('button', { class: 'dp-edit', onclick: () => { stayForm = stayFormFor(S, stays, here); bkMenu = false; paintSel(); } }, 'Edit'))));
    if (here && here.status === 'booked') { const issue = stayIssue(S.st + S.s.start + here.off, S.s.place, here);
      const note = issue ? sticky('Dates don’t match', issue, [])
        : gap.n ? sticky('Dates don’t match', 'Your stop runs to ' + md(dayDate(S.st + S.s.start + S.s.n)) + ', so ' + plural(gap.n, 'night') + (gap.n === 1 ? ' has' : ' have') + ' no stay.', fixes()) : null;
      return h('div', { class: 'dp-sec' }, sh, box('bkd' + (note ? ' mis' : '') + (issue ? ' warn' : ''), h('span', { class: 'dp-bh' }, bed(true), h('span', { class: 'dp-bt' }, h('b', { class: 'dp-bn' }, here.name || 'Booked'),
        h('span', { class: 'dp-bd' }, (note ? 'Booked ' : '') + rangeText(S, here.off, here.n)), !note && here.check_in_time ? h('span', { class: 'muted' }, 'Check-in from ' + hm5(here.check_in_time)) : null, note),
        h('button', { class: 'dp-edit', onclick: () => { stayForm = stayFormFor(S, stays, here); bkMenu = false; paintSel(); } }, issue ? 'Update' : 'Edit')))); }
    const gapNote = !here && gap.n && gap.booked ? sticky('Not in your booking', 'Tonight isn’t in your booking at ' + (gap.booked.name || 'your stay') + ' (' + rangeText(S, gap.booked.off, gap.booked.n) + ').', gap.atEnd ? [fixes()[0]] : []) : null;
    // nothing booked for this night
    const first = S.st + S.s.start, ci = dayDate(first + o), co = dayDate(first + S.s.n);
    const menu = bkMenu ? h('div', { class: 'bk-m', role: 'menu' },
      ...LISTING.searches(S.s.place, ci, co).map(x => h('a', { class: 'bk-o', role: 'menuitem', href: x.href, target: '_blank', rel: 'noopener', title: 'Search ' + x.name + ' for ' + S.s.place }, h('span', null, x.name), h('span', { class: 'bk-x', 'aria-hidden': 'true' }, '↗'))),
      h('div', { class: 'bk-f' },
        tripData.trip.start_date ? h('button', { class: 'bk-mark', onclick: () => { bkMenu = false; stayForm = stayFormFor(S, stays, null); paintSel(); } }, 'Mark as booked') : needDates(),
        h('button', { class: 'bk-arr', onclick: () => { bkMenu = false; onArrival(S, stays); } }, 'Book on arrival'))) : null;
    return h('div', { class: 'dp-sec' }, sh, box('dp-empty tk', h('span', { class: 'dp-bh' }, bed(false),
      h('span', { class: 'dp-bt' }, h('span', { class: 'dp-stamp' }, 'To book'), h('b', { class: 'dp-bn' }, 'No stay booked'), h('span', { class: 'dp-bd' }, gapNote ? rangeText(S, o, gapRun(stays, o, S.s.n)) : rangeText(S, o, S.s.n - o))),
      h('div', { class: 'bk-dd' }, h('button', { class: 'bk-b', 'aria-haspopup': 'menu', 'aria-expanded': String(bkMenu), onclick: () => { bkMenu = !bkMenu; paintSel(); } }, h('span', null, 'Book a stay'), h('span', { class: 'bk-chev', 'aria-hidden': 'true', html: CHEV })), menu)), gapNote));
  }

  // A new stay starts from this day to the end of the stop; an existing one opens with what was saved.
  function stayFormFor(S, stays, x) {
    if (x) { const pv = privFor(x.id); return { day: selDay, edit: x.id, filledFrom: pv.listing_url || '', kind: x.kind || 'site', site: x.booked_via || '', url: pv.listing_url || '', name: x.name || '', address: x.address || '',
      cin: hm5(x.check_in_time) || '14:00', cout: hm5(x.check_out_time) || '11:00', notes: pv.notes || '', contact: pv.contact || '', price: pv.price != null ? String(pv.price) : '', start: x.off, n: x.n, lat: x.lat, lng: x.lng, open: true, datesSet: true }; }
    const o = S.j - S.s.start;
    return { day: selDay, edit: null, kind: 'site', site: '', url: '', name: '', address: '', cin: '14:00', cout: '11:00', notes: '', contact: '', price: '', start: o, n: S.s.n - o, open: false, datesSet: false };
  }
  // what's typed in the form, so a re-render (switching type, picking dates) keeps it
  function keepForm() {
    const f = stayForm, q = c => document.querySelector('.dpan ' + c); if (!f) return;
    [['name', '.sf-name'], ['address', '.sf-addr'], ['cin', '.sf-cin'], ['cout', '.sf-cout'], ['url', '.sf-url'], ['notes', '.sf-notes'], ['contact', '.sf-contact'], ['site', '.sf-site'], ['price', '.sf-price']]
      .forEach(([k, c]) => { const el = q(c); if (el) f[k] = el.value; });
  }
  const rerender = () => { keepForm(); paintSel(); };
  function stayFormBox(S, stays) {
    const f = stayForm, K = f.kind, link = K === 'site' || K === 'rental', open = true;   // every field shows; no Hide details toggle
    const sel = (cls, opts, cur, onch, label) => { const el = h('select', { class: 'sf-in ' + cls, 'aria-label': label }, ...opts.map(([v, t]) => h('option', { value: v, selected: v === cur ? true : null }, t)));
      el.addEventListener('change', () => onch(el.value)); return el; };
    const field = (label, el) => h('label', { class: 'sf-l' }, h('span', null, label), el);
    const inp = (cls, v, ph, label, type) => h('input', { class: 'sf-in ' + cls, value: v || '', placeholder: ph || '', 'aria-label': label, type: type || 'text' });
    // Booked on: the kinds as words, the chosen one circled in ink
    const kindSel = h('div', { class: 'sf-pick' }, h('span', { class: 'sf-pkl' }, 'Booked on'),
      h('div', { class: 'sf-pkw', role: 'radiogroup', 'aria-label': 'Booked on' }, ...KINDS.map(([v, t]) => h('button', { class: 'sf-k' + (v === K ? ' on' : ''), role: 'radio', 'aria-checked': String(v === K), 'data-k': v,
        onclick: () => { if (v === K) return; keepForm(); f.kind = v; paintSel(); } }, steady(KSHORT[v] || t), ringFor('bk:' + v, v === K)))));
    const urlIn = inp('sf-url', f.url, 'Paste the link', K === 'rental' ? 'Listing URL' : 'Booking URL', 'url');
    urlIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); autoFill(S); } });
    const urlRow = link ? field(K === 'rental' ? 'Listing URL' : 'Booking URL', h('span', { class: 'sf-urlrow' }, urlIn,
      h('button', { class: 'sf-go', disabled: f.busy ? true : null, onclick: () => autoFill(S) }, f.busy ? 'Reading…' : 'Auto fill'))) : null;
    const note = f.msg ? h('span', { class: 'sf-msg' + (f.msgBad ? ' bad' : ''), role: f.msgBad ? 'alert' : 'status' }, f.msg) : null;
    const ld = f.linkDates ? h('span', { class: 'sf-msg' }, 'Link says ' + rangeText(S, f.linkDates.start, f.linkDates.n) + ' ',
      h('button', { class: 'link-btn', onclick: () => { keepForm(); f.start = f.linkDates.start; f.n = f.linkDates.n; f.linkDates = null; paintSel(); } }, 'Use these')) : null;
    const tog = null;
    const nameLbl = K === 'camping' ? 'Campground name' : K === 'rental' ? 'Listing name' : 'Stay name';
    const rest = open ? h('div', { class: 'sf-rest' },
      field(nameLbl, inp('sf-name', f.name, K === 'camping' ? 'e.g. Pine Lake campground' : K === 'rental' ? 'e.g. Courtyard loft near the old town' : 'e.g. Zhangye Binhe Hotel', nameLbl)),
      K === 'site' ? field('Booking site', sel('sf-site', BOOK_SITES.map(x => [x, x]), f.site || 'Booking.com', v => { f.site = v; }, 'Booking site')) : null,
      K === 'rental' ? field('Rental site', sel('sf-site', RENT_SITES.map(x => [x, x]), f.site || 'Airbnb', v => { f.site = v; }, 'Rental site')) : null,
      K !== 'rental' ? field(K === 'camping' ? 'Location' : 'Address', h('textarea', { class: 'sf-in sf-addr', rows: 2, placeholder: K === 'camping' ? 'Campground address or GPS pin' : 'Street, city', 'aria-label': K === 'camping' ? 'Location' : 'Address' }, f.address || '')) : null,
      field(K === 'camping' ? 'Arrive after' : 'Check-in time', inp('sf-cin', f.cin, '', 'Check-in time', 'time')),
      field(K === 'camping' ? 'Leave by' : 'Check-out time', inp('sf-cout', f.cout, '', 'Check-out time', 'time')),
      K === 'direct' ? field('Phone or email', inp('sf-contact', f.contact, 'To reach the hotel', 'Phone or email')) : null,
      field('Price (' + CUR + ')', priceIn('sf-price', f.price)),
      K === 'camping' || K === 'other' ? field('Notes', h('textarea', { class: 'sf-in sf-notes', rows: 2, placeholder: K === 'camping' ? 'Site or pitch number, permits, what to bring…' : 'Anything useful', 'aria-label': 'Notes' }, f.notes || '')) : null) : null;
    return h('div', { class: 'dp-box sf', oninput: keepForm },
      h('span', { class: 'dp-bh' }, h('span', { class: 'dp-bed on' }, svg(BED)), h('b', { class: 'dp-bn' }, 'Your stay'), h('button', { class: 'sf-x', 'aria-label': 'Close', onclick: () => { stayForm = null; rngOpen = false; paintSel(); } }, '×')),
      h('div', { class: 'fc-t' }, h('h3', null, S.s.place), h('div', { class: 'fc-s' }, rangeText(S, f.start, f.n))),
      kindSel, h('div', { class: 'sf-tbl' }, datesField(S), urlRow), note, ld, tog, rest ? h('span', { class: 'sf-sec' }, 'Details') : null, rest,
      h('div', { class: 'sf-acts' }, h('button', { class: 'sf-del', onclick: () => { if (f.edit) delStay(f.edit, 'Booking deleted'); else { stayForm = null; paintSel(); } } }, h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' }), 'Delete booking'),
        h('button', { class: 'btn small primary', onclick: () => saveStayForm(S, stays) }, 'Confirm')));
  }
  const dayLabel = idx => (tripData.trip.start_date ? md(dayDate(idx)) : 'Day ' + (idx + 1));
  const CHEV = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  const rangeText = (S, a, n) => { const first = S.st + S.s.start; return dayLabel(first + a) + ' – ' + dayLabel(first + a + n) + ' · ' + plural(n, 'night'); };

  /* Dates: one field that opens a picker — a month calendar when the trip has dates, the stop's days when it doesn't.
     Only the stop's nights can be picked; click check-in, then check-out. */
  function datesField(S) {
    const f = stayForm, first = S.st + S.s.start, N = S.s.n;
    const lbl = idx => (tripData.trip.start_date ? wd(dayDate(idx)) + ', ' + md(dayDate(idx)) : 'Day ' + (idx + 1));
    const btn = h('button', { class: 'sf-rng', 'aria-expanded': String(rngOpen), onclick: () => { keepForm(); rngOpen = !rngOpen; rngPick = null; rngMo = 0; paintSel(); } },
      h('span', null, lbl(first + f.start)), h('span', { class: 'muted' }, '→'), h('span', null, lbl(first + f.start + f.n)), h('span', { class: 'sf-rn' }, '· ' + plural(f.n, 'night')));
    // months between two of the stop's nights, so the calendar stays on the month you're looking at after the first click
    const monthsFrom = (a, b) => { if (!tripData.trip.start_date) return 0; const A = pd(dayDate(first + a)), B = pd(dayDate(first + b)); return (B.getUTCFullYear() * 12 + B.getUTCMonth()) - (A.getUTCFullYear() * 12 + A.getUTCMonth()); };
    const pick = off => {
      if (rngPick === null) { if (off >= N) return; const keep = rngMo; rngPick = off; rngMo = 0; rngMo = keep - monthsFrom(f.start, off); paintSel(); return; }
      if (off <= rngPick) { rngPick = off < N ? off : rngPick; paintSel(); return; }
      keepForm(); f.start = rngPick; f.n = off - rngPick; f.datesSet = true; f.linkDates = null; rngPick = null; rngOpen = false; paintSel();
    };
    const cls = off => 'rc' + (rngPick !== null ? (off === rngPick ? ' pend' : '') : off === f.start ? ' st' : off === f.start + f.n ? ' en' : off > f.start && off < f.start + f.n ? ' in' : '');
    let picker = null;
    if (rngOpen) {
      let cells, headTxt;
      if (tripData.trip.start_date) {
        // the month of check-in (or the first click), moved with ‹ › across the months the stop's nights cover
        const a0 = pd(dayDate(first + (rngPick !== null ? rngPick : f.start))), lo = pd(dayDate(first)), hi = pd(dayDate(first + N));
        const mi = dt => dt.getUTCFullYear() * 12 + dt.getUTCMonth(), m0 = Math.min(mi(hi), Math.max(mi(lo), mi(a0) + rngMo));
        const d0 = new Date(Date.UTC(Math.floor(m0 / 12), m0 % 12, 1)), y = d0.getUTCFullYear(), m = d0.getUTCMonth();
        var monthNav = mi(lo) === mi(hi) ? null : h('span', { class: 'sf-mnav' },
          h('button', { class: 'sf-mb', 'aria-label': 'Previous month', disabled: m0 <= mi(lo) ? true : null, onclick: () => { rngMo = m0 - mi(a0) - 1; paintSel(); } }, '‹'),
          h('button', { class: 'sf-mb', 'aria-label': 'Next month', disabled: m0 >= mi(hi) ? true : null, onclick: () => { rngMo = m0 - mi(a0) + 1; paintSel(); } }, '›'));
        const lead = new Date(Date.UTC(y, m, 1)).getUTCDay(), dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        headTxt = d0.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        cells = [...'SMTWTFS'].map(x => h('span', { class: 'rw' }, x));
        for (let q = 0; q < lead; q++) cells.push(h('span'));
        for (let dd = 1; dd <= dim; dd++) {
          const off = diffDays(dayDate(first), iso(new Date(Date.UTC(y, m, dd)))), ok = off >= 0 && off <= N;
          cells.push(h('button', { class: cls(off) + (ok ? ' ok' : ' dis'), disabled: ok ? null : true, onclick: () => pick(off) }, String(dd)));
        }
      } else {
        headTxt = 'Days at ' + S.s.place;
        cells = []; for (let off = 0; off <= N; off++) cells.push(h('button', { class: cls(off) + ' ok wide', onclick: () => pick(off) }, 'Day ' + (first + off + 1)));
      }
      picker = h('div', { class: 'sf-cal' + (tripData.trip.start_date ? '' : ' days') }, h('div', { class: 'sf-calh' }, h('b', null, headTxt), typeof monthNav !== 'undefined' ? monthNav : null, h('span', { class: 'muted' }, rngPick === null ? 'Pick check-in' : 'Now pick check-out')),
        h('div', { class: 'sf-grid' }, ...cells));
    }
    return h('div', { class: 'sf-l sf-dates' }, h('span', null, 'Dates'), h('span', { class: 'sf-dv' }, btn), picker);
  }

  /* Auto fill: what the link says (site, dates, a name), then what its page says (parse-listing: name, address, times). */
  async function autoFill(S) {
    keepForm();
    const f = stayForm, p = LISTING.parse(f.url);
    if (!p.ok) { f.msg = 'That doesn’t look like a link. Check it, or enter the details yourself.'; f.msgBad = true; paintSel(); return; }
    // a different link is a different place: what came from the old one goes
    if (p.url !== f.filledFrom) { f.name = ''; f.address = ''; f.lat = null; f.lng = null; f.cin = '14:00'; f.cout = '11:00'; }
    f.url = p.url; f.filledFrom = p.url; f.msg = ''; f.msgBad = false;
    if (p.site) { f.kind = p.rental ? 'rental' : 'site'; f.site = p.site; }
    if (p.name) f.name = p.name;
    if (p.checkin && tripData.trip.start_date) {
      const first = S.st + S.s.start, a = diffDays(dayDate(first), p.checkin), n = diffDays(p.checkin, p.checkout);
      if (a >= 0 && a < S.s.n) {
        const nn = Math.max(1, Math.min(S.s.n - a, n));
        if (!f.datesSet) { f.start = a; f.n = nn; } else if (a !== f.start || nn !== f.n) f.linkDates = { start: a, n: nn };
      }
    }
    f.busy = true; paintSel();
    let page = null;
    let slow = false;
    try {
      const call = sb.functions.invoke('parse-listing', { body: { url: p.url } });
      const late = new Promise(res => setTimeout(() => { slow = true; res({ data: null, error: 'slow' }); }, 15000));   // never leave it "Reading…"
      const { data, error } = await Promise.race([call, late]);
      if (!error && data && data.found) page = data;
    } catch (e) { /* not deployed or blocked: the link is enough */ }
    // the page didn't say where it is (sites often block servers): look the hotel up on the map near the stop instead
    let near = null;
    if ((!page || !page.address) && f.kind !== 'rental') {
      const nm = (page && page.name) || f.name, at = placeAt()[S.s.place];
      if (nm && at) near = await PLACES.findNear(nm + ', ' + S.s.place, at, 40) || await PLACES.findNear(nm, at, 40);
    }
    if (stayForm !== f) return;
    f.busy = false; f.open = true;
    if (near && near.address) { f.address = near.address; f.lat = near.lat; f.lng = near.lng; }
    if (page) {
      if (page.name) f.name = page.name;
      if (page.address && f.kind !== 'rental') f.address = page.address;
      if (page.cin) f.cin = page.cin; if (page.cout) f.cout = page.cout;
      if (page.lat != null) { f.lat = page.lat; f.lng = page.lng; }
      f.msg = 'Filled in from the listing. Check the details below.';
    } else if (near && near.address) f.msg = 'The listing page couldn’t be read, so the address is from the map. Check it below.';
    else f.msg = slow ? 'The listing took too long to answer. Check the details below.' : p.site ? 'Read what the link says. The page couldn’t be read, so check the rest below.' : 'Fill in the details below.';
    paintSel();
  }

  const stayRowOf = (S, x) => { const first = S.st + S.s.start, ids = []; for (let j = S.s.start; j < S.s.start + S.s.n; j++) ids.push(S.p.days[j].id);
    return { day_id: ids[x.start], nights: x.n, check_in_date: dayDate(first + x.start), check_out_date: dayDate(first + x.start + x.n) }; };
  // Make room for nights [a, a+n): other stays there are trimmed, split or removed; "on arrival" goes.
  async function clearNights(S, stays, a, n, keepId) {
    const b = a + n, ops = [];
    stays.filter(x => x.id !== keepId && x.off < b && x.off + x.n > a).forEach(x => {
      const left = a - x.off, right = x.off + x.n - b;
      if (x.status !== 'booked' || (left <= 0 && right <= 0)) { ops.push(sb.from('stays').delete().eq('id', x.id)); return; }
      if (left > 0) ops.push(sb.from('stays').update(stayRowOf(S, { start: x.off, n: left })).eq('id', x.id));
      if (right > 0) { const copy = { trip_id: x.trip_id, status: x.status, kind: x.kind, name: x.name, address: x.address, booked_via: x.booked_via, check_in_time: x.check_in_time, check_out_time: x.check_out_time, place: x.place, lat: x.lat, lng: x.lng };
        ops.push(left > 0 ? sb.from('stays').insert(Object.assign(copy, stayRowOf(S, { start: b, n: right }))) : sb.from('stays').update(stayRowOf(S, { start: b, n: right })).eq('id', x.id)); }
    });
    const res = await Promise.all(ops); return res.find(r => r.error) || null;
  }
  async function reloadBookings() {
    const id = tripData.trip.id;
    const [st, tr, pv, ac] = await Promise.all([sb.from('stays').select('*').eq('trip_id', id), sb.from('transfers').select('*').eq('trip_id', id), sb.from('booking_private').select('*').eq('trip_id', id),
      sb.from('activities').select('*').eq('trip_id', id)]);
    tripData.stays = st.error ? [] : st.data || []; tripData.transfers = tr.error ? [] : tr.data || []; tripData.priv = pv.error ? [] : pv.data || []; tripData.activities = ac.error ? [] : ac.data || [];
  }
  /* ───────── Booked items and the plan (migration 011) ─────────
     A booked item keeps its real dates (a stay's check-in and check-out, a transfer's date) and sits on a day (day_id).
     When the plan moves under it, its day no longer has its date and it says so ("no longer lines up"); the warning goes
     once they line up again (move the plan, or Update the booking). When its day is removed it stays, not on a day, and
     comes back onto the day with its date when one returns. Only a trip with dates can have booked items. */
  const isBooked = x => !!x && x.status === 'booked';
  const nightsOf = x => x.nights || (x.check_in_date && x.check_out_date ? diffDays(x.check_in_date, x.check_out_date) : 1);
  const bkName = (x, type) => type === 'stay' ? (x.name || 'Stay') : (XTYPES.find(t => t[0] === kindOf(x.kind)) || [0, 'Transfer'])[1] + (x.from_place || x.to_place ? ' · ' + [x.from_place, x.to_place].filter(Boolean).join(' → ') : '');
  const bkDate = (x, type) => type === 'stay' ? x.check_in_date : x.date;
  const bkIcon = (x, type) => type === 'stay' ? BED : (LEG_ICON[XICON[kindOf(x.kind)]] || LEG_ICON.any);
  // every booked item that has dates, as { x, type }
  const bookedAll = () => (tripData.stays || []).filter(x => isBooked(x) && x.check_in_date).map(x => ({ x, type: 'stay' }))
    .concat((tripData.transfers || []).filter(x => isBooked(x) && x.date).map(x => ({ x, type: 'transfer' })));
  /* What a layout change does to the booked items: gone (all their days removed: they go off the plan, not on a day),
     part (a stay that loses some of its nights stays with the stop), moved (still on a day, but that day's date changes). */
  function bookingDiff(L0, L1) {
    const at = L => { const m = {}; LAYOUT.toRows(L).days.forEach(d => { m[d.id] = d.idx; }); return m; };
    const a = at(L0), b = at(L1), start = tripData.trip.start_date, out = { gone: [], part: [], moved: [], any: false };
    const order = LAYOUT.toRows(L0).days.map(d => d.id), endOf = {};   // a stay's nights stop at the end of its stop
    let k0 = 0; L0.phases.forEach(q => { LAYOUT.stopsOf(q).forEach(t => { for (let j = t.start; j < t.start + t.n; j++) endOf[q.days[j].id] = k0 + t.start + t.n; }); k0 += q.days.length; });
    bookedAll().forEach(o => {
      const { x, type } = o; if (!x.day_id || !(x.day_id in a)) return;
      const ids = type === 'stay' ? order.slice(a[x.day_id], Math.min(a[x.day_id] + nightsOf(x), endOf[x.day_id] || Infinity)) : [x.day_id];
      const left = ids.filter(id => id in b);
      if (!left.length) { out.gone.push(Object.assign({ sub: 'Booked for ' + md(bkDate(x, type)) }, o)); return; }
      if (type === 'stay' && left.length < ids.length) out.part.push(Object.assign({ sub: plural(nightsOf(x), 'night') + ' booked · ' + plural(ids.length - left.length, 'night') + ' of them removed', to: left[0] }, o));
      const was = a[x.day_id], now = b[left[0]];   // a stay that lost its first nights starts on its first night left
      // only what ends up on a day that isn't its date (a change that puts it back on its date isn't a problem)
      if (start && now !== was && LAYOUT.dateAt(start, now) !== bkDate(x, type))
        out.moved.push(Object.assign({ sub: 'Booked for ' + md(bkDate(x, type)) + ' · your plan will have it on ' + md(LAYOUT.dateAt(start, b[left[0]])) }, o));
    });
    out.any = !!(out.gone.length || out.part.length || out.moved.length);
    return out;
  }
  const bkItems = list => list.map(o => ({ icon: bkIcon(o.x, o.type), title: bkName(o.x, o.type), sub: o.sub }));
  const bkCount = n => n + (n === 1 ? ' booking' : ' bookings');

  /* A question before a change: what it does, what's booked, and the choices. o = { title, text, sections: [{ head, items, note }],
     link: { label, fn }, keep, alt: { label, fn }, go, onGo } */
  function askBox(o) {
    modal((box, close) => {
      box.classList.add('ask');
      const sec = x => !x.items.length ? null : h('div', { class: 'ask-bk' }, h('span', { class: 'ask-sh' }, x.head),
        ...x.items.map(b => h('div', { class: 'ask-row' }, h('span', { class: 'ask-ic' }, svg(b.icon)), h('span', { class: 'ask-tx' }, h('b', null, b.title), h('span', { class: 'muted' }, b.sub)))),
        x.note ? h('p', { class: 'ask-n' }, x.note) : null);
      const act = (label, cls, fn) => h('button', { class: 'btn ' + cls, onclick: () => { close(); fn(); } }, label);
      box.append(...[h('h2', null, o.title), o.text ? h('p', { class: 'lead' }, o.text) : null, ...(o.sections || []).map(sec),
        o.link ? h('button', { class: 'ask-link', onclick: () => { close(); o.link.fn(); } }, o.link.label) : null,
        h('div', { class: 'actions' + (o.alt ? ' stack' : '') }, h('button', { class: 'btn', onclick: close }, o.keep), o.alt ? act(o.alt.label, '', o.alt.fn) : null, act(o.go, 'danger', o.onGo))].filter(Boolean));
    });
  }

  /* Commit a layout change with its booked items looked after: a stay that loses its first nights moves onto its first
     night left; Undo puts the bookings back as they were too. msg gets what happened to the bookings. */
  function commitChange(res, diff, extra) {
    extra = extra || {};
    const snap = { stays: (tripData.stays || []).map(x => Object.assign({}, x)), transfers: (tripData.transfers || []).map(x => Object.assign({}, x)), priv: (tripData.priv || []).map(x => Object.assign({}, x)), activities: (tripData.activities || []).map(x => Object.assign({}, x)) };
    const moves = diff.part.filter(o => o.to !== o.x.day_id);
    let msg = res.msg || '';
    const off = diff.gone.length, late = diff.moved.length + diff.part.length;
    if (off || late) msg += (msg ? ' · ' : '') + [off ? bkCount(off) + ' now not on a day' : '', late ? bkCount(late) + ' no longer ' + (late === 1 ? 'lines' : 'line') + ' up' : ''].filter(Boolean).join(', ');
    commitLayout(res.layout, extra.msg || msg, { undoRestore: snap, before: moves.length ? async () => { await Promise.all(moves.map(o => sb.from('stays').update({ day_id: o.to }).eq('id', o.x.id))); } : null, bookings: true });
  }

  /* Booked items not on a day go back onto a day that has their date: a day that's new (added back), or any day when the
     trip gets its dates (only = the new days' ids, or null for all). A day that just moved onto their date doesn't take them. */
  async function attachUnplaced(only) {
    const t = tripData.trip; if (!t.start_date) return false;
    const byDate = {}; (tripData.days || []).forEach(d => { if (!only || only.has(d.id)) byDate[LAYOUT.dateAt(t.start_date, d.idx)] = d.id; });
    const jobs = [];
    (tripData.stays || []).forEach(x => { if (!x.day_id && isBooked(x) && byDate[x.check_in_date]) jobs.push(sb.from('stays').update({ day_id: byDate[x.check_in_date] }).eq('id', x.id)); });
    (tripData.transfers || []).forEach(x => { if (!x.day_id && isBooked(x) && byDate[x.date]) jobs.push(sb.from('transfers').update({ day_id: byDate[x.date] }).eq('id', x.id)); });
    (tripData.activities || []).forEach(x => { if (!x.day_id && byDate[x.date]) jobs.push(sb.from('activities').update({ day_id: byDate[x.date] }).eq('id', x.id)); });
    if (!jobs.length) return false;
    (await Promise.all(jobs)).forEach(r => { if (r && r.error) console.warn('booking not put back on its day', r.error.message); });
    return true;
  }
  // booked items not on a day
  const unplaced = () => (tripData.stays || []).filter(x => !x.day_id && isBooked(x)).map(x => ({ x, type: 'stay' }))
    .concat((tripData.transfers || []).filter(x => !x.day_id && isBooked(x)).map(x => ({ x, type: 'transfer' })));
  let offOpen = false;
  function unplacedLine() {
    const list = unplaced(); if (!list.length) return null;
    const pop = offOpen ? h('div', { class: 'off-pop', role: 'dialog', 'aria-label': 'Bookings not on a day' },
      h('p', { class: 'muted' }, 'Their days were removed. Each one shows on its day again when a day with its date comes back.'),
      ...list.map(o => h('div', { class: 'ask-row' }, h('span', { class: 'ask-ic' }, svg(bkIcon(o.x, o.type))),
        h('span', { class: 'ask-tx' }, h('b', null, bkName(o.x, o.type)), h('span', { class: 'muted' }, o.type === 'stay' ? md(o.x.check_in_date) + ' – ' + md(o.x.check_out_date) : md(o.x.date)))))) : null;
    return h('span', { class: 'off-wrap' }, h('button', { class: 'off-btn', 'aria-expanded': String(offOpen), onclick: () => { offOpen = !offOpen; renderTrip('planner'); } }, bkCount(list.length) + ' not on a day'), pop);
  }

  /* Does a booked item line up with the plan? '' when it does, else what's off, in a sentence. */
  function stayIssue(firstIdx, place, x) {
    if (!isBooked(x) || !tripData.trip.start_date || !x.check_in_date) return '';
    const pin = dayDate(firstIdx), want = nightsOf(x);
    if (x.check_in_date !== pin) return 'Check-in is ' + md(x.check_in_date) + ', your plan arrives ' + md(pin) + '. Change the booking, or move your plan.';
    if (want > x.n) return 'Booked ' + md(x.check_in_date) + ' – ' + md(x.check_out_date) + ' (' + plural(want, 'night') + '). Your plan has ' + plural(x.n, 'night') + ' here, ' + md(pin) + ' – ' + md(dayDate(firstIdx + x.n)) + '. Change the booking, or add the nights back.';
    if (x.place && place && x.place !== place) return 'Booked in ' + x.place + ', but your plan is in ' + place + ' that night.';
    return '';
  }
  function xferIssue(S, x) {
    if (!isBooked(x) || !tripData.trip.start_date) return '';
    const out = [], word = { bus: 'bus', train: 'train', flight: 'flight', boat: 'ferry' }[kindOf(x.kind)] || 'transfer', inPlan = nm => tripStops().some(t => t.s.place === nm);
    const gone = nm => inPlan(nm) ? '' : ', which isn’t in your plan anymore';
    if (x.rental || (x.covered && kindOf(x.kind) === 'car')) {   // a rental booked here, or one booked on a drive that's now inside a longer rental
      const stops = tripStops(), k = stops.findIndex(t => t.first === S.p.days[S.j].id), r = k >= 0 ? rentalOf(stops, k) : null;
      if (r) {
        const pick = dayDate(r.pickIdx), drop = dayDate(r.dropIdx), got = x.date ? LAYOUT.dateAt(x.date, x.arrive_days || 0) : null;
        if (x.date && x.date !== pick) out.push('Pick-up is booked for ' + md(x.date) + ', your plan has it on ' + md(pick) + '.');
        else if (got && got !== drop) out.push('Drop-off is booked for ' + md(got) + ', your plan has it on ' + md(drop) + '.');
        if (x.from_place && x.from_place !== r.pick) out.push('Pick-up is booked in ' + x.from_place + gone(x.from_place) + '. Your plan picks up in ' + r.pick + '.');
        else if (x.to_place && x.to_place !== r.drop) out.push('Drop-off is booked in ' + x.to_place + gone(x.to_place) + '. Your plan drops off in ' + r.drop + '.');
      }
      return out.length ? out.join(' ') + ' Change the rental, or move your plan.' : '';
    }
    const want = dayDate(S.st + S.j);
    if (x.date && x.date !== want) out.push('Booked for ' + md(x.date) + ', your plan has it on ' + md(want) + '.');
    const leg = x.from_route ? legInto(S) : null;
    if (x.from_route && !leg && S.j === S.s.start && x.from_place && x.from_place !== S.s.place) out.push('This ' + word + ' comes from ' + x.from_place + gone(x.from_place) + (inPlan(x.from_place) ? ', which isn’t the stop before ' + S.s.place + ' anymore' : '') + '.');
    else if (leg && x.from_place && x.from_place !== leg.from) out.push('This ' + word + ' leaves from ' + x.from_place + gone(x.from_place) + '. Your plan comes from ' + leg.from + '.');
    else if (leg && x.to_place && x.to_place !== leg.to) out.push('This ' + word + ' goes to ' + x.to_place + gone(x.to_place) + '. Your plan goes to ' + leg.to + '.');
    return out.length ? out.join(' ') + ' Change the booking, or move your plan.' : '';
  }
  // only a trip with dates can have booked items
  const needDates = () => h('span', { class: 'bk-nod' }, 'Add trip dates to mark it booked. ',
    h('button', { class: 'link-btn', onclick: () => { xBk = null; bkMenu = false; editingDates = true; settingStart = true; renderTrip(currentTab()); window.scrollTo(0, 0); } }, 'Add dates'));
  const IDEA_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/></svg>';
  const warnNote = t => t ? sticky('Doesn’t line up', t) : null;   // the same yellow sticky note as a stay whose dates don't match
  const warnIcon = t => t ? h('span', { class: 'bk-wi sm', role: 'img', title: t, 'aria-label': 'No longer lines up with your plan' }, '!') : null;

  async function saveStayForm(S, stays) {
    keepForm();
    const f = stayForm, name = (f.name || '').trim().slice(0, 200);
    if (!name) { f.open = true; f.msg = 'Add the ' + (f.kind === 'camping' ? 'campground' : f.kind === 'rental' ? 'listing' : 'stay') + '’s name.'; f.msgBad = true; paintSel(); setTimeout(() => { const el = document.querySelector('.dpan .sf-name'); if (el) el.focus(); }, 30); return; }
    const site = f.kind === 'site' ? f.site || 'Booking.com' : f.kind === 'rental' ? f.site || 'Airbnb' : f.kind === 'direct' ? 'Direct' : f.kind === 'camping' ? 'Camping' : 'Other';
    const addr = f.kind === 'rental' ? '' : (f.address || '').trim().slice(0, 300);
    let lat = f.lat != null ? f.lat : null, lng = f.lng != null ? f.lng : null;
    const old = f.edit && (tripData.stays || []).find(x => x.id === f.edit);
    if (addr && (lat == null || (old && old.address !== addr && f.lat === old.lat))) { const at = placeAt()[S.s.place]; const hit = at ? await PLACES.findNear(addr, at, 60) : null; lat = hit ? hit.lat : null; lng = hit ? hit.lng : null; }
    const row = Object.assign({ trip_id: tripData.trip.id, status: 'booked', kind: f.kind, name, address: addr || null, booked_via: site, place: S.s.place,
      check_in_time: f.cin || null, check_out_time: f.cout || null, lat, lng }, stayRowOf(S, f), old && old.needs_check ? { needs_check: false } : {});   // saving it from the form answers the check
    setSave('saving', 'Saving…');
    let err = await clearNights(S, stays, f.start, f.n, f.edit), id = f.edit;
    if (!err) { const r = f.edit ? await sb.from('stays').update(row).eq('id', f.edit).select().single() : await sb.from('stays').insert(row).select().single(); err = r.error; if (r.data) id = r.data.id; }
    if (!err && id) {
      const pv = { trip_id: tripData.trip.id, booking_type: 'stay', booking_id: id, listing_url: f.kind === 'site' || f.kind === 'rental' ? (LISTING.parse(f.url).ok ? LISTING.parse(f.url).url : null) : null,
        contact: f.kind === 'direct' ? (f.contact || '').trim().slice(0, 200) || null : null, notes: f.kind === 'camping' || f.kind === 'other' ? (f.notes || '').trim().slice(0, 2000) || null : null, price: priceOf(f.price) };
      const r = await sb.from('booking_private').upsert(pv, { onConflict: 'booking_type,booking_id' }); if (r.error) console.warn('private', r.error);   // the stay itself is saved; the private bits can be added again
    }
    if (err) { setSave('error', 'Not saved'); toast('Couldn’t save the stay: ' + errText(err), true); return; }
    stayForm = null; rngOpen = false; await reloadBookings(); setSave('saved', 'All changes saved');
    toast(name + ' · ' + plural(f.n, 'night') + ' booked'); renderTrip('planner');
  }
  async function delStay(id, msg) {
    setSave('saving', 'Saving…');
    const { error } = await sb.from('stays').delete().eq('id', id);
    if (error) { setSave('error', 'Not saved'); toast('Couldn’t change the stay: ' + errText(error), true); return; }
    stayForm = null; await reloadBookings(); setSave('saved', 'All changes saved'); toast(msg); renderTrip('planner');
  }
  /* A booking an imported plan mentioned (needs_check): Yes keeps it booked; Not yet makes it something to book again
     (a stay's name goes back into that day's notes, since a stay's name means it's booked). */
  const toCheck = x => !!(x && x.needs_check && x.status === 'booked');
  async function answerCheck(type, x, yes) {
    setSave('saving', 'Saving…');
    let r;
    if (yes) r = await sb.from(type === 'stay' ? 'stays' : 'transfers').update({ needs_check: false }).eq('id', x.id);
    else if (type === 'stay') {
      r = await sb.from('stays').delete().eq('id', x.id);
      const row = currentLayout().phases.flatMap(q => q.days).find(d => d.id === x.day_id);
      if (!r.error && row && x.name) { row.notes = [row.notes, 'Stay from your plan, not booked yet: ' + x.name].filter(Boolean).join('\n'); await saveDayField(row.id, { notes: row.notes }); }
    } else r = await sb.from('transfers').update({ needs_check: false, status: 'to book' }).eq('id', x.id);
    if (r.error) { setSave('error', 'Not saved'); toast('Couldn’t save: ' + errText(r.error), true); return; }
    await reloadBookings(); setSave('saved', 'All changes saved'); toast(yes ? 'Kept as booked' : 'Moved to To book'); renderTrip('planner');
  }
  const checkNote = (type, x) => sticky('Found in your plan', 'Is this booked? Check it, then tell us.', [
    h('button', { class: 'dp-fix', onclick: () => answerCheck(type, x, true) }, 'Yes, booked'),
    h('button', { class: 'dp-fix', onclick: () => answerCheck(type, x, false) }, 'Not yet')]);
  async function onArrival(S, stays) {
    const free = []; for (let o = 0; o < S.s.n; o++) if (!stayOn(stays, o)) free.push(o);
    if (!free.length) return;
    const a = free[0], n = free[free.length - 1] - a + 1;   // the stop's nights not booked yet (a booked stay inside stays booked)
    setSave('saving', 'Saving…');
    const { error } = await sb.from('stays').insert(Object.assign({ trip_id: tripData.trip.id, status: 'on arrival', place: S.s.place }, stayRowOf(S, { start: a, n })));
    if (error) { setSave('error', 'Not saved'); toast('Couldn’t save: ' + errText(error), true); return; }
    await reloadBookings(); setSave('saved', 'All changes saved'); renderTrip('planner');
  }

  /* Getting around: a day's transfers. The route's leg into a stop starts as "not booked yet" on its first day; back-to-back
     drives are one rental car, picked up where the first starts and dropped where the last ends (the drives in between say
     "in your rental car"). Add a transfer → pick a type → Book ▾ (sites for the region, Mark as booked, Book on arrival).
     A route leg only becomes a row once you change it (from_route); removing one keeps it as 'cancelled' so it stays gone. */
  let xChoose = null, xBk = null, xForm = null, xNew = null;   // the day picking a type · the transfer whose Book menu is open · the one being booked
  const XTYPES = [['bus', 'Bus'], ['car', 'Car rental'], ['train', 'Train'], ['flight', 'Flight'], ['boat', 'Ferry'], ['other', 'Other']];
  const MODE_WORD = { fly: 'Flight', train: 'Train', bus: 'Bus', drive: 'Drive', boat: 'Ferry', hike: 'Hike', any: 'Transfer' };
  const XICON = { bus: 'bus', car: 'drive', train: 'train', flight: 'fly', boat: 'boat', other: 'any', drive: 'drive' };
  const XBOOK = { bus: 'Book a transfer', train: 'Book a transfer', flight: 'Book a transfer', boat: 'Book a transfer', car: 'Book a car', other: 'Book a transfer' };
  const kindOf = k => { const v = String(k || '').toLowerCase(); return XTYPES.some(t => t[0] === v) ? v : /bus|coach|marshrutka/.test(v) ? 'bus' : /train|rail/.test(v) ? 'train'
    : /fl(y|ight)|plane/.test(v) ? 'flight' : /ferry|boat/.test(v) ? 'boat' : /car|rental|4wd|drive/.test(v) ? 'car' : 'other'; };
  const LEG_KIND = { fly: 'flight', train: 'train', bus: 'bus', boat: 'boat', drive: 'car', hike: 'other', any: 'other' };
  // every stop of the trip in order, with how you get there
  function tripStops() {
    const L = currentLayout(), out = []; let st = 0;
    // a flight, train, bus or ferry saved for the way in decides how you get there, even when the day's plan mentions a car
    const MODE_OF = { flight: 'fly', train: 'train', bus: 'bus', boat: 'boat' }, routeRows = (tripData && tripData.transfers || []).filter(x => x.from_route && x.status !== 'cancelled');
    L.phases.forEach((q, i) => { LAYOUT.stopsOf(q).forEach(s => { if (!s.place) return;
      const first = q.days[s.start].id, r = routeRows.find(x => x.day_id === first), m = r && MODE_OF[kindOf(r.kind)];
      out.push({ i, s, q, first, idx: st + s.start, mode: m || legMode(q.days[s.start].plan) }); }); st += q.days.length; });
    return out;
  }
  // the rental car a stop's drive belongs to: { pick, drop, pickDay, dropIdx, pickIdx, first } (null when its leg isn't a drive)
  function rentalOf(stops, k) {
    const isDrive = n => n > 0 && stops[n] && stops[n].mode === 'drive' && stops[n - 1].s.place !== stops[n].s.place;
    if (!isDrive(k)) return null;
    let a = k; while (isDrive(a - 1)) a--; let b = k; while (isDrive(b + 1)) b++;
    return { pick: stops[a - 1].s.place, drop: stops[b].s.place, pickDay: stops[a].first, pickIdx: stops[a].idx, dropIdx: stops[b].idx, first: k === a };
  }
  // "Day 3 of 19 in your rental car" for a day inside a rental (pick-up day to drop-off day), or null
  function rentalDay(idx) {
    const st = tripStops();
    for (let k = 0; k < st.length; k++) { const r = rentalOf(st, k); if (r && r.first && idx >= r.pickIdx && idx <= r.dropIdx) return 'Day ' + (idx - r.pickIdx + 1) + ' of ' + (r.dropIdx - r.pickIdx + 1) + ' in your rental car'; }
    return null;
  }
  // what Getting around shows for a day: route items (leg, rental, a drive inside a rental) and your own rows
  function dayTransfers(S) {
    const row = S.p.days[S.j], rows = (tripData.transfers || []).filter(x => x.day_id === row.id);
    const route = rows.find(x => x.from_route), own = rows.filter(x => !x.from_route && x.status !== 'cancelled');
    const items = [];
    if (S.j === S.s.start) {
      const stops = tripStops(), k = stops.findIndex(x => x.first === row.id), rent = k >= 0 ? rentalOf(stops, k) : null, prev = k > 0 ? stops[k - 1].s.place : null;
      let auto = null;
      if (prev && prev !== S.s.place) auto = rent && !rent.first ? { covered: true, kind: 'drive', from_place: prev, to_place: S.s.place }
        : rent ? { kind: 'car', from_place: rent.pick, to_place: rent.drop, arrive_days: Math.max(0, rent.dropIdx - rent.pickIdx), status: 'to book', rental: true }
        : { kind: LEG_KIND[stops[k].mode] || 'other', from_place: prev, to_place: S.s.place, status: 'to book' };
      if (route) { if (route.status !== 'cancelled') items.push(Object.assign({}, auto || {}, route, { rental: !!(auto && auto.rental) })); }
      else if (auto) items.push(Object.assign({ auto: true, day_id: row.id, from_route: true }, auto));
    }
    return items.concat(own);
  }
  // fixed rows a day's transfers put in its plan: arrive (the route's leg), pick up / drop off a rental car
  function transferFixed(S) {
    const row = S.p.days[S.j], idx = S.st + S.j, fixed = [], late = [], all = tripData.transfers || [];
    const items = dayTransfers(S);
    items.forEach(x => {
      if (x.covered || x.status === 'cancelled') return;
      if (kindOf(x.kind) === 'car') fixed.push({ pre: 'from', time: hm5(x.departs), text: 'Pick up rental car' + (x.from_place ? ' · ' + x.from_place : '') });
      else if (x.from_route) fixed.push({ pre: 'arrive', time: x.status === 'booked' && !x.arrive_days ? hm5(x.arrives) : '', text: (XTYPES.find(t => t[0] === kindOf(x.kind)) || [0, 'Travel'])[1] + ' from ' + x.from_place });
    });
    // a rental picked up earlier and dropped today
    const stops = tripStops();
    stops.forEach((st0, k) => { const r = rentalOf(stops, k); if (!r || !r.first || r.dropIdx !== idx || r.dropIdx === r.pickIdx) return;
      const rr = all.find(x => x.day_id === r.pickDay && x.from_route); if (rr && rr.status === 'cancelled') return;
      late.push({ pre: 'by', time: rr && rr.status === 'booked' ? hm5(rr.arrives) : '', text: 'Drop off rental car · ' + (rr && rr.to_place || r.drop) }); });
    all.filter(x => !x.from_route && x.status !== 'cancelled' && kindOf(x.kind) === 'car' && x.arrive_days > 0).forEach(x => {
      const d = tripData.days.find(dd => dd.id === x.day_id); if (d && d.idx + x.arrive_days === idx) late.push({ pre: 'by', time: hm5(x.arrives), text: 'Drop off rental car' + (x.to_place ? ' · ' + x.to_place : '') }); });
    if (items.some(x => x.covered)) fixed.push({ pre: '', time: '', text: 'Drive from ' + items.find(x => x.covered).from_place + ' in your rental car' });
    return { fixed, late };
  }

  async function saveTransfer(x, patch, msg) {
    setSave('saving', 'Saving…');
    let res;
    if (x.id) res = await sb.from('transfers').update(patch).eq('id', x.id).select().single();
    else res = await sb.from('transfers').insert(Object.assign({ trip_id: tripData.trip.id, day_id: x.day_id, from_route: !!x.from_route, kind: x.kind, from_place: x.from_place || null,
      to_place: x.to_place || null, arrive_days: x.arrive_days || 0, status: 'to book', date: dayDate((tripData.days.find(d => d.id === x.day_id) || {}).idx) }, patch)).select().single();
    if (res.error) { setSave('error', 'Not saved'); toast('Couldn’t save the transfer: ' + errText(res.error), true); return null; }
    await reloadBookings(); setSave('saved', 'All changes saved'); if (msg) toast(msg); renderTrip('planner'); return res.data;
  }
  async function removeTransfer(x) {
    if (x.from_route) { await saveTransfer(x, { status: 'cancelled' }, 'Transfer removed'); paintSel(); return; }   // a route leg stays gone
    const { error } = await sb.from('transfers').delete().eq('id', x.id);
    if (error) { toast('Couldn’t remove it: ' + errText(error), true); return; }
    await reloadBookings(); toast('Transfer removed'); renderTrip('planner');
  }

  /* After a stop is removed, the next stop's first day still says how you got there from it ("Bus from Zhangye").
     Suggest a way from the stop that's now before it; Add puts it in the plan. */
  function legSuggest(S, row) {
    const leg = legInto(S); if (!leg) return null;
    const parts = String(row.plan || '').split(' · '), m = /^(.*?)\bfrom (.+?)(?: \(|$)/i.exec(parts[0] || '');
    if (!m || m[2].trim() === leg.from) return null;
    const at = placeAt(), a = at[leg.from], b = at[S.s.place], km = a && b ? PLACES.km(a, b) : null;
    const noFly = !!((tripData.trip.prefs || {}).noFly), ground = km != null ? km * 1.3 / 70 : null;
    const fly = km != null && !noFly && (km > 1500 || ground > 20), hrs = km == null ? null : fly ? Math.round((km / 700 + 3) * 2) / 2 : Math.round(ground * 2) / 2;
    const text = (fly ? 'Fly' : hrs > 12 ? 'Overnight bus' : 'Bus') + ' from ' + leg.from + (hrs ? ' (~' + hrs + ' h)' : '');
    return h('div', { class: 'dp-box dp-empty xf-sug' }, h('span', { class: 'dp-bh' }, h('span', { class: 'xf-ic' }, svg(IDEA_ICON)),
      h('span', { class: 'dp-bt' }, h('span', null, 'Suggested: ', h('b', null, text)), h('span', { class: 'muted' }, 'Your plan still says ' + m[2].trim() + ', which isn’t the stop before ' + S.s.place + ' anymore' + (km ? ' (' + leg.from + ' is about ' + (Math.round(km / 10) * 10).toLocaleString('en') + ' km away)' : '') + '.')),
      h('button', { class: 'dp-edit', onclick: () => { parts[0] = text; setDayPlan(row.id, parts.join(' · ')); } }, 'Add')));
  }
  function xferSec(S, row) {
    const items = dayTransfers(S), next = nextStopOf(S), country = (placeAt()[S.s.place] || {}).country || ((tripData.places || []).find(p => p.name === S.s.place) || {}).country || '';
    const keyOf = (x, i) => x.id || 'auto:' + row.id + ':' + i;
    const ico = (k, on) => h('span', { class: 'xf-ic' + (on ? ' on' : '') }, svg(LEG_ICON[XICON[k]] || LEG_ICON.any));
    const label = x => x.covered ? 'Drive' : (XTYPES.find(t => t[0] === kindOf(x.kind)) || [0, 'Other'])[1];
    const box = (x, i) => {
      const key = keyOf(x, i), k = kindOf(x.kind);
      if (x.covered) { const issue = isBooked(x) ? xferIssue(S, x) : '';   // a drive inside a rental can still carry a booking of its own that no longer lines up
        return h('div', { class: 'dp-box xf-b cov' + (issue ? ' warn' : '') }, h('span', { class: 'dp-bh' }, ico('drive'), h('span', { class: 'dp-bt' }, h('b', null, 'Drive · ' + x.from_place + ' → ' + x.to_place), h('span', { class: 'muted' }, rentalDay(S.st + S.j) || 'In your rental car'), warnNote(issue)))); }
      if (xForm && xForm.key === key) dpFlow = xFormBox(S, x, k);
      if (toCheck(x)) { const tm = v => hm5(v);
        const sum = [tm(x.departs), [x.ref, x.company].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
        return h('div', { class: 'dp-box xf-b bkd chk mis' }, h('span', { class: 'dp-bh' }, ico(k, true), h('span', { class: 'dp-bt' }, h('span', { class: 'dp-stamp chk' }, 'Check'),
          h('b', null, label(x) + ' · ' + (x.from_place || '') + ' → ' + (x.to_place || '')), sum ? h('span', { class: 'muted' }, sum) : null, checkNote('transfer', x)),
          h('button', { class: 'dp-edit', onclick: () => { xForm = xFormFor(x, key); xBk = null; paintSel(); } }, 'Edit'))); }
      if (x.status === 'booked') {
        const tm = v => hm5(v), plus = x.arrive_days ? ' (+' + x.arrive_days + ')' : '';
        const sum = [x.departs && x.arrives ? tm(x.departs) + ' → ' + tm(x.arrives) + plus : tm(x.departs), [x.ref, x.company].filter(Boolean).join(' · ')].filter(Boolean).join(' · ') || 'Booked';
        const issue = xferIssue(S, x);   // no longer lines up with the plan: say so, and Edit becomes Update
        return h('div', { class: 'dp-box xf-b bkd' + (issue ? ' warn mis' : '') }, h('span', { class: 'dp-bh' }, ico(k, true), h('span', { class: 'dp-bt' }, h('b', null, label(x) + ' · ' + (x.from_place || '') + ' → ' + (x.to_place || '')), h('span', { class: 'muted' }, sum), warnNote(issue)),
          h('button', { class: 'dp-edit', onclick: () => { xForm = xFormFor(x, key); xBk = null; paintSel(); } }, issue ? 'Update' : 'Edit')));
      }
      if (x.status === 'on arrival') return h('div', { class: 'dp-box dp-empty arr xf-b tk' }, h('span', { class: 'dp-bh' }, ico(k), h('span', { class: 'dp-bt' }, h('b', { class: 'dp-bn' }, label(x) + ' · ' + (x.from_place || '') + ' → ' + (x.to_place || '')), h('span', { class: 'dp-bd' }, 'Book on arrival')),
        h('button', { class: 'dp-edit', onclick: async () => { await saveTransfer(x, { status: 'to book' }); paintSel(); } }, 'Change')));
      // not booked yet
      const place = (cls, v, ph, field) => { const el = h('input', { class: 'sf-in ' + cls, value: v || '', placeholder: ph, 'aria-label': ph });
        el.addEventListener('change', async () => { await saveTransfer(x, { [field]: el.value.trim().slice(0, 120) || null }); paintSel(); }); return el; };
      const open = xBk === key, sites = LISTING.transferSites(k, country, x.from_place, x.to_place, dayDate(S.st + S.j));
      const rentLine = x.rental && x.arrive_days ? h('span', { class: 'dp-bd xf-sub' }, 'Pick up ' + selDayName(S.st + S.j) + ' · drop off ' + selDayName(S.st + S.j + x.arrive_days)) : null;
      // not booked yet: a "To book" line with the route, and the Book menu beside it. A missing end of the route is asked for in place.
      const route = (x.from_place || '?') + ' → ' + (x.to_place || '?');
      const ask = null;   // where from and to are set when adding the transfer, or in Mark as booked
      return h('div', { class: 'dp-box dp-empty xf-b tk' },
        h('span', { class: 'dp-bh' }, h('span', { class: 'xf-ic none' }, svg(LEG_ICON[XICON[k]] || LEG_ICON.any)),
          h('span', { class: 'dp-bt' }, h('span', { class: 'dp-stamp' }, 'To book'), h('b', { class: 'dp-bn', 'data-route': route }, label(x) + ' · ' + route), rentLine),
          h('div', { class: 'bk-dd' }, h('button', { class: 'bk-b', 'aria-haspopup': 'menu', 'aria-expanded': String(open), onclick: () => { xBk = open ? null : key; paintSel(); } }, h('span', null, XBOOK[k] || 'Book'), h('span', { class: 'bk-chev', 'aria-hidden': 'true', html: CHEV })),
          open ? h('div', { class: 'bk-m', role: 'menu' }, h('span', { class: 'bk-reg' }, 'Suggested for ' + sites.region),
            ...sites.sites.map(o => h('a', { class: 'bk-o', role: 'menuitem', href: o.href, target: '_blank', rel: 'noopener' }, h('span', { class: 'dp-bt' }, h('span', null, o.name), h('span', { class: 'bk-sub' }, o.sub)), h('span', { class: 'bk-x', 'aria-hidden': 'true' }, '↗'))),
            h('div', { class: 'bk-f' }, tripData.trip.start_date ? h('button', { class: 'bk-mark', onclick: () => { xBk = null; xForm = xFormFor(x, key); paintSel(); } }, 'Mark as booked') : needDates(),
              h('button', { class: 'bk-arr', onclick: async () => { xBk = null; await saveTransfer(x, { status: 'on arrival' }); paintSel(); } }, 'Book on arrival'),
              h('button', { class: 'bk-rm', onclick: () => { xBk = null; removeTransfer(x); } }, 'Remove transfer'))) : null)),
        ask);
    };
    const last = items.filter(x => !x.covered).slice(-1)[0];
    const choosing = xChoose === row.id;
    // a new transfer, as its own sheet: where from and to, the type, then Add
    if (choosing && (!xNew || xNew.day !== row.id)) { const into = !last && legInto(S);   // the route leg removed on a stop's first day: a new one is most likely that leg, into this stop
      xNew = { day: row.id, kind: null, from: last ? last.to_place || '' : into ? into.from : S.s.place, to: last ? '' : into ? S.s.place : next || '' }; }
    const nf = choosing ? xNew : null;
    const nIn = (cls, k, ph, label) => { const el = h('input', { class: 'sf-in ' + cls, value: nf[k] || '', placeholder: ph, 'aria-label': label }); el.addEventListener('input', () => { nf[k] = el.value; }); return el; };
    const chooser = choosing ? h('div', { class: 'dp-box sf xf-ch xf-new' },
      h('span', { class: 'dp-bh' }, h('b', { class: 'dp-bn' }, 'Getting around'), h('button', { class: 'sf-x', 'aria-label': 'Close', onclick: () => { xChoose = null; xNew = null; paintSel(); } }, '×')),
      h('div', { class: 'fc-t' }, h('h3', null, 'New transfer'), h('div', { class: 'fc-s' }, 'Not booked yet')),
      h('label', { class: 'sf-l' }, h('span', null, 'From'), nIn('xf-nfrom', 'from', 'Where from?', 'From')),
      h('label', { class: 'sf-l' }, h('span', null, 'To'), nIn('xf-nto', 'to', 'Where to?', 'To')),
      h('span', { class: 'xf-tl' }, 'Type'),
      h('div', { class: 'xf-opts', role: 'radiogroup', 'aria-label': 'Type' }, ...XTYPES.map(([k, t]) => h('button', { class: 'xf-opt' + (nf.kind === k ? ' on' : ''), role: 'radio', 'aria-checked': String(nf.kind === k), onclick: () => { nf.kind = k; paintSel(); } }, ico(k), steady(t), ringFor('xt:' + k, nf.kind === k)))),
      h('div', { class: 'sf-acts' }, h('button', { class: 'btn primary xf-go', disabled: nf.kind ? null : true, onclick: async () => {
        if (!nf.kind) return; const v = { ...nf }; xChoose = null; xNew = null;
        await saveTransfer({ day_id: row.id, kind: v.kind, from_place: (v.from || '').trim().slice(0, 120) || null, to_place: (v.to || '').trim().slice(0, 120) || null }, {}); paintSel(); } }, 'Add'))) : null;
    if (chooser) dpFlow = chooser;
    const add = h('button', { class: 'xf-add' + (items.length ? ' more' : ''), onclick: () => { xChoose = choosing ? null : row.id; xNew = null; paintSel(); } }, h('span', { class: 'dp-bed' }, '+'), items.length ? 'Add another transfer' : 'Add a transfer');
    return h('div', { class: 'dp-sec' }, h('div', { class: 'dp-sh' }, 'Getting around'), S.j === S.s.start ? legSuggest(S, row) : null, ...items.map(box), items.length ? add : h('div', { class: 'dp-box dp-empty' }, add));
  }

  // Booking a transfer: company (airline + flight number for flights), from → to, when it leaves and arrives, notes.
  function xFormFor(x, key) {
    const pv = x.id ? (tripData.priv || []).find(p => p.booking_type === 'transfer' && p.booking_id === x.id) || {} : {};
    return { key, x, company: x.company || '', ref: x.ref || '', from: x.from_place || '', to: x.to_place || '', dep: hm5(x.departs), arr: hm5(x.arrives), days: x.arrive_days || 0, notes: pv.notes || '',
      via: x.booked_via || '', addr: x.address || '', fc: x.from_code || '', tc: x.to_code || '', price: pv.price != null ? String(pv.price) : '' };
  }
  // what's typed in the transfer form, so a re-render (ideas arriving, the map) keeps it
  function keepXForm() {
    const f = xForm, q = c => document.querySelector('.dpan .xf-form ' + c); if (!f || !q('.xf-dep')) return;
    [['company', '.xf-co'], ['ref', '.xf-ref'], ['from', '.xf-from2'], ['to', '.xf-to2'], ['dep', '.xf-dep'], ['arr', '.xf-arr'], ['notes', '.xf-notes'], ['via', '.xf-via'], ['addr', '.xf-addr'], ['fc', '.xf-fc'], ['tc', '.xf-tc'], ['price', '.xf-price']].forEach(([kk, c]) => { const el = q(c); if (el) f[kk] = el.value; });
    const dd = q('.xf-days'); if (dd) f.days = +dd.value;
  }
  function xFormBox(S, x, k) {
    const f = xForm, car = k === 'car', fl = k === 'flight', idx = S.st + S.j;
    const inp = (cls, v, ph, label, type) => h('input', { class: 'sf-in ' + cls, value: v || '', placeholder: ph || '', 'aria-label': label, type: type || 'text' });
    const field = (label, el) => h('label', { class: 'sf-l' }, h('span', null, label), el);
    const keep = keepXForm;
    // when it arrives: the same day or a few days later (a rental: the drop-off day), shown with dates when the trip has them
    // a rental can be dropped off on any day to the end of the trip; other transfers arrive within a few days
    const lastIdx = (tripData.days || []).length - 1, upTo = car ? Math.max(f.days, lastIdx - idx) : Math.max(3, f.days);
    const dayOpts = []; for (let n = 0; n <= upTo; n++) dayOpts.push([n, car ? selDayName(idx + n) + (n === 0 ? ' · same day' : ' · ' + plural(n, 'day') + ' later') : (n === 0 ? 'Same day' : n === 1 ? 'Next day' : n + ' days later') + ' · ' + selDayName(idx + n)]);
    const daysSel = h('select', { class: 'sf-in xf-days', 'aria-label': car ? 'Drop-off day' : 'Arrival day' }, ...dayOpts.map(([n, t]) => h('option', { value: String(n), selected: n === f.days ? true : null }, t)));
    const save = async () => { keep();
      const patch = { status: 'booked', company: (f.company || '').trim().slice(0, 120) || null, ref: car ? null : (f.ref || '').trim().slice(0, 40) || null, from_place: (f.from || '').trim().slice(0, 120) || null,
        to_place: (f.to || '').trim().slice(0, 120) || null, departs: f.dep || null, arrives: f.arr || null, arrive_days: f.days || 0, date: dayDate(S.st + S.j),
        booked_via: (f.via || '').trim().slice(0, 120) || null, address: (f.addr || '').trim().slice(0, 300) || null, from_code: fl ? codeOf(f.fc) : null, to_code: fl ? codeOf(f.tc) : null };
      if (x.needs_check) patch.needs_check = false;   // saving it from the form answers the check
      const saved = await saveTransfer(x, patch, label0 + ' booked'); if (!saved) return;
      const r = await sb.from('booking_private').upsert({ trip_id: tripData.trip.id, booking_type: 'transfer', booking_id: saved.id, notes: (f.notes || '').trim().slice(0, 2000) || null, price: priceOf(f.price) }, { onConflict: 'booking_type,booking_id' });
      if (r.error) console.warn('private', r.error);
      await reloadBookings(); xForm = null; renderTrip('planner'); };
    const label0 = (XTYPES.find(t => t[0] === k) || [0, 'Transfer'])[1];
    return h('div', { class: 'dp-box sf xf-form', oninput: keepXForm, onchange: keepXForm },   // what's typed survives a re-render (ideas arriving)
      h('span', { class: 'dp-bh' }, h('span', { class: 'xf-ic' }, svg(LEG_ICON[XICON[k]] || LEG_ICON.any)), h('b', { class: 'dp-bn' }, label0 + ' · ' + (isBooked(x) ? 'Booked' : 'Mark as booked')), h('button', { class: 'sf-x', 'aria-label': 'Close', onclick: () => { xForm = null; paintSel(); } }, '×')),
      h('div', { class: 'fc-t' }, h('h3', null, label0), h('div', { class: 'fc-s' }, [f.from, f.to].filter(Boolean).join(' → ') + (tripData.trip.start_date ? ' · ' + selDayName(S.st + S.j) : ''))),
      fl ? h('div', { class: 'sf-two' }, field('Airline', inp('xf-co', f.company, 'e.g. Air China', 'Airline')), field('Flight number', inp('xf-ref', f.ref, 'e.g. CA1234', 'Flight number')))
        : car ? field('Rental company', inp('xf-co', f.company, 'e.g. Hertz', 'Rental company'))
        : h('div', { class: 'sf-two' }, field('Company', inp('xf-co', f.company, 'e.g. FlixBus', 'Company')), field('Number', inp('xf-ref', f.ref, k === 'train' ? 'e.g. D2741' : 'Ticket or service', 'Train, bus or ferry number'))),
      h('div', { class: 'xf-od' }, field(car ? 'Pick up at' : 'From', inp('xf-from2', f.from, 'Origin', car ? 'Pick up at' : 'From')), h('span', { class: 'muted', 'aria-hidden': 'true' }, '→'),
        field(car ? 'Drop off at' : 'To', inp('xf-to2', f.to, 'Destination', car ? 'Drop off at' : 'To'))),
      fl ? h('div', { class: 'sf-two' }, field('From airport', inp('xf-fc', f.fc, 'e.g. YVR', 'From airport code')), field('To airport', inp('xf-tc', f.tc, 'e.g. XIY', 'To airport code'))) : null,
      field(car ? 'Rental office address' : fl ? 'Airport or terminal' : 'Station or pier', inp('xf-addr', f.addr, car ? 'Street, city' : fl ? 'e.g. Terminal 3' : 'e.g. Xi’an North station', car ? 'Rental office address' : 'Station or terminal')),
      h('div', { class: 'sf-two' }, field(car ? 'Pick up time' : 'Departs', inp('xf-dep', f.dep, '', car ? 'Pick up time' : 'Departs', 'time')), field(car ? 'Drop off time' : 'Arrives', inp('xf-arr', f.arr, '', car ? 'Drop off time' : 'Arrives', 'time'))),
      car ? h('div', { class: 'sf-two' }, h('div', { class: 'sf-l' }, h('span', null, 'Pick-up day'), h('span', { class: 'sf-in sf-ro' }, selDayName(idx))), field('Drop-off day', daysSel))
        : field('Arrives on', daysSel),
      h('div', { class: 'sf-two' }, field('Booked via', inp('xf-via', f.via, car ? 'e.g. Direct' : 'e.g. Trip.com', 'Booked via')), field('Price (' + CUR + ')', priceIn('xf-price', f.price))),
      field('Notes', h('textarea', { class: 'sf-in xf-notes', rows: 2, placeholder: car ? 'Car, insurance, what to bring…' : 'Seat, platform, luggage…', 'aria-label': 'Notes' }, f.notes || '')),
      h('div', { class: 'sf-acts' }, h('button', { class: 'sf-del', onclick: () => { xForm = null; removeTransfer(x); } }, h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>' }), 'Delete transfer'), h('button', { class: 'btn small primary', onclick: save }, 'Confirm')));
  }

  function notesSec(row) {
    const ta = h('textarea', { class: 'sf-in dp-notes', rows: 2, placeholder: 'Anything to remember for this day', 'aria-label': 'Notes for this day' }, row.notes || '');
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; };   // the box grows with the text
    requestAnimationFrame(grow);
    ta.addEventListener('input', () => { grow(); row.notes = ta.value || null; clearTimeout(row._tnotes); row._tnotes = setTimeout(() => saveDayField(row.id, { notes: row.notes }), 600); });
    return h('div', { class: 'dp-sec' }, h('div', { class: 'dp-sh' }, 'Notes'), ta);
  }

  const AUTO_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.6L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.9zM19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>';
  /* The transfers on a day, as the list and the itinerary show them: the route leg into a new stop (or what the day panel made of it)
     and your own. A booked one that no longer lines up carries its issue. */
  function xfersOf(L, i, j, d, leg, live) {
    const xrows = (tripData.transfers || []).filter(x => x.day_id === d.id), xroute = xrows.find(x => x.from_route);
    const xs = [];
    // a booked transfer that no longer lines up with the plan gets the warning icon (the panel says what's off)
    const S0 = live && xrows.some(isBooked) ? (() => { const p0 = L.phases[i], s0 = LAYOUT.stopsOf(p0).find(t => j >= t.start && j < t.start + t.n); return s0 && s0.place ? { L, p: p0, s: s0, j, st: LAYOUT.startIdx(L, i) } : null; })() : null;
    const issueOf = r => { if (!S0 || !isBooked(r)) return ''; return xferIssue(S0, dayTransfers(S0).find(t => t.id === r.id) || r); };
    // drives in a row are one rental car, as in the day panel: booked on the first drive, the later drives are "in your rental car"
    const stops = leg && live ? tripStops() : [], k = stops.findIndex(t => t.first === d.id), rent = k >= 0 ? rentalOf(stops, k) : null, cov = !!(rent && !rent.first);
    if (leg) { if (!xroute) xs.push(cov ? { icon: 'drive', from: leg.from, to: leg.to, status: 'covered' }
        : rent ? { icon: 'drive', from: rent.pick, to: rent.drop, status: 'to book' } : { icon: legMode(d.plan), from: leg.from, to: leg.to, status: 'to book' });
      else if (xroute.status !== 'cancelled') { const iss = issueOf(xroute);
        xs.push({ icon: cov ? 'drive' : XICON[kindOf(xroute.kind)] || 'any', from: xroute.from_place || leg.from, to: xroute.to_place || leg.to, status: cov && !iss ? 'covered' : xroute.status, chk: toCheck(xroute), issue: iss }); } }
    // a route transfer whose leg isn't in the plan anymore (the stops around it changed) still shows, like the day panel shows it
    else if (xroute && xroute.status !== 'cancelled') xs.push({ icon: XICON[kindOf(xroute.kind)] || 'any', from: xroute.from_place || '', to: xroute.to_place || '', status: xroute.status, chk: toCheck(xroute), issue: issueOf(xroute) });
    xrows.filter(x => !x.from_route && x.status !== 'cancelled').forEach(x => xs.push({ icon: XICON[kindOf(x.kind)] || 'any', from: x.from_place || '', to: x.to_place || '', status: x.status, chk: toCheck(x), issue: issueOf(x) }));
    return xs;
  }
  function flowDay(L, i, j, idx, fmt, live, free, leg, o) {
    o = o || {};
    const d = L.phases[i].days[j], row = tripData.days.find(x => x.id === d.id), date = fmt.dateAt(idx);
    const box = h('span', { class: 'f-day' }, date ? [h('span', null, wd(date).toUpperCase()), h('strong', null, String(pd(date).getUTCDate()).padStart(2, '0'))] : [h('span', null, 'DAY'), h('strong', null, idx + 1)]);
    const rm = live ? h('button', { class: 'dx', 'aria-label': 'Remove ' + fmt.shortDay(idx), title: 'Remove this day', onclick: () => removeDayFlow(i, j) }, '×') : null;
    if (free) {
      if (!live) return h('div', { class: 'f-row free' }, box, h('span', { class: 'muted' }, 'Free day'));
      const loc = h('input', { class: 'f-in', placeholder: 'Free day · where are you?', 'aria-label': 'Where are you on ' + fmt.shortDay(idx) });
      loc.addEventListener('change', () => { const v = loc.value.trim(); if (!v || !row) return; row.location = v; saveDayField(row.id, { location: v }); renderTrip('planner'); });
      loc.addEventListener('keydown', e => { if (e.key === 'Enter') loc.blur(); });
      return h('div', { class: 'f-row free' }, box, loc, rm);
    }
    // a plan Suitcase filled in from the route shows a small mark until someone edits it
    const auto = !!(row && row.plan_auto && d.plan);
    const mark = auto ? h('span', { class: 'f-auto', title: 'Filled in from your route · edit it to make it yours', 'aria-label': 'Filled in from your route', role: 'img' }, svg(AUTO_ICON)) : null;
    // the transfer shows on the day it happens: the first day at a new stop. Its mode is read from that day's plan, if it says.
    // What the day panel's Getting around holds wins: a route leg you removed goes, one you changed shows its new type, and your own transfers are listed too.
    const xs = xfersOf(L, i, j, d, leg, live);
    if (!xs.length && live && rentalDay(idx)) xs.push({ icon: 'drive', from: '', to: '', status: 'covered' });   // every day inside a rental says so
    // as in the design: the mode and whether it's booked ("Train booked", "Bus to book"); the route is in the tooltip
    const xfer = xs.length ? h('span', { class: 'f-xfers' }, ...xs.map(x => { const bk = x.status === 'booked', arr = x.status === 'on arrival', route = [x.from, x.to].filter(Boolean).join(' → ');
      if (x.chk) return h('span', { class: 'f-xfer chk', title: 'From your plan' + (route ? ': ' + route : '') + '. Open the day to check it', 'data-route': route || null }, h('span', { class: 'f-xic' }, svg(LEG_ICON[x.icon] || LEG_ICON.any)), h('span', { class: 'f-xt' }, 'Check booking'));
      if (x.status === 'covered') return h('span', { class: 'f-xfer ok cov', title: route ? route + ' · in your rental car' : 'In your rental car', 'data-route': route || null }, h('span', { class: 'f-xic' }, svg(LEG_ICON.drive)), h('span', { class: 'f-xt' }, rentalDay(idx) || 'In your rental car'));
      const mode = MODE_WORD[x.icon] || 'Transfer', tag = x.issue ? (/booked for /i.test(x.issue) ? ' booked on a different day' : ' booked for a different route') : bk ? ' booked' : arr ? ' · book on arrival' : '';   // a booking that no longer fits: in red, its reason in the tooltip
      return h('span', { class: 'f-xfer' + (x.issue ? ' none mis' : bk ? ' ok' : arr ? ' arr' : ' none'), title: x.issue || ((route ? route + ' · ' : '') + (bk ? 'Booked' : arr ? 'Book on arrival' : 'To book')), 'data-route': route },
        h('span', { class: 'f-xic' }, svg(LEG_ICON[x.icon] || LEG_ICON.any)), h('span', { class: 'f-xt' }, !x.issue && !bk && !arr ? (x.icon === 'drive' ? 'Book a car' : 'Book a transfer') : mode + tag)); })) : null;   // to book: the same words as its Book button
    const rowCls = 'f-row' + (xfer ? ' hasx' : '') + (live && selDay === d.id ? ' sel' : '');
    if (!live) return h('div', { class: rowCls }, box, h('span', { class: 'f-col' }, h('span', { class: 'f-plan' + (d.plan ? '' : ' muted') }, d.plan || 'No plan yet', mark), xfer));
    // the plan is edited in the day's panel; the row shows it and opens the day
    const plan = h('span', { class: 'f-plan' + (d.plan ? '' : ' muted') }, d.plan || (o.place ? 'Nothing planned yet' : 'Add a plan'));
    const field = mark ? h('span', { class: 'f-pw' }, plan, mark) : plan;
    // an empty day at a stop: See ideas opens the day with its ideas
    const sugg = live && o.place && !d.plan ? h('button', { class: 'f-see', onclick: e => { e.stopPropagation(); if (selDay !== d.id) selectDay(d.id); ideasOpen = true; selIdea = null; selCat = null; paintSel(); } }, 'See ideas') : null;
    const col = xfer || sugg ? h('span', { class: 'f-col' }, field, sugg, xfer) : field;
    // Where you sleep, from the stop's stays: the name on a stay's first night, a line on the nights after; "To book" where there's none.
    let stay = null;
    if (live && o.place) {
      const x = stayOn(o.stays || [], o.off), prev = o.off > 0 ? stayOn(o.stays || [], o.off - 1) : null;
      const bedI = h('span', { class: 'f-bed', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + HL_ICONS.stay + '"/></svg>' });
      // the stay's name (or "Stay to book") on its first night; "Night 2 of 3" on the nights after
      const first = x ? x.off === o.off : (o.off === 0 || !!prev);
      const runN = x ? x.n : (() => { let k = o.off; const S = o.stays || []; while (k > 0 && !stayOn(S, k - 1)) k--; let e = o.off; while (e + 1 < (o.n || 0) && !stayOn(S, e + 1)) e++; return { k, n: e - k + 1 }; })();
      // a booking that leaves nights of the stop uncovered: its nights say the dates don't match, the others that there's no stay
      const G = tailGap(o.stays || [], o.n || 0);
      const issue = x && isBooked(x) ? stayIssue(idx - o.off + x.off, o.place, x) : '';   // a booking that no longer lines up: every night of it says so, in red
      const misN = issue ? 'cov' : G.n ? (x === G.booked ? 'cov' : !x && o.off >= G.first ? 'un' : '') : '';
      const chk = toCheck(x);   // an imported booking still to check
      const lab = misN === 'cov' ? 'Dates don’t match' : misN === 'un' ? 'No stay this night'
        : first ? (x ? (chk ? 'Check booking' : x.status === 'booked' ? x.name || 'Booked' : 'Book on arrival') : 'Book a stay') : 'Night ' + (x ? o.off - x.off + 1 : o.off - runN.k + 1) + ' of ' + (x ? x.n : runN.n);
      const kind = misN ? ' todo mis' : !first ? ' cont' : chk ? ' chk' : x && x.status === 'booked' ? ' ok' : x ? ' arr' : ' todo';
      stay = h('span', { class: 'f-stay' + kind },
        h('span', { class: 'f-stay-b' + (x && x.status === 'booked' && !chk ? '' : ' none'), title: issue || (misN ? lab + ' · open the day to fix it' : !first ? lab : chk ? 'From your plan: ' + (x.name || 'a stay') + '. Open the day to check it' : x && x.status === 'booked' ? 'Stay · ' + lab : x ? 'Book on arrival' : 'No stay booked') }, first || misN ? bedI : null, lab));
    }
    const el = h('div', { class: rowCls + (sugg ? ' hass' : '') + (stay ? ' hasstay' : ''), 'data-day': d.id }, ...[box, col, stay].filter(Boolean));   // removing a day is in its panel
    // clicking a day opens it (its details beside, the map zoomed to its stop); clicking it again closes it
    if (o.place) { el.setAttribute('role', 'button'); el.tabIndex = 0; el.setAttribute('aria-expanded', String(selDay === d.id));
      el.addEventListener('click', e => { if (e.target.closest('button,a')) return; selectDay(d.id); });
      el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); selectDay(d.id); } }); }
    return el;
  }

  // – N nights +
  function nights(n, onSet, label, min) {
    min = min == null ? 1 : min;   // a stop's nights can go to 0 (it asks first, then the stop goes)
    return h('span', { class: 'nights' },
      h('button', { class: 'mini', 'aria-label': 'One night less' + (label ? ' in ' + label : ''), disabled: n <= min, onclick: () => onSet(n - 1) }, '–'),
      h('b', null, plural(n, 'night')),
      h('button', { class: 'mini', 'aria-label': 'One night more' + (label ? ' in ' + label : ''), onclick: () => onSet(n + 1) }, '+'));
  }

  /* The place input with autocomplete, nights, an Add button once a place is typed,
     and faded "Free day" rows for the days it will add (only while the input is in use). */
  let nextOpen = false;   // the phase's "Add next stop" is open as a form (it opens again after a stop is added, for the next one)
  function stopRow(o) {
    if (o.fold && !nextOpen && !draft.text.trim())
      return h('div', { class: 'stop-add folded' }, h('button', { class: 'addb', onclick: () => { nextOpen = true; renderTrip('planner'); focusAdd(); } }, '+ Add next stop'),
        // beside it: on to the next phase, in its colour, or the end of the trip on the last one
        o.next ? h('button', { class: 'contb', style: { '--pc': o.next.colour }, onclick: o.next.go }, 'Continue to: ' + o.next.name,
          h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>' }))
          : o.lastPhase ? h('span', { class: 'endt' }, 'End of trip') : null);
    const inp = h('input', { class: 'f-in stop-in', placeholder: o.placeholder, value: draft.text, autocomplete: 'off', role: 'combobox',
      'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-label': o.placeholder, id: o.id || null });
    const list = h('div', { class: 'ac hidden', role: 'listbox' });
    const add = h('button', { class: 'btn primary small' + (draft.text.trim() || o.start ? '' : ' hidden'), onclick: () => go() }, 'Add');   // the Add a phase card always shows it
    const nb = h('b', null, plural(draft.nights, 'night'));
    const minus = h('button', { class: 'mini', 'aria-label': 'One night less', disabled: draft.nights <= 1, onclick: () => setN(draft.nights - 1) }, '–');
    const plus = h('button', { class: 'mini', 'aria-label': 'One night more', onclick: () => setN(draft.nights + 1) }, '+');
    const ghosts = h('div', { class: 'f-ghosts hidden' });
    let items = [], acI = 0, seq = 0, timer = null, focused = false;
    const using = () => o.start || focused || !!draft.text.trim();   // the Add a phase card always shows the days the nights will take
    function paintGhosts() {
      ghosts.classList.toggle('hidden', !using());
      const rows = [];
      for (let k = 0; k < draft.nights; k++) {
        const idx = o.ghostFrom + k, date = o.fmt.dateAt(idx);
        rows.push(h('div', { class: 'f-row gh' }, h('span', { class: 'f-day' }, date ? [h('span', null, wd(date).toUpperCase()), h('strong', null, pd(date).getUTCDate())] : [h('span', null, 'DAY'), h('strong', null, idx + 1)]),
          h('span', { class: 'muted' }, 'Free day')));
      }
      ghosts.replaceChildren(...rows);
    }
    function setN(v) { draft.nights = Math.max(1, Math.min(LAYOUT.MAX_DAYS, v)); nb.textContent = plural(draft.nights, 'night'); minus.disabled = draft.nights <= 1; paintGhosts(); if (o.onChange) o.onChange(); }
    function paintList() {
      const open = focused && items.length > 0;
      list.classList.toggle('hidden', !open); inp.setAttribute('aria-expanded', open ? 'true' : 'false');
      list.replaceChildren(...items.map((it, k) => h('button', { class: 'ac-i' + (k === acI ? ' on' : ''), role: 'option', 'aria-selected': k === acI ? 'true' : 'false',
        onmousedown: e => { e.preventDefault(); choose(it); } }, h('strong', null, it.name), it.label ? h('span', { class: 'muted' }, it.label) : null)));
    }
    function choose(it) { draft.text = it.name; draft.pick = it; inp.value = it.name; items = []; paintList(); add.classList.remove('hidden'); if (o.onChange) o.onChange(); }
    function go() {
      const v = draft.text.trim(); if (!v) { inp.focus(); return; }
      const pk = draft.pick && draft.pick.name === v ? draft.pick : null, nn = draft.nights;
      resetDraft(); o.onAdd(v, pk, nn);
    }
    inp.addEventListener('input', () => {
      draft.text = inp.value; draft.pick = null;
      add.classList.toggle('hidden', !draft.text.trim() && !o.start); paintGhosts(); if (o.onChange) o.onChange();
      clearTimeout(timer); const my = ++seq;
      timer = setTimeout(async () => { const r = await PLACES.suggest(draft.text); if (my !== seq) return; items = r; acI = 0; paintList(); }, 250);
    });
    inp.addEventListener('keydown', e => {
      const open = !list.classList.contains('hidden');
      if (e.key === 'ArrowDown' && open) { e.preventDefault(); acI = (acI + 1) % items.length; paintList(); }
      else if (e.key === 'ArrowUp' && open) { e.preventDefault(); acI = (acI - 1 + items.length) % items.length; paintList(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (open) choose(items[acI]); else go(); }
      else if (e.key === 'Escape') { items = []; paintList(); }
    });
    inp.addEventListener('focus', () => { focused = true; paintGhosts(); paintList(); });
    inp.addEventListener('blur', () => setTimeout(() => { focused = false; items = items; paintList(); paintGhosts(); }, 150));
    paintGhosts();
    if (o.fold || o.open) {   // the open form, as designed: Next stop, the place and its nights, where it goes, Add and Cancel
      if (o.fold) add.classList.remove('hidden');   // a new phase's form keeps Add hidden until a place is typed
      const cancel = o.onCancel !== undefined ? o.onCancel : () => { nextOpen = false; resetDraft(); renderTrip('planner'); };
      return h('div', { class: 'stop-add open' }, h('span', { class: 'stop-lab' }, o.lab || 'Next stop'),
        h('div', { class: 'f-stop add' }, h('span', { class: 'ac-wrap' }, inp, list), h('span', { class: 'nights nbox' }, minus, nb, plus)),
        o.hint ? h('span', { class: 'stop-hint' }, o.hint) : null,
        h('div', { class: 'stop-acts' }, add, cancel ? h('button', { class: 'stop-cancel', onclick: cancel }, 'Cancel') : null),
        ghosts);
    }
    return h('div', { class: 'stop-add' },
      h('div', { class: 'f-stop add' }, h('span', { class: 'f-ico' }, svg(PIN_ADD)),
        h('span', { class: 'ac-wrap' }, inp, list),
        h('span', { class: 'nights' }, minus, nb, plus), add),
      o.hint ? h('span', { class: 'muted stop-hint' }, o.hint) : null,
      ghosts);
  }

  /* Empty trip ("Let's get started.") or a new phase after the last one ("Add a phase"). */
  function startCard(L, fmt) {
    const first = !L.phases.length, n = L.phases.length;
    const title = h('h2', { class: 'pc-name start-t' });
    const sub = h('span', { class: 'pc-meta' });
    const paint = () => {
      const guess = PLACES.phaseNameFor(draft.pick);
      title.textContent = draft.text.trim() ? (guess || (first ? 'First phase' : 'Phase ' + (n + 1))) : (first ? 'Let\'s get started.' : 'Add a phase');
      title.classList.toggle('preview', !!draft.text.trim());
      sub.textContent = plural(L.free.length, 'day') + ' to plan' + (first ? ' · add where the trip starts' : ' · add where it starts');
    };
    paint();
    const row = stopRow({ id: 'firststop', placeholder: first ? 'Where does the trip start?' : 'Where does the next phase start?', ghostFrom: fmt.freeStart, fmt, start: !first,   // Add a phase (days to plan): Add and the free days show from the start
      hint: first ? 'The first place names the first phase after its country. Press Enter to add.' : 'The place names the new phase after its country. Press Enter to add.',
      open: true, lab: first ? 'First stop' : 'First stop of the new phase', onCancel: first ? null : () => { addingPhase = false; resetDraft(); renderTrip('planner'); },
      onChange: paint, onAdd: (place, pk, nn) => firstStopAdd(place, pk, nn) });
    return h('section', { class: 'pcard live start' },
      h('div', { class: 'pc-head' }, h('i', { class: 'pc-sw', style: { background: LAYOUT.nextColour(L) } }), title, sub),   // Cancel sits with Add in the form
      h('div', { class: 'pc-body' }, h('div', { class: 'flow' }, row)));
  }

  function phaseMenu(L, i, p) {
    const menu = h('div', { class: 'menu pmenu' + (openMenu === p.id ? '' : ' hidden') },
      h('button', { disabled: i === 0, onclick: () => { openMenu = null; movePhaseFlow(i, i - 1); } }, 'Move earlier'),
      h('button', { disabled: i === L.phases.length - 1, onclick: () => { openMenu = null; movePhaseFlow(i, i + 1); } }, 'Move later'),
      h('button', { onclick: () => { openMenu = null; colourPhotoModal(p.id); } }, 'Colour & photo…'),
      L.phases.length > 1 ? h('hr') : null,   // a trip's only phase can't be deleted
      L.phases.length > 1 ? h('button', { class: 'danger', onclick: () => { openMenu = null; deletePhaseFlow(i); } }, 'Delete phase') : null);
    const more = h('button', { class: 'icon-btn small', 'aria-label': 'More for ' + LAYOUT.nameOf(L, i), onclick: e => {
      e.stopPropagation(); const open = menu.classList.contains('hidden');
      document.querySelectorAll('.pmenu').forEach(m => m.classList.add('hidden')); menu.classList.toggle('hidden', !open); openMenu = open ? p.id : null; } }, svg(ICON.more));
    return h('div', { class: 'menu-wrap' }, more, menu);
  }

  async function renamePhase(id, v) {
    const row = tripData.phases.find(x => x.id === id);
    if (row) { row.name = v; row.auto_name = false; }
    // After any layout save still on its way, so an older layout can't put the old name back.
    let { error } = await (layoutQueue = layoutQueue.then(() => sb.from('phases').update({ name: v, auto_name: false }).eq('id', id)));
    // Before migration 003 runs there is no auto_name column: save the name alone.
    if (error && /auto_name/.test(error.message || '')) ({ error } = await sb.from('phases').update({ name: v }).eq('id', id));
    if (error) toast('Couldn\'t save the name: ' + errText(error), true);
    else if (tripData && currentTab() === 'planner' && document.querySelector('.planner')) renderTrip('planner');
  }

  // Name a phase from its first stop while it is still auto-named (country, or continent for a country).
  function autoName(layout, i, pk) {
    const p = layout.phases[i], row = tripData.phases.find(x => x.id === p.id);
    if (row && row.auto_name === false) return;
    const guess = PLACES.phaseNameFor(pk);
    if (!guess) return;
    const placed = LAYOUT.stopsOf(p).filter(s => s.place).length;
    if (placed === 1 || !(p.name || '').trim()) p.name = guess;
  }

  // Keep where each place is (for the map later). Same name on the same trip = same place.
  function rememberPlace(pk) {
    if (!pk || !tripData) return;
    const list = tripData.places || (tripData.places = []);   // the phase map reads these
    if (pk.lat != null && !list.some(x => x.name === pk.name)) list.push({ name: pk.name, lat: pk.lat, lng: pk.lng });
    sb.from('places').upsert({ trip_id: tripData.trip.id, name: pk.name, lat: pk.lat, lng: pk.lng, country: pk.country, found_as: pk.label || null },
      { onConflict: 'trip_id,name' }).then(r => { if (r && r.error) console.warn('place not saved', r.error.message); });
  }
  const focusAdd = () => { if (!nextOpen) { nextOpen = true; if (document.querySelector('.pcard.live .stop-add.folded')) renderTrip('planner'); } setTimeout(() => { const el = document.querySelector('.pcard.live .stop-in'); if (el) el.focus(); }, 30); };

  function addStopTo(i, place, pk, nn) {
    const L = currentLayout(), res = LAYOUT.addStop(L, i, place, nn);
    if (res.error) { toast(res.error, true); return; }
    autoName(res.layout, i, pk);
    const diff = bookingDiff(L, res.layout), go = () => { rememberPlace(pk); commitChange(res, diff); focusAdd(); };
    if (!diff.moved.length) return go();
    askBox({ title: 'Add ' + place + ' for ' + plural(nn, 'night') + '?', text: 'Everything after moves later. Your plans and anything not booked yet move with it; booked items keep their dates.',
      sections: [{ head: 'Bookings that won’t line up', items: bkItems(diff.moved), note: 'Each one shows a note on its day until you change the booking.' }], keep: 'Keep as is', go: 'Add stop', onGo: go });
  }

  /* ───── Removing and adding: stops, days and phases ─────
     A stop goes only when its nights go to 0 (or its only day is removed): always asked, except the phase's only stop with
     nothing booked, which leaves the phase empty. Fewer nights just happen. More nights, or a new stop, ask first when booked
     items would no longer line up. A day with a plan, notes or bookings asks first (or clear it and keep the day). */
  function legAfterRemoval(L, i, s) {
    const stops = []; L.phases.forEach((q, pi) => LAYOUT.stopsOf(q).forEach(t => { if (t.place) stops.push({ pi, t }); }));
    const k = stops.findIndex(o => o.pi === i && o.t.start === s.start), a = stops[k - 1], b = stops[k + 1];
    if (!a || !b || a.t.place === b.t.place) return '';
    const at = placeAt(), pa = at[a.t.place], pb = at[b.t.place], km = pa && pb ? PLACES.km(pa, pb) : null;
    return 'You’ll go from ' + a.t.place + ' straight to ' + b.t.place + (km ? ', about ' + (Math.round(km / 10) * 10).toLocaleString('en') + ' km' : '') + '. A way to get there is suggested on ' + b.t.place + '’s first day.';
  }
  function askStop(L, i, s, res, diff) {
    const p = L.phases[i], only = p.days.length === s.n, later = diff.moved.filter(o => !diff.part.includes(o));
    const leg = legAfterRemoval(L, i, s);
    askBox({ title: 'Remove ' + s.place + '?',
      text: 'With 0 nights, ' + s.place + ' comes off the trip. Its ' + plural(s.n, 'day') + ', plans and notes go, and everything after moves ' + plural(s.n, 'day') + ' earlier.' + (only ? ' ' + LAYOUT.nameOf(L, i) + ' will have no days left.' : '') + (leg ? ' ' + leg : ''),
      sections: [{ head: 'Booked', items: bkItems(diff.gone.concat(diff.part)), note: 'Bookings only on these days go off the plan, not on a day. They show on a day again when one with their date comes back.' },
        { head: 'Later bookings that won’t line up', items: bkItems(later), note: 'Bookings keep their dates. Each one shows a note on its day until you change it.' }],
      keep: 'Keep stop', go: 'Remove stop', onGo: () => { closeDayIn(s, p); commitChange(res, diff); } });
  }
  const closeDayIn = (s, p) => { for (let j = s.start; j < s.start + s.n; j++) if (p.days[j] && p.days[j].id === selDay) { closeDay(); return; } };
  function stopNights(i, s, v) {
    const L = currentLayout(), res = LAYOUT.setStopNights(L, i, s.start, v);
    if (res.error) { toast(res.error, true); return; }
    const diff = bookingDiff(L, res.layout), p = L.phases[i], only = p.days.length === s.n;
    if (v === 0) {
      nightsOpen = null;
      if (only && !diff.any) { closeDayIn(s, p); return commitChange(res, diff, { msg: 'Removed ' + s.place + ' · ' + LAYOUT.nameOf(L, i) + ' has no days left' }); }
      return askStop(L, i, s, res, diff);
    }
    if (v > s.n && diff.moved.length) {
      const d = v - s.n;
      return askBox({ title: (d === 1 ? 'Add a night to ' : 'Add ' + plural(d, 'night') + ' to ') + s.place + '?', text: 'Everything after moves ' + plural(d, 'day') + ' later. Your plans and anything not booked yet move with it; booked items keep their dates.',
        sections: [{ head: 'Bookings that won’t line up', items: bkItems(diff.moved), note: 'Each one shows a note on its day until you change the booking.' }], keep: 'Keep as is', go: d === 1 ? 'Add night' : 'Add nights', onGo: () => commitChange(res, diff) });
    }
    if (v < s.n) closeDayIn({ start: s.start + v, n: s.n - v }, p);
    commitChange(res, diff);
  }
  function removeDayFlow(i, j) {
    const L = currentLayout(), p = L.phases[i], d = p.days[j], st = LAYOUT.stopsOf(p).find(x => j >= x.start && j < x.start + x.n);
    if (st && st.place && st.n === 1) { const r0 = LAYOUT.setStopNights(L, i, st.start, 0); if (r0.error) return toast(r0.error, true); return askStop(L, i, st, r0, bookingDiff(L, r0.layout)); }
    const res = LAYOUT.removeDay(L, i, j); if (res.error) return toast(res.error, true);
    const diff = bookingDiff(L, res.layout), idx = LAYOUT.startIdx(L, i) + j, word = tripData.trip.start_date ? md(dayDate(idx)) : 'Day ' + (idx + 1);
    const here = diff.gone.concat(diff.part), later = diff.moved.filter(o => !diff.part.includes(o));
    const go = () => { if (selDay === d.id) closeDay(); commitChange(res, diff); };
    if (!(d.plan || '').trim() && !(d.notes || '').trim() && !diff.any) return go();
    askBox({ title: 'Remove ' + word + '?', text: 'Its plan and notes go. ' + (st && st.place ? st.place + ' becomes ' + plural(st.n - 1, 'night') + ', and everything after moves a day earlier.' : 'Everything after moves a day earlier.'),
      sections: [{ head: 'Booked', items: bkItems(here), note: [diff.gone.length ? 'Bookings only on this day go off the plan, not on a day. They show on a day again when one with their date comes back.' : '', diff.part.length ? 'A stay booked for more nights stays with the stop, and its days show that it no longer fits.' : ''].filter(Boolean).join(' ') },
        { head: 'Later bookings that won’t line up', items: bkItems(later), note: 'Bookings keep their dates. Each one shows a note on its day until you change it.' }],
      link: { label: 'Or clear its plan and notes, and keep the day' + (here.length ? ' (bookings stay)' : ''), fn: () => clearDay(d.id, word) },
      keep: 'Keep day', go: 'Remove day', onGo: go });
  }
  async function clearDay(id, word) {
    const row = tripData.days.find(x => x.id === id); if (!row) return;
    const old = { plan: row.plan || null, notes: row.notes || null };
    row.plan = null; row.notes = null; renderTrip('planner');
    if (!await saveDayField(id, { plan: null, notes: null })) return;
    toast('Cleared ' + word + ' · the day stays', false, async () => { Object.assign(row, old); renderTrip('planner'); await saveDayField(id, old); });
  }
  function deletePhaseFlow(i) {
    const L = currentLayout(), p = L.phases[i], name = LAYOUT.nameOf(L, i);
    const res = LAYOUT.removePhase(L, i, 'plan'), diff = bookingDiff(L, res.layout);
    const inside = diff.gone.concat(diff.part), has = LAYOUT.phaseHasContent(L, i) || inside.length > 0;
    const done = r => { lastPhase = curPhase; curPhase = Math.max(0, r.into != null ? r.into : Math.min(i, r.layout.phases.length - 1)); selDay = null; };
    if (!has && !diff.any) { done(res); return commitChange(res, diff); }
    const into = i > 0 ? i - 1 : i + 1, nStops = LAYOUT.stopsOf(p).filter(x => x.place).length;
    askBox({ title: 'Delete ' + name + '?',
      text: (has ? 'It has ' + plural(nStops, 'stop') + ' over ' + plural(p.days.length, 'day') + ', with plans' + (inside.length ? ' and bookings' : '') + '. ' : '') + (p.days.length ? 'If you delete it, its ' + plural(p.days.length, 'day') + ' go to the end of the trip as days to plan, and the phases after it move earlier.' : ''),
      sections: [{ head: 'Booked', items: bkItems(inside), note: 'If you delete it, these go off the plan, not on a day.' },
        { head: 'Later bookings that won’t line up', items: bkItems(diff.moved.filter(o => !inside.includes(o))), note: 'Bookings keep their dates. Each one shows a note on its day until you change it.' }],
      keep: 'Keep phase', alt: has && L.phases[into] ? { label: 'Move plans and bookings into ' + LAYOUT.nameOf(L, into), fn: () => { const r2 = LAYOUT.removePhase(L, i, 'merge'); if (r2.error) return toast(r2.error, true); done(r2); commitChange(r2, bookingDiff(L, r2.layout)); } } : null,
      go: 'Delete phase, keep the days to plan', onGo: () => { done(res); commitChange(res, diff); } });
  }
  function movePhaseFlow(i, to) {
    const L = currentLayout(), res = LAYOUT.movePhase(L, i, to);
    if (res.error) return toast(res.error, true);
    curPhase = to; commitChange(res, bookingDiff(L, res.layout));
  }
  function firstStopAdd(place, pk, nn) {
    const res = LAYOUT.firstStop(currentLayout(), place, nn);
    if (res.error) { toast(res.error, true); return; }
    autoName(res.layout, res.phaseIndex, pk); rememberPlace(pk);
    lastPhase = curPhase; curPhase = res.phaseIndex; addingPhase = false;
    commitLayout(res.layout, res.msg); focusAdd();
  }

  // Colour & photo for a phase (from its ••• menu).
  function colourPhotoModal(phaseId) {
    const p = tripData.phases.find(x => x.id === phaseId);
    if (!p) return;
    modal((box, close) => {
      let colour = LAYOUT.pairOf(p.colour).dark;
      const sw = h('div', { class: 'cp-swatches' });
      const drawSw = () => sw.replaceChildren(...PALETTE.map(([label, c]) => h('button', { type: 'button', title: label, 'aria-label': label,
        'aria-pressed': String(colour === c), class: colour === c ? 'on' : '', style: { background: c }, onclick: () => { colour = c; drawSw(); } })));
      drawSw();
      const url = h('input', { class: 'input', type: 'url', placeholder: 'https://…', value: p.photo_url || '' });
      const credit = h('input', { class: 'input', placeholder: 'e.g. Photo: Jane Doe / Unsplash', value: p.photo_credit || '' });
      const err = h('div', { class: 'notice warn hidden' });
      box.append(h('h2', null, (p.name || 'Phase') + ' · colour & photo'), h('p', { class: 'lead' }, 'The colour marks this phase everywhere; the photo heads it in Carryon.'),
        h('form', { onsubmit: async e => {
          e.preventDefault();
          const u = url.value.trim();
          if (u && !/^https:\/\//i.test(u)) { err.textContent = 'The photo link has to start with https://'; err.classList.remove('hidden'); return; }
          const patch = { colour: colour || null, photo_url: u || null, photo_credit: credit.value.trim() || null };
          const { error } = await sb.from('phases').update(patch).eq('id', p.id);
          if (error) { err.textContent = errText(error); err.classList.remove('hidden'); return; }
          Object.assign(p, patch); close(); renderTrip(currentTab()); toast('Saved');
        } },
          h('div', { class: 'field' }, h('span', null, 'Colour'), sw),
          h('label', { class: 'field' }, h('span', null, 'Photo link (optional)'), url),
          h('label', { class: 'field' }, h('span', null, 'Photo credit'), credit), err,
          h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
    });
  }

  /* ───────────── trip menu actions ───────────── */
  function renameModal() {
    const t = tripData.trip;
    modal((box, close) => {
      const name = h('input', { class: 'input', value: t.name, maxlength: 80 });
      const sub = h('input', { class: 'input', value: t.subtitle || '', maxlength: 120, placeholder: 'Optional, e.g. "Hiking from Patagonia to Peru"' });
      box.append(h('h2', null, 'Rename trip'), h('p', { class: 'lead' }, 'Shown at the top of Carryon.'),
        h('form', { onsubmit: async e => {
          e.preventDefault();
          if (!name.value.trim()) return name.focus();
          const patch = { name: name.value.trim(), subtitle: sub.value.trim() || null };
          const { error } = await sb.from('trips').update(patch).eq('id', t.id);
          if (error) return toast(errText(error), true);
          Object.assign(t, patch); close(); renderTrip(currentTab());
        } }, h('label', { class: 'field' }, h('span', null, 'Name'), name), h('label', { class: 'field' }, h('span', null, 'Subtitle'), sub),
          h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
    });
  }

  /* ───────────── trip dates (header "Edit dates") ───────────── */
  let editingDates = false;
  const longDate = iso => pd(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  function metaText(t) {
    if (!t.start_date) return plural(t.length_days, 'day') + ' · no dates yet';
    return longDate(t.start_date) + ' – ' + longDate(t.end_date) + ', ' + pd(t.end_date).getUTCFullYear() + ' · ' + plural(t.length_days, 'day');
  }
  // Save a change to the trip's start date / length, reload its days, show msg (with Undo when undoPatch is given).
  async function patchTrip(patch, msg, undoPatch) {
    const t = tripData.trip;
    const { data, error } = await sb.from('trips').update(patch).eq('id', t.id).select().single();
    if (error) { toast(/DAYS_WITH_CONTENT/.test(error.message) ? 'Some days at the end have plans. Reload and try again.' : errText(error), true); return false; }
    const fresh = await loadTrip(t.id).catch(() => null);
    if (fresh) tripData = fresh; else Object.assign(t, data);
    if (patch.start_date && await attachUnplaced(null).catch(() => false)) await reloadBookings();   // dates (again): booked items go back onto the day with their date
    renderTrip(currentTab());
    if (msg) toast(msg, false, undoPatch ? () => patchTrip(undoPatch, 'Undone') : null);
    return true;
  }
  function changeLength(n) {
    const t = tripData.trip;
    if (n < 1 || n > MAX_DAYS) return;
    if (n > t.length_days) return patchTrip({ length_days: n }, 'Trip is now ' + plural(n, 'day') + ' · new day added at the end', { length_days: t.length_days });
    const cut = tripData.days.filter(d => d.idx >= n);
    const full = cut.filter(d => (d.location || '').trim() || (d.plan || '').trim() || (d.notes || '').trim());
    if (!full.length) return patchTrip({ length_days: n }, 'Trip is now ' + plural(n, 'day'), { length_days: t.length_days });
    confirmBox('Remove ' + full.map(dayName).join(', ') + '?', 'The last day of the trip has plans. Making the trip shorter deletes ' + (full.length === 1 ? 'it' : 'them') + '.',
      'Delete and shorten', async () => {
        const { error } = await sb.from('days').delete().in('id', full.map(d => d.id));
        if (error) return toast(errText(error), true);
        await patchTrip({ length_days: n }, 'Trip is now ' + plural(n, 'day'));
      }, true);
  }
  function datesEditor() {
    const t = tripData.trip;
    const done = h('button', { class: 'btn small primary', onclick: () => { editingDates = false; renderTrip(currentTab()); } }, 'Done');
    let startPart;
    if (t.start_date) {
      const inp = h('input', { class: 'input date-chip', type: 'date', value: t.start_date, 'aria-label': 'Start date',
        onchange: e => { if (e.target.value && e.target.value !== t.start_date) changeStart(e.target.value); } });
      startPart = h('span', { class: 'de-group' }, h('span', { class: 'de-label' }, 'Starts'), inp,
        h('button', { class: 'link-btn', onclick: () => removeStart() }, 'Remove start date'));
    } else if (settingStart) {
      const inp = h('input', { class: 'input date-chip', type: 'date', 'aria-label': 'Day 1 date',
        onchange: e => { if (e.target.value) { settingStart = false; patchTrip({ start_date: e.target.value }, 'Day 1 is ' + longDate(e.target.value), { start_date: null }); } } });
      setTimeout(() => inp.focus(), 20);
      startPart = h('span', { class: 'de-group' }, h('span', { class: 'de-label' }, 'Day 1 is'), inp,
        h('button', { class: 'icon-x', 'aria-label': 'Cancel', onclick: () => { settingStart = false; renderTrip(currentTab()); } }, '×'));
    } else {
      startPart = h('button', { class: 'btn small', onclick: () => { settingStart = true; renderTrip(currentTab()); } }, 'Set start date');
    }
    const n = t.length_days;
    const len = h('span', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'One day less', disabled: n <= 1, onclick: () => changeLength(n - 1) }, '–'),
      h('strong', null, plural(n, 'day')),
      h('button', { type: 'button', 'aria-label': 'One day more', disabled: n >= MAX_DAYS, onclick: () => changeLength(n + 1) }, '+'));
    return h('div', { class: 'dates-editor' }, startPart, h('span', { class: 'de-group' }, h('span', { class: 'de-label' }, 'Length'), len), h('div', { class: 'spacer' }), done);
  }
  let settingStart = false;
  /* New start date: plans and anything not booked yet move to the new dates; booked items keep theirs (ask first). */
  function changeStart(v) {
    const t = tripData.trip, old = t.start_date, idx0 = id => (tripData.days.find(d => d.id === id) || {}).idx;
    // the booked items that won't be on their date with the new start (one the change puts back on its date isn't listed)
    const on = bookedAll().filter(o => o.x.day_id && idx0(o.x.day_id) != null && LAYOUT.dateAt(v, idx0(o.x.day_id)) !== bkDate(o.x, o.type));
    const go = () => patchTrip({ start_date: v }, 'Trip now starts ' + longDate(v) + (on.length ? ' · ' + bkCount(on.length) + ' keep their dates and need updating' : ''), { start_date: old });
    if (!old || !on.length) return go();
    const idxOf = id => (tripData.days.find(d => d.id === id) || {}).idx;
    askBox({ title: 'Start the trip on ' + md(v) + '?', text: 'Your plans and anything not booked yet move to the new dates (' + md(v) + ' – ' + md(LAYOUT.dateAt(v, t.length_days - 1)) + '). Booked items keep their dates, so they’ll need updating.',
      sections: [{ head: 'Booked items to update', items: on.map(o => ({ icon: bkIcon(o.x, o.type), title: bkName(o.x, o.type), sub: 'Booked for ' + md(bkDate(o.x, o.type)) + ' · your plan will have it on ' + md(LAYOUT.dateAt(v, idxOf(o.x.day_id))) })),
        note: 'Each one shows a note on its day until you change the booking.' }],
      keep: 'Keep dates', go: 'Change dates', onGo: go });
    renderTrip(currentTab());   // the date field goes back to the old date until they choose
  }
  /* No dates: plans and anything not booked yet stay as they are, by day number; booked items keep their dates and come off
     their days (ask first). Dates again: they go back onto the day with their date. */
  function removeStart() {
    const t = tripData.trip, on = bookedAll().filter(o => o.x.day_id);
    const go = async () => {
      const ids = k => on.filter(o => o.type === k).map(o => o.x.id), jobs = [];
      if (ids('stay').length) jobs.push(sb.from('stays').update({ day_id: null }).in('id', ids('stay')));
      if (ids('transfer').length) jobs.push(sb.from('transfers').update({ day_id: null }).in('id', ids('transfer')));
      const bad = (await Promise.all(jobs)).find(r => r && r.error); if (bad) return toast(errText(bad.error), true);
      await patchTrip({ start_date: null }, 'Start date removed · ' + plural(t.length_days, 'day') + ', no dates yet' + (on.length ? ' · ' + bkCount(on.length) + ' now not on a day' : ''), { start_date: t.start_date });
    };
    if (!on.length) return go();
    askBox({ title: 'Remove the trip’s dates?', text: 'Your plans and anything not booked yet stay as they are, by day number. Booked items keep their dates and come off their days.',
      sections: [{ head: 'Off their days', items: on.map(o => ({ icon: bkIcon(o.x, o.type), title: bkName(o.x, o.type), sub: 'Booked for ' + md(bkDate(o.x, o.type)) })), note: 'Add dates again and they show on their days.' }],
      keep: 'Keep dates', go: 'Remove dates', onGo: go });
  }

  async function toggleArchive() {
    const t = tripData.trip;
    const { error } = await sb.from('trips').update({ archived: !t.archived }).eq('id', t.id);
    if (error) return toast(errText(error), true);
    t.archived = !t.archived; toast(t.archived ? 'Archived' : 'Unarchived'); renderTrip(currentTab());
  }

  /* ───────────── Bookings tab (wireframes 27–27h) ─────────────
     Everything to book on the trip, in five kinds: stays, flights, bus / train / ferry and the rest, car rentals, and
     activities. The main page has a card for each (how many are booked, what's left, what needs attention, what's been
     paid) and the total; a card opens its own page with a table. Stays and transfers come from the plan, the same as the
     day panel (a stay per stop, nights with none "to book", the route's legs, your own transfers, booked items not on a
     day); activities are your own, each on a day.
     In a table: the status button changes a row (To book, Book on arrival, Mark as booked…); a row that isn't "to book"
     edits cell by cell, in place (an activity always does); Find opens booking sites; a booked row's date cells open a
     date and time picker. Phase and Status stay put while the table scrolls sideways. */
  let bkView = null, bkFilter = 'all', bkGoDay = null;   // the kind's page open (null: the cards) · its filter · Open day
  let bkPop = null;   // the open menu: { kind: 'st' | 'find' | 'ty' | 'dt', key, … }
  let bkEd = null;    // the cell being edited: { key, f }
  let bkSX = 0;       // how far the table is scrolled sideways (kept across redraws)
  const ACT_TYPES = ['Tickets', 'Tour', 'Class', 'Experience', 'Restaurant', 'Other'];
  const ACT_ICON = { Tickets: LI('M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4zM14 6v2M14 11v2M14 16v2'),
    Tour: LI('M5 21V4M5 4h11l-2 4 2 4H5'), Class: LI('M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5'),
    Experience: LI('M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z'), Restaurant: LI('M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 2-3 4-3 7h3v11'),
    Other: LI('M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z') };
  const OTHER_TYPES = [['train', 'Train'], ['bus', 'Bus'], ['boat', 'Ferry'], ['other', 'Other']];
  const BK_KINDS = [
    { key: 'stays', name: 'Stays', unit: 'stay', icon: () => BED_ICON, lead: 'contact' },
    { key: 'flights', name: 'Flights', unit: 'flight', icon: () => LEG_ICON.fly },
    { key: 'other', name: 'Bus, train, ferry & other', unit: 'transfer', icon: () => LEG_ICON.train, typed: true },
    { key: 'cars', name: 'Car rentals', unit: 'rental', icon: () => LEG_ICON.drive, lead: 'car' },
    { key: 'acts', name: 'Activities', unit: 'activity', units: 'activities', icon: () => ACT_ICON.Tickets, typed: true, lead: 'location' }];
  const BK_ST = { ok: 'Booked', todo: 'To book', arr: 'Book on arrival' };
  const BK_TABLE = { stay: 'stays', transfer: 'transfers', activity: 'activities' };
  const privOf = (type, id) => (id && (tripData.priv || []).find(p => p.booking_type === type && p.booking_id === id)) || {};
  const bkSecOf = x => { const k = kindOf(x.kind); return k === 'flight' ? 'flights' : k === 'car' ? 'cars' : 'other'; };
  const bkTime = (a, b, plus) => a && b ? hm5(a) + ' → ' + hm5(b) + (plus ? ' +' + plus : '') : a ? 'from ' + hm5(a) : '';
  const bkUnits = (K, n) => plural(n, K.unit, K.units);
  const BK_GONE = 'Not on a day: its day was removed. It shows on a day again when one with its date comes back.';
  // a cell's value: what it shows, what it's called when you edit it, and (for a price) the number behind it
  const bkF = (v, label, more) => Object.assign({ v: v == null ? '' : String(v), label }, more || {});

  function bookingRows() {
    const L = currentLayout(), t = tripData.trip, dated = !!t.start_date, rows = [];
    const phOf = q => { const p = q && phaseById(q.id); return { ph: p ? pname(p) : '', col: (p && p.colour) || '#C9C9C9' }; };
    const stayRow = (x, P, place, idx, n, dayId, S, stays, off) => {
      const pv = privOf('stay', x.id), booked = isBooked(x), w = booked && S ? stayIssue(idx, place, x) : '';
      const ci = booked && x.check_in_date ? x.check_in_date : dated ? dayDate(idx) : null, co = booked && x.check_out_date ? x.check_out_date : dated ? dayDate(idx + n) : null;
      return Object.assign({ sec: 'stays', key: x.id ? 'stay:' + x.id : 'stay:' + dayId + ':' + n, id: x.id || null, type: 'stay', x, S, stays, off, n, dayId, idx, w,
        st: booked ? (w ? 'att' : 'ok') : x.status === 'on arrival' ? 'arr' : 'todo', stop: place,
        nn: plural(booked ? nightsOf(x) : n, 'night'),
        f: { name: bkF(x.name, x.kind === 'camping' ? 'Campground' : 'Place name'), address: bkF(x.address, x.kind === 'camping' ? 'Location' : 'Address'),
          contact: x.kind === 'direct' ? bkF(pv.contact, 'Phone or email') : null, notes: bkF(pv.notes, 'Details and notes'), via: bkF(x.booked_via, 'Booked via'),
          price: bkF(pv.price != null ? money(pv.price) : '', 'Price (' + CUR + ')', { raw: pv.price != null ? String(pv.price) : '' }) },
        d1: { date: ci, day: idx, time: hm5(x.check_in_time), sub: x.check_in_time ? 'from ' + hm5(x.check_in_time) : '', tl: 'Check-in time' },
        d2: { date: co, day: idx + n, time: hm5(x.check_out_time), sub: x.check_out_time ? 'by ' + hm5(x.check_out_time) : '', tl: 'Check-out time' },
        find: { place, ci, co }, price: booked || x.status === 'on arrival' ? pv.price : null }, P);
    };
    const xferRow = (x, P, idx, dayId, w, S) => {
      const sec = bkSecOf(x), pv = privOf('transfer', x.id), booked = isBooked(x), k = kindOf(x.kind);
      const date = booked && x.date ? x.date : dated ? dayDate(idx) : null, ad = x.arrive_days || 0;
      const r = Object.assign({ sec, key: x.id ? 'xf:' + x.id : 'auto:' + dayId + ':' + k, id: x.id || null, type: 'transfer', x, dayId, idx, w, k, S,
        st: booked ? (w ? 'att' : 'ok') : x.status === 'on arrival' ? 'arr' : 'todo', stop: x.from_place || '',
        ty: { v: k, label: (OTHER_TYPES.find(o => o[0] === k) || XTYPES.find(o => o[0] === k) || [0, 'Other'])[1], icon: LEG_ICON[XICON[k]] || LEG_ICON.any },
        f: { ref: bkF(x.ref, sec === 'flights' ? 'Flight number' : 'Service'), company: bkF(x.company, sec === 'flights' ? 'Airline' : sec === 'cars' ? 'Company' : 'Operator'),
          from: bkF(x.from_place, sec === 'cars' ? 'Pick-up place' : 'Place'), from2: bkF(x.address, sec === 'cars' ? 'Pick-up address' : 'Station or address'),
          to: bkF(x.to_place, sec === 'cars' ? 'Drop-off place' : 'Place'), to2: bkF(x.to_address, sec === 'cars' ? 'Drop-off address' : 'Station or address'),
          fc: bkF(x.from_code, 'Airport code', { show: x.from_code || x.from_place || '' }), tc: bkF(x.to_code, 'Airport code', { show: x.to_code || x.to_place || '' }),
          car: sec === 'cars' ? bkF(x.ref, 'Car type') : null, notes: bkF(pv.notes, 'Details and notes'), via: bkF(x.booked_via, 'Booked via'),
          price: bkF(pv.price != null ? money(pv.price) : '', 'Price (' + CUR + ')', { raw: pv.price != null ? String(pv.price) : '' }) },
        d1: { date, day: idx, time: hm5(x.departs), time2: hm5(x.arrives), plus: ad, sub: booked ? bkTime(x.departs, x.arrives, ad) : '' },
        find: { from: x.from_place, to: x.to_place, date }, price: booked || x.status === 'on arrival' ? pv.price : null }, P);
      if (sec === 'cars') {
        const drop = date ? LAYOUT.dateAt(date, ad) : null;
        r.d1 = { date, day: idx, time: hm5(x.departs), sub: hm5(x.departs), tl: 'Pick-up time' };
        r.d2 = { date: drop, day: idx + ad, time: hm5(x.arrives), sub: [hm5(x.arrives), ad ? plural(ad, 'day') : ''].filter(Boolean).join(' · '), tl: 'Drop-off time' };
      }
      return r;
    };
    let st = 0;
    L.phases.forEach((q, i) => {
      const P = phOf(q);
      LAYOUT.stopsOf(q).forEach(s => {
        if (!s.place) return;
        const S = { L, p: q, j: s.start, s, st, i }, first = st + s.start, stays = stopStays(S);
        for (let o = 0; o < s.n;) {   // each stay at the stop, and each run of nights with none
          const x = stayOn(stays, o);
          if (x) { if (x.status) rows.push(stayRow(x, P, s.place, first + x.off, x.n, q.days[s.start + x.off].id, S, stays, x.off)); o = x.off + x.n; continue; }
          let e = o; while (e < s.n && !stayOn(stays, e)) e++;
          rows.push(stayRow({ status: 'to book' }, P, s.place, first + o, e - o, q.days[s.start + o].id, S, stays, o)); o = e;
        }
        for (let j = s.start; j < s.start + s.n; j++) {   // the transfers on each of its days
          const Sj = Object.assign({}, S, { j });
          dayTransfers(Sj).forEach(x => { if (x.covered || !x.status || x.status === 'cancelled') return; rows.push(xferRow(x, P, st + j, q.days[j].id, isBooked(x) ? xferIssue(Sj, x) : '', Sj)); });
        }
      });
      st += q.days.length;
    });
    // booked items not on a day: at their date, in the phase that has it
    const phAt = idx => { let k = 0, out = null; L.phases.forEach(q => { if (idx >= k && idx < k + q.days.length) out = q; k += q.days.length; }); return phOf(out); };
    unplaced().forEach(o => {
      const d = o.type === 'stay' ? o.x.check_in_date : o.x.date, idx = dated && d ? diffDays(t.start_date, d) : 0;
      const r = o.type === 'stay' ? stayRow(o.x, phAt(idx), o.x.place || '', idx, nightsOf(o.x), null) : xferRow(o.x, phAt(idx), idx, null, '');
      rows.push(Object.assign(r, { st: 'att', w: BK_GONE }));
    });
    // activities: on their day, or not on a day (their day was removed)
    (tripData.activities || []).forEach(x => {
      const d = x.day_id ? tripData.days.find(dd => dd.id === x.day_id) : null, booked = isBooked(x);
      const idx = d ? d.idx : dated && x.date ? diffDays(t.start_date, x.date) : 0, plan = dated && d ? dayDate(d.idx) : null;
      const w = !d ? BK_GONE : booked && plan && x.date && x.date !== plan ? 'Booked for ' + md(x.date) + ', your plan has this day on ' + md(plan) + '. Change the date, or move your plan.' : '';
      const pv = privOf('activity', x.id), date = booked && x.date ? x.date : plan || x.date || null;
      rows.push(Object.assign({ sec: 'acts', key: 'act:' + x.id, id: x.id, type: 'activity', x, dayId: x.day_id, idx, w,
        st: w ? (booked || !d ? 'att' : 'todo') : booked ? 'ok' : x.status === 'on arrival' ? 'arr' : 'todo', stop: x.place || (d && d.location) || '',
        ty: { v: x.kind, label: x.kind, icon: ACT_ICON[x.kind] || ACT_ICON.Other },
        f: { name: bkF(x.name, 'Name'), location: bkF(x.location, 'Place'), notes: bkF(pv.notes, 'Details and notes'), via: bkF(x.booked_via, 'Booked via'),
          price: bkF(pv.price != null ? money(pv.price) : '', 'Price (' + CUR + ')', { raw: pv.price != null ? String(pv.price) : '' }) },
        d1: { date, day: idx, time: hm5(x.starts), sub: hm5(x.starts), tl: 'Starts' }, price: pv.price }, phAt(idx)));
    });
    return rows.sort((a, b) => a.idx - b.idx);
  }
  function bookingStats(rows) {
    return BK_KINDS.map(K => {
      const all = rows.filter(r => r.sec === K.key), b = all.filter(r => r.st === 'ok' || r.st === 'att');
      return Object.assign({}, K, { rows: all, n: all.length, b: b.length, todo: all.filter(r => r.st === 'todo').length, arr: all.filter(r => r.st === 'arr').length,
        att: all.filter(r => r.st === 'att').length, total: b.reduce((x, r) => x + (+r.price || 0), 0) });
    });
  }
  const bkHash = v => '#/trip/' + tripData.trip.id + '/bookings' + (v ? '/' + v : '');
  const bkRedraw = () => renderTrip('bookings');
  const bkEditable = r => r.type === 'activity' || r.st !== 'todo';
  const bkBooked = r => r.st === 'ok' || (r.st === 'att' && (r.type !== 'activity' || isBooked(r.x)));

  /* ───── saving from the Bookings page ───── */
  // the row a booking starts as when it isn't saved yet (a night with no stay, the route's leg)
  function bkBase(r) {
    const T = tripData.trip.id;
    if (r.type === 'stay') return Object.assign({ trip_id: T, status: 'to book', place: r.stop }, stayRowOf(r.S, { start: r.off, n: r.n }));
    const x = r.x; return { trip_id: T, day_id: x.day_id || r.dayId, from_route: !!x.from_route, kind: x.kind, from_place: x.from_place || null, to_place: x.to_place || null,
      arrive_days: x.arrive_days || 0, status: 'to book', date: tripData.trip.start_date ? dayDate(r.idx) : null };
  }
  async function bkWrite(r, patch, pv, msg) {
    const tbl = BK_TABLE[r.type]; let id = r.id, err = null;
    setSave('saving', 'Saving…');
    if (!id) { const res = await sb.from(tbl).insert(Object.assign(bkBase(r), patch || {})).select().single(); err = res.error; id = res.data && res.data.id; }
    else if (patch && Object.keys(patch).length) err = (await sb.from(tbl).update(patch).eq('id', id)).error;
    if (!err && pv && id) err = (await sb.from('booking_private').upsert(Object.assign({ trip_id: tripData.trip.id, booking_type: r.type, booking_id: id }, pv), { onConflict: 'booking_type,booking_id' })).error;
    if (err) { setSave('error', 'Not saved'); toast('Couldn’t save: ' + errText(err), true); bkRedraw(); return null; }
    await reloadBookings(); setSave('saved', 'All changes saved'); if (msg) toast(msg); bkRedraw(); return id;
  }
  // a cell's new value → what changes (on the booking, and in its private details)
  const BK_LEN = { name: 200, address: 300, location: 300, contact: 200, notes: 2000, ref: 40, car: 40, company: 120, from: 120, to: 120, from2: 300, to2: 300 };
  function bkSaveField(r, f, val) {
    const v = String(val || '').trim().slice(0, BK_LEN[f] || 120) || null;
    if (f === 'price') { if (v && priceOf(v) == null) return toast('Enter a price as a number, like 120.', true); return bkWrite(r, null, { price: priceOf(v) }); }
    if (f === 'notes' || f === 'contact') return bkWrite(r, null, { [f]: v });
    if (f === 'fc' || f === 'tc') { if (v && !codeOf(v)) return toast('Use the airport’s 3-letter code, like YVR.', true); return bkWrite(r, { [f === 'fc' ? 'from_code' : 'to_code']: codeOf(v) }); }
    const col = r.type === 'stay' ? { name: 'name', address: 'address', via: 'booked_via' }[f]
      : r.type === 'activity' ? { name: 'name', location: 'location', via: 'booked_via' }[f]
      : { ref: 'ref', car: 'ref', company: 'company', from: 'from_place', from2: 'address', to: 'to_place', to2: 'to_address', via: 'booked_via' }[f];
    if (!col) return;
    return bkWrite(r, { [col]: col === 'booked_via' && r.type === 'stay' && v ? v.slice(0, 60) : v });
  }
  // does a row that isn't booked hold details that "To book" would remove?
  const bkHasDetails = r => {
    const x = r.x || {}, pv = privOf(r.type, r.id);
    return !!(r.id && (x.name || x.address || x.booked_via || x.company || x.ref || x.departs || x.to_address || pv.notes || pv.price != null || pv.contact || pv.listing_url));
  };
  async function bkClear(r) {
    if (r.type === 'stay') {
      setSave('saving', 'Saving…');
      const res = await sb.from('stays').delete().eq('id', r.id);
      if (res.error) { setSave('error', 'Not saved'); return toast('Couldn’t change it: ' + errText(res.error), true); }
      await sb.from('booking_private').delete().eq('booking_type', 'stay').eq('booking_id', r.id);
      await reloadBookings(); setSave('saved', 'All changes saved'); toast('Changed to not booked'); return bkRedraw();
    }
    await sb.from('booking_private').delete().eq('booking_type', 'transfer').eq('booking_id', r.id);
    return bkWrite(r, { status: 'to book', company: null, ref: null, departs: null, arrives: null, booked_via: null, address: null, to_address: null, from_code: null, to_code: null,
      date: tripData.trip.start_date && r.dayId ? dayDate(r.idx) : r.x.date }, null, 'Changed to not booked');
  }
  async function bkStatus(r, to) {
    bkPop = null; bkEd = null;
    const dated = !!tripData.trip.start_date;
    if (r.type === 'activity') {   // an activity keeps its details whatever its status
      if (to === 'ok') return bkWrite(r, { status: 'booked', date: r.x.date && !r.x.day_id ? r.x.date : r.d1.date }, null, (r.x.name || 'Activity') + ' booked');
      return bkWrite(r, { status: to === 'arr' ? 'on arrival' : 'to book', date: r.d1.date });
    }
    if (to === 'ok') { bkRedraw(); return bkMark(r); }
    if (to === 'arr') return r.st === 'arr' ? bkRedraw() : bkWrite(r, { status: 'on arrival' });   // a booking moved to "on arrival" keeps its details
    if (r.st === 'todo') return bkRedraw();
    if (!bkBooked(r) && !bkHasDetails(r)) return r.type === 'stay' ? bkClear(r) : bkWrite(r, { status: 'to book' });
    const name = r.f.name ? r.f.name.v : [r.f.ref.v, r.f.company.v].filter(Boolean).join(' ');
    askBox({ title: 'Change to not booked?', text: 'The booking' + (name ? ' for ' + name : '') + ' and its details (booking site, price and notes) will be removed. You can’t undo this here.',
      keep: 'Keep booking', go: 'Remove booking', onGo: () => bkClear(r) });
    void dated;
  }

  /* ───── a month calendar: the trip's days shaded, the planned day outlined, the picked one dark ───── */
  function bkCal(o) {
    const t = tripData.trip, [y, m] = o.ym, lead = new Date(Date.UTC(y, m, 1)).getUTCDay(), dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const cells = [...'SMTWTFS'].map(x => h('span', { class: 'bkcal-w' }, x));
    for (let q = 0; q < lead; q++) cells.push(h('span'));
    for (let dd = 1; dd <= dim; dd++) {
      const v = iso(new Date(Date.UTC(y, m, dd))), on = t.start_date && v >= t.start_date && v <= t.end_date, ok = !o.only || o.only(v);
      cells.push(h('button', { type: 'button', class: 'bkcal-d' + (on ? ' trip' : '') + (v === o.plan ? ' plan' : '') + (o.cls ? ' ' + o.cls(v) : '') + (v === o.sel ? ' sel' : ''),
        disabled: ok ? null : true, 'aria-pressed': String(v === o.sel), 'aria-label': longDate(v), onclick: e => { e.stopPropagation(); o.pick(v); } }, String(dd)));
    }
    const mon = new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const go = n => e => { e.stopPropagation(); const d = new Date(Date.UTC(y, m + n, 1)); o.month([d.getUTCFullYear(), d.getUTCMonth()]); };
    return h('div', { class: 'bkcal' }, h('div', { class: 'bkcal-h' }, h('button', { type: 'button', class: 'bkcal-n', 'aria-label': 'Previous month', onclick: go(-1) }, '‹'), h('b', null, mon),
      h('button', { type: 'button', class: 'bkcal-n', 'aria-label': 'Next month', onclick: go(1) }, '›')),
      h('div', { class: 'bkcal-g' }, cells),
      h('div', { class: 'bkcal-l' }, h('span', null, h('i', { class: 'trip' }), 'On your trip'), o.plan ? h('span', null, h('i', { class: 'plan' }), 'Planned day') : null));
  }
  const ymOf = d => { const x = pd(d); return [x.getUTCFullYear(), x.getUTCMonth()]; };

  /* ───── the Mark as booked form ───── */
  function bkMark(r) {
    if (!tripData.trip.start_date) return toast('Add trip dates to mark things booked.', true);
    if (r.type === 'stay' && !r.S) return;
    const x = r.x || {}, pv = privOf(r.type, r.id), sec = r.sec, T = tripData.trip;
    const f = r.type === 'stay'
      ? { kind: x.kind || 'site', url: pv.listing_url || '', site: x.booked_via || '', name: x.name || '', address: x.address || '', start: r.off, n: r.n, cin: hm5(x.check_in_time) || '14:00', cout: hm5(x.check_out_time) || '11:00',
          contact: pv.contact || '', price: pv.price != null ? String(pv.price) : '', notes: pv.notes || '', lat: x.lat, lng: x.lng }
      : { kind: r.k, company: x.company || '', ref: x.ref || '', from: x.from_place || '', to: x.to_place || '', fc: x.from_code || '', tc: x.to_code || '', addr: x.address || '',
          date: x.date || r.d1.date, dep: hm5(x.departs), arr: hm5(x.arrives), plus: x.arrive_days || 0, via: x.booked_via || '', price: pv.price != null ? String(pv.price) : '', notes: pv.notes || '' };
    let open = null, ym = null, pick0 = null;   // the date field open (and its month) · a stay's check-in picked, waiting for check-out
    modal((box, close) => {
      box.classList.add('bkm');
      const set = k => e => { f[k] = e.target.value; };
      const inp = (k, label, ph, type, more) => h('label', { class: 'bkm-f' + (more && more.wide ? ' w' : '') }, h('span', null, label),
        h('input', Object.assign({ class: 'input bkm-' + k, value: f[k] || '', placeholder: ph || '', type: type || 'text', oninput: set(k) }, more && more.attrs)));
      const area = (k, label, ph) => h('label', { class: 'bkm-f w' }, h('span', null, label), h('textarea', { class: 'input bkm-' + k, rows: 2, placeholder: ph || '', oninput: set(k) }, f[k] || ''));
      const price = () => inp('price', 'Price (' + CUR + ')', '0', 'text', { attrs: { inputmode: 'decimal' } });
      const first = r.S ? r.S.st + r.S.s.start : r.idx;
      const nightsLbl = () => md(dayDate(first + f.start)) + ' – ' + md(dayDate(first + f.start + f.n)) + ' · ' + plural(f.n, 'night');
      const paint = () => {
        let body;
        if (r.type === 'stay') {
          const link = f.kind === 'site' || f.kind === 'rental';
          const urlIn = h('input', { class: 'input bkm-url', value: f.url, placeholder: 'https://…', type: 'url', oninput: set('url'), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); fill(); } } });
          const cal = open === 'nights' ? bkCal({ ym, sel: pick0 != null ? dayDate(first + pick0) : null, plan: null, month: v => { ym = v; paint(); },
            only: v => { const o = diffDays(dayDate(first), v); return o >= 0 && o <= r.S.s.n && (pick0 == null ? o < r.S.s.n : true); },
            cls: v => { const o = diffDays(dayDate(first), v); return pick0 != null ? '' : o === f.start ? 'st' : o === f.start + f.n ? 'en' : o > f.start && o < f.start + f.n ? 'in' : ''; },
            pick: v => { const o = diffDays(dayDate(first), v); if (pick0 == null || o <= pick0) { pick0 = o < r.S.s.n ? o : pick0; return paint(); } f.start = pick0; f.n = o - pick0; pick0 = null; open = null; paint(); } }) : null;
          body = [
            h('div', { class: 'bkm-k' }, h('span', { class: 'bkm-kl' }, 'Booked on'), ...KINDS.map(([k, t]) => h('button', { type: 'button', class: 'bkm-c' + (f.kind === k ? ' on' : ''), 'aria-pressed': String(f.kind === k), onclick: () => { f.kind = k; paint(); } }, t))),
            link ? h('div', { class: 'bkm-link' }, h('span', { class: 'bkm-kl' }, f.kind === 'rental' ? 'Paste the listing link' : 'Paste the booking link'),
              h('span', { class: 'bkm-lr' }, urlIn, h('button', { type: 'button', class: 'btn', disabled: f.busy ? true : null, onclick: fill }, f.busy ? 'Reading…' : 'Fill in')),
              f.msg ? h('span', { class: 'bkm-msg' + (f.bad ? ' bad' : ''), role: f.bad ? 'alert' : 'status' }, f.msg) : null) : null,
            h('div', { class: 'bkm-g' },
              link ? inp('site', f.kind === 'rental' ? 'Rental site' : 'Booking site', f.kind === 'rental' ? 'e.g. Airbnb' : 'e.g. Booking.com', 'text', { attrs: { list: 'bkm-sites' } }) : null,
              inp('name', f.kind === 'camping' ? 'Campground name' : f.kind === 'rental' ? 'Listing name' : 'Place name', f.kind === 'camping' ? 'e.g. Pine Lake campground' : 'e.g. Osh Inn', 'text', { wide: !link }),
              f.kind !== 'rental' ? inp('address', f.kind === 'camping' ? 'Location' : 'Address', f.kind === 'camping' ? 'Campground address or GPS pin' : 'Street, city', 'text', { wide: true }) : null,
              h('label', { class: 'bkm-f w' }, h('span', null, 'Dates'), h('button', { type: 'button', class: 'input bkm-dt', 'aria-expanded': String(open === 'nights'),
                onclick: () => { open = open === 'nights' ? null : 'nights'; pick0 = null; ym = ymOf(dayDate(first + f.start)); paint(); } }, nightsLbl(), h('span', { 'aria-hidden': 'true' }, ' ▾'))),
              cal ? h('div', { class: 'bkm-cal w' }, cal, h('span', { class: 'bkm-msg' }, pick0 == null ? 'Pick the check-in night, then check-out.' : 'Now pick check-out.')) : null,
              inp('cin', f.kind === 'camping' ? 'Arrive after' : 'Check-in time', '', 'time'), inp('cout', f.kind === 'camping' ? 'Leave by' : 'Check-out time', '', 'time'),
              f.kind === 'direct' ? inp('contact', 'Phone or email', 'To reach the hotel', 'text', { wide: true }) : null,
              price(), area('notes', 'Notes', f.kind === 'camping' ? 'Site or pitch number, permits, what to bring…' : 'Breakfast, room, anything useful')),
            h('datalist', { id: 'bkm-sites' }, ...(f.kind === 'rental' ? RENT_SITES : BOOK_SITES).map(s => h('option', { value: s })))];
        } else {
          const car = sec === 'cars', fl = sec === 'flights';
          const dtBtn = (key, label, txt) => h('label', { class: 'bkm-f w' }, h('span', null, label), h('button', { type: 'button', class: 'input bkm-dt bkm-' + key, 'aria-expanded': String(open === key),
            onclick: () => { open = open === key ? null : key; ym = ymOf(key === 'drop' ? LAYOUT.dateAt(f.date, f.plus) : f.date); paint(); } }, txt, h('span', { 'aria-hidden': 'true' }, ' ▾')));
          const dropDate = () => LAYOUT.dateAt(f.date, f.plus || 0);
          const pickPop = key => {
            if (open !== key) return null;
            const t1 = key === 'drop' ? 'arr' : 'dep', both = !car;
            return h('div', { class: 'bkm-cal w' }, bkCal({ ym, sel: key === 'drop' ? dropDate() : f.date, plan: key === 'drop' ? dayDate(r.idx + (x.arrive_days || 0)) : dayDate(r.idx), month: v => { ym = v; paint(); },
                only: key === 'drop' ? v => v >= f.date : null,
                pick: v => { if (key === 'drop') f.plus = diffDays(f.date, v); else { const keep = car ? dropDate() : null; f.date = v; if (car) f.plus = Math.max(0, diffDays(v, keep)); } paint(); } }),
              h('div', { class: 'bkm-tt' }, h('label', null, h('span', null, car ? (key === 'drop' ? 'Drop-off time' : 'Pick-up time') : 'Departs'), h('input', { class: 'input', type: 'time', value: f[t1], oninput: set(t1) })),
                both ? h('span', { class: 'bkm-ar', 'aria-hidden': 'true' }, '→') : null,
                both ? h('label', null, h('span', null, 'Arrives'), h('input', { class: 'input', type: 'time', value: f.arr, oninput: set('arr') })) : null),
              both ? h('label', { class: 'bkm-nx' }, h('input', { type: 'checkbox', checked: f.plus ? true : null, onchange: e => { f.plus = e.target.checked ? Math.max(1, f.plus) : 0; paint(); } }), 'Arrives the next day (+1)') : null,
              h('div', { class: 'bkm-cb' }, h('button', { type: 'button', class: 'btn small primary', onclick: () => { open = null; paint(); } }, 'Done')));
          };
          const when = md(f.date) + (f.dep ? ' · ' + f.dep + (f.arr ? ' → ' + f.arr : '') : '') + (f.plus && !car ? ' +' + f.plus : '');
          body = [h('div', { class: 'bkm-g' },
            fl ? [inp('company', 'Airline', 'e.g. Air Astana'), inp('ref', 'Flight number', 'e.g. KC 128'), inp('fc', 'From airport', 'e.g. YVR'), inp('tc', 'To airport', 'e.g. XIY'),
              dtBtn('dep', 'Departs → arrives', when), pickPop('dep'), price()]
            : car ? [inp('company', 'Rental company', 'e.g. Localrent'), inp('ref', 'Car type', 'e.g. SUV, automatic'),
              dtBtn('dep', 'Pick up', md(f.date) + (f.dep ? ', ' + f.dep : '')), pickPop('dep'), dtBtn('drop', 'Drop off', md(dropDate()) + (f.arr ? ', ' + f.arr : '')), pickPop('drop'),
              inp('from', 'Pick-up place', 'e.g. Osh airport'), inp('to', 'Drop-off place', 'e.g. Bishkek office'), inp('via', 'Booked via', 'e.g. Direct'), price(), area('notes', 'Notes', 'Insurance, what to bring…')]
            : [h('label', { class: 'bkm-f' }, h('span', null, 'Type'), h('select', { class: 'input bkm-kind', onchange: e => { f.kind = e.target.value; } }, ...OTHER_TYPES.map(([k, t]) => h('option', { value: k, selected: f.kind === k ? true : null }, t)))),
              inp('company', 'Company', 'e.g. Uzbekistan Railways'), inp('ref', 'Number', r.k === 'train' ? 'e.g. D2741' : 'Ticket or service'),
              dtBtn('dep', 'Date and time', when), pickPop('dep'), inp('addr', 'Station or pier', 'e.g. Tashkent Central', 'text', { wide: true }), inp('via', 'Booked via', 'e.g. Official site'), price(),
              area('notes', 'Notes', 'Seat, platform, luggage…')])];
        }
        const sub = r.type === 'stay' ? r.stop + ' · ' + nightsLbl() : [r.x.from_place, r.x.to_place].filter(Boolean).join(' → ') + ' · ' + md(r.d1.date || dayDate(r.idx));
        box.replaceChildren(h('h2', null, 'Mark as booked'), h('p', { class: 'lead' }, sub), ...body,
          h('p', { class: 'bkm-pv' }, 'Prices and booking details are only seen by people on this trip. They never go into Carryon or the shared pages.'),
          h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('button', { class: 'btn primary bkm-save', type: 'button', onclick: save }, 'Save booking')));
      };
      // the stay's link: what it says (site, name, dates), then the page itself, then the map near the stop
      const fill = async () => {
        const p = LISTING.parse(f.url);
        if (!p.ok) { f.msg = 'That doesn’t look like a link. Check it, or enter the details yourself.'; f.bad = true; return paint(); }
        f.url = p.url; f.msg = ''; f.bad = false;
        if (p.site) { f.kind = p.rental ? 'rental' : 'site'; f.site = p.site; }
        if (p.name) f.name = p.name;
        if (p.checkin) { const a = diffDays(dayDate(first), p.checkin), n = diffDays(p.checkin, p.checkout); if (a >= 0 && a < r.S.s.n) { f.start = a; f.n = Math.max(1, Math.min(r.S.s.n - a, n)); } }
        f.busy = true; paint();
        let page = null;
        try {
          const late = new Promise(res => setTimeout(() => res({ data: null, error: 'slow' }), 15000));
          const { data, error } = await Promise.race([sb.functions.invoke('parse-listing', { body: { url: p.url } }), late]);
          if (!error && data && data.found) page = data;
        } catch (e) { /* not deployed or blocked: the link is enough */ }
        let near = null;
        if ((!page || !page.address) && f.kind !== 'rental') { const nm = (page && page.name) || f.name, at = placeAt()[r.stop]; if (nm && at) near = await PLACES.findNear(nm + ', ' + r.stop, at, 40) || await PLACES.findNear(nm, at, 40); }
        f.busy = false;
        if (near && near.address) { f.address = near.address; f.lat = near.lat; f.lng = near.lng; }
        if (page) { if (page.name) f.name = page.name; if (page.address && f.kind !== 'rental') f.address = page.address; if (page.cin) f.cin = page.cin; if (page.cout) f.cout = page.cout; if (page.lat != null) { f.lat = page.lat; f.lng = page.lng; } }
        f.msg = page ? 'Filled in from the link: the site, the name and the dates. Check them before you save.' : near && near.address ? 'The page couldn’t be read, so the address is from the map. Check it before you save.' : 'Read what the link says. Check the rest before you save.';
        paint();
      };
      const save = async () => {
        const btn = box.querySelector('.bkm-save'); if (btn) btn.disabled = true;
        const again = () => { if (btn) btn.disabled = false; };
        if (r.type === 'stay') {
          const name = (f.name || '').trim().slice(0, 200);
          if (!name) { again(); toast('Add the place’s name.', true); const el = box.querySelector('.bkm-name'); if (el) el.focus(); return; }
          if (f.price && priceOf(f.price) == null) { again(); return toast('Enter a price as a number, like 120.', true); }
          const site = f.kind === 'site' ? f.site || 'Booking.com' : f.kind === 'rental' ? f.site || 'Airbnb' : f.kind === 'direct' ? 'Direct' : f.kind === 'camping' ? 'Camping' : 'Other';
          const addr = f.kind === 'rental' ? '' : (f.address || '').trim().slice(0, 300);
          let lat = f.lat != null ? f.lat : null, lng = f.lng != null ? f.lng : null;
          if (addr && lat == null) { const at = placeAt()[r.stop]; const hit = at ? await PLACES.findNear(addr, at, 60) : null; lat = hit ? hit.lat : null; lng = hit ? hit.lng : null; }
          const row = Object.assign({ trip_id: T.id, status: 'booked', kind: f.kind, name, address: addr || null, booked_via: site.slice(0, 60), place: r.stop, check_in_time: f.cin || null, check_out_time: f.cout || null, lat, lng },
            stayRowOf(r.S, { start: f.start, n: f.n }));
          setSave('saving', 'Saving…');
          let err = await clearNights(r.S, r.stays, f.start, f.n, r.id), id = r.id;
          if (!err) { const res = r.id ? await sb.from('stays').update(row).eq('id', r.id).select().single() : await sb.from('stays').insert(row).select().single(); err = res.error; if (res.data) id = res.data.id; }
          if (!err && id) { const lp = LISTING.parse(f.url); err = (await sb.from('booking_private').upsert({ trip_id: T.id, booking_type: 'stay', booking_id: id, listing_url: (f.kind === 'site' || f.kind === 'rental') && lp.ok ? lp.url : null,
            contact: f.kind === 'direct' ? (f.contact || '').trim().slice(0, 200) || null : null, notes: (f.notes || '').trim().slice(0, 2000) || null, price: priceOf(f.price) }, { onConflict: 'booking_type,booking_id' })).error; }
          if (err) { again(); setSave('error', 'Not saved'); return toast('Couldn’t save the stay: ' + errText(err), true); }
          close(); await reloadBookings(); setSave('saved', 'All changes saved'); toast(name + ' · ' + plural(f.n, 'night') + ' booked'); return bkRedraw();
        }
        if (sec === 'flights' && ((f.fc && !codeOf(f.fc)) || (f.tc && !codeOf(f.tc)))) { again(); return toast('Use the airports’ 3-letter codes, like YVR.', true); }
        if (f.price && priceOf(f.price) == null) { again(); return toast('Enter a price as a number, like 120.', true); }
        const s = (v, n) => (v || '').trim().slice(0, n) || null;
        const patch = { status: 'booked', kind: sec === 'other' ? f.kind : x.kind, company: s(f.company, 120), ref: s(f.ref, 40), date: f.date, departs: f.dep || null, arrives: f.arr || null, arrive_days: f.plus || 0 };
        if (sec === 'flights') Object.assign(patch, { from_code: codeOf(f.fc), to_code: codeOf(f.tc) });
        if (sec === 'cars') Object.assign(patch, { from_place: s(f.from, 120), to_place: s(f.to, 120) });
        if (sec !== 'flights') patch.booked_via = s(f.via, 120);
        if (sec === 'other') patch.address = s(f.addr, 300);
        close();
        const id = await bkWrite(r, patch, { price: priceOf(f.price), notes: sec === 'flights' ? privOf('transfer', r.id).notes || null : s(f.notes, 2000) },
          (sec === 'flights' ? 'Flight' : sec === 'cars' ? 'Rental car' : (OTHER_TYPES.find(o => o[0] === f.kind) || [0, 'Transfer'])[1]) + ' booked');
        void id;
      };
      paint();
    });
  }

  /* ───── the Bookings page ───── */
  function bookingsTab() {
    const rows = bookingRows(), stats = bookingStats(rows), dated = !!tripData.trip.start_date;
    const K = BK_KINDS.find(k => k.key === bkView);
    return K ? bookingsKind(stats.find(s => s.key === K.key), dated) : bookingsHome(stats, dated);
  }
  function bookingsHome(stats, dated) {
    const sum = k => stats.reduce((x, s) => x + s[k], 0), att = sum('att'), total = sum('total');
    const line = dated ? [sum('b') + ' booked', sum('todo') + ' to book', sum('arr') ? sum('arr') + ' on arrival' : '', att ? att + (att === 1 ? ' needs' : ' need') + ' attention' : ''].filter(Boolean).join(' · ') : sum('todo') + sum('arr') + ' to book';
    const card = s => h('a', { class: 'bkc', href: bkHash(s.key), 'aria-label': s.name + ': ' + s.b + ' of ' + s.n + ' booked' },
      h('span', { class: 'bkc-t' }, h('span', { class: 'bkc-ic' }, svg(s.icon())), s.name, h('span', { class: 'bkc-go', 'aria-hidden': 'true' }, '›')),
      h('span', { class: 'bkc-big' }, h('b', null, String(s.b)), h('span', null, '/' + s.n), ' booked'),
      h('span', { class: 'bkc-bar', 'aria-hidden': 'true' }, h('i', { style: { width: (s.n ? Math.round(100 * s.b / s.n) : 0) + '%' } })),
      h('span', { class: 'bkc-l' }, [s.todo ? s.todo + ' to book' : '', s.arr ? s.arr + ' on arrival' : ''].filter(Boolean).join(' · ') || (s.n ? 'All booked' : 'Nothing here yet')),
      s.att ? h('span', { class: 'bkcal-w' }, h('span', { class: 'bk-wi', 'aria-hidden': 'true' }, '!'), s.att + (s.att === 1 ? ' needs' : ' need') + ' attention') : null,
      h('span', { class: 'bkc-l' }, s.total ? money(s.total) + ' booked so far' : 'Nothing paid yet'));
    return h('div', { class: 'bkp' },
      h('div', { class: 'bkp-h' }, h('div', null, h('h1', null, 'Bookings'), h('p', { class: 'bkp-sum' }, line)),
        h('div', { class: 'bkp-tot' }, h('small', null, 'Booked so far'), money(total))),
      dated ? null : bkNoDates(),
      h('div', { class: 'bkc-grid' }, stats.map(card)));
  }
  const bkNoDates = () => h('div', { class: 'bkp-nod' }, h('span', null, h('b', null, 'No trip dates yet'), h('span', { class: 'muted' }, 'Add dates to mark things booked. Until then, this is what there is to book.')),
    h('button', { class: 'btn primary small', onclick: () => { editingDates = true; settingStart = true; location.hash = '#/trip/' + tripData.trip.id; } }, 'Add dates'));

  // the columns of each kind's table, between Status and Info: [heading, width, what's in it]
  const BK_COLS = {
    stays: [['Place', 240, 'item:name,address'], ['Check-in', 150, 'd1'], ['Check-out', 170, 'd2']],
    flights: [['Flight', 170, 'item:ref,company'], ['Origin', 110, 'fc'], ['Destination', 110, 'tc'], ['Date', 190, 'd1']],
    other: [['Type', 120, 'ty'], ['Service', 170, 'item:ref,company'], ['Origin', 190, 'from,from2'], ['Destination', 190, 'to,to2'], ['Date', 180, 'd1']],
    cars: [['Company', 200, 'item:company'], ['Origin', 210, 'from,from2'], ['Destination', 210, 'to,to2'], ['Pick-up', 130, 'd1'], ['Drop-off', 160, 'd2']],
    acts: [['Type', 140, 'ty'], ['Name', 250, 'name'], ['Date', 130, 'd1']] };
  function bookingsKind(s, dated) {
    const keep = r => bkFilter === 'all' || (bkFilter === 'att' ? r.st === 'att' : bkFilter === 'todo' ? r.st === 'todo' || r.st === 'arr' : r.st === 'ok' || r.st === 'att');
    const list = s.rows.filter(keep), cols = BK_COLS[s.key];
    const grid = ['150px', '170px', ...cols.map(c => c[1] + 'px'), '320px', '140px', '100px'].join(' ');
    const seg = h('div', { class: 'bk-seg', role: 'group', 'aria-label': 'Show' }, [['all', 'All'], ['att', 'Needs attention'], ['todo', 'To book'], ['ok', 'Booked']].map(([k, t]) =>
      h('button', { class: bkFilter === k ? 'on' : '', 'aria-pressed': String(bkFilter === k), onclick: () => { bkFilter = k; bkPop = null; bkEd = null; bkRedraw(); } }, t)));
    const open = (r, kind, more) => e => { e.stopPropagation(); bkEd = null; bkPop = bkPop && bkPop.key === r.key && bkPop.kind === kind ? null : Object.assign({ kind, key: r.key }, more || {}); bkRedraw(); };
    const isOpen = (r, kind) => bkPop && bkPop.key === r.key && bkPop.kind === kind;
    // a cell's line: plain, or a button that edits it in place
    const line = (r, f, main, ph) => {
      const d = r.f[f]; if (!d) return null;
      const shown = d.show != null ? d.show : d.v, can = bkEditable(r);
      if (bkEd && bkEd.key === r.key && bkEd.f === f) {
        const inp = h('input', { class: 'bkf-in', value: d.raw != null ? d.raw : d.v, 'aria-label': d.label, inputmode: f === 'price' ? 'decimal' : null });
        let done = false;
        const fin = commit => { if (done) return; done = true; const v = inp.value; bkEd = null; if (commit && v.trim() !== String(d.raw != null ? d.raw : d.v).trim()) bkSaveField(r, f, v); else bkRedraw(); };
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); fin(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fin(false); } });
        inp.addEventListener('blur', () => fin(true));
        return h('span', { class: 'bkf-ed', onclick: e => e.stopPropagation() }, h('span', { class: 'bkf-l' }, d.label), inp, h('span', { class: 'bkf-k' }, 'Enter to save · Esc to cancel'));
      }
      if (!shown && !main && !can) return null;
      const txt = shown || (main ? '—' : (ph || 'Add ' + d.label.toLowerCase()));
      const cls = 'bkf' + (main ? '' : ' sub') + (!shown ? (main ? ' na' : ' empty') : '');
      if (!can) return h('span', { class: cls }, txt);
      const go = () => { bkPop = null; bkEd = { key: r.key, f }; bkRedraw(); };
      return h('span', { class: cls + ' ed', role: 'button', tabindex: '0', 'aria-label': 'Edit ' + d.label.toLowerCase() + (shown ? ': ' + shown : ''),
        onclick: e => { e.stopPropagation(); go(); }, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } }, txt);
    };
    const findBtn = r => h('button', { class: 'bkt-find' + (isOpen(r, 'find') ? ' on' : ''), 'data-bkanchor': isOpen(r, 'find') ? '1' : null, 'aria-haspopup': 'menu', 'aria-expanded': String(isOpen(r, 'find')), onclick: open(r, 'find') },
      'Find', h('span', { 'aria-hidden': 'true' }, isOpen(r, 'find') ? ' ▴' : ' ▾'));
    const dateCell = (r, k) => {
      const d = r[k]; if (!d) return h('span');
      const main = d.date ? md(d.date) : 'Day ' + (d.day + 1), can = dated && d.date && (r.type === 'activity' || bkBooked(r));
      const on = isOpen(r, 'dt') && bkPop.col === k;
      const kids = [h('span', { class: 'bkf' }, main), d.sub ? h('span', { class: 'bkf sub' }, d.sub) : null];
      if (!can) return h('span', null, ...kids);
      return h('span', null, h('button', { class: 'bkf-dt' + (on ? ' on' : ''), 'data-bkanchor': on ? '1' : null, 'aria-label': 'Change ' + (BK_COLS[s.key].find(c => c[2] === k) || ['date'])[0].toLowerCase() + ': ' + main,
        onclick: open(r, 'dt', { col: k, date: d.date, t1: d.time || '', t2: d.time2 || '', plus: d.plus || 0, ym: ymOf(d.date) }) }, ...kids));
    };
    const tyCell = r => {
      const can = r.type === 'activity' || r.st === 'todo' || r.st === 'arr', on = isOpen(r, 'ty');
      const inner = [h('span', { class: 'bkt-tyi' }, svg(r.ty.icon)), r.ty.label, can ? h('span', { class: 'bkt-car', 'aria-hidden': 'true' }, '▾') : null];
      return h('span', { class: 'bkt-tyc' }, can ? h('button', { class: 'bkt-ty dd' + (on ? ' on' : ''), 'data-bkanchor': on ? '1' : null, 'aria-haspopup': 'menu', 'aria-expanded': String(on), 'aria-label': 'Type: ' + r.ty.label, onclick: open(r, 'ty') }, ...inner)
        : h('span', { class: 'bkt-ty' }, ...inner));
    };
    const cell = (r, spec) => {
      if (spec === 'd1' || spec === 'd2') return dateCell(r, spec);
      if (spec === 'ty') return tyCell(r);
      const item = spec.startsWith('item:'), fs = spec.replace('item:', '').split(',');
      if (item && r.st === 'todo' && r.type !== 'activity') return h('span', null, findBtn(r));
      return h('span', { class: item ? 'bkt-item' : null }, line(r, fs[0], true), fs[1] ? line(r, fs[1], false) : null, item && r.nn ? h('span', { class: 'bkf sub nn' }, r.nn) : null);
    };
    const pill = r => {
      const on = isOpen(r, 'st'), lbl = r.st === 'att' ? (r.w === BK_GONE ? 'Booked · not on a day' : 'Booked · dates off') : BK_ST[r.st];
      return h('button', { class: 'bkt-pill ' + r.st + (on ? ' on' : ''), 'data-bkanchor': on ? '1' : null, 'aria-haspopup': 'menu', 'aria-expanded': String(on), 'aria-label': 'Status: ' + lbl, onclick: open(r, 'st') },
        r.st === 'att' ? h('span', { class: 'bkt-pi', 'aria-hidden': 'true' }, '!') : null, lbl, h('span', { class: 'bkt-car', 'aria-hidden': 'true' }, '▾'));
    };
    const head = h('div', { class: 'bkt-r bkt-h', role: 'row', style: { gridTemplateColumns: grid } },
      ['Phase · stop', 'Status', ...cols.map(c => c[0]), 'Info', 'Booked via', 'Price'].map((t, k, a) => h('span', { role: 'columnheader', class: k === a.length - 1 ? 'num' : null }, t)));
    const row = r => h('div', { class: 'bkt-r' + (r.st === 'att' ? ' att' : ''), role: 'row', 'data-key': r.key, style: { gridTemplateColumns: grid } },
      h('span', { class: 'bkt-ph' }, h('i', { style: { background: r.col } }), h('span', null, r.ph || '—', r.stop ? h('span', { class: 'bkt-stp' }, r.stop) : null)),
      h('span', { class: 'bkt-stc' }, pill(r), r.w ? h('span', { class: 'bkt-w' }, r.w) : null),
      ...cols.map(c => cell(r, c[2])),
      h('span', { class: 'bkt-inf' }, s.lead ? line(r, s.lead, false) : null, line(r, 'notes', !(s.lead && r.f[s.lead] && r.f[s.lead].v))),
      h('span', null, line(r, 'via', true)), h('span', { class: 'num' }, line(r, 'price', true)));
    const add = s.key === 'acts' ? h('div', { class: 'bkt-add' }, h('button', { class: 'bkt-addb', onclick: () => bkAddActivity() }, h('span', { 'aria-hidden': 'true' }, '+'), ' Add activity')) : null;
    const wrap = h('div', { class: 'bkt-wrap', onscroll: e => { bkSX = e.target.scrollLeft; bkPlace(); } }, h('div', { class: 'bkt', role: 'table', 'aria-label': s.name },
      head, list.length ? list.map(row) : h('div', { class: 'bkt-empty' }, s.key === 'acts' && !s.rows.length ? 'No activities yet. Add tickets, tours, classes or a table somewhere good.' : 'Nothing here.'),
      add, h('div', { class: 'bkt-r bkt-f', role: 'row', style: { gridTemplateColumns: grid } }, h('span', { class: 'bkt-fl' }, s.b ? 'Booked so far, ' + bkUnits(s, s.b) : 'Nothing booked yet'), h('span', { class: 'num' }, h('b', null, s.total ? money(s.total) : '')))));
    const pr = list.find(r => bkPop && r.key === bkPop.key) || s.rows.find(r => bkPop && r.key === bkPop.key);
    setTimeout(() => { const w = document.querySelector('.bkt-wrap'); if (w) w.scrollLeft = bkSX; bkPlace(); const ed = document.querySelector('.bkf-in'); if (ed && document.activeElement !== ed) { ed.focus(); ed.select(); } }, 0);
    return h('div', { class: 'bkp' },
      h('a', { class: 'bk-back', href: bkHash(null) }, '‹ Bookings'),
      h('h1', null, s.name),
      dated ? null : bkNoDates(),
      h('div', { class: 'bkp-bar' }, seg, h('span', { class: 'spacer' }), h('span', { class: 'bkp-sum' }, [s.b ? s.b + ' booked' : '', s.todo ? s.todo + ' to book' : '', s.arr ? s.arr + ' on arrival' : ''].filter(Boolean).join(' · ') || 'Nothing here yet')),
      wrap, pr ? bkPopFor(pr, s, dated) : null);
  }
  // the open menu, under the button that opened it (placed after drawing, so it isn't cut off by the table)
  function bkPopFor(r, s, dated) {
    const p = bkPop, stop = e => e.stopPropagation();
    const item = (label, fn, cls, on) => h('button', { class: 'bkm-o' + (cls ? ' ' + cls : '') + (on ? ' on' : ''), role: 'menuitem', onclick: e => { e.stopPropagation(); fn(); } }, label);
    let body;
    if (p.kind === 'st') {
      const act = r.type === 'activity', booked = act ? isBooked(r.x) : bkBooked(r);
      body = [booked ? item('Booked', () => { bkPop = null; bkRedraw(); }, '', true) : null,
        item('To book', () => bkStatus(r, 'todo'), '', r.st === 'todo'), item('Book on arrival', () => bkStatus(r, 'arr'), '', r.st === 'arr'),
        !booked ? (dated ? item(act ? 'Booked' : 'Mark as booked…', () => bkStatus(r, 'ok'), 'dk') : h('span', { class: 'bkm-nod' }, 'Add trip dates to mark it booked.')) : null,
        act ? item('Remove activity', () => bkRemoveActivity(r), 'red') : null];
    } else if (p.kind === 'find') {
      if (r.type === 'stay') body = [h('span', { class: 'bkm-h' }, 'Search filled in'), ...LISTING.searches(r.stop, r.find.ci, r.find.co).map(x => h('a', { class: 'bkm-o', role: 'menuitem', href: x.href, target: '_blank', rel: 'noopener' }, h('span', null, x.name), h('span', { class: 'bkm-x', 'aria-hidden': 'true' }, '↗')))];
      else {
        const country = (placeAt()[r.stop] || {}).country || ((tripData.places || []).find(q => q.name === r.stop) || {}).country || '';
        const sites = LISTING.transferSites(r.k, country, r.find.from, r.find.to, r.find.date);
        body = [h('span', { class: 'bkm-h' }, 'Suggested for ' + sites.region), ...sites.sites.map(x => h('a', { class: 'bkm-o', role: 'menuitem', href: x.href, target: '_blank', rel: 'noopener' },
          h('span', { class: 'bkm-ot' }, h('span', null, x.name), h('span', { class: 'bkm-os' }, x.sub)), h('span', { class: 'bkm-x', 'aria-hidden': 'true' }, '↗')))];
      }
    } else if (p.kind === 'ty') {
      const opts = r.type === 'activity' ? ACT_TYPES.map(t => [t, t]) : OTHER_TYPES;
      body = opts.map(([v, t]) => item(t, () => { bkPop = null; if (v === r.ty.v) return bkRedraw(); bkWrite(r, { kind: v }); }, '', v === r.ty.v));
    } else if (p.kind === 'dt') {
      const d = r[p.col], car = r.sec === 'cars', two = r.type === 'transfer' && !car;
      const save = () => {
        const v = p, patch = {};
        if (r.type === 'stay') {
          const ci = p.col === 'd1' ? v.date : r.x.check_in_date, co = p.col === 'd2' ? v.date : r.x.check_out_date;
          if (!(co > ci)) return toast('Check-out has to be after check-in.', true);
          Object.assign(patch, p.col === 'd1' ? { check_in_date: v.date, check_in_time: v.t1 || null } : { check_out_date: v.date, check_out_time: v.t1 || null }, { nights: diffDays(ci, co) });
        } else if (r.type === 'activity') {
          const day = tripData.days.find(dd => tripData.trip.start_date && dayDate(dd.idx) === v.date);
          Object.assign(patch, { date: v.date, starts: v.t1 || null }, day ? { day_id: day.id, place: day.location || r.x.place } : {});
        } else if (car) {
          const x = r.x, drop = LAYOUT.dateAt(x.date, x.arrive_days || 0);
          if (p.col === 'd1') Object.assign(patch, { date: v.date, departs: v.t1 || null, arrive_days: Math.max(0, diffDays(v.date, drop)) });
          else { if (v.date < x.date) return toast('Drop-off can’t be before pick-up.', true); Object.assign(patch, { arrives: v.t1 || null, arrive_days: diffDays(x.date, v.date) }); }
        } else Object.assign(patch, { date: v.date, departs: v.t1 || null, arrives: v.t2 || null, arrive_days: v.plus || 0 });
        bkPop = null; bkWrite(r, patch);
      };
      const rd = () => { const el = document.querySelector('.bk-pop'); if (el) { el.replaceWith(bkPopFor(r, s, dated)); bkPlace(); } };
      const plan = r.type === 'stay' ? dayDate(p.col === 'd2' ? r.idx + r.n : r.idx) : car && p.col === 'd2' ? dayDate(r.idx + (r.x.arrive_days || 0)) : dated && r.dayId ? dayDate(r.idx) : null;
      body = [bkCal({ ym: p.ym, sel: p.date, plan, month: v => { p.ym = v; rd(); }, pick: v => { p.date = v; rd(); } }),
        h('div', { class: 'bkm-tt' }, h('label', null, h('span', null, d.tl || 'Departs'), h('input', { class: 'input bkdt-t1', type: 'time', value: p.t1, oninput: e => { p.t1 = e.target.value; } })),
          two ? h('span', { class: 'bkm-ar', 'aria-hidden': 'true' }, '→') : null,
          two ? h('label', null, h('span', null, 'Arrives'), h('input', { class: 'input bkdt-t2', type: 'time', value: p.t2, oninput: e => { p.t2 = e.target.value; } })) : null),
        two ? h('label', { class: 'bkm-nx' }, h('input', { type: 'checkbox', checked: p.plus ? true : null, onchange: e => { p.plus = e.target.checked ? Math.max(1, p.plus) : 0; } }), 'Arrives the next day (+1)') : null,
        h('div', { class: 'bkm-cb' }, h('button', { class: 'btn small', onclick: e => { e.stopPropagation(); bkPop = null; bkRedraw(); } }, 'Cancel'), h('button', { class: 'btn small primary bkdt-save', onclick: e => { e.stopPropagation(); save(); } }, 'Save'))];
    }
    return h('div', { class: 'bk-pop ' + p.kind, role: p.kind === 'dt' ? 'dialog' : 'menu', 'aria-label': p.kind === 'dt' ? 'Date and time' : null, 'data-align': p.kind === 'dt' ? 'right' : null, onclick: stop }, ...body);
  }
  function bkPlace() {
    const pop = document.querySelector('.bk-pop'), a = document.querySelector('[data-bkanchor]'); if (!pop) return;
    if (!a) { pop.style.display = 'none'; return; }
    const r = a.getBoundingClientRect(), w = pop.offsetWidth, ht = pop.offsetHeight, wrap = document.querySelector('.bkt-wrap'), wr = wrap && wrap.getBoundingClientRect();
    const pinned = a.closest('.bkt-stc, .bkt-ph'), edge = wr ? wr.left + 14 + 150 + 14 + 170 : 0;   // scrolled under Phase and Status, or out of the table: hide it
    if (wr && !pinned && (r.left < edge - 10 || r.left > wr.right - 20)) { pop.style.visibility = 'hidden'; return; }
    pop.style.visibility = '';
    let left = pop.dataset.align === 'right' ? r.right - w : r.left; left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = r.bottom + 6; if (top + ht > window.innerHeight - 8 && r.top - ht - 6 > 8) top = r.top - ht - 6;
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
  }
  window.addEventListener('scroll', () => { if (bkPop) bkPlace(); }, { passive: true });
  window.addEventListener('resize', () => { if (bkPop) bkPlace(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && bkPop && !document.querySelector('.scrim')) { bkPop = null; bkRedraw(); } });

  /* ───── activities: add one on a day, or remove it ───── */
  function bkAddActivity() {
    const dated = !!tripData.trip.start_date, L = currentLayout(), days = [];
    let k = 0; L.phases.forEach(q => q.days.forEach(d => { days.push({ id: d.id, idx: k, place: d.location || '' }); k++; }));
    if (!days.length) return;
    modal((box, close) => {
      box.classList.add('bkm');
      const daySel = h('select', { class: 'input bka-day', 'aria-label': 'Day' }, ...days.map(d => h('option', { value: d.id }, (dated ? wd(dayDate(d.idx)) + ', ' + md(dayDate(d.idx)) : 'Day ' + (d.idx + 1)) + (d.place ? ' · ' + d.place : ''))));
      const ty = h('select', { class: 'input bka-type', 'aria-label': 'Type' }, ...ACT_TYPES.map(t => h('option', { value: t }, t)));
      const name = h('input', { class: 'input bka-name', placeholder: 'e.g. Mogao Caves timed entry', maxlength: 200 });
      const loc = h('input', { class: 'input bka-loc', placeholder: 'e.g. Mogao Grottoes Visitor Centre', maxlength: 300 });
      const field = (label, el, wide) => h('label', { class: 'bkm-f' + (wide ? ' w' : '') }, h('span', null, label), el);
      const go = async () => {
        if (!name.value.trim()) { toast('Give the activity a name.', true); return name.focus(); }
        const d = days.find(x => x.id === daySel.value);
        setSave('saving', 'Saving…');
        const { error } = await sb.from('activities').insert({ trip_id: tripData.trip.id, day_id: d.id, place: d.place || null, kind: ty.value, name: name.value.trim().slice(0, 200),
          location: loc.value.trim().slice(0, 300) || null, status: 'to book', date: dated ? dayDate(d.idx) : null });
        if (error) { setSave('error', 'Not saved'); return toast('Couldn’t add it: ' + errText(error), true); }
        close(); await reloadBookings(); setSave('saved', 'All changes saved'); toast(name.value.trim() + ' added'); bkRedraw();
      };
      box.append(h('h2', null, 'Add activity'), h('p', { class: 'lead' }, 'Tickets, a tour, a class or a table somewhere good. Mark it booked when it is.'),
        h('div', { class: 'bkm-g' }, field('Name', name, true), field('Day', daySel), field('Type', ty), field('Place', loc, true)),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary bka-go', onclick: go }, 'Add activity')));
    });
  }
  function bkRemoveActivity(r) {
    bkPop = null; bkRedraw();
    confirmBox('Remove ' + (r.x.name || 'this activity') + '?', 'It comes off the trip, with its details and price.', 'Remove', async () => {
      const { error } = await sb.from('activities').delete().eq('id', r.id);
      if (error) return toast('Couldn’t remove it: ' + errText(error), true);
      await sb.from('booking_private').delete().eq('booking_type', 'activity').eq('booking_id', r.id);
      await reloadBookings(); toast('Activity removed'); bkRedraw();
    }, true);
  }

  function deleteTrip() {
    const t = tripData.trip;
    confirmBox('Delete "' + t.name + '"?', 'This deletes the trip, its days, phases and bookings, and stops every share link. It can\'t be undone.',
      'Delete trip', async () => {
        const { error } = await sb.from('trips').delete().eq('id', t.id);
        if (error) return toast(errText(error), true);
        tripData = null; location.hash = '#/'; toast('Trip deleted');
      }, true);
  }

  /* ───────────── routing ───────────── */
  function currentTab() { return /\/itinerary$/.test(location.hash) ? 'itinerary' : /\/bookings(\/[a-z]+)?$/.test(location.hash) ? 'bookings' : 'planner'; }
  // The trip's top bar: the wordmark (back to My trips), its sections (Planner · Itinerary · Bookings · Checklist, Share: soon), the trip, you
  function tripBar(trip, tab, right) {
    const you = h('div', { class: 'menu hidden you-menu' }, session ? h('span', { class: 'you-mail' }, session.user.email) : null, h('button', { onclick: signOut }, 'Sign out'));
    const av = session ? h('button', { class: 'tb-av', 'aria-label': 'You: ' + session.user.email, onclick: e => { e.stopPropagation(); you.classList.toggle('hidden'); } }, (session.user.email || '?').slice(0, 1).toUpperCase()) : null;
    document.addEventListener('click', () => you.classList.add('hidden'), { once: true });
    // as on board A3: no wordmark or section links; the trip (a switcher), its menu, Share (soon) and you, at the right of the tabs row.
    // Bookings and the itinerary are reached from the Overview, so their pages get a way back to the Planner.
    const share = h('button', { class: 'tb-shr', 'aria-label': 'Share (coming soon)', title: 'Sharing is coming soon', 'aria-disabled': 'true', onclick: () => toast('Sharing is coming soon') },
      h('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>' }));
    return h('header', { class: 'tbar' },
      tab !== 'planner' ? h('a', { class: 'tb-back', href: '#/trip/' + trip.id }, h('span', { 'aria-hidden': 'true' }, '‹ '), 'Planner') : null,
      h('div', { class: 'spacer' }),
      right,
      share,
      av ? h('div', { class: 'menu-wrap' }, av, you) : null);
  }
  // the trip's name is a switcher: your other trips, then All trips and New trip
  let tripsCache = null, tripActs = null;
  const phaseCount = () => (tripData.phases || []).length;
  function tripSwitch(trip, sub) {
    const list = h('ul', { role: 'none' });
    const menu = h('div', { class: 'tsw-menu hidden', role: 'menu', 'aria-label': 'Trips' },
      h('div', { class: 'tsw-top' }, h('a', { class: 'tsw-t tsw-all', role: 'menuitem', href: '#/' }, h('span', { class: 'tsw-gi', 'aria-hidden': 'true', html: GRID_ICON }), h('span', { class: 'tsw-n' }, 'All trips'))),
      h('div', { class: 'tsw-k' }, 'Your trips'), list);
    const fill = async () => {
      const draw = ts => list.replaceChildren(...ts.map(x => h('li', { role: 'none' }, h('a', { class: 'tsw-t' + (x.id === trip.id ? ' on' : ''), role: 'menuitem', href: '#/trip/' + x.id, 'aria-current': x.id === trip.id ? 'true' : null },
        h('span', { class: 'tsw-dot', style: { background: x.dot || '#C9C2B4' } }),
        h('span', { class: 'tsw-n' }, x.name || 'Untitled trip', h('small', null, metaText(x))), x.id === trip.id ? h('span', { class: 'tsw-ck', 'aria-hidden': 'true' }, '✓') : null))));
      draw(tripsCache || [trip]);
      const [t, p] = await Promise.all([
        sb.from('trips').select('id,name,start_date,end_date,length_days,archived').eq('archived', false).order('start_date', { ascending: true, nullsFirst: false }),
        sb.from('phases').select('trip_id, colour, sort')]);
      if (t.error || !t.data) return;
      const first = {};   // each trip's dot: its first phase's colour
      (p.data || []).forEach(x => { if (x.colour && (!first[x.trip_id] || x.sort < first[x.trip_id].sort)) first[x.trip_id] = x; });
      const ts = t.data.some(x => x.id === trip.id) ? t.data : [trip].concat(t.data);
      tripsCache = ts.map(x => Object.assign({}, x, { dot: first[x.id] ? LAYOUT.pairOf(first[x.id].colour).dark : null }));
      if (menu.isConnected) draw(tripsCache);
    };
    const shut = () => { menu.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); btn.parentNode && btn.parentNode.classList.remove('open'); };
    const btn = h('button', { class: 'tsw-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Switch trip',
        onclick: e => { e.stopPropagation(); if (menu.classList.toggle('hidden')) { shut(); return; } btn.setAttribute('aria-expanded', 'true'); btn.parentNode.classList.add('open'); fill(); } },
      h('span', { class: 'tsw-nm' }, h('b', null, trip.name || 'Trip'), h('small', null, sub)),
      h('span', { class: 'tsw-ch', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>' }));
    menu.addEventListener('click', e => e.stopPropagation());
    menu.addEventListener('keydown', e => { if (e.key === 'Escape') { shut(); btn.focus(); } });
    btn.addEventListener('keydown', e => { if (e.key === 'Escape') shut(); });
    return h('div', { class: 'tsw' }, btn, menu);
  }
  const GRID_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/></svg>';
  function bottomNav(trip, tab) {
    return h('nav', { class: 'fnav', 'aria-label': 'Trip sections' },
      h('a', { class: 'fn' + (tab === 'planner' ? ' on' : ''), href: '#/trip/' + trip.id, 'aria-current': tab === 'planner' ? 'page' : null }, 'Planner'),
      h('a', { class: 'fn' + (tab === 'bookings' ? ' on' : ''), href: '#/trip/' + trip.id + '/bookings', 'aria-current': tab === 'bookings' ? 'page' : null }, 'Bookings'),
      ['Checklist', 'Share'].map(n => h('span', { class: 'fn off', title: 'Coming soon' }, n, h('span', { class: 'soon-tag' }, 'Soon'))));
  }
  function route() {
    if (!authReady) return;
    const hash = location.hash;
    if (/access_token=|error_code=|type=magiclink/.test(hash)) return;   // the auth library is reading the link
    if (!session) { signInView(); return; }
    const m = hash.match(/^#\/trip\/([0-9a-f-]{36})(?:\/(phases|itinerary|bookings)(?:\/(stays|flights|other|cars|acts))?)?$/i);
    if (m && m[2] === 'bookings') { const v = m[3] || null; if (v !== bkView) { bkFilter = 'all'; bkPop = null; bkEd = null; bkSX = 0; app.dataset.tab = ''; } bkView = v; }
    if (m && m[2] === 'phases') { history.replaceState(null, '', '#/trip/' + m[1]); tripView(m[1], 'planner'); }   // old Phases tab → Planner
    else if (m) tripView(m[1], m[2] || 'planner');
    else { tripData = null; tripsView(); }
  }
  window.addEventListener('hashchange', route);

  // A link that failed (expired, already used) comes back as #error=…
  const authError = /error_code=|error=/.test(location.hash) ? new URLSearchParams(location.hash.slice(1)) : null;

  sb.auth.onAuthStateChange((event, s) => {
    const was = session && session.user.id;
    session = s;
    if (!authReady) return;
    if ((s && s.user.id) !== was) {
      if (s && /access_token=/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/');
      route();
    }
  });

  sb.auth.getSession().then(({ data }) => {
    session = data.session;
    authReady = true;
    if (/access_token=/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/');
    if (authError && !session) {
      history.replaceState(null, '', location.pathname);
      const code = authError.get('error_code') || '';
      signInView(/expired|otp/i.test(code + authError.get('error_description'))
        ? 'That sign-in link has expired or was already used. Send yourself a new one.'
        : 'Sign-in didn\'t work: ' + (authError.get('error_description') || code || 'unknown error').replace(/\+/g, ' '));
      return;
    }
    route();
  });
})();
