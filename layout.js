/* Suitcase · trip layout rules (pure functions, no DOM, no Supabase)
 *
 * A layout is the order of a trip's days and how they are grouped into phases:
 *   { phases: [{ id, name, colour, photo_url, photo_credit, days: [day, …] }, …],
 *     free:   [day, …] }                       // days not in a phase yet, always at the end
 *   day = { id, location, plan, notes }
 *
 * Phases are contiguous and in order; free days come after the last phase. A phase can have no days (all its stops were
 * removed): it stays, empty, until a stop is added. Free days are "days to plan", always at the end.
 * Every change returns { layout, msg } (msg is the toast text) or { error } and never mutates its input.
 * Ported from the "Design · New trip prototype" wireframes (Proto-NewTrip.dc.html).
 * Loaded by index.html (window.SuitcaseLayout) and by tests/layout.test.js (Node).
 */
(function (root) {
  'use strict';

  const MAX_DAYS = 731;
  /* Phase colours: six pairs, each a dark (lines, titles, ink) with its light (tabs) and a paler shade (the day card).
     PALETTE is the darks, in the order new phases take them. Colours saved by the old palette map to the nearest pair. */
  const PAIRS = [
    { name: 'Mint', dark: '#5FA894', light: '#DDEFEA', pale: '#EEF7F4' },
    { name: 'Sky', dark: '#5E97E2', light: '#DDEBFA', pale: '#EEF5FC' },
    { name: 'Apricot', dark: '#E3A955', light: '#FBEBD2', pale: '#FDF5E8' },
    { name: 'Butter', dark: '#D2AE4E', light: '#FAF1D6', pale: '#FCF8EA' },
    { name: 'Sage', dark: '#5E9E66', light: '#E1EFDB', pale: '#F0F7ED' },
    { name: 'Pink', dark: '#D9646B', light: '#FBE5E1', pale: '#FDF2F0' }
  ];
  const PALETTE = PAIRS.map(p => p.dark);
  const OLD = { '#4A7A0E': 0, '#5A45D6': 1, '#C24A00': 2, '#758400': 3, '#C2002F': 5, '#2E3B14': 4, '#6B6B3C': 3, '#84505D': 5 };
  function pairOf(hex) {
    const c = String(hex || '').toUpperCase();
    const k = PALETTE.indexOf(c); if (k >= 0) return PAIRS[k];
    if (OLD[c] != null) return PAIRS[OLD[c]];
    // any other colour: the pair with the nearest hue
    const m = /^#([0-9A-F]{2})([0-9A-F]{2})([0-9A-F]{2})$/.exec(c); if (!m) return PAIRS[0];
    const hue = x => { const [r, g, b] = [1, 2, 3].map(i => parseInt(x[i], 16) / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (!d) return 0; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };
    const hc = hue(m); let best = 0, bd = 999;
    PAIRS.forEach((p, i) => { const d0 = Math.abs(hue(/^#(..)(..)(..)$/.exec(p.dark)) - hc), d = Math.min(d0, 360 - d0); if (d < bd) { bd = d; best = i; } });
    return PAIRS[best];
  }
  const ORD = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'];

  let makeId = () => root.crypto.randomUUID();
  const setIdMaker = fn => { makeId = fn; };

  const blankDay = () => ({ id: makeId(), location: null, plan: null, notes: null });
  const hasContent = d => !!((d.location || '').trim() || (d.plan || '').trim() || (d.notes || '').trim());
  const dd = n => n + (n === 1 ? ' day' : ' days');
  const nn = n => n + (n === 1 ? ' night' : ' nights');
  const clone = L => ({ phases: L.phases.map(p => Object.assign({}, p, { days: p.days.slice() })), free: L.free.slice() });
  const total = L => L.phases.reduce((a, p) => a + p.days.length, 0) + L.free.length;

  /* Name shown for a phase: its own name, or "Second area to explore" when unnamed. */
  const suggestion = i => (ORD[i] ? ORD[i] + ' area' : 'Area ' + (i + 1)) + ' to explore';
  const nameOf = (L, i) => (L.phases[i].name || '').trim() || suggestion(i);
  function listNames(L, from) {
    const a = L.phases.slice(from).map((p, j) => nameOf(L, from + j));
    if (!a.length) return '';
    if (a.length === 1) return a[0];
    if (a.length === 2) return a[0] + ' and ' + a[1];
    return a[0] + ', ' + a[1] + ' and ' + (a.length - 2) + ' more';
  }

  function nextColour(L) {
    const used = L.phases.filter(p => p.colour).map(p => pairOf(p.colour).dark);
    return PALETTE.find(c => used.indexOf(c) < 0) || PALETTE[L.phases.length % PALETTE.length];
  }

  /* Take one empty day off the end of the free days (to keep the trip length when a middle phase grows).
     Returns false if there is none, so the caller makes the trip longer instead. */
  function popEmptyFree(c) {
    for (let k = c.free.length - 1; k >= 0; k--) if (!hasContent(c.free[k])) { c.free.splice(k, 1); return true; }
    return false;
  }

  /* ───────── changes ───────── */

  /* New phase at position i (0 = first, phases.length = after the last) with len days. */
  function insertPhaseAt(L, i, len) {
    if (!(len >= 1)) return { error: 'A phase needs at least 1 day' };
    const c = clone(L); const atEnd = i === c.phases.length; let days, grew = 0;
    if (atEnd) {
      days = c.free.splice(0, Math.min(len, c.free.length));
      while (days.length < len) { days.push(blankDay()); grew++; }
    } else {
      days = []; for (let k = 0; k < len; k++) { days.push(blankDay()); if (!popEmptyFree(c)) grew++; }
    }
    if (total(c) > MAX_DAYS) return { error: 'A trip can be at most ' + MAX_DAYS + ' days' };
    c.phases.splice(i, 0, { id: makeId(), name: null, colour: nextColour(L), photo_url: null, photo_credit: null, days });
    const later = listNames(c, i + 1);
    let msg = 'Added Phase ' + (i + 1) + ' (' + dd(len) + ')';
    if (later) msg += ' · ' + later + ' moved ' + dd(len) + ' later';
    if (grew) msg += ' · trip is now ' + dd(total(c));
    return { layout: c, msg, phaseIndex: i };
  }

  /* Make phase i longer (d > 0) or shorter (d < 0). */
  function resizePhase(L, i, d) {
    const c = clone(L); const last = i === c.phases.length - 1; const name = nameOf(c, i); const later = listNames(c, i + 1);
    let msg;
    if (d > 0) {
      let grew = 0;
      for (let k = 0; k < d; k++) {
        let day;
        if (last && c.free.length) day = c.free.shift();
        else { day = blankDay(); if (last || !popEmptyFree(c)) grew++; }
        c.phases[i].days.push(day);
      }
      if (total(c) > MAX_DAYS) return { error: 'A trip can be at most ' + MAX_DAYS + ' days' };
      msg = name + ' +' + dd(d);
      if (later) msg += ' · ' + later + ' moved ' + dd(d) + ' later';
      if (grew) msg += ' · trip is now ' + dd(total(c));
    } else {
      let k = 0;
      while (k < -d && c.phases[i].days.length > 1) {
        const day = c.phases[i].days.pop();
        if (last) c.free.unshift(day); else c.free.push(blankDay());   // a middle phase's removed days are deleted
        k++;
      }
      if (!k) return { error: 'A phase needs at least 1 day · use ••• to delete it' };
      msg = name + ' −' + dd(k);
      if (later) msg += ' · ' + later + ' moved ' + dd(k) + ' earlier';
    }
    return { layout: c, msg };
  }

  const addDayToPhase = (L, i) => resizePhase(L, i, 1);

  /* Remove day j of phase i. The trip gets a day shorter and everything after moves a day earlier.
     The phase can end up with no days: it stays, empty. */
  function removeDay(L, i, j) {
    const c = clone(L); const p = c.phases[i];
    if (!p.days[j]) return { error: 'No day there' };
    if (total(c) <= 1) return { error: 'A trip needs at least 1 day' };
    const after = j < p.days.length - 1 || i < c.phases.length - 1;
    p.days.splice(j, 1);
    let msg = 'Removed a day from ' + nameOf(c, i) + ' · trip is 1 day shorter';
    if (after) msg += ' · everything after moved 1 day earlier';
    return { layout: c, msg };
  }

  /* Does phase i have anything in it (a place, a plan or notes on any day)? */
  const phaseHasContent = (L, i) => L.phases[i].days.some(hasContent);

  /* Delete phase i. how = 'plan' (default): the phase goes and its days stay in the trip as empty days to plan, at the end
     (later phases move earlier). how = 'merge': its days, with their plans, join the phase before it (the next one, if it's
     the first). A phase with no days just goes. */
  function removePhase(L, i, how) {
    const c = clone(L); const name = nameOf(c, i); const later = listNames(c, i + 1);
    if (how === 'merge') {
      if (c.phases.length < 2) return { error: 'There is no other phase to move them into' };
      const p = c.phases.splice(i, 1)[0], t = i > 0 ? i - 1 : 0, into = nameOf(c, t);
      c.phases[t].days = i > 0 ? c.phases[t].days.concat(p.days) : p.days.concat(c.phases[t].days);
      return { layout: c, msg: 'Deleted ' + name + ' · its plans and bookings moved into ' + into, into: t };
    }
    const p = c.phases.splice(i, 1)[0], n = p.days.length;
    for (let k = 0; k < n; k++) c.free.push(blankDay());
    let msg = 'Deleted ' + name + (n ? ' · its ' + dd(n) + ' are to plan' : '');
    if (n && later) msg += ' · ' + later + ' moved earlier';
    return { layout: c, msg };
  }

  /* Move phase from → to (its days, with their plans, move with it). */
  function movePhase(L, from, to) {
    if (from === to || to < 0 || to >= L.phases.length) return { error: 'Nothing to move' };
    const c = clone(L); const before = c.phases.map((q, j) => nameOf(L, j)); const ids = c.phases.map(q => q.id);
    const p = c.phases.splice(from, 1)[0]; c.phases.splice(to, 0, p);
    const name = before[from];
    const msg = to < c.phases.length - 1 ? name + ' now comes before ' + before[ids.indexOf(c.phases[to + 1].id)] : name + ' is now the last phase';
    return { layout: c, msg };
  }

  /* Trip length ± days at the end (only empty days can be removed). */
  function setTripLength(L, n) {
    if (!(n >= 1) || n > MAX_DAYS) return { error: 'A trip is 1 to ' + MAX_DAYS + ' days' };
    const c = clone(L); const now = total(c);
    if (n > now) { for (let k = now; k < n; k++) c.free.push(blankDay()); return { layout: c, msg: 'Trip is now ' + dd(n) }; }
    if (n === now) return { layout: c, msg: '' };
    const cut = now - n;
    if (cut > c.free.length) return { error: 'Only the ' + dd(c.free.length) + ' not in a phase can be removed · shorten the last phase first' };
    const gone = c.free.splice(c.free.length - cut, cut);
    return { layout: c, msg: 'Trip is now ' + dd(n), removed: gone, removedWithContent: gone.filter(hasContent) };
  }


  /* ───────── stops ─────────
     A stop is a run of back-to-back days in one phase with the same place. Stops are worked out, not stored.
     Days without a place are "free days" inside the phase; each one is its own run with place null. */
  const placeKey = d => (d.location || '').trim().toLowerCase();
  function stopsOf(phase) {
    const out = [];
    phase.days.forEach((d, j) => {
      const k = placeKey(d); const prev = out[out.length - 1];
      if (k && prev && prev.key === k) prev.n++;
      else out.push({ key: k, place: k ? d.location.trim() : null, start: j, n: 1 });
    });
    return out;
  }

  /* Put count new days into phase i at position at (0…days.length), all at place loc.
     The trip keeps its length when it can: adding at the end of the last phase takes the next free day;
     anywhere else uses up an empty day from the end of the trip. With no empty day left, the trip gets longer. */
  function growAt(c, i, at, count, loc) {
    const last = i === c.phases.length - 1; let grew = 0; const add = [];
    for (let k = 0; k < count; k++) {
      let day;
      if (last && at === c.phases[i].days.length && c.free.length && !hasContent(c.free[0])) day = Object.assign({}, c.free.shift());
      else { day = blankDay(); if (!popEmptyFree(c)) grew++; }
      day.location = loc; add.push(day);
    }
    c.phases[i].days.splice(at, 0, ...add);
    return grew;
  }

  /* Add a stop at the end of phase i: nights days at place. Empty days at the end of the phase are filled first. */
  function addStop(L, i, place, nights) {
    const loc = (place || '').trim();
    if (!loc) return { error: 'Type a place first' };
    if (!(nights >= 1)) return { error: 'A stop needs at least 1 night' };
    const c = clone(L); const p = c.phases[i]; const later = listNames(c, i + 1);
    let fill = 0;
    while (fill < nights) {
      const j = p.days.length - 1 - fill;
      if (j < 0 || hasContent(p.days[j])) break;
      fill++;
    }
    // fill the trailing empty days (earliest first), then grow
    const from = p.days.length - fill;
    for (let j = from; j < p.days.length; j++) p.days[j] = Object.assign({}, p.days[j], { location: loc });
    const more = nights - fill; const grew = more > 0 ? growAt(c, i, p.days.length, more, loc) : 0;
    if (total(c) > MAX_DAYS) return { error: 'A trip can be at most ' + MAX_DAYS + ' days' };
    let msg = 'Added ' + loc + ' (' + nn(nights) + ')';
    if (more && later) msg += ' · ' + later + ' moved ' + dd(more) + ' later';
    if (grew) msg += ' · trip is now ' + dd(total(c));
    return { layout: c, msg };
  }

  /* First stop of an empty trip: a new phase at the start made of nights days at place. */
  function firstStop(L, place, nights) {
    const loc = (place || '').trim();
    if (!loc) return { error: 'Type a place first' };
    const r = insertPhaseAt(L, L.phases.length, nights);
    if (r.error) return r;
    const i = r.phaseIndex; r.layout.phases[i].days = r.layout.phases[i].days.map(d => Object.assign({}, d, { location: loc }));
    let msg = 'Added ' + loc + ' (' + nn(nights) + ')';
    if (total(r.layout) > total(L)) msg += ' · trip is now ' + dd(total(r.layout));
    return { layout: r.layout, msg, phaseIndex: i };
  }

  /* Change the stop that starts at day j of phase i to nights days.
     Longer: new days go right after the stop (later stops and phases move later).
     Shorter: its last days are removed and the trip gets shorter (everything after moves earlier). 0 removes the stop. */
  function setStopNights(L, i, j, nights) {
    const st = stopsOf(L.phases[i]).find(x => x.start === j);
    if (!st || !st.place) return { error: 'No stop there' };
    if (!(nights >= 0)) return { error: 'No stop there' };
    if (!nights && total(L) <= st.n) return { error: 'A trip needs at least 1 day' };
    const d = nights - st.n; if (!d) return { layout: clone(L), msg: '' };
    const c = clone(L); const later = listNames(c, i + 1); const name = st.place;
    if (d > 0) {
      const grew = growAt(c, i, st.start + st.n, d, st.place);
      if (total(c) > MAX_DAYS) return { error: 'A trip can be at most ' + MAX_DAYS + ' days' };
      let msg = name + ' +' + nn(d);
      const after = c.phases[i].days.length > st.start + nights;
      if (after || later) msg += ' · everything after moved ' + dd(d) + ' later';
      if (grew) msg += ' · trip is now ' + dd(total(c));
      return { layout: c, msg };
    }
    const cut = -d;   // the stop's last nights go and the trip gets shorter; at 0 the stop goes
    c.phases[i].days.splice(st.start + nights, cut);
    let msg = nights ? name + ' −' + nn(cut) : 'Removed ' + name;
    msg += ' · trip is ' + dd(cut) + ' shorter';
    if (c.phases[i].days.length > st.start + nights || later) msg += ' · everything after moved ' + dd(cut) + ' earlier';
    return { layout: c, msg };
  }


  /* A drafted trip (from "Inspire me") → a layout of total days.
     draft: [{ name, stops: [{ place, nights }] }]. Stops are kept in order until the days run out:
     the last stop that doesn't fit is shortened, later ones are dropped. Days left over stay to plan. */
  function fromDraft(draftPhases, total) {
    const L = { phases: [], free: [] }; let used = 0, cut = 0;
    (draftPhases || []).forEach(ph => {
      const days = [];
      (ph.stops || []).forEach(st => {
        const place = String(st.place || '').trim(); let n = Math.max(1, Math.round(+st.nights || 1));
        if (!place) return;
        if (used >= total) { cut++; return; }
        if (used + n > total) { n = total - used; cut++; }
        for (let k = 0; k < n; k++) days.push(Object.assign(blankDay(), { location: place }));
        used += n;
      });
      if (days.length) L.phases.push({ id: makeId(), name: String(ph.name || '').trim() || null, colour: null, days });
    });
    L.phases.forEach(p => { p.colour = nextColour(L); });
    for (let k = used; k < total; k++) L.free.push(blankDay());
    return { layout: L, shortened: cut > 0, planned: used };
  }

  /* ───────── rows ↔ layout ───────── */

  /* From database rows (phases with sort, days with idx/phase_id) to a layout.
     Tidies older data: each phase becomes one block in order of its first day; days without a phase go to the end. */
  function fromRows(phaseRows, dayRows) {
    const days = dayRows.slice().sort((a, b) => a.idx - b.idx);
    const firstIdx = {}; days.forEach(d => { if (d.phase_id && !(d.phase_id in firstIdx)) firstIdx[d.phase_id] = d.idx; });
    const mk = p => ({ id: p.id, name: p.name || null, colour: p.colour || null, photo_url: p.photo_url || null, photo_credit: p.photo_credit || null,
      days: days.filter(d => d.phase_id === p.id).map(pick) });
    const phases = phaseRows.filter(p => p.id in firstIdx).sort((a, b) => firstIdx[a.id] - firstIdx[b.id] || (a.sort || 0) - (b.sort || 0)).map(mk);
    // phases with no days go back where their sort puts them
    phaseRows.filter(p => !(p.id in firstIdx)).sort((a, b) => (a.sort || 0) - (b.sort || 0)).forEach(p => phases.splice(Math.min(Math.max(0, p.sort || 0), phases.length), 0, mk(p)));
    const known = new Set(phases.map(p => p.id));
    return { phases, free: days.filter(d => !d.phase_id || !known.has(d.phase_id)).map(pick) };
  }
  const pick = d => ({ id: d.id, location: d.location || null, plan: d.plan || null, notes: d.notes || null });

  /* From a layout to what apply_layout() takes. Phases with no days are kept (migration 011). */
  function toRows(L) {
    const phases = [], days = []; let idx = 0;
    L.phases.forEach((p, s) => {
      phases.push({ id: p.id, name: p.name || null, colour: p.colour || null, photo_url: p.photo_url || null, photo_credit: p.photo_credit || null, sort: s });
      p.days.forEach(d => days.push(Object.assign(pick(d), { idx: idx++, phase_id: p.id })));
    });
    L.free.forEach(d => days.push(Object.assign(pick(d), { idx: idx++, phase_id: null })));
    return { phases, days };
  }

  /* Index of the day (0-based) where phase i starts. */
  const startIdx = (L, i) => L.phases.slice(0, i).reduce((a, p) => a + p.days.length, 0);

  /* Dates: 'YYYY-MM-DD' for position idx, or null when the trip has no start date. */
  function dateAt(start, idx) {
    if (!start) return null;
    const [y, m, d] = start.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + idx)).toISOString().slice(0, 10);
  }

  const api = { MAX_DAYS, PALETTE, PAIRS, pairOf, setIdMaker, blankDay, hasContent, total, suggestion, nameOf, nextColour,
    insertPhaseAt, resizePhase, fromDraft, stopsOf, addStop, firstStop, setStopNights, addDayToPhase, removeDay, removePhase, movePhase, setTripLength, phaseHasContent,
    fromRows, toRows, startIdx, dateAt, clone };
  root.SuitcaseLayout = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
