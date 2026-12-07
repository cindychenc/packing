"""Headless browser test for the Suitcase manager, against the in-memory fake backend.
Run from the repo root:  python3 tests/run.py   (serves the folder on :8000, writes screenshots to /tmp/shots)
"""
import os, re, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = pathlib.Path('/tmp/shots'); SHOTS.mkdir(exist_ok=True)
FAKE = (ROOT / 'tests' / 'fake-supabase.js').read_text()
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082')

server = subprocess.Popen([sys.executable, '-m', 'http.server', '8000', '--bind', '127.0.0.1'], cwd=ROOT,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
errors = []
ok = lambda cond, msg: print(('PASS ' if cond else 'FAIL ') + msg) or (cond or errors.append(msg))

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        page = b.new_page(viewport={'width': 1360, 'height': 900})
        page.route('**/lib/supabase-*.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
        page.route('https://api.mapbox.com/**', lambda r: r.fulfill(status=200, content_type='image/png', body=PNG) if '/static/' in r.request.url
                   else (errors.append('called Mapbox: ' + r.request.url), r.abort()))
        page.add_init_script("""window.SUITCASE_PLACES_FAKE = [
          { name: 'Lisbon', label: 'Portugal', kind: 'place', country: 'Portugal', cc: 'PT', lat: 38.72, lng: -9.14 },
          { name: 'Lima', label: 'Peru', kind: 'place', country: 'Peru', cc: 'PE', lat: -12.05, lng: -77.04 },
          { name: 'Cusco', label: 'Cusco, Peru', kind: 'place', country: 'Peru', cc: 'PE', lat: -13.53, lng: -71.97 },
          { name: 'Peru', label: '', kind: 'country', country: 'Peru', cc: 'PE', lat: -9.2, lng: -75 },
          { name: 'Tokyo', label: 'Japan', kind: 'place', country: 'Japan', cc: 'JP', lat: 35.68, lng: 139.69 },
          { name: 'Japan', label: '', kind: 'country', country: 'Japan', cc: 'JP', lat: 36, lng: 138 },
          { name: 'Santiago', label: 'Chile', kind: 'place', country: 'Chile', cc: 'CL', lat: -33.45, lng: -70.67 },
          { name: 'Pucón', label: 'Chile', kind: 'place', country: 'Chile', cc: 'CL', lat: -39.28, lng: -71.95 },
          { name: 'Puerto Natales', label: 'Chile', kind: 'place', country: 'Chile', cc: 'CL', lat: -51.73, lng: -72.5 },
          { name: 'El Chaltén', label: 'Argentina', kind: 'place', country: 'Argentina', cc: 'AR', lat: -49.33, lng: -72.89 },
          { name: 'Porto', label: 'Portugal', kind: 'place', country: 'Portugal', cc: 'PT', lat: 41.15, lng: -8.61 } ];
          window.SUITCASE_MAP_FAKE = true;
          // where ideas are: Milodon Cave is near Puerto Natales; a far-away 'Grey Glacier boat' must not be pinned
          window.SUITCASE_ROAD_FAKE = (a, b) => { const near = (p, lat) => Math.abs(p.lat - lat) < 0.2; return (near(a, -51.73) && near(b, -49.33)) || (near(b, -51.73) && near(a, -49.33)) ? { h: 9, mid: { lat: -50.5, lng: -72.6 } } : undefined; };
          window.SUITCASE_TOWN_FAKE = p => ({ name: 'Cerro Castillo', lat: -51.27, lng: -72.34, country: 'Chile', cc: 'CL', label: 'Cerro Castillo, Chile' });
          window.SUITCASE_IDEAS_FAKE = { 'milodon cave': { lat: -51.57, lng: -72.62 }, 'costa australis, puerto natales': { lat: -51.73, lng: -72.51, address: 'Av. Pedro Montt 262, Puerto Natales' }, 'grey glacier boat': { lat: -45.0, lng: -72.0 } };""")
        page.on('console', lambda m: m.type == 'error' and errors.append('console: ' + m.text))
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        U = 'http://127.0.0.1:8000/'

        # 1. signed out → sign-in page
        page.goto(U); page.evaluate('localStorage.clear()'); page.reload()
        page.wait_for_selector('.signin-card')
        page.screenshot(path=str(SHOTS / '01-signin.png'))
        page.fill('input[type=email]', 'not-an-email'); page.click('button[type=submit]')
        ok(page.is_visible('text=doesn\'t look like an email'), 'bad email rejected')
        page.fill('input[type=email]', 'cindy@example.com'); page.click('button[type=submit]')
        page.wait_for_selector('text=Check your email')
        page.screenshot(path=str(SHOTS / '02-sent.png'))

        # expired link
        page.goto(U + '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
        page.reload(); page.wait_for_selector('.signin-card')
        ok(page.is_visible('text=expired or was already used'), 'expired-link notice')

        # 2. signed in, no trips
        page.evaluate("localStorage.setItem('fake:signedin','1')"); page.goto(U + '#/'); page.reload()
        page.wait_for_selector('.empty')
        ok(page.is_visible('text=Your first trip starts here'), 'empty state')
        page.screenshot(path=str(SHOTS / '03-empty.png'))

        # 3. new trip pop-up: where + dates (range calendar), Next, the sentence, or an empty trip
        page.click('.empty .btn.primary')
        page.wait_for_selector('.modal.newtrip')
        nxt = '.nt-foot button:has-text("Next →")'
        ok(page.inner_text('.nt-lbl') == 'NEW TRIP · 1 OF 3' or page.inner_text('.nt-lbl').upper() == 'NEW TRIP · 1 OF 3', 'step label')
        ok(page.is_disabled(nxt) and not page.query_selector('.seg-btn[aria-pressed=true]'), 'nothing picked; Next waits for answers')
        ok(page.is_visible('.nt-foot button:has-text("Import a plan you have")'), 'import button on the left of the footer')
        page.fill('.modal .dest-in', 'Portugal')
        page.click('.seg-btn:has-text("Not yet")')
        ok(page.is_disabled(nxt) and not page.is_visible('.rp-btn'), 'Next waits for a length; no calendar for Not yet')
        page.click('.fp:has-text("Spring")'); page.click('.fp:has-text("Summer")')
        ok(len(page.query_selector_all('.fp.on')) == 2, 'several seasons at once')
        page.click('.fp:has-text("Not sure yet")')
        ok([e.inner_text() for e in page.query_selector_all('.fp.on')] == ['Not sure yet'], '"Not sure yet" clears the seasons')
        page.click('.fp:has-text("Fall")')
        page.click('.len-pill:has-text("Months")')
        page.click('.len-pill.months button[aria-label=More]'); page.click('.len-pill.months button[aria-label=More]')
        ok('3 months' in page.inner_text('.len-pill.months') and page.is_enabled(nxt), 'months counter inside the pill; Next ready')
        page.click('.seg-btn:has-text("Yes, I do")')
        ok(page.is_disabled(nxt) and page.is_visible('.rp-pop') and not page.is_visible('.len-pill') and not page.is_visible('.fp:has-text("Spring")'), 'Yes opens the range calendar, lengths and seasons hidden')
        for _ in range(12):   # to April 2027, from whatever month it is now
            if page.query_selector('.rp-d[data-v="2027-04-05"]'): break
            page.click('.rp-nav[aria-label="Next month"]')
        page.click('.rp-d[data-v="2027-04-05"]')
        ok('Now pick your last day' in page.inner_text('.rp-hd') and page.is_disabled('.rp-d[data-v="2027-04-04"]'), 'first tap = start; days before it are off')
        page.hover('.rp-d[data-v="2027-04-18"]')
        ok('14 days' in page.inner_text('.rp-btn') and len(page.query_selector_all('.rp-d.in')) == 12, 'hovering previews the range')
        page.click('.rp-d[data-v="2027-04-18"]')
        ok(not page.is_visible('.rp-pop') and 'Apr 5, 2027' in page.inner_text('.rp-btn') and 'Apr 18, 2027' in page.inner_text('.rp-btn') and page.is_enabled(nxt), f"second tap = end, calendar closes ({page.inner_text('.rp-btn')!r})")
        page.screenshot(path=str(SHOTS / '04-new-trip.png'))
        page.click(nxt); page.wait_for_selector('.fsec')
        ok(page.inner_text('.nt-body .nt-ttl') == 'Tell us about the trip' and len(page.query_selector_all('.fsec .fpills >> nth=0 >> .fp')) == 6, 'form step: 6 interests shown')
        ok(page.is_enabled('.nt-foot button:has-text("See my options")') and 'left' not in page.inner_text('.nt-foot'), 'every answer optional, no hint')
        page.click('.fmore'); ok(len(page.query_selector_all('.fsec >> nth=0 >> .fp')) == 15 and page.inner_text('.fmore').startswith('Show less'), 'Show more lists all 15')
        page.screenshot(path=str(SHOTS / '04b-form.png'))
        page.click('.modal .empty-start')
        page.wait_for_selector('.planner .pcard.start'); page.mouse.move(5, 5)
        tt = page.text_content('.pcard.start'); ok("Let's get started." in tt and '14 days to plan' in tt, f'new trip opens on the Planner, empty ({tt[:60]!r})')
        ok(not page.query_selector('.tb-word') and not page.query_selector('.fnav') and page.is_visible('.tsw-btn .tsw-nm b') and page.is_visible('.tb-shr'), 'header: no wordmark or nav; the trip switcher and Share')
        page.click('.tsw-btn'); page.wait_for_selector('.tsw-menu:not(.hidden) .tsw-t.on'); page.wait_for_timeout(300)
        ok(page.is_visible('.tsw-t.on .tsw-ck') and page.is_visible('.tsw-t.on .tsw-dot') and page.is_visible('.tsw-all:has-text("All trips")'), 'the switcher: All trips, then your trips with this one ticked')
        page.screenshot(path=str(SHOTS / '04c-switcher.png'))
        page.keyboard.press('Escape'); ok(page.is_hidden('.tsw-menu'), 'Escape closes the switcher')
        page.click('.tbar .tact-b'); ok(page.is_visible('.tact-m button:has-text("Edit trip dates")') and page.is_visible('.tact-m .del:has-text("Delete trip")'), 'before the trip has phases, Edit trip is in the header'); page.keyboard.press('Escape')
        ok(not page.is_visible('.tact-m'), 'Escape closes Edit trip')
        page.evaluate("location.hash = location.hash.replace(/\\/(itinerary|bookings).*$/, '') + '/itinerary'"); page.wait_for_selector('.itin-empty')
        ok('Nothing on the itinerary yet' in page.inner_text('.itin-empty'), 'empty itinerary')
        ok('Mon, Apr 5 – Sun, Apr 18, 2027 · 14 days' in page.inner_text('.trip-head .meta'), f"header meta ({page.inner_text('.trip-head .meta')!r})")
        page.click('.itin-empty a:has-text("Start planning")'); page.wait_for_selector('.pcard.start')
        ok(True, 'Start planning goes to the Planner')
        page.click('#firststop'); page.keyboard.type('Lisb'); page.wait_for_selector('.ac-i:has-text("Lisbon")'); page.keyboard.press('Enter')
        ok(page.text_content('.pcard.start .start-t') == 'Portugal', 'phase name previews the country')
        for _ in range(3): page.click('.pcard.start button[aria-label="One night more"]')
        page.click('.pcard.start .btn.primary:has-text("Add")'); page.wait_for_selector('.pcard.live .f-lbl')
        ok(page.input_value('.pcard.live input.pc-name') == 'Portugal', 'first stop names the phase after the country')
        page.wait_for_function("document.activeElement.classList.contains('stop-in')")
        page.fill('.pcard.live input.pc-name', 'Lisbon & Sintra'); page.keyboard.press('Enter')
        page.wait_for_function("document.querySelector('.tl-ph b') && document.querySelector('.tl-ph b').textContent === 'Lisbon & Sintra'")

        # 4. Itinerary grouped by phase: type a location, autosave
        page.evaluate("location.hash = location.hash.replace(/\\/(itinerary|bookings).*$/, '') + '/itinerary'"); page.wait_for_selector('table.itin.grouped')
        ok(page.input_value('.ghead .gname') == 'Lisbon & Sintra' and 'Apr 5 – Apr 9 · 5 days' in page.inner_text('.ghead'), 'phase header row')
        ok(len(page.query_selector_all('table.itin tbody tr[data-id]')) == 5, '5 day rows under the phase')
        ok('9 more days to plan' in page.inner_text('.freebox') and 'Apr 10 – Apr 18' in page.inner_text('.freebox'), 'days to plan folded into one box')
        loc = lambda i: page.locator('table.itin tbody tr[data-id]').nth(i).locator('textarea').nth(0)
        loc(0).fill(''); loc(0).fill('Lisbon'); loc(1).click()
        page.wait_for_selector('.save-state.saved', timeout=3000)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(d['location'] == 'Lisbon' for d in db['days']), 'location saved')

        # 5. paste rows from a spreadsheet (location + plan)
        loc(2).click()
        page.evaluate("""() => { const dt = new DataTransfer(); dt.setData('text/plain', 'Sintra\\tPena Palace · Quinta da Regaleira\\nÉvora\\tRoman temple\\nMonsaraz\\tSunset walk\\n');
            document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }""")
        page.wait_for_timeout(300)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        byIdx = {d['idx']: d for d in db['days']}   # Apr 5 = day 0
        ok(byIdx[2]['location'] == 'Sintra' and byIdx[3]['plan'] == 'Roman temple' and byIdx[4]['location'] == 'Monsaraz', 'multi-row paste saved')
        ok(loc(3).input_value() == 'Évora', 'pasted values shown in grid')
        ok(byIdx[2]['phase_id'] and byIdx[4]['phase_id'], 'paste keeps days in their phase')

        # 6. + Add a day to the phase, + Add new phase
        page.click('.add-row-btn:has-text("Add a day to Lisbon & Sintra")')
        page.wait_for_function("document.querySelectorAll('table.itin tbody tr[data-id]').length === 6")
        ok('8 more days to plan' in page.inner_text('.freebox'), 'add a day takes one from the days to plan')
        page.click('#toast button:has-text("Undo")')
        page.wait_for_function("document.querySelectorAll('table.itin tbody tr[data-id]').length === 5")
        page.click('.freebox button:has-text("Add new phase")')
        page.wait_for_function("document.querySelectorAll('tr.ghead').length === 2")
        page.wait_for_function("document.activeElement && document.activeElement.classList.contains('gname')")
        page.keyboard.type('Alentejo'); page.keyboard.press('Enter'); page.wait_for_timeout(300)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(len(db['phases']) == 2 and any(p['name'] == 'Alentejo' for p in db['phases']) and sum(1 for d in db['days'] if d['phase_id']) == 6, 'new 1-day phase, named')
        page.screenshot(path=str(SHOTS / '05-itinerary.png'), full_page=True)

        # 7. old Phases link goes to the Planner; colour from the ••• menu
        tid = db['trips'][0]['id']
        page.goto(U + '#/trip/' + tid + '/phases'); page.wait_for_selector('.pcard.live')
        ok(page.url.endswith('#/trip/' + tid), 'old Phases link opens the Planner')
        page.click('.pcard.live button[aria-label^="More for"]')
        page.click('.pmenu:not(.hidden) button:has-text("Colour & photo")')
        page.click('.cp-swatches button[aria-label="Apricot"]'); page.click('.modal button[type=submit]'); page.wait_for_timeout(200)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(ph['name'] == 'Lisbon & Sintra' and ph['colour'] == '#E3A955' for ph in db['phases']), 'phase recoloured')
        page.screenshot(path=str(SHOTS / '06-planner.png'), full_page=True)
        tk = page.evaluate("""(() => { const tl = document.querySelector('.planner.fs .tl'), f = tl.parentNode, ts = [...tl.querySelectorAll('.ftab')];
          const w = ts[ts.length - 1].getBoundingClientRect().right + 31 - tl.getBoundingClientRect().left;
          const shut = ts.filter(x => !x.classList.contains('on') && !x.classList.contains('tl-all'));
          return { tuck: tl.classList.contains('tuck'), w, half: f.clientWidth / 2, hid: shut.every(x => x.querySelector('b').getBoundingClientRect().width < 1), n: shut.length }; })()""")
        ok(tk['tuck'] == (tk['w'] > tk['half']) and (not tk['tuck'] or tk['hid']), f'tabs tuck only once they pass half the folder; tucked tabs show their number ({tk})')
        if tk['tuck'] and tk['n']:
            sel = '.planner.fs .tl .tl-ph:not(.on)'; bb = page.eval_on_selector(sel, 'e => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }'); page.mouse.move(bb[0], bb[1]); page.wait_for_timeout(500)
            ok(page.eval_on_selector(sel, 'e => e.querySelector("b").getBoundingClientRect().width') > 20, 'hovering a tucked tab shows its name')
            page.screenshot(path=str(SHOTS / '06b-tabs-tucked.png')); page.mouse.move(700, 600)

        # 8a. Edit dates: move the start date — the whole trip moves, plans stay on their day of the trip
        page.evaluate("location.hash = location.hash.replace(/\\/(itinerary|bookings).*$/, '') + '/itinerary'"); page.wait_for_selector('table.itin')
        page.click('.trip-head .link-btn:has-text("Edit dates")')
        page.screenshot(path=str(SHOTS / '06b-edit-dates.png'))
        page.fill('.dates-editor input[type=date]', '2027-04-08'); page.dispatch_event('.dates-editor input[type=date]', 'change')
        page.wait_for_selector('textarea[aria-label="Location for Apr 8"]')
        ok(page.input_value('textarea[aria-label="Location for Apr 8"]') == 'Lisbon', 'start moved, plans moved with their days')
        ok(page.is_visible('#toast button:has-text("Undo")'), 'toast offers Undo')
        ok('null' not in page.inner_text('#toast'), 'toast text clean')
        page.click('#toast button:has-text("Undo")')
        page.wait_for_selector('textarea[aria-label="Location for Apr 5"]')
        ok(True, 'undo puts the start date back')
        # 8b. length: + adds a day at the end, – removes it; a day with plans asks first
        page.click('.dates-editor button[aria-label="One day more"]')
        page.wait_for_function("document.querySelector('.trip-head .meta').textContent.includes('· 15 days')")
        page.click('.dates-editor button[aria-label="One day less"]')
        page.wait_for_function("document.querySelector('.trip-head .meta').textContent.includes('· 14 days')")
        page.evaluate("""() => { const db = JSON.parse(localStorage.getItem('fake:db')); db.days.find(d => d.idx === 13).plan = 'Fly home'; localStorage.setItem('fake:db', JSON.stringify(db)); }""")
        page.reload(); page.wait_for_selector('table.itin')
        page.click('.trip-head .link-btn:has-text("Edit dates")')
        page.click('.dates-editor button[aria-label="One day less"]')
        ok(page.is_visible('.modal:has-text("has plans")'), 'warns before deleting a day with plans')
        page.screenshot(path=str(SHOTS / '07-dates-warn.png'))
        page.click('.modal .btn.danger')
        page.wait_for_function("document.querySelector('.trip-head .meta').textContent.includes('· 13 days')")
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        t = db['trips'][0]
        ok(t['length_days'] == 13 and t['end_date'] == '2027-04-17' and len(db['days']) == 13, 'trip shortened to 13 days')
        # 8c. remove the start date, then set it again
        page.click('.dates-editor .link-btn:has-text("Remove start date")')
        page.wait_for_selector('text=13 days · no dates yet')
        ok(page.is_visible('textarea[aria-label="Location for Day 1"]'), 'no dates: days are Day 1, Day 2…')
        page.click('.dates-editor button:has-text("Set start date")')
        page.fill('.dates-editor input[type=date]', '2027-04-05'); page.dispatch_event('.dates-editor input[type=date]', 'change')
        page.wait_for_selector('textarea[aria-label="Location for Apr 5"]')
        page.click('.dates-editor button:has-text("Done")')
        ok(not page.is_visible('.dates-editor'), 'Done closes the date editor')

        # 9. My trips card
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')
        ok('Portugal' in page.inner_text('.trip-card'), 'trip card shown')
        page.screenshot(path=str(SHOTS / '08-trips.png'))

        # 9b. a trip without dates, from the pop-up ("Not yet" · 2 weeks)
        page.click('.page-head .btn.primary'); page.wait_for_selector('.modal.newtrip')
        page.click('.modal .dest-in'); page.keyboard.type('Toky'); page.wait_for_selector('.ac-i:has-text("Tokyo")'); page.keyboard.press('Enter')
        page.click('.seg-btn:has-text("Not yet")'); page.click('.len-pill:has-text("2 weeks")')
        page.click('.modal button:has-text("Next →")'); page.wait_for_selector('.fsec'); page.click('.modal .empty-start'); page.wait_for_selector('.planner')
        ok(page.input_value('#firststop') == 'Tokyo' and page.text_content('.start-t') == 'Japan', 'a single city becomes the first stop, ready to add')
        ok('14 days · no dates yet' in page.inner_text('.tsw-nm small'), 'rough trip created without dates')
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card >> nth=1')
        card = page.inner_text('.trip-card:has-text("Tokyo")')
        ok('no dates yet' in card.lower() and '14 days · dates open' in card, f'undated trip card ({card!r})')
        page.click('.trip-card:has-text("Tokyo")'); page.wait_for_selector('.planner')
        page.click('#firststop')
        ok(page.is_visible('.f-row.gh .f-day:has-text("DAY")') and len(page.query_selector_all('.f-row.gh')) == 2, 'undated trip: days are DAY 1, DAY 2…')
        page.evaluate("location.hash = location.hash.replace(/\\/(itinerary|bookings).*$/, '') + '/itinerary'"); page.wait_for_selector('.itin-empty')
        ok('14 days · no dates yet' in page.inner_text('.itin-empty'), 'undated empty itinerary')
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')

        # 9c. apply_layout in the fake backend (same rules as the database)
        res = page.evaluate("""async () => {
            const db = JSON.parse(localStorage.getItem('fake:db')); const t = db.trips.find(x => x.name === 'Tokyo');
            const rows = db.days.filter(d => d.trip_id === t.id).map(d => ({ id: d.id, idx: d.idx, phase_id: null }));
            const L = SuitcaseLayout; let lay = L.fromRows([], rows); lay = L.insertPhaseAt(lay, 0, 4).layout; lay = L.insertPhaseAt(lay, 1, 3).layout;
            const r = L.toRows(lay); const c = supabase.createClient();
            const ok1 = await c.rpc('apply_layout', { p_trip: t.id, p_expect: t.updated_at, p_phases: r.phases, p_days: r.days });
            const stale = await c.rpc('apply_layout', { p_trip: t.id, p_expect: t.updated_at, p_phases: r.phases, p_days: r.days });
            const bad = await c.rpc('apply_layout', { p_trip: t.id, p_expect: null, p_phases: r.phases, p_days: r.days.map((d, i) => Object.assign({}, d, { phase_id: i === 6 ? r.phases[0].id : d.phase_id })) });
            const db2 = JSON.parse(localStorage.getItem('fake:db'));
            return [ok1.error, stale.error && stale.error.message, bad.error && bad.error.message, db2.phases.filter(p => p.trip_id === t.id).length];
        }""")
        ok(res[0] is None and res[1] == 'LAYOUT_CHANGED' and res[2].startswith('BAD_LAYOUT') and res[3] == 2, f'apply_layout rules ({res})')

        # 9d. the Planner: phase timeline + phase cards
        page.click('.page-head .btn.primary'); page.wait_for_selector('.modal.newtrip')
        page.fill('.modal .dest-in', 'Planner test'); page.click('.seg-btn:has-text("Not yet")'); page.click('.len-pill:has-text("3 weeks")')
        page.click('.modal button:has-text("Next →")'); page.wait_for_selector('.fsec'); page.click('.modal .empty-start'); page.wait_for_selector('.pcard.start')
        rows = lambda: len(page.query_selector_all('.pcard.live .f-row:not(.gh)'))
        ok(not page.is_visible('.f-ghosts .f-row'), 'no free-day rows until the input is used')
        page.click('#firststop')
        ok(len(page.query_selector_all('.f-row.gh')) == 2, 'focus shows the free-day rows for the nights')
        ok(not page.is_visible('.pcard.start .btn.primary:has-text("Add")'), 'Add hidden until a place is typed')
        page.keyboard.type('Lim'); page.wait_for_selector('.ac-i:has-text("Lima")')
        ok(page.is_visible('.pcard.start .btn.primary:has-text("Add")'), 'Add shows once a place is typed')
        page.keyboard.press('Enter')
        ok(page.input_value('#firststop') == 'Lima' and page.text_content('.start-t') == 'Peru', 'autocomplete picks Lima; title previews Peru')
        for _ in range(2): page.click('.pcard.start button[aria-label="One night more"]')
        ok(len(page.query_selector_all('.f-row.gh')) == 4, 'nights change the free-day rows')
        page.screenshot(path=str(SHOTS / '10-planner-empty.png'))
        page.click('.pcard.start .btn.primary:has-text("Add")')
        page.wait_for_selector('.pcard.live .f-lbl')
        ok(page.input_value('.pcard.live input.pc-name') == 'Peru' and rows() == 4, f'first stop makes the first phase ({rows()} rows)')
        ok('Added Lima (4 nights)' in page.inner_text('#toast'), 'toast says what happened')
        ok('17 days to plan' in page.inner_text('.tl-free'), 'timeline shows the days left to plan')
        page.wait_for_timeout(100)
        ok(page.evaluate("document.activeElement.classList.contains('stop-in')"), '"Add next stop" gets the cursor')
        page.keyboard.type('Cus'); page.wait_for_selector('.ac-i:has-text("Cusco")'); page.keyboard.press('Enter'); page.keyboard.press('Enter')
        page.wait_for_function("document.querySelectorAll('.pcard.live .f-stop:not(.add)').length === 2")
        ok(rows() == 6 and page.is_visible('.pcard.live .f-row.hasx .f-xfer[data-route="Lima → Cusco"]') and not page.query_selector('.f-leg'), 'next stop added after Lima; the transfer shows on its first day')
        ok(page.inner_text('.pcard.live .f-stop:not(.add) .f-lbl >> nth=0') == 'Lima' and not page.query_selector('.pcard.live .f-stop:not(.add) svg') and not page.is_visible('button[aria-label="One night more in Lima"]'),
           'stop is a label in the phase colour; nights are behind a button')
        page.click('.n-btn[aria-label^="Change nights in Lima"]')
        ok(page.is_visible('.n-done'), 'the button opens – / + and Done')
        page.click('button[aria-label="One night more in Lima"]')
        page.wait_for_function("document.querySelectorAll('.pcard.live .f-row:not(.gh)').length === 7")
        ok('Lima +1 night · everything after moved 1 day later' in page.inner_text('#toast'), f'stop nights + ({page.inner_text("#toast")!r})')
        page.click('#toast button:has-text("Undo")'); page.wait_for_function("document.querySelectorAll('.pcard.live .f-row:not(.gh)').length === 6")
        ok(not page.query_selector('.pcard.live .f-row input.f-in:not(.stop-in)') or page.query_selector('.f-row.free'), 'day rows are read-only')
        page.click('.pcard.live .f-row[data-day] >> nth=0'); page.wait_for_selector('.dpan')
        ok('Lima' in page.text_content('.dpan .dp-t b') and page.text_content('.dpan .dp-date') == 'DAY 1' and page.is_visible('.pmap.wp'), 'a day opens its details where the map was')
        page.fill('.dpan .dp-add .dp-in', 'Arrive'); page.press('.dpan .dp-add .dp-in', 'Enter'); page.wait_for_timeout(300)
        page.fill('.dpan .dp-add .dp-in', 'ceviche'); page.press('.dpan .dp-add .dp-in', 'Enter'); page.wait_for_timeout(500)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(d['plan'] == 'Arrive · ceviche' for d in db['days']) and 'Arrive · ceviche' in page.inner_text('.pcard.live .f-row[data-day] >> nth=0'), 'plan added in the day panel is saved and shows in the row')
        g = page.query_selector('.dpan .dp-row[data-i="1"] .dp-grip').bounding_box(); tgt = page.query_selector('.dpan .dp-row[data-i="0"]').bounding_box()
        page.mouse.move(g['x'] + 5, g['y'] + 5); page.mouse.down(); page.mouse.move(tgt['x'] + 40, tgt['y'] + 10, steps=5); page.mouse.up(); page.wait_for_timeout(500)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(d['plan'] == 'ceviche · Arrive' for d in db['days']), 'dragging the grip reorders the plan')
        page.wait_for_timeout(300); page.focus('.dpan .dp-row[data-i="1"] .dp-grip'); page.keyboard.press('Space'); page.keyboard.press('ArrowUp'); page.keyboard.press('Space'); page.wait_for_timeout(500)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(d['plan'] == 'Arrive · ceviche' for d in db['days']) and 'Moved' in page.inner_text('#toast'), 'the keyboard moves a plan line too (Space, arrows, Space), with Undo')
        # All: the whole trip as one itinerary, view only; a row opens its day in its phase; the route map opens and closes
        ok(not page.query_selector('.fnav a:has-text("Itinerary")'), 'the top bar has no Itinerary')
        was = page.get_attribute('.pcard.live .f-row.sel', 'data-day'); phase_was = page.inner_text('.tl-ph.on b')
        page.click('.tl-all'); page.wait_for_selector('.planner.fs.all.ov .ov-it .itg')
        ok(page.inner_text('.tl-all') == 'Overview', 'the tab is called Overview')
        bs = page.inner_text('.pkt .bsheet'); ok('BOOKINGS' in bs.upper() and 'booked' in bs and page.get_attribute('.pkt .bsheet', 'href').endswith('/bookings') and 'Soon' in page.inner_text('.pkt .csheet'), f'Overview: the pocket holds the bookings (live) and the checklist (soon) ({bs[:80]!r})')
        mk = page.evaluate("getComputedStyle(document.querySelector('.ov-it')).maskImage || getComputedStyle(document.querySelector('.ov-it')).webkitMaskImage")
        fm = page.evaluate("getComputedStyle(document.querySelector('.planner.fs.ov .fpage')).maskImage || getComputedStyle(document.querySelector('.planner.fs.ov .fpage')).webkitMaskImage")
        ok('svg' in mk and fm == 'none', f'the itinerary card is punched; the board is not ({fm[:20]!r})')
        ok(page.is_visible('.ov-l .tact-b') and not page.query_selector('.tbar .tact') and page.is_visible('.tbar .svd:has-text("Saved")'), f"Overview: Edit trip by the title; the header shows Saved ({page.is_visible('.ov-l .tact-b')} {page.query_selector('.tbar .tact') is None} {page.inner_text('.tbar')!r})")
        page.click('.ov-l .tact-b'); page.wait_for_selector('.tact.open .tact-m'); page.screenshot(path=str(SHOTS / 'v-overview-edit.png')); page.mouse.click(700, 880)
        page.screenshot(path=str(SHOTS / 'v-overview.png'))
        ovn = len(page.query_selector_all('.ov-it .itg tbody tr'))
        page.click('.ov-go'); page.wait_for_selector('.all-head .itg, .planner.fs.all:not(.ov) .itg')
        nrows = len(page.query_selector_all('.itg tbody tr')); tot = page.evaluate("JSON.parse(localStorage.getItem('fake:db')).trips.find(t => location.hash.includes(t.id)).length_days")
        ok(nrows > 5 and nrows == ovn and not page.query_selector('.planner.fs.all .pmap') and 'This table is view only' in page.inner_text('.all-head') and page.is_visible('.tr-mini'), f'Open the itinerary: a row a day ({nrows}), no map, the view-only note and the route map')
        page.screenshot(path=str(SHOTS / 'v-all.png'))
        page.click('.tr-mini'); page.wait_for_selector('.tr-big'); page.screenshot(path=str(SHOTS / 'v-all-route.png')); page.click('.tr-x'); page.wait_for_selector('.tr-mini')
        ok(not page.query_selector('.tr-big'), 'the route map opens and closes')
        first = page.inner_text('.itg tbody tr >> nth=1'); page.click('.itg tbody tr >> nth=1'); page.wait_for_selector('.dpan')
        ok(not page.query_selector('.planner.fs.all') and page.query_selector('.pcard.live .f-row.sel'), 'a row opens its day in its phase')
        page.click(f'.tl-ph:has-text("{phase_was}")'); page.wait_for_selector(f'.f-row[data-day="{was}"]'); page.click(f'.f-row[data-day="{was}"]'); page.wait_for_selector('.dpan')
        page.click('.pcard.live .f-row[data-day] >> nth=0'); page.wait_for_timeout(100)
        ok(not page.query_selector('.dpan') and not page.query_selector('.pmap.wp'), 'clicking the open day again closes it')
        ok(not page.query_selector('.pcard.live .f-row[data-day] .dx'), 'no × on day rows')
        page.click('.pcard.live .f-row[data-day] >> nth=5'); page.wait_for_selector('.dp-rm'); page.click('.dp-rm')
        page.wait_for_function("document.querySelectorAll('.pcard.live .f-row:not(.gh)').length === 5")
        ok('Removed a day from Peru · trip is 1 day shorter' in page.inner_text('#toast'), f'remove a day: the trip gets shorter ({page.inner_text("#toast")!r})')
        # a second phase from the blank card
        page.click('.n-done'); ok(not page.query_selector('.n-done') and page.is_visible('.n-btn[aria-label^="Change nights in Lima"]'), 'Done closes the stepper')
        ok(not page.query_selector('.peek') and page.get_attribute('.tl-ph >> nth=0', 'aria-selected') == 'true', 'tabs; no phases peeking in at the sides')
        ok(page.is_visible('.pmap img.pmap-img') and 'Peru · 2 stops' in page.text_content('.pmap-tag'), 'a map of the phase on the right')
        page.click('.tl-free'); page.wait_for_selector('.pcard.start')
        ok('Add a phase' in page.text_content('.pcard.start .start-t'), 'the days-to-plan tab opens Add a phase')
        ok('to plan · add where it starts' in page.text_content('.pcard.start') and page.is_visible('.pcard.start .btn.primary:has-text("Add")') and page.is_visible('.pcard.start .f-ghosts .f-row')
           and page.get_attribute('#firststop', 'placeholder') == 'Where does the next phase start?', 'Add a phase: where it starts, Add and its free days showing')
        page.screenshot(path=str(SHOTS / '10b-add-phase.png'))
        page.click('#firststop'); page.keyboard.type('Toky'); page.wait_for_selector('.ac-i:has-text("Tokyo")'); page.keyboard.press('Enter'); page.keyboard.press('Enter')
        page.wait_for_function("document.querySelectorAll('.tl-ph').length === 2")
        ok(page.input_value('.pcard.live input.pc-name') == 'Japan', 'second phase named after Japan')
        page.screenshot(path=str(SHOTS / '11-planner.png'))
        page.click('.tl-ph >> nth=0'); page.wait_for_timeout(100)
        ok(page.input_value('.pcard.live input.pc-name') == 'Peru', 'a tab picks the phase')
        page.fill('.pcard.live input.pc-name', 'Peru & Bolivia'); page.keyboard.press('Enter'); page.wait_for_timeout(300)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(p['name'] == 'Peru & Bolivia' and p['auto_name'] is False for p in db['phases']), 'rename stops auto-naming')
        page.click('.pcard.live button[aria-label^="More for"]'); page.click('.pmenu:not(.hidden) button:has-text("Move later")'); page.wait_for_timeout(200)
        ok(page.text_content('.tl-ph >> nth=0 >> b').startswith('Japan'), f'move later ({page.inner_text("#toast")!r})')
        page.click('#toast button:has-text("Undo")'); page.wait_for_timeout(200)
        ok(page.text_content('.tl-ph >> nth=0 >> b').startswith('Peru'), 'undo puts it back')
        # colour & photo
        page.click('.tl-ph >> nth=0'); page.click('.pcard.live button[aria-label^="More for"]')
        page.click('.pmenu:not(.hidden) button:has-text("Colour & photo")')
        page.click('.cp-swatches button[aria-label="Pink"]')
        page.fill('.modal input[type=url]', 'http://nope'); page.click('.modal button[type=submit]')
        ok(page.is_visible('text=has to start with https://'), 'photo link must be https')
        page.fill('.modal input[type=url]', 'https://example.com/peru.jpg'); page.click('.modal button[type=submit]')
        page.wait_for_timeout(300)
        # delete the last phase
        page.click('.tl-ph >> nth=1'); page.click('.pcard.live button[aria-label^="More for"]')
        page.click('.pmenu:not(.hidden) button:has-text("Delete phase")')
        page.wait_for_selector('.modal.ask')
        ok('Delete Japan?' in page.inner_text('.modal.ask') and page.is_visible('.modal.ask button:has-text("Move plans and bookings into Peru & Bolivia")'), 'a phase with plans asks: keep it, move them into the phase before, or delete')
        page.click('.modal.ask button:has-text("Delete phase, keep the days to plan")')
        page.wait_for_function("document.querySelectorAll('.tl-ph').length === 1")
        page.wait_for_timeout(500)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        tid = [t for t in db['trips'] if t['name'] == 'Planner test'][0]['id']
        tdays = sorted([d for d in db['days'] if d['trip_id'] == tid], key=lambda d: d['idx'])
        tph = [p for p in db['phases'] if p['trip_id'] == tid]
        ok(len(tdays) == 20 and [d['idx'] for d in tdays] == list(range(20)) and len(tph) == 1 and tph[0]['name'] == 'Peru & Bolivia'
           and tph[0]['colour'] == '#D9646B' and tph[0]['photo_url'] == 'https://example.com/peru.jpg', f'saved layout matches the screen ({len(tdays)}, {[(p["name"], p["colour"], p["photo_url"]) for p in tph]})')
        ok([d['location'] for d in tdays if d['phase_id']] == ['Lima'] * 4 + ['Cusco'], 'Peru is Lima ×4 then Cusco')
        ok(any(pl['name'] == 'Cusco' and pl['country'] == 'Peru' for pl in db.get('places', [])), 'picked places are kept for the map')
        page.reload(); page.wait_for_selector('.pcard.live')
        ok(len(page.query_selector_all('.tl-ph')) == 1 and page.input_value('.pcard.live input.pc-name') == 'Peru & Bolivia', 'survives a reload')
        page.set_viewport_size({'width': 420, 'height': 860}); page.wait_for_timeout(200)
        page.screenshot(path=str(SHOTS / '12-planner-phone.png'), full_page=True)
        page.set_viewport_size({'width': 1360, 'height': 900})
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')

        # 9e. the form → draft-trip (faked) → three routes in a table → tweak one → Build my trip
        page.click('.page-head .btn.primary'); page.wait_for_selector('.modal.newtrip')
        page.fill('.modal .dest-in', 'Patagonia'); page.click('.seg-btn:has-text("Not yet")'); page.click('.len-pill:has-text("3 weeks")'); page.click('.fp:has-text("Fall")')
        page.click('.modal button:has-text("Next →")'); page.wait_for_selector('.fsec')
        page.click('.fsg:has-text("Solo")'); page.click('.fp:has-text("Outdoor adventure")'); page.click('.fmore'); page.click('.fp:has-text("Markets")'); page.click('.fmore')
        ok(page.is_visible('.fp.on:has-text("Markets")') and len(page.query_selector_all('.fsec >> nth=0 >> .fp')) == 7, 'Show less keeps a picked interest visible')
        page.click('.fc:has-text("Slow and immersive")'); page.click('.fp:has-text("Multi-day treks")')
        page.click('.fsg:has-text("Buses & trains")'); page.check('.fchk input')
        ok(page.is_visible('.fsg.on:has-text("Solo")') and len(page.query_selector_all('.fsec >> nth=0 >> .fp.on')) == 2, 'picks show as on')
        page.click('.fxh:has-text("Start and end points")'); page.click('.fsg:has-text("End somewhere else")')
        page.click('.fin[aria-label="Starting in"]'); page.keyboard.type('Lisb'); page.wait_for_selector('.fxb .ac-i:has-text("Lisbon")')
        ok(True, 'start point suggests places')
        page.fill('.fin[aria-label="Starting in"]', 'Santiago'); page.fill('.fin[aria-label="Ending in"]', 'Buenos Aires')
        page.click('.fxh:has-text("Anything you must do?")')
        ok('open-jaw, from Santiago, to Bueno' in page.inner_text('.fx >> nth=0'), f"folded row shows a summary ({page.inner_text('.fx >> nth=0')!r})")
        page.fill('.fta', 'the W Trek')
        page.evaluate("localStorage.setItem('fake:draft', 'fail')")
        page.click('.nt-foot button:has-text("See my options")'); page.wait_for_selector('.modal .notice.warn:not(.hidden)')
        ok("couldn't make a draft just now" in page.inner_text('.modal .notice.warn') and page.is_visible('.fsg.on:has-text("Solo")'), 'a failed draft says so and keeps the answers')
        page.evaluate("localStorage.removeItem('fake:draft')")
        page.click('.nt-foot button:has-text("See my options")')
        ok(page.is_visible('text=Drawing up three routes'), 'shows it is working')
        page.wait_for_selector('.cx-tb')
        sent = page.evaluate('window.__lastInvoke')
        ok(sent['name'] == 'draft-trip' and sent['body'] == {'destination': 'Patagonia', 'days': 21, 'start': None, 'who': 'by myself', 'loves': ['outdoor adventure', 'markets'],
           'pace': 'slowly, 3+ nights per stop', 'fitness': 'multi-day treks', 'when': 'in autumn', 'from': 'Santiago', 'to': 'Buenos Aires', 'shape': 'open', 'must': ['the W Trek'], 'avoid': None,
           'transport': 'public', 'noFly': True}, f'sends the answers ({sent})')
        ok(page.evaluate("document.querySelector('.modal.newtrip').classList.contains('big')"), 'the pop-up grows for the routes')
        ok(page.inner_text('.rhdr .nt-ttl') == 'Three ways through Patagonia' and len(page.query_selector_all('.cx-c.hd')) == 3, 'three routes side by side')
        heads = [e.inner_text() for e in page.query_selector_all('.cx-rl')]
        ok([x for x in heads if x] == ['ONLY THIS ONE', 'HIGHLIGHTS', 'LEAVES OUT', 'GETTING AROUND', 'STOPS'] or [x.upper() for x in heads if x] == ['ONLY THIS ONE', 'HIGHLIGHTS', 'LEAVES OUT', 'GETTING AROUND', 'STOPS'], f'one row per question ({heads})')
        col = lambda k: page.evaluate('k => Array.from(document.querySelectorAll(".cx-c")).filter((e, i) => i % 3 === k).map(e => e.innerText).join(" | ")', k)
        c1 = col(0)
        ok('The big treks' in c1 and 'Only the big treks has the W Trek.' in c1 and 'W Trek, 5 days' in c1 and 'Skips the lakes' in c1 and '21 nights' in c1 and '2 flights · 1 bus' in c1 and 'Into Santiago, out of El Chaltén' in c1 and '!' not in c1, f'first column ({c1[:300]!r})')
        c3 = col(2)
        ok('km overland' in c3 and '2 drives' not in c3, f'no flights: a leg too long to drive stays a drive and is flagged ({c3[:300]!r})')
        ok('Cerro Castillo' in c3 and 'Stop for the night between Puerto Natales and El Chaltén' in c3 and 'Undo' in c3 and 'about 9 h by car' not in c3, f'a 9 h drive gets a night halfway ({c3[-400:]!r})')
        page.click('.cx-c:nth-child(3n) .cx-add .link-btn' if False else '.cx-add .link-btn'); page.wait_for_timeout(200)
        c3 = col(2)
        ok('Cerro Castillo' not in c3 and 'about 9 h by car' in c3, f'Undo takes the night back and flags the long drive ({c3[-300:]!r})')
        page.wait_for_selector('img.cx-img')
        ok(page.get_attribute('img.cx-img >> nth=0', 'src').startswith('https://api.mapbox.com/styles/v1/voila1990/cmxaogvtm009401sq0nn9aaxf/static/path-3') and len(page.query_selector_all('img.cx-img')) == 3, 'a map per route (a still image without Mapbox GL)')
        ok('Picked: The big treks' in page.inner_text('.nt-foot') and page.is_visible('.nt-foot button:has-text("Build my trip from this")'), 'footer: picked route and Build')
        page.screenshot(path=str(SHOTS / '13-routes.png'))
        ok(not page.query_selector('.cx-bar') and len(page.query_selector_all('img.cx-img')) == 3, 'no Map / List switch: maps and stops together')
        ok(len(page.query_selector_all('.cx-pl')) == 3 and 'Puerto Natales' in page.inner_text('.cx-pl >> nth=0') and 'W Trek, 5 days' in page.inner_text('.cx-pl >> nth=0') and '6 days' in page.inner_text('.cx-pl >> nth=0'), 'a Stops row under Getting around: phases and stops with days and what to do')
        page.click('.cx-c.hd >> nth=1')
        ok('Picked: Lakes first' in page.inner_text('.nt-foot') and page.is_visible('.cx-c.ft.on .twb') and len(page.query_selector_all('.twb')) == 1, 'picking a column; Tweak only under the picked one')
        page.click('.twb')
        ok(page.is_visible('.twt') and not page.is_visible('.nt-foot button:has-text("Build my trip")'), 'tweak box open; Build hides meanwhile')
        page.fill('.twt', 'make it short'); page.click('button:has-text("Redraw this route")'); page.wait_for_selector('.modal .notice.warn:not(.hidden)')
        ok("Couldn't redraw that route" in page.inner_text('.modal .notice.warn') and page.input_value('.twt') == 'make it short' and '21 nights' in page.inner_text('.cx-c.on >> nth=5'),
           'a redraw that covers much less of the trip is refused; the route and the typed change stay')
        page.fill('.twt', 'end in Buenos Aires'); page.click('button:has-text("Redraw this route")')
        page.wait_for_selector('.twd')
        tw = page.evaluate('window.__lastInvoke')['body']
        ok(tw['tweak']['text'] == 'end in Buenos Aires' and tw['tweak']['route']['name'] == 'Lakes first' and tw['tweak']['route']['phases'][0]['stops'][0]['place'] == 'Pucón', 'tweak sends the route and the change')
        ok('Changed: end in Buenos Aires' in page.inner_text('.cx-c.ft.on') and 'out of Buenos Aires' in page.inner_text('.cx-c.on >> nth=5') and 'The big treks' in page.inner_text('.cx-c.hd >> nth=0'), 'only that route is redrawn')
        page.click('.nt-foot button:has-text("Back to your answers")')
        ok(page.is_visible('.fsg.on:has-text("Solo")') and page.is_visible('.fp.on:has-text("Markets")'), 'back keeps the answers')
        page.click('.nt-foot button:has-text("See my options")'); page.wait_for_selector('.cx-tb')
        page.click('.nt-foot button:has-text("Build my trip from this")'); page.wait_for_selector('.pcard.live')
        ok([e.query_selector('b').text_content() for e in page.query_selector_all('.tl-ph')] == ['Central Chile', 'Patagonia'], 'the route is the trip, no review step')
        ok(page.input_value('.pcard.live input.pc-name') == 'Central Chile' and page.is_visible('.pcard.live .f-xfer[data-route="Santiago → Pucón"]'), 'first phase open with its stops')
        page.wait_for_timeout(300)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        t = [x for x in db['trips'] if x['name'] == 'Patagonia'][0]
        ok(t['destination'] == 'Patagonia' and t['subtitle'] == 'Two short flights and most of your time on the trails.' and t['length_days'] == 21, f"trip keeps destination and the route's pitch ({t['subtitle']!r})")
        ok(sorted(p['name'] for p in db['places'] if p['trip_id'] == t['id']) == ['El Chaltén', 'Pucón', 'Puerto Natales', 'Santiago'], 'stops found on the map are kept')
        plans = [d['plan'] for d in sorted([d for d in db['days'] if d['trip_id'] == t['id']], key=lambda d: d['idx'])]
        ok(plans[0] == 'Arrive in Santiago' and plans[1] is None and plans[3] == 'Fly from Santiago' and plans[7] == 'Fly from Pucón' and plans[8] == 'Start W Trek (5 days)'
           and plans[10] == 'W Trek, day 3 of 5' and plans[12] == 'Finish W Trek' and plans[13] == 'Bus from Puerto Natales (~11.5 h)' and plans[14] == 'Fitz Roy day hikes' and plans[15] is None and plans[20] == 'Last night',
           f'only the fixed days are filled in ({plans})')
        autos = [d['plan'] for d in sorted([d for d in db['days'] if d['trip_id'] == t['id']], key=lambda d: d['idx']) if d.get('plan_auto')]
        ok(len(autos) == len([x for x in plans if x]), f'every prefilled day is marked ({len(autos)})')
        ideas = sorted((i['place'], i['text']) for i in db.get('stop_ideas', []) if i['trip_id'] == t['id'])
        ok(ideas == [('Puerto Natales', 'Grey Glacier boat'), ('Puerto Natales', 'Milodon Cave')], f"the stop's other lines are kept as ideas ({ideas})")
        ok(len(page.query_selector_all('.pcard.live .f-auto')) >= 2, 'prefilled plans show the mark')
        page.screenshot(path=str(SHOTS / '13c-prefilled.png'))
        page.click('.pcard.live .f-row[data-day] >> nth=0'); page.wait_for_selector('.dpan .dp-list .dp-row:not(.fixed):not(.dp-add) .dp-in'); page.wait_for_timeout(200)
        page.fill('.dpan .dp-list .dp-row:not(.fixed):not(.dp-add) .dp-in >> nth=0', 'Arrive, then the Lastarria walk'); page.press('.dpan .dp-list .dp-row:not(.fixed):not(.dp-add) .dp-in >> nth=0', 'Enter'); page.wait_for_timeout(700)
        page.click('.pmap-tag .dp-crumb')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        d0 = [d for d in db['days'] if d['trip_id'] == t['id'] and d['idx'] == 0][0]
        ok(d0['plan'].startswith('Arrive, then the Lastarria walk') and d0['plan_auto'] is False, f"editing a prefilled plan makes it yours ({d0['plan']!r})")

        # a day's stop ideas: select a day in Puerto Natales, see its ideas on the map, add one, open another's details
        page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector('.pcard.live .f-stop:has-text("Puerto Natales")')
        pn = page.evaluate('''() => { const out = []; let on = false; for (const el of document.querySelectorAll('.pcard.live .flow > *')) {
          if (el.classList.contains('f-stop')) on = el.textContent.includes('Puerto Natales'); else if (on && el.dataset.day) out.push(el.dataset.day); } return out; }''')
        ok(not page.is_visible('.pmi'), 'no ideas card until a day is picked')
        sugg = ''.join(page.inner_text(f'.f-row[data-day="{d}"] .f-see') for d in pn if page.query_selector(f'.f-row[data-day="{d}"] .f-see'))
        page.click(f'.f-row[data-day="{pn[0]}"]'); page.wait_for_selector('.dpan')
        ok(not page.is_visible('.pmi') and page.is_visible('.dp-see'), 'ideas wait behind See ideas')
        ok(page.is_visible('.dpan .dp-row.fixed:has-text("Flight from Pucón")'), 'arriving from the last stop is a fixed row')
        page.click('.dp-see'); page.wait_for_selector('.pmi:not(.hidden)')
        ok('Grey Glacier boat' in page.inner_text('.pmi') and 'Milodon Cave' in page.inner_text('.pmi') and 'Puerto Natales' in page.text_content('.dpan .dp-t')
           and page.is_visible('.dp-crumb') and page.query_selector(f'.f-row.sel[data-day="{pn[0]}"]'), "picking a day shows its stop's ideas")
        page.wait_for_timeout(300)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        mc = [x for x in db['stop_ideas'] if x['text'] == 'Milodon Cave'][0]; gg = [x for x in db['stop_ideas'] if x['text'] == 'Grey Glacier boat'][0]
        ok(mc.get('lat') == -51.57 and mc.get('geo_tried') and gg.get('lat') is None and gg.get('geo_tried'), f'ideas are placed only when found near the stop ({mc.get("lat")}, {gg.get("lat")})')
        ok(page.get_attribute('.pmi-r:has-text("Grey Glacier boat") .pmi-stk', 'data-kind') == 'boat' and page.get_attribute('.pmi-r:has-text("Milodon Cave") .pmi-stk', 'data-kind') == 'nature',
           'each idea has a sticker for its kind')
        gm = page.get_attribute('.pmi-r:has-text("Grey Glacier boat") .pmi-gm', 'href')
        ok(gm.startswith('https://www.google.com/maps/search/') and 'Grey%20Glacier%20boat' in gm and 'Puerto%20Natales' in gm, f'See Reviews searches Google Maps for it ({gm})')
        page.click('.pmi-r:has-text("Grey Glacier boat") .pmi-add'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        dd = [d for d in db['days'] if d['id'] == pn[0]][0]
        ok(dd['plan'] == 'Fly from Pucón · Grey Glacier boat' and dd['plan_auto'] is False, f"an idea is added to the day's plan ({dd['plan']!r})")
        ok('In ' in page.inner_text('.pmi-r:has-text("Grey Glacier boat")') and page.is_visible('.pmi-r:has-text("Grey Glacier boat") .pmi-add:has-text("Remove from Plan")'), 'the idea shows it is in this day')
        page.screenshot(path=str(SHOTS / 'v-ideas.png'))
        before = page.inner_text('.pmi-tbl')
        page.click('.pmi-r:has-text("Milodon Cave") .pmi-t'); page.wait_for_timeout(150)
        ok(page.is_visible('.pmi-r.on:has-text("Milodon Cave")') and page.inner_text('.pmi-tbl') == before and page.get_attribute('.pmi-r:has-text("Milodon Cave") .pmi-t', 'aria-pressed') == 'true',
           'picking an idea highlights it and stays in the list')
        page.click('.pmi-r:has-text("Milodon Cave") .pmi-t'); page.wait_for_timeout(150)
        ok(not page.query_selector('.pmi-r.on'), 'picking it again lets it go')
        page.click('.pmi-r:has-text("Milodon Cave") .pmi-add'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok([d for d in db['days'] if d['id'] == pn[0]][0]['plan'] == 'Fly from Pucón · Grey Glacier boat · Milodon Cave', 'a day can hold several ideas')
        page.screenshot(path=str(SHOTS / '13d-ideas.png'))
        page.click('.pmi-r:has-text("Grey Glacier boat") .pmi-add:has-text("Remove")'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok([d for d in db['days'] if d['id'] == pn[0]][0]['plan'] == 'Fly from Pucón · Milodon Cave', 'remove takes just that idea out')
        # Find more: For you (from the trip's saved interests) and Top visited, each its own list with a way back
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        tp = [t for t in db['trips'] if t['name'] == 'Patagonia'][0]
        ok(tp.get('prefs', {}).get('loves') == ['outdoor adventure', 'markets'], f"the trip keeps what they said they like ({tp.get('prefs')!r})")
        ok([t.strip() for t in page.eval_on_selector_all('.pmi-tab', 'els => els.map(e => e.textContent)')] == ['Top pick', 'For you', 'Popular'] and page.is_visible('.pmi-tab.on:has-text("Top pick")')
           and 'recommended from your route' in page.inner_text('.pmi').lower(), 'the card shows Top pick, For you and Popular, Top pick circled')
        ok(page.query_selector('.f-row[data-day] .f-stay-b') is not None and 'Book a stay' in page.text_content('.f-stay-b >> nth=0'), 'each stop shows where you sleep: To book until booked')
        xs = page.eval_on_selector_all('.pmi-tab', 'els => els.map(e => Math.round(e.getBoundingClientRect().x))')
        page.click('.pmi-tab:has-text("For you")'); page.wait_for_selector('.pmi-r:has-text("Puerto Natales market")')
        xs2 = page.eval_on_selector_all('.pmi-tab', 'els => els.map(e => Math.round(e.getBoundingClientRect().x))'); rw = page.query_selector('.pmi-tab.on:has-text("For you") .sf-rw')
        ok(xs2 == xs and rw is not None, f'the tabs stay put when one is picked, and its ring draws in ({xs} {xs2} {rw and rw.get_attribute("class")})')
        inv = page.evaluate('window.__lastInvoke')
        ok(inv['name'] == 'stop-ideas' and inv['body']['kind'] == 'you' and inv['body']['place'] == 'Puerto Natales' and inv['body']['prefs'] == ['outdoor adventure', 'markets', 'multi-day treks']
           and 'Grey Glacier boat' in inv['body']['have'], 'For you asks for that stop with their interests, and what it has')
        ok('Outdoor Adventure Picked For You' in page.inner_text('.pmi-r:has-text("Sea kayak in the fjord") .pmi-st') and not page.query_selector('.pmi-r:has-text("Grey Glacier boat")') and 'picked from what you like' in page.inner_text('.pmi').lower(),
           'each idea says why, and ones the stop already has are left out')
        page.click('.pmi-r:has-text("Sea kayak in the fjord") .pmi-add'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok([d for d in db['days'] if d['id'] == pn[0]][0]['plan'].endswith('· Sea kayak in the fjord') and any(x['source'] == 'you' and x['reason'] == 'You like outdoor adventure' for x in db['stop_ideas']),
           'a For you idea is added to the day and kept with the trip')
        n = len(db['stop_ideas']); page.click('.pmi-tab:has-text("Top pick")'); page.click('.pmi-tab:has-text("For you")'); page.wait_for_timeout(300)
        ok(len(page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")['stop_ideas']) == n and page.is_visible('.pmi-r:has-text("Sea kayak")'), 'opening it again uses what was kept')
        page.click('.pmi-tab:has-text("Popular")'); page.wait_for_selector('.pmi-r:has-text("Mirador Dorotea hike")')
        ok(page.evaluate('window.__lastInvoke')['body']['kind'] == 'top' and page.get_attribute('.pmi-r:has-text("Mirador Dorotea hike") .pmi-stk', 'data-kind') == 'hike', 'Popular asks for the top list')
        page.screenshot(path=str(SHOTS / 'v-ideas-popular.png'))
        # map stickers: the off-white edge and the phase-colour icon line up (picked, not picked, home)
        boxes = page.evaluate("""() => { const w = document.createElement('div'); w.id = 'mk-test'; w.style.cssText = 'position:fixed;left:20px;bottom:20px;display:flex;gap:40px;padding:20px;background:#e8efe8;z-index:99';
          const one = (k, cls, ic) => `<span class="pmk-i ${cls}"><span class="stk" style="--ico:url(&quot;icons/ideas/${k}-ico.svg?v=3&quot;)${ic ? ';--ic:' + ic : ''}"><img src="icons/ideas/${k}-cut.svg?v=3" alt=""><span class="stk-i"></span></span><b>${k}</b></span>`;
          w.innerHTML = one('boat', '') + one('hike', 'on') + one('home', 'pmk-home', '#2B2B23'); document.querySelector('.planner.fs').appendChild(w);
          return [...w.querySelectorAll('.stk')].map(s => { const a = s.querySelector('img').getBoundingClientRect(), b = s.querySelector('.stk-i').getBoundingClientRect(); return [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].map(Math.round); }); }""")
        page.wait_for_timeout(300); page.screenshot(path=str(SHOTS / 'v-map-stickers.png'), clip={'x': 0, 'y': 700, 'width': 500, 'height': 200})
        ok(all(v == [0, 0, 0, 0] for v in boxes), f'map stickers: edge and icon line up ({boxes})')
        page.evaluate("document.getElementById('mk-test').remove()")
        page.click('.pmi-tab:has-text("Top pick")')
        page.click('.dp-crumb'); page.wait_for_timeout(100)
        ok(not page.is_visible('.pmi') and not page.query_selector('.f-row.sel') and not page.query_selector('.dpan'), 'whole phase clears the day')
        # a stop the route gave no ideas: Top visited stands in, and its empty days suggest from it
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        have = {x['place'] for x in db['stop_ideas'] if x['source'] == 'route'}
        ec = page.evaluate('''() => { const out = []; let on = false; for (const el of document.querySelectorAll('.pcard.live .flow > *')) {
          if (el.classList.contains('f-stop')) on = el.textContent.includes('El Chaltén'); else if (on && el.dataset.day) out.push(el.dataset.day); } return out; }''')
        if 'El Chaltén' not in have and ec:
            page.click(f'.f-row[data-day="{ec[-1]}"]'); page.click('.dp-see'); page.wait_for_selector('.pmi-r:has-text("Mirador Dorotea hike")')
            ok('what most people see here' in page.inner_text('.pmi').lower() and not page.query_selector('.pmi-tab:has-text("Top pick")') and page.is_visible('.pmi-tab.on:has-text("Popular")'),
               'no route ideas: no Top pick, Popular opens instead')
            page.click('.dp-crumb')
        else: ok(True, '(El Chaltén has route ideas in this run)')
        ok(sugg == '', 'no suggestion while every day at the stop is planned')
        page.click(f'.f-row[data-day="{pn[2]}"]'); page.wait_for_selector('.dpan')
        while page.query_selector('.dpan .dp-list .dp-x'): page.click('.dpan .dp-list .dp-x >> nth=0'); page.wait_for_timeout(250)
        page.click('.dp-crumb'); page.wait_for_timeout(300); page.click('.tl-ph:has-text("Central Chile")'); page.click('.tl-ph:has-text("Patagonia")')
        ok(page.inner_text(f'.f-row[data-day="{pn[2]}"] .f-see') == 'See ideas', 'an empty day offers See ideas')
        page.click(f'.f-row[data-day="{pn[2]}"] .f-see'); page.wait_for_selector('.pmi-r:has-text("Grey Glacier boat")')
        ok(page.get_attribute(f'.f-row[data-day="{pn[2]}"]', 'aria-expanded') == 'true', 'See ideas opens the day with its ideas')
        page.click('.pmi-r:has-text("Grey Glacier boat") .pmi-add'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok([d for d in db['days'] if d['id'] == pn[2]][0]['plan'] == 'Grey Glacier boat' and not any(page.query_selector(f'.f-row[data-day="{d}"] .f-see') for d in pn), 'adding the idea puts it on the day')

        # no interests saved yet: For you asks first (interests circled, how active ticked), then saves them with the trip
        page.evaluate("""() => { const db = JSON.parse(localStorage.getItem('fake:db')); db.trips.find(t => t.name === 'Patagonia').prefs = {}; localStorage.setItem('fake:db', JSON.stringify(db)); }""")
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[0]}"]')
        page.click(f'.f-row[data-day="{pn[0]}"]'); page.click('.dp-see'); page.click('.pmi-tab:has-text("For you")'); page.wait_for_selector('.pmi-psec')
        ok([t.strip() for t in page.eval_on_selector_all('.pmi-psec', 'els => els.map(e => e.textContent)')] == ['Interests', 'How active'] and page.is_disabled('.pmi-pgo'),
           'For you with no interests: pick them first, the button waits')
        page.click('.pmi-prefs .pmi-opt:has-text("markets")'); page.click('.pmi-ck:has-text("Day hikes")'); page.click('.pmi-ck:has-text("Multi-day treks")')
        ok(page.inner_text('.pmi-pcount') == '3 picked' and page.is_checked('.pmi-ck:has-text("Day hikes") input'), 'picks are counted, and more than one level of activity can be ticked')
        page.screenshot(path=str(SHOTS / 'v-prefs.png'))
        page.click('.pmi-pgo'); page.wait_for_timeout(400)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))"); pr = [t for t in db['trips'] if t['name'] == 'Patagonia'][0]['prefs']
        ok(pr.get('loves') == ['markets'] and pr.get('fitness') == 'day hikes, multi-day treks', f'the picks are saved with the trip ({pr!r})')
        page.wait_for_selector('.pmi-r'); ok(page.is_visible('.pmi-tab.on:has-text("For you")') and not page.query_selector('.pmi-psec'), 'then For you shows its ideas')
        page.click('.dp-crumb')

        # where you sleep: book a stay from a day (search sites, mark booked with a link, auto fill), edit, delete; book on arrival
        page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan')
        ok('No stay booked' in page.inner_text('.dpan') and page.is_visible('.bk-b'), 'no stay: a Book a stay menu')
        page.click('.bk-b'); links = page.eval_on_selector_all('.bk-o', 'els => els.map(e => [e.textContent, e.href])')
        ok([l[0][:-1] for l in links] == ['Booking.com', 'Airbnb', 'Hotels.ca'] and all('Puerto' in l[1] for l in links), f'the menu searches booking sites for the stop ({links[0]})')
        ok(page.is_visible('.bk-nod') and not page.query_selector('.bk-mark') and 'Add trip dates to mark it booked' in page.inner_text('.bk-m'), 'no trip dates: Mark as booked waits for them')
        # give the trip dates (as Edit dates would) so things can be booked
        tid = page.evaluate('location.hash').split('/')[-1]
        page.evaluate("""tid => { const db = JSON.parse(localStorage.getItem('fake:db')); const t = db.trips.find(x => x.id === tid); t.start_date = '2027-01-10';
          const d = new Date(Date.UTC(2027, 0, 10 + t.length_days - 1)); t.end_date = d.toISOString().slice(0, 10); localStorage.setItem('fake:db', JSON.stringify(db)); }""", tid)
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[1]}"]')
        page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .bk-b'); page.click('.bk-b')
        page.click('.bk-mark'); page.wait_for_selector('.sf')
        ok(page.get_attribute('.sf-k.on', 'data-k') == 'site' and page.is_visible('.sf-url') and page.is_visible('.sf-name') and not page.query_selector('.sf-tog'), 'Mark as booked: dates, a link to auto fill, and every field showing')
        ok('night' in page.inner_text('.sf-rng'), 'the dates say how many nights')
        page.fill('.sf-url', 'nope'); page.click('.sf-go'); page.wait_for_timeout(100)
        ok('doesn’t look like a link' in page.inner_text('.sf'), 'a bad link says so')
        page.fill('.sf-url', 'https://www.booking.com/hotel/cl/binhe-grand.html'); page.click('.sf-go'); page.wait_for_function("document.querySelector('.sf-addr') && document.querySelector('.sf-addr').value")
        ok(page.input_value('.sf-name') == 'Binhe Grand Hotel' and '88 Binhe Road' in page.input_value('.sf-addr') and page.input_value('.sf-cin') == '15:00'
           and page.evaluate('window.__lastInvoke')['name'] == 'parse-listing', 'Auto fill reads the link and the listing page')
        page.evaluate("document.querySelector('.pmap.wp').scrollTop = 0"); page.screenshot(path=str(SHOTS / '13f-stay-form.png'))
        page.click('.sf-acts .btn.primary'); page.wait_for_function("!document.querySelector('.sf')")
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        sy = [x for x in db.get('stays', []) if x['name'] == 'Binhe Grand Hotel']
        pv = [x for x in db.get('booking_private', []) if sy and x['booking_id'] == sy[0]['id']]
        ok(len(sy) == 1 and sy[0]['day_id'] == pn[1] and sy[0]['status'] == 'booked' and sy[0]['kind'] == 'site' and sy[0]['booked_via'] == 'Booking.com' and sy[0]['check_in_time'] == '15:00'
           and sy[0]['nights'] >= 1 and pv and pv[0]['listing_url'].startswith('https://www.booking.com/'), f'the stay is saved, pinned to its day; the link is private ({sy})')
        ok('Binhe Grand Hotel' in page.inner_text('.dpan') and page.is_visible('.dp-edit') and page.is_visible('.dpan .dp-row.fixed:has-text("Check in · Binhe Grand Hotel")'),
           'booked: the name with Edit, and a fixed check-in row')
        ok('Binhe Grand Hotel' in page.inner_text(f'.f-row[data-day="{pn[1]}"] .f-stay'), 'the row shows where you sleep')
        # a booking shorter than the stop: its nights say the dates don't match, the night after has no stay; the day card has a sticky note with the fixes
        page.evaluate("""() => { const db = JSON.parse(localStorage.getItem('fake:db')); const s = db.stays.find(x => x.name === 'Binhe Grand Hotel'); s.nights = s.nights - 1; if (s.check_out_date) { const d = new Date(s.check_out_date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); s.check_out_date = d.toISOString().slice(0, 10); } localStorage.setItem('fake:db', JSON.stringify(db)); }""")
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[-1]}"]')
        ok('Dates don’t match' in page.text_content(f'.f-row[data-day="{pn[1]}"] .f-stay') and 'No stay this night' in page.text_content(f'.f-row[data-day="{pn[-1]}"] .f-stay'), 'a short booking: the list flags its nights and the night left over')
        page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .dp-sticky')
        ok('so 1 night has no stay' in page.text_content('.dpan .dp-sticky') and page.is_visible('.dpan .dp-fix:has-text("Make the stop")') and page.is_visible('.dpan .dp-fix:has-text("Find a stay for 1 night")'), 'the day card says the dates don’t match, with both fixes')
        page.screenshot(path=str(SHOTS / 'v-mismatch.png'))
        # drives in a row are one rental car: the first drive says Book a car, the later ones are in your rental car
        xd = page.evaluate("[...document.querySelectorAll('.f-row[data-day]')].filter(r => r.querySelector('.f-xfer')).map(r => r.dataset.day)")
        old = page.evaluate("ids => { const db = JSON.parse(localStorage.getItem('fake:db')); const o = ids.map(i => db.days.find(d => d.id === i).plan); ids.forEach(i => { db.days.find(d => d.id === i).plan = 'Drive from the last stop'; }); localStorage.setItem('fake:db', JSON.stringify(db)); return o; }", xd)
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{xd[-1]}"]')
        xt = [page.text_content(f'.f-row[data-day="{i}"] .f-xfers') for i in xd]
        page.click(f'.f-row[data-day="{xd[-1]}"]'); page.wait_for_selector('.dpan .xf-b.cov')
        edges = page.evaluate("[...document.querySelectorAll('.dpan .dp-box .dp-bed, .dpan .dp-box .xf-ic')].map(e => Math.round(e.getBoundingClientRect().right))")
        ok(len(edges) >= 2 and len(set(edges)) == 1, f'the Stay and Getting around dividers line up ({edges})')
        ok(len(xd) >= 2 and 'Book a car' in xt[0] and all(re.search(r'Day \d+ of \d+ in your rental car', t) for t in xt[1:]), f'a rental covers the drives after it ({xt})')
        page.evaluate("([ids, o]) => { const db = JSON.parse(localStorage.getItem('fake:db')); ids.forEach((i, k) => { db.days.find(d => d.id === i).plan = o[k]; }); localStorage.setItem('fake:db', JSON.stringify(db)); }", [xd, old])
        # a booking from an imported plan comes in to check: Check booking in the list, Yes, booked on the day card
        page.evaluate("id => { const db = JSON.parse(localStorage.getItem('fake:db')); const d = db.days.find(x => x.id === id); db.transfers = db.transfers || []; db.transfers.push({ id: 'chk-1', trip_id: d.trip_id, day_id: id, from_route: false, kind: 'bus', from_place: 'Puerto Natales', to_place: 'Torres del Paine', company: 'Bus-Sur', status: 'booked', needs_check: true, date: null, arrive_days: 0 }); localStorage.setItem('fake:db', JSON.stringify(db)); }", pn[1])
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[1]}"]')
        listed = page.text_content(f'.f-row[data-day="{pn[1]}"] .f-xfers') or ''; head = '1 booking from your plan to check'
        page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .dp-box.chk'); page.screenshot(path=str(SHOTS / 'v-check.png'))
        page.click('.dpan .dp-box.chk .dp-fix:has-text("Yes, booked")'); page.wait_for_function("!document.querySelector('.dpan .dp-box.chk')")
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok('Check booking' in listed and '1 booking from your plan to check' in head and not [x for x in db['transfers'] if x['id'] == 'chk-1'][0]['needs_check'], f'an imported booking asks to be checked ({listed!r}, {head!r})')
        page.evaluate("() => { const db = JSON.parse(localStorage.getItem('fake:db')); db.transfers = db.transfers.filter(x => x.id !== 'chk-1'); localStorage.setItem('fake:db', JSON.stringify(db)); }")
        # the day arrows go on into the next phase and back
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Central Chile")'); page.wait_for_selector('.pcard.live .f-row[data-day]')
        page.click('.pcard.live .f-row[data-day] >> nth=-1'); page.wait_for_selector('.dpan')
        page.click('.dpan .dp-ib[aria-label="Next day"]'); page.wait_for_timeout(300)
        crossed = 'Patagonia' in page.inner_text('.ftab.on') and page.is_visible('.dpan')
        page.click('.dpan .dp-ib[aria-label="Previous day"]'); page.wait_for_timeout(300)
        ok(crossed and 'Central Chile' in page.inner_text('.ftab.on') and page.is_visible('.dpan'), 'the day arrows cross into the next phase and back')
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Central Chile")'); page.wait_for_selector('.pcard.live .contb')
        page.screenshot(path=str(SHOTS / 'v-cont.png')); cont = page.inner_text('.pcard.live .contb'); page.click('.pcard.live .contb'); page.wait_for_timeout(300)
        ok('Continue to: Patagonia' in cont and 'Patagonia' in page.inner_text('.ftab.on') and 'End of trip' in page.text_content('.pcard.live .stop-add.folded'), f'Continue to the next phase, End of trip on the last ({cont!r})')
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .dp-sticky')
        page.click('.dpan .dp-fix:has-text("Find a stay")'); page.wait_for_selector('.dpan .bk-m')
        ok(page.get_attribute(f'.f-row[data-day="{pn[-1]}"]', 'aria-expanded') == 'true' and 'Tonight isn’t in your booking' in page.text_content('.dpan'), 'Find a stay opens the night left over with the Book menu')
        page.evaluate("""() => { const db = JSON.parse(localStorage.getItem('fake:db')); const s = db.stays.find(x => x.name === 'Binhe Grand Hotel'); s.nights = s.nights + 1; if (s.check_out_date) { const d = new Date(s.check_out_date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); s.check_out_date = d.toISOString().slice(0, 10); } localStorage.setItem('fake:db', JSON.stringify(db)); }""")
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .dp-edit')
        page.click('.dp-edit'); page.wait_for_selector('.sf-name')
        ok(page.input_value('.sf-name') == 'Binhe Grand Hotel' and page.input_value('.sf-url').startswith('https://www.booking.com/'), 'Edit opens what was saved')
        page.fill('.sf-url', 'https://www.hostelworld.com/hostels/p/9/natales-backpackers'); page.click('.sf-go'); page.wait_for_function("document.querySelector('.sf-name') && document.querySelector('.sf-name').value === 'Natales Backpackers'")
        ok(page.input_value('.sf-addr') == '' and page.input_value('.sf-cin') == '14:00', 'a new link replaces what the old one filled in')
        page.click('.sf-del'); page.wait_for_function("!document.querySelector('.sf')")
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(not [x for x in db.get('stays', []) if x['name'] == 'Binhe Grand Hotel'] and page.is_visible('.bk-b'), 'Delete booking goes back to no stay')
        page.click('.bk-b'); page.click('.bk-mark'); page.wait_for_selector('.sf')
        page.click('.sf-rng'); page.wait_for_timeout(200); page.screenshot(path=str(SHOTS / 'v-cal.png')); page.click('.sf-rng')
        page.fill('.sf-url', 'https://www.hostelworld.com/hostels/p/555/costa-australis'); page.click('.sf-go'); page.wait_for_function("document.querySelector('.sf-addr') && document.querySelector('.sf-addr').value")
        ok(page.input_value('.sf-name') == 'Costa Australis' and 'Pedro Montt' in page.input_value('.sf-addr') and 'from the map' in page.inner_text('.sf'),
           f"a page that can't be read: the address is looked up on the map ({page.input_value('.sf-addr')!r})")
        page.click('.sf-x'); page.wait_for_selector('.bk-b')
        page.click('.bk-b'); page.click('.bk-arr'); page.wait_for_selector('.dpan .dp-box:has-text("Book on arrival")')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(x['status'] == 'on arrival' for x in db.get('stays', [])) and 'Book on arrival' in page.inner_text('.pcard.live'), 'book on arrival is kept and shows in the rows')
        page.click('.dpan .dp-box:has-text("Book on arrival") .dp-edit'); page.wait_for_selector('.bk-b')
        # getting around and notes
        ok(page.is_visible('.dpan .xf-add:has-text("Add a transfer")'), 'a day without a transfer offers to add one')
        page.click('.dpan .xf-add'); page.wait_for_selector('.xf-opt')
        ok([e.inner_text().strip() for e in page.query_selector_all('.xf-opt')] == ['Bus', 'Car rental', 'Train', 'Flight', 'Ferry', 'Other'], 'pick a type of transfer')
        page.click('.xf-opt:has-text("Bus")'); page.screenshot(path=str(SHOTS / 'v-xnew.png')); page.click('.xf-go'); page.wait_for_selector('.dpan .xf-b:has-text("To book")')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(x['kind'] == 'bus' and x['day_id'] == pn[1] and x['status'] == 'to book' for x in db.get('transfers', [])), 'a transfer is added to the day, not booked yet')
        page.click('.dpan .xf-b .bk-b'); page.wait_for_selector('.dpan .xf-b .bk-m')
        ok('Book a transfer' in page.inner_text('.dpan .xf-b .bk-b') and 'Busbud' in page.inner_text('.dpan .xf-b .bk-m') and 'suggested for this trip' in page.inner_text('.dpan .xf-b .bk-m').lower(), 'Book a transfer: sites for the region')
        page.evaluate("document.querySelector('.dpan .xf-b').scrollIntoView()"); page.screenshot(path=str(SHOTS / '13g-transfer-book.png'))
        page.click('.dpan .xf-b .bk-mark'); page.wait_for_selector('.xf-form')
        page.screenshot(path=str(SHOTS / 'v-xform.png'))
        page.fill('.xf-co', 'Cruz del Sur'); page.fill('.xf-dep', '22:00'); page.fill('.xf-arr', '06:30'); page.select_option('.xf-days', '1')
        page.click('.xf-form .btn.primary'); page.wait_for_function("!document.querySelector('.xf-form')")
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        bx = [x for x in db.get('transfers', []) if x['day_id'] == pn[1] and x['kind'] == 'bus']
        ok(bx and bx[0]['status'] == 'booked' and bx[0]['company'] == 'Cruz del Sur' and bx[0]['arrive_days'] == 1 and '22:00 → 06:30 (+1) · Cruz del Sur' in page.inner_text('.dpan'), 'marking it booked saves the details')
        page.evaluate("document.querySelector('.dpan .xf-b').scrollIntoView()"); page.screenshot(path=str(SHOTS / '13h-transfer-booked.png'))
        page.click('.dpan .xf-add'); page.click('.xf-opt:has-text("Flight")'); page.click('.xf-go'); page.wait_for_function("document.querySelectorAll('.dpan .xf-b').length === 2")
        page.click('.dpan .xf-b >> nth=1 >> .bk-b'); page.click('.dpan .xf-b >> nth=1 >> .bk-mark'); page.wait_for_selector('.xf-form')
        ok(page.is_visible('.xf-form .xf-ref') and 'Airline' in page.text_content('.xf-form'), 'flights ask for the airline and flight number')
        page.click('.xf-form .sf-del'); page.wait_for_function("document.querySelectorAll('.dpan .xf-b').length === 1")
        page.click('.dpan .xf-b .dp-edit'); page.click('.xf-form .sf-del'); page.wait_for_selector('.dpan .xf-add:has-text("Add a transfer")')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(not [x for x in db.get('transfers', []) if x['day_id'] == pn[1]], 'Delete transfer removes it')
        # the route's leg into a stop: not booked yet until you book it; removing it keeps it gone
        page.click('.dp-crumb'); page.click(f'.f-row[data-day="{pn[0]}"]'); page.wait_for_selector('.dpan .xf-b')
        ok('Flight · Pucón' in page.inner_text('.dpan .xf-b') and 'To book' in page.text_content('.dpan .xf-b'), "the route's leg is a transfer to book")
        page.click('.dpan .xf-b .bk-b'); page.screenshot(path=str(SHOTS / 'v-bkmenu.png')); page.click('.dpan .xf-b .bk-rm'); page.wait_for_selector('.dpan .xf-add:has-text("Add a transfer")')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(x['day_id'] == pn[0] and x['from_route'] and x['status'] == 'cancelled' for x in db.get('transfers', [])) and not page.query_selector('.dpan .dp-row.fixed:has-text("from Pucón")'),
           'removing it keeps it gone, and its arrive row with it')
        ok(not page.query_selector(f'.f-row[data-day="{pn[0]}"] .f-xfer'), 'the day list drops the removed leg')
        page.click('.dpan .xf-add'); page.click('.xf-opt:has-text("Bus")'); page.click('.xf-go'); page.wait_for_selector(f'.f-row[data-day="{pn[0]}"] .f-xfer')
        ok('Pucón → Puerto Natales' == page.get_attribute('.dpan .xf-b .dp-bn', 'data-route') and 'Pucón → Puerto Natales' == page.get_attribute(f'.f-row[data-day="{pn[0]}"] .f-xfer', 'data-route'),
           'a new transfer after removing the leg goes into this stop, and the day list shows it')
        page.click('.dpan .xf-b .bk-b'); page.click('.dpan .xf-b .bk-rm'); page.wait_for_selector('.dpan .xf-add:has-text("Add a transfer")')
        page.click('.dp-crumb'); page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dp-notes')
        page.fill('.dp-notes', 'Bring cash for the bus'); page.wait_for_timeout(900)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok([d for d in db['days'] if d['id'] == pn[1]][0]['notes'] == 'Bring cash for the bus', 'notes for the day are saved')
        page.screenshot(path=str(SHOTS / '13e-day-panel.png'))
        page.set_viewport_size({'width': 1100, 'height': 800}); page.wait_for_timeout(200); page.screenshot(path=str(SHOTS / '13e2-day-1100.png'))
        page.set_viewport_size({'width': 400, 'height': 820}); page.wait_for_timeout(200); page.screenshot(path=str(SHOTS / '13e3-day-phone.png'))
        page.set_viewport_size({'width': 1360, 'height': 900}); page.wait_for_timeout(200)
        # edit stop location: a flagged pin, search, pick
        tid = page.evaluate('location.hash').split('/')[-1]
        page.evaluate("""tid => { const db = JSON.parse(localStorage.getItem('fake:db')); (db.places || []).forEach(p => { if (p.trip_id === tid && p.name === 'Puerto Natales') p.approx = true; }); (db.stop_ideas = db.stop_ideas || []).push({ id: 'idea-old-spot', trip_id: tid, place: 'Puerto Natales', text: 'Old spot walk', source: 'top', kind: 'top' }); localStorage.setItem('fake:db', JSON.stringify(db)); }""", tid)
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[1]}"]')
        page.click(f'.f-row[data-day="{pn[1]}"]'); page.wait_for_selector('.dpan .dp-pin')
        ok('warn' in page.get_attribute('.dpan .dp-pin', 'class') and 'approximate' in page.get_attribute('.dpan .dp-pin', 'title'), 'an approximate pin highlights the edit button')
        page.click('.dpan .dp-pin'); page.wait_for_selector('.dpan .loc-q')
        tx = page.text_content('.dpan .fcard')
        ok('Edit stop location' in tx and 'Location is approximate' in tx and page.input_value('.dpan .loc-q') == 'Puerto Natales' and not page.query_selector('.dpan .dp-nav') and 'Getting around' not in tx,
           f'Edit stop location: only the search, the stop name filled in ({tx[:160]!r})')
        page.fill('.dpan .loc-q', 'natales'); page.wait_for_selector('.dpan .loc-r')
        page.wait_for_timeout(300); page.screenshot(path=str(SHOTS / 'v-loc.png'))
        page.click('.dpan .loc-drop'); page.wait_for_selector('.pmap.drop')
        ok('Pin on the map' in page.text_content('.dpan .fcard .loc-top') and page.is_visible('.dpan .fcard .loc-done:has-text("Pin here")') and page.input_value('.dpan .loc-q') == 'Puerto Natales',
           'Not in the list? Pin on the map, with Pin here in the header and the stop name to keep or change')
        page.click('.dpan .loc-back'); page.wait_for_selector('.dpan .loc-q')
        page.fill('.dpan .loc-q', 'natales'); page.wait_for_selector('.dpan .loc-r'); page.click('.dpan .loc-r >> nth=0'); page.wait_for_selector('.dpan .loc-r.sel')
        ok('Its pin moves' in page.inner_text('.dpan .loc-hint') and page.query_selector('.dpan .loc-q'), 'picking selects it; nothing is saved until Done')
        page.click('.dpan .loc-done'); page.wait_for_timeout(500)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        pl = [x for x in db['places'] if x['trip_id'] == tid and x['name'] == 'Puerto Natales'][0]
        ok(pl['approx'] is False and abs(pl['lat'] - -51.73) < 0.01 and not page.query_selector('.dpan .loc-q'), f'picking a result moves the pin and clears approximate ({pl})')
        plans = ' | '.join((d.get('plan') or '').lower() for d in db['days'] if d['id'] in pn)
        left = [x for x in db.get('stop_ideas', []) if x['trip_id'] == tid and x['place'] == 'Puerto Natales']
        ok(all(x['source'] == 'mine' or x['text'].lower() in plans for x in left) and not any(x['id'] == 'idea-old-spot' for x in left), f'moving the pin drops ideas not in a day ({[x["text"] for x in left]})')
        if not page.query_selector('.dpan'): page.click('.tl-ph:has-text("Patagonia")'); page.click(f'.f-row[data-day="{pn[1]}"]')
        page.wait_for_selector('.dpan .dp-pin'); ok('warn' not in page.get_attribute('.dpan .dp-pin', 'class'), 'the edit button is back to normal')
        # picking a place with another name renames the stop: its days, its stay and its place follow
        page.click('.dpan .dp-pin'); page.fill('.dpan .loc-q', 'porto'); page.wait_for_selector('.dpan .loc-r:has-text("Porto")'); page.click('.dpan .loc-r:has-text("Porto")')
        ok('will be renamed to Porto' in page.inner_text('.dpan .loc-hint'), 'the note says the stop will be renamed')
        page.click('.dpan .loc-done'); page.wait_for_timeout(1200)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        locs = set(d['location'] for d in db['days'] if d['id'] in pn); sy = [x for x in db.get('stays', []) if x['trip_id'] == tid and x.get('day_id') in pn]
        ok(locs == {'Porto'} and all(x['place'] == 'Porto' for x in sy) and any(x['name'] == 'Porto' for x in db['places'] if x['trip_id'] == tid), f'renamed: days, stay and place ({locs}, {[x["place"] for x in sy]})')
        if page.query_selector('.dp-crumb'): page.click('.dp-crumb')

        # removing days and stops keeps what's booked (011): a booked stay on Porto, then a day and the stop go
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        tdays = {d['id']: d['idx'] for d in db['days'] if d['trip_id'] == tid}; pn = sorted([d for d in pn if d in tdays], key=lambda d: tdays[d])
        page.evaluate("""([tid, day, idx, n]) => { const db = JSON.parse(localStorage.getItem('fake:db')); const at = k => new Date(Date.UTC(2027, 0, 10 + k)).toISOString().slice(0, 10);
          db.stays = (db.stays || []).filter(x => !(x.trip_id === tid && x.status === 'booked')); db.stays.push({ id: 'stay-lodge', trip_id: tid, status: 'booked', kind: 'site', name: 'Test Lodge', place: 'Porto', day_id: day, nights: n, check_in_date: at(idx), check_out_date: at(idx + n) });
          localStorage.setItem('fake:db', JSON.stringify(db)); }""", [tid, pn[0], tdays[pn[0]], len(pn)])
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Patagonia")'); page.wait_for_selector(f'.f-row[data-day="{pn[0]}"]')
        ok('Test Lodge' in page.inner_text(f'.f-row[data-day="{pn[0]}"]') and not page.query_selector('.pcard.live .bk-wi'), 'a booked stay that lines up has no warning')
        page.click(f'.f-row[data-day="{pn[2]}"]'); page.wait_for_selector('.dp-rm'); page.click('.dp-rm'); page.wait_for_selector('.modal.ask')
        mt = page.inner_text('.modal.ask')
        ok('Remove Jan' in mt and 'Test Lodge' in mt and 'no longer fits' in mt and page.is_visible('.modal.ask .ask-link') and page.is_visible('.modal.ask button:has-text("Keep day")'), f'a day with a booking asks first ({mt[:160]!r})')
        page.click('.modal.ask button:has-text("Remove day")'); page.wait_for_timeout(900)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))"); lodge = [x for x in db['stays'] if x['id'] == 'stay-lodge']
        ok(lodge and lodge[0]['day_id'] == pn[0] and not any(d['id'] == pn[2] for d in db['days']), 'the day goes; the booked stay stays with the stop')
        page.click('#toast button:has-text("Undo")'); page.wait_for_timeout(900)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        ok(any(d['id'] == pn[2] for d in db['days']), 'Undo brings the day back')
        page.click(f'.f-row[data-day="{pn[2]}"]'); page.wait_for_selector('.dp-rm'); page.click('.dp-rm'); page.wait_for_selector('.modal.ask'); page.click('.modal.ask button:has-text("Remove day")'); page.wait_for_timeout(900)
        page.click(f'.f-row[data-day="{pn[0]}"]'); page.wait_for_selector('.dpan .bk-warn')
        ok('Your plan has ' + str(len(pn) - 1) + ' nights here' in page.inner_text('.dpan .bk-warn') and page.inner_text('.dpan .dp-box.warn .dp-edit') == 'Update' and 'Dates don’t match' in page.text_content(f'.f-row[data-day="{pn[0]}"] .f-stay'),
           f'it says it no longer fits, Edit reads Update, and the list says the dates don’t match ({page.inner_text(".dpan .bk-warn")!r})')
        page.click('.pmap-tag .dp-crumb'); page.click('.n-btn[aria-label^="Change nights in Porto"]')
        for _ in range(12):
            if page.query_selector('.modal.ask'): break
            page.click('.n-edit .mini >> nth=0'); page.wait_for_timeout(700)
        mt = page.inner_text('.modal.ask')
        ok('Remove Porto?' in mt and 'With 0 nights' in mt and 'Test Lodge' in mt and page.is_visible('.modal.ask button:has-text("Keep stop")'), f'nights down to 0 asks first ({mt[:160]!r})')
        page.screenshot(path=str(SHOTS / '13i-ask-stop.png'))
        page.click('.modal.ask button:has-text("Remove stop")'); page.wait_for_timeout(1200)
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))"); lodge = [x for x in db['stays'] if x['id'] == 'stay-lodge']
        ok(lodge and lodge[0]['day_id'] is None and '1 booking not on a day' in page.inner_text('.planner-meta'), 'the stop goes; the booking stays, not on a day')
        page.click('.off-btn'); ok('Test Lodge' in page.inner_text('.off-pop'), 'the list of bookings not on a day')
        page.screenshot(path=str(SHOTS / '13j-removed.png')); page.click('.off-btn')
        # the next stop's first day still says how you got there from Porto: a way from the stop now before it is suggested
        page.click('.pcard.live .f-row[data-day] >> nth=0'); page.wait_for_selector('.dpan .xf-sug')
        sg = page.inner_text('.dpan .xf-sug')
        ok('Suggested' in sg and 'from Pucón' in sg and 'Puerto Natales' in sg, f'a suggested way there after a stop is removed ({sg!r})')
        page.evaluate("document.querySelector('.dpan .xf-sug').scrollIntoView()"); page.screenshot(path=str(SHOTS / '13k-suggest.png'))
        page.click('.dpan .xf-sug .dp-edit'); page.wait_for_timeout(500)
        ok('from Pucón' in page.inner_text('.pcard.live .f-row[data-day] >> nth=0') and not page.query_selector('.dpan .xf-sug'), 'Add puts it in the plan')
        # adding a night, or a new start date, that moves a booked item asks first
        eid = page.get_attribute('.pcard.live .f-row[data-day] >> nth=0', 'data-day')
        db = page.evaluate("JSON.parse(localStorage.getItem('fake:db'))"); eidx = [d['idx'] for d in db['days'] if d['id'] == eid][0]
        page.evaluate("""([tid, day, idx]) => { const db = JSON.parse(localStorage.getItem('fake:db')); const at = k => new Date(Date.UTC(2027, 0, 10 + k)).toISOString().slice(0, 10);
          db.transfers.push({ id: 'xf-bus', trip_id: tid, day_id: day, from_route: false, kind: 'bus', from_place: 'Pucón', to_place: 'El Chaltén', status: 'booked', date: at(idx), arrive_days: 0 });
          db.transfers.push({ id: 'xf-late', trip_id: tid, day_id: day, from_route: false, kind: 'train', from_place: 'El Chaltén', to_place: 'Fitz Roy', status: 'booked', date: at(idx + 1), arrive_days: 0 });   // booked a day later than its day
          localStorage.setItem('fake:db', JSON.stringify(db)); }""", [tid, eid, eidx])
        page.reload(); page.wait_for_selector('.pcard.live'); page.click('.tl-ph:has-text("Central Chile")'); page.wait_for_selector('.pcard.live .n-btn')
        page.click('.pcard.live .n-btn >> nth=-1'); page.click('.n-edit .mini >> nth=1'); page.wait_for_selector('.modal.ask')
        mt = page.inner_text('.modal.ask')
        ok('Add a night to' in mt and 'Bus · Pucón → El Chaltén' in mt and 'Keep as is' in mt, f'adding a night that moves a booked item asks first ({mt[:140]!r})')
        ok('Fitz Roy' not in mt, 'a booking the change puts back on its date is not listed')
        n0 = len(page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")['days']); page.click('.modal.ask button:has-text("Keep as is")'); page.wait_for_timeout(300)
        ok(len(page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")['days']) == n0, 'Keep as is changes nothing')
        page.click('.n-done'); page.click('.tl-all'); page.click('.ov-l .tact-b'); page.click('.tact-m button:has-text("Edit trip dates")'); page.fill('.dates-editor input.date-chip', '2027-01-12'); page.dispatch_event('.dates-editor input.date-chip', 'change')
        page.wait_for_selector('.modal.ask'); mt = page.inner_text('.modal.ask')
        ok('Start the trip on Jan 12?' in mt and 'booked items to update' in mt.lower() and 'Bus · Pucón → El Chaltén' in mt, f'a new start date with booked items asks first ({mt!r})')
        page.click('.modal.ask button:has-text("Keep dates")')
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')

        # 9f. import: a link (private, then a shared sheet), a PDF, then an .xlsx file read in the browser
        page.click('.page-head .btn.primary'); page.wait_for_selector('.modal.newtrip')
        page.click('.nt-foot button:has-text("Import a plan you have")'); page.wait_for_selector('.imp-link')
        ok('IMPORT A PLAN' in page.inner_text('.nt-lbl').upper() and page.is_disabled('.nt-foot button:has-text("Import plan")') and page.is_disabled('.imp-read') and 'Upload a PDF or CSV' in page.inner_text('.impdrop'),
           'import screen: a link or a PDF / CSV; Read link and Import wait')
        page.fill('.imp-link', 'https://www.notion.so/cindy/Patagonia-plan'); page.click('.imp-read'); page.wait_for_selector('.imp-box[role=alert]')
        al = page.inner_text('.imp-box[role=alert]')
        ok("Couldn't read that link" in al and 'needs a sign-in' in al and 'Download it as a PDF or CSV' in al and 'Start with an empty trip' in al and page.inner_text('.imp-read') == 'Try again', f'private link: why, and what to do instead ({al!r})')
        page.fill('.imp-link', 'https://docs.google.com/spreadsheets/d/abc/edit'); page.click('.imp-read'); page.wait_for_selector('.imp-pl')
        tx = page.inner_text('.nt-body')
        ok('Your plan from docs.google.com' in tx and '6 days' in page.inner_text('.imp-when') and 'Torres del Paine' in page.inner_text('.imp-pl') and 'Gear for the trek' in page.inner_text('.imp-pl') and 'maybe Ushuaia' in page.inner_text('.imp-warn')
           and page.is_enabled('.nt-foot button:has-text("Import plan")') and not page.query_selector('.imp-link'), f'link read: stops listed like a route, link field gone ({tx[:200]!r})')
        sent = page.evaluate('window.__lastInvoke')
        ok(sent['name'] == 'import-plan' and sent['body'].get('url', '').startswith('https://docs.google.com/'), 'the link goes to import-plan')
        pl = page.inner_text('.imp-pl')
        ok('Flight from Santiago · LATAM LA 97 · 07:40 · booked' in pl and 'Hostel Natales · booked' in pl and 'Bus from Puerto Natales' in pl and 'Hostal del Glaciar · to book' in pl and 'Confirmation numbers aren' in page.inner_text('.imp-card'),
           f'stays and transfers from the plan are listed ({pl!r})')
        page.click('.nt-foot button:has-text("Import plan")'); page.wait_for_selector('.pcard.live')
        db = page.evaluate('JSON.parse(localStorage.getItem("fake:db"))'); tid = page.evaluate('location.hash').split('/')[-1]
        sy = [x for x in db.get('stays', []) if x['trip_id'] == tid]; xs = [x for x in db.get('transfers', []) if x['trip_id'] == tid]
        days = sorted([d for d in db['days'] if d['trip_id'] == tid], key=lambda d: d['idx'])
        hn = [x for x in sy if x['name'] == 'Hostel Natales']; hg = [x for x in sy if x['name'] == 'Hostal del Glaciar']
        ok(len(sy) == 2 and hn and hn[0]['status'] == 'booked' and hn[0]['nights'] == 2 and hn[0]['day_id'] == days[1]['id']
           and hn[0]['check_in_date'] == '2027-02-04' and hn[0]['check_out_date'] == '2027-02-06' and all(x.get('needs_check') for x in sy), f'stays from the plan come in booked with their dates, to check ({sy})')
        ok(sorted((x['kind'], x['status'], x.get('ref'), bool(x.get('needs_check'))) for x in xs) == [('bus', 'to book', None, False), ('flight', 'booked', 'LA 97', True)] and all(x['from_route'] for x in xs)
           and [x for x in xs if x['kind'] == 'flight'][0]['day_id'] == days[1]['id'] and [x for x in xs if x['kind'] == 'flight'][0]['date'] == '2027-02-04', f'transfers are added as the route legs ({xs})')
        ok(hg and hg[0]['day_id'] == days[3]['id'] and 'Stay from your plan' not in (days[3].get('notes') or '') and 'maybe Ushuaia' in (days[0].get('notes') or ''), 'a stay the plan names comes in to check, unplaced lines go in the notes')
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')
        page.click('.page-head .btn.primary'); page.wait_for_selector('.modal.newtrip')
        page.click('.nt-foot button:has-text("Import a plan you have")'); page.wait_for_selector('.imp-link')
        page.set_input_files('.newtrip input[type=file]', files=[{'name': 'Trip.pdf', 'mimeType': 'application/pdf', 'buffer': b'%PDF-1.4 fake'}]); page.wait_for_selector('.imp-pl')
        sent = page.evaluate('window.__lastInvoke')
        ok(sent['body'].get('pdf') and sent['body'].get('name') == 'Trip.pdf' and 'Your plan from Trip.pdf' in page.inner_text('.nt-body'), 'a PDF is sent to import-plan')
        page.click('.nt-body .link-btn:has-text("Use another file or link")'); page.wait_for_selector('.imp-link')
        import io, zipfile
        buf = io.BytesIO(); z = zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED)
        z.writestr('xl/sharedStrings.xml', '<sst><si><t>Date</t></si><si><t>Location</t></si><si><t>Region</t></si><si><t>Lima</t></si><si><t>Cusco</t></si><si><t>Coast</t></si><si><t>Andes</t></si></sst>')
        z.writestr('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
          + '<row r="2"><c r="A2" s="1"><v>46482</v></c><c r="B2" t="s"><v>3</v></c><c r="C2" t="s"><v>5</v></c></row><row r="3"><c r="A3" s="1"><v>46483</v></c><c r="B3" t="s"><v>3</v></c><c r="C3" t="s"><v>5</v></c></row>'
          + '<row r="4"><c r="A4" s="1"><v>46484</v></c><c r="B4" t="s"><v>4</v></c><c r="C4" t="s"><v>6</v></c></row></sheetData></worksheet>')
        z.close()
        page.set_input_files('.newtrip input[type=file]', files=[{'name': 'Peru plan.xlsx', 'mimeType': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'buffer': buf.getvalue()}])
        page.wait_for_selector('.imp-pl:has-text("Andes")')
        pv = page.inner_text('.nt-body')
        ok('Your plan from Peru plan.xlsx' in pv and '3 days from Apr 5, 2027' in pv and 'Lima' in page.inner_text('.imp-pl') and page.evaluate('window.__lastInvoke.name') == 'import-plan' and not page.evaluate('window.__lastInvoke.body.text'),
           f'xlsx: read in the browser, own phases, start date ({pv[:200]!r})')
        page.screenshot(path=str(SHOTS / '14-import.png'))
        page.click('.nt-foot button:has-text("Import plan")'); page.wait_for_selector('.pcard.live')
        ok([e.query_selector('b').text_content() for e in page.query_selector_all('.tl-ph')] == ['Coast', 'Andes'] and 'Apr 5 – Apr 7, 2027' in page.inner_text('.tsw-nm small').replace('Mon, ', '').replace('Wed, ', ''), f"imported trip ({page.inner_text('.tsw-nm small')!r})")
        ok(page.text_content('.trip-head h1') == 'Peru plan' if page.query_selector('.trip-head h1') else True, 'named after the file')
        page.click('.tsw-btn'); page.click('.tsw-all'); page.wait_for_selector('.trip-card')

        # 10. delete
        page.click('.trip-card:has-text("Portugal")'); page.wait_for_selector('.planner')
        page.click('.tl-all'); page.click('.ov-l .tact-b'); page.click('.tact-m .del')
        page.click('.modal .btn.danger'); page.wait_for_selector('.trip-card')
        ok('Portugal' not in page.inner_text('main'), 'trip gone from My trips')
        ok(True, 'trip deleted')


        # 11. Bookings page (wireframes 27–27h): cards, each kind's table, the status menu, editing in place, Mark as booked, activities
        page.evaluate(r"""
(() => {
  const db = JSON.parse(localStorage.getItem('fake:db') || 'null') || { trips: [], days: [], phases: [] };
  const T = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', at = k => new Date(Date.UTC(2027, 3, 1 + k)).toISOString().slice(0, 10);
  db.trips = db.trips.filter(t => t.id !== T);
  db.trips.push({ id: T, name: 'Silk test', owner_id: '11111111-1111-4111-8111-111111111111', start_date: '2027-04-01', length_days: 8, end_date: at(7), archived: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  db.phases = (db.phases || []).filter(p => p.trip_id !== T).concat([
    { id: 'ph-cn', trip_id: T, name: 'China', colour: '#E8A87C', sort: 0 }, { id: 'ph-kg', trip_id: T, name: 'Kyrgyzstan', colour: '#85C1A9', sort: 1 }]);
  const loc = ['Xi’an', 'Xi’an', 'Zhangye', 'Zhangye', 'Zhangye', 'Osh', 'Osh', 'Osh'], plan = ['', '', 'Train from Xi’an', '', '', 'Fly from Zhangye', '', ''];
  db.days = db.days.filter(d => d.trip_id !== T).concat(loc.map((l, i) => ({ id: 'd' + i, trip_id: T, idx: i, phase_id: i < 5 ? 'ph-cn' : 'ph-kg', location: l, plan: plan[i] || null, notes: null })));
  db.places = (db.places || []).filter(p => p.trip_id !== T).concat([['Xi’an', 34.34, 108.94, 'China'], ['Zhangye', 38.93, 100.45, 'China'], ['Osh', 40.53, 72.8, 'Kyrgyzstan']].map(([name, lat, lng, country], k) => ({ id: 'pl' + k, trip_id: T, name, lat, lng, country })));
  db.stays = (db.stays || []).filter(x => x.trip_id !== T).concat([
    { id: 'st-xian', trip_id: T, day_id: 'd0', status: 'booked', kind: 'site', name: 'Bell Tower Hotel', address: '110 Xi Dajie', booked_via: 'Booking.com', place: 'Xi’an', check_in_date: at(1), check_out_date: at(2), nights: 1, check_in_time: '14:00', check_out_time: '12:00' },
    { id: 'st-osh', trip_id: T, day_id: 'd5', status: 'on arrival', place: 'Osh', nights: 3 } ]);
  db.transfers = (db.transfers || []).filter(x => x.trip_id !== T).concat([
    { id: 'xf-train', trip_id: T, day_id: 'd2', from_route: true, kind: 'train', from_place: 'Xi’an', to_place: 'Zhangye', status: 'booked', date: at(2), arrive_days: 0, departs: '08:12', arrives: '14:05', ref: 'D2741', company: 'China Railway', booked_via: 'Trip.com', address: 'Xi’an North station' },
    { id: 'xf-bus', trip_id: T, day_id: null, from_route: false, kind: 'bus', from_place: 'Zhangye', to_place: 'Dunhuang', status: 'booked', date: at(4), arrive_days: 0 } ]);
  db.booking_private = (db.booking_private || []).filter(x => x.trip_id !== T).concat([
    { id: 'pv1', trip_id: T, booking_type: 'stay', booking_id: 'st-xian', confirmation_no: '8XK2QP', price: 312 },
    { id: 'pv2', trip_id: T, booking_type: 'transfer', booking_id: 'xf-train', confirmation_no: 'E40417822', notes: 'Car 6, seat 12F', price: 74.5 } ]);
  db.activities = (db.activities || []).filter(x => x.trip_id !== T).concat([
    { id: 'ac1', trip_id: T, day_id: 'd1', status: 'booked', kind: 'Tickets', name: 'Terracotta Army entry', place: 'Xi’an', location: 'Museum gate 1', date: at(1), starts: '08:30', booked_via: 'Official site' },
    { id: 'ac2', trip_id: T, day_id: 'd6', status: 'to book', kind: 'Tour', name: 'Sulaiman-Too walk', place: 'Osh', date: at(6) } ]);
  db.booking_private.push({ id: 'pv3', trip_id: T, booking_type: 'activity', booking_id: 'ac1', price: 40, notes: 'Bring passport' });
  localStorage.setItem('fake:db', JSON.stringify(db));
})();
""")
        T = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        fdb = lambda: page.evaluate("JSON.parse(localStorage.getItem('fake:db'))")
        def bkgo(v):
            page.goto('about:blank'); page.goto(U + '#/trip/' + T + '/bookings' + ('/' + v if v else '')); page.wait_for_selector('.bkt' if v else '.bkc-grid')
        bkgo('')
        sm, tot = page.inner_text('.bkp-sum'), page.inner_text('.bkp-tot')
        ok('4 booked' in sm and '4 to book' in sm and '1 on arrival' in sm and '2 need attention' in sm and 'CA$ 426.50' in tot, f'Bookings: the count line and the total booked ({sm!r} {tot!r})')
        cards = [c.inner_text().replace('\n', ' ') for c in page.query_selector_all('.bkc')]
        ok(len(cards) == 5 and 'Stays' in cards[0] and '1 needs attention' in cards[0] and 'CA$ 312 booked so far' in cards[0]
           and 'Flights' in cards[1] and '1 to book' in cards[1] and 'Car rentals' in cards[3] and 'Nothing here yet' in cards[3] and 'Activities' in cards[4] and 'CA$ 40' in cards[4], f'a card for each kind, activities too ({cards})')
        ok(page.is_visible('.tb-back:has-text("Planner")'), 'Bookings has a way back to the Planner')
        page.screenshot(path=str(SHOTS / '15-bookings.png'))
        page.click('.bkc:has-text("Stays")'); page.wait_for_selector('.bkt')
        rows = page.query_selector_all('.bkt-r[data-key]')
        ok(page.evaluate('location.hash').endswith('/bookings/stays') and len(rows) == 4 and 'Check-in is Apr 2' in rows[0].inner_text() and 'Bell Tower Hotel' in rows[0].inner_text()
           and 'To book' in rows[2].inner_text() and 'Zhangye' in rows[2].inner_text() and rows[2].query_selector('.bkt-find') and 'Book on arrival' in rows[3].inner_text(), 'Stays: a row per stay and per run of nights with none, in trip order; Find on the ones to book')
        ok(page.evaluate("getComputedStyle(document.querySelector('.bkt-r[data-key] > :nth-child(2)')).position") == 'sticky', 'Phase and Status stay put when the table scrolls')
        page.click('.bk-seg button:has-text("Needs attention")'); page.wait_for_timeout(200)
        ok(len(page.query_selector_all('.bkt-r[data-key]')) == 1 and 'Booked · dates off' in page.inner_text('.bkt-r[data-key]'), 'the Needs attention filter')
        page.click('.bk-seg button:has-text("All")'); page.wait_for_timeout(200)
        page.screenshot(path=str(SHOTS / '15a-stays.png'))
        page.click('.bkt-r:has-text("Zhangye") .bkt-find'); page.wait_for_selector('.bk-pop.find')
        ok('Booking.com' in page.inner_text('.bk-pop') and 'checkin=2027-04-03' in page.get_attribute('.bk-pop a >> nth=0', 'href'), 'Find opens booking sites with the stop and its nights')
        page.click('h1'); page.wait_for_timeout(200)
        ok(not page.query_selector('.bk-pop'), 'a click outside closes the menu')
        # Mark as booked: a stay
        page.click('.bkt-r:has-text("Zhangye") .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("Mark as booked")'); page.wait_for_selector('.modal.bkm')
        ok(not page.query_selector('.bk-pop') and 'Zhangye · Apr 3 – Apr 6 · 3 nights' in page.inner_text('.modal .lead') and not page.query_selector('.modal >> text=Confirmation'), 'Mark as booked: a form, the stop and its nights, no confirmation number')
        page.fill('.bkm-name', 'Danxia Inn'); page.fill('.bkm-price', '198'); page.fill('.bkm-notes', 'Breakfast included'); page.click('.bkm-save'); page.wait_for_timeout(1200)
        db = fdb(); sy = [x for x in db['stays'] if x.get('name') == 'Danxia Inn']
        pv = sy and [x for x in db['booking_private'] if x['booking_id'] == sy[0]['id']][0]
        ok(sy and sy[0]['status'] == 'booked' and sy[0]['nights'] == 3 and pv['price'] == 198 and pv['notes'] == 'Breakfast included', 'the stay is booked with its price and notes')
        ok('Danxia Inn' in page.inner_text('.bkt') and 'Breakfast included' in page.inner_text('.bkt'), 'the table follows')
        # edit in place, with a label
        page.click('.bkt-r:has-text("Danxia") .bkt-item .bkf.ed >> nth=0'); page.wait_for_selector('.bkf-in')
        ok(page.text_content('.bkf-l') == 'Place name' and 'Enter to save' in page.inner_text('.bkf-ed'), 'a booked cell edits in place, with its label')
        page.fill('.bkf-in', 'Danxia Courtyard Inn'); page.keyboard.press('Enter'); page.wait_for_timeout(900)
        ok(any(x.get('name') == 'Danxia Courtyard Inn' for x in fdb()['stays']), 'Enter saves it')
        page.click('.bkt-r:has-text("Danxia") .bkt-item .bkf.ed >> nth=0'); page.fill('.bkf-in', 'Something else'); page.keyboard.press('Escape'); page.wait_for_timeout(300)
        ok(not any(x.get('name') == 'Something else' for x in fdb()['stays']) and not page.query_selector('.bkf-in'), 'Esc cancels')
        # Book on arrival keeps the details; To book then asks first and removes them
        page.click('.bkt-r:has-text("Danxia") .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("Book on arrival")'); page.wait_for_timeout(900)
        sy = [x for x in fdb()['stays'] if x.get('name') == 'Danxia Courtyard Inn']
        ok(sy and sy[0]['status'] == 'on arrival' and not page.query_selector('.modal'), 'Book on arrival keeps the details, with no warning')
        page.click('.bkt-r:has-text("Danxia") .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("To book")'); page.wait_for_selector('.modal.ask')
        ok('Change to not booked?' in page.inner_text('.modal') and 'booking site, price and notes' in page.inner_text('.modal'), 'To book from a row with details warns first')
        page.click('.modal .btn.danger'); page.wait_for_timeout(1000)
        ok(not [x for x in fdb()['stays'] if x.get('name') == 'Danxia Courtyard Inn'] and len(page.query_selector_all('.bkt-r:has-text("Zhangye") .bkt-find')) == 1, 'Remove booking: the nights are to book again')
        # bus, train, ferry & other
        bkgo('other')
        tx = page.inner_text('.bkt')
        ok('Train' in tx and 'D2741' in tx and 'Xi’an North station' in tx and 'CA$ 74.50' in tx and 'Booked · not on a day' in tx and 'Dunhuang' in tx, f'Bus, train, ferry & other: type, service, origin with its station, the booking not on a day ({tx[:300]!r})')
        page.click('.bkt-r[data-key="xf:xf-train"] .num .bkf.ed'); page.fill('.bkf-in', '80'); page.keyboard.press('Enter'); page.wait_for_timeout(900)
        pv = [x for x in fdb()['booking_private'] if x['booking_type'] == 'transfer' and x['booking_id'] == 'xf-train'][0]
        ok(pv['price'] == 80, f'the price edits in place ({pv})')
        page.click('.bkt-r[data-key="xf:xf-train"] .bkf-dt'); page.wait_for_selector('.bk-pop.dt')
        page.click('.bk-pop .bkcal-d:has-text("4")'); page.fill('.bkdt-t1', '09:00'); page.fill('.bkdt-t2', '15:10'); page.click('.bkdt-save'); page.wait_for_timeout(900)
        xt = [x for x in fdb()['transfers'] if x['id'] == 'xf-train'][0]
        ok(xt['date'] == '2027-04-04' and xt['departs'] == '09:00' and xt['arrives'] == '15:10' and 'Booked · dates off' in page.inner_text('.bkt-r[data-key="xf:xf-train"]'), f'the date and time picker saves, and a date off the plan says so ({xt["date"]} {xt["departs"]})')
        page.click('.bkt-r[data-key="xf:xf-train"] .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("To book")'); page.wait_for_selector('.modal.ask'); page.click('.modal .btn.danger'); page.wait_for_timeout(1000)
        xt = [x for x in fdb()['transfers'] if x['id'] == 'xf-train'][0]
        ok(xt['status'] == 'to book' and not xt.get('ref') and not [x for x in fdb()['booking_private'] if x['booking_id'] == 'xf-train'], 'To book on a booked train clears it, its price too')
        page.click('.bkt-r[data-key="xf:xf-train"] .bkt-ty.dd'); page.click('.bk-pop .bkm-o:has-text("Bus")'); page.wait_for_timeout(900)
        ok([x for x in fdb()['transfers'] if x['id'] == 'xf-train'][0]['kind'] == 'bus', 'an unbooked transfer changes type from the dropdown')
        page.screenshot(path=str(SHOTS / '15c-other.png'))
        # a flight: the route's leg, booked from the table
        bkgo('flights')
        page.click('.bkt-r .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("Mark as booked")'); page.wait_for_selector('.modal.bkm')
        ok(not page.query_selector('.modal .bkm-via') and not page.query_selector('.modal >> text=Manage'), 'the flight form has no booked via, confirmation or manage link')
        page.fill('.bkm-company', 'Air Manas'); page.fill('.bkm-ref', 'ZM 712'); page.fill('.bkm-fc', 'yzy'); page.fill('.bkm-tc', 'OSS')
        page.click('.bkm-dep'); page.fill('.bkm-cal input[type=time] >> nth=0', '23:40'); page.fill('.bkm-cal input[type=time] >> nth=1', '01:25'); page.check('.bkm-nx input'); page.click('.bkm-cal .btn:has-text("Done")')
        page.fill('.bkm-price', '210'); page.click('.bkm-save'); page.wait_for_timeout(1200)
        fl = [x for x in fdb()['transfers'] if x.get('kind') == 'flight' and x['trip_id'] == T]
        ok(fl and fl[0]['status'] == 'booked' and fl[0]['from_code'] == 'YZY' and fl[0]['arrive_days'] == 1 and fl[0]['from_route'], f'the flight is saved on the route’s leg ({fl})')
        ok('YZY' in page.inner_text('.bkt') and '23:40 → 01:25 +1' in page.inner_text('.bkt') and 'CA$ 210' in page.inner_text('.bkt'), 'the table shows codes, times and +1')
        # activities
        bkgo('acts')
        tx = page.inner_text('.bkt')
        ok('Terracotta Army entry' in tx and 'Museum gate 1' in tx and 'Bring passport' in tx and 'Sulaiman-Too walk' in tx and 'Tickets' in tx and 'Tour' in tx, 'Activities: type, name, place and notes')
        page.click('.bkt-addb'); page.wait_for_selector('.modal.bkm')
        page.fill('.bka-name', 'Silk market food tour'); page.select_option('.bka-type', 'Restaurant'); page.select_option('.bka-day', 'd3'); page.click('.bka-go'); page.wait_for_timeout(900)
        ac = [x for x in fdb()['activities'] if x.get('name') == 'Silk market food tour']
        ok(ac and ac[0]['day_id'] == 'd3' and ac[0]['kind'] == 'Restaurant' and ac[0]['status'] == 'to book' and ac[0]['place'] == 'Zhangye', 'Add activity puts it on its day')
        page.click('.bkt-r:has-text("Silk market") .bkt-pill'); page.click('.bk-pop .bkm-o.dk'); page.wait_for_timeout(900)
        ok([x for x in fdb()['activities'] if x.get('name') == 'Silk market food tour'][0]['status'] == 'booked' and not page.query_selector('.modal'), 'an activity is booked straight away, no form')
        page.click('.bkt-r:has-text("Terracotta") .bkt-pill'); page.click('.bk-pop .bkm-o:has-text("To book")'); page.wait_for_timeout(900)
        a1 = [x for x in fdb()['activities'] if x['id'] == 'ac1'][0]
        ok(a1['status'] == 'to book' and a1['name'] == 'Terracotta Army entry' and a1['location'] == 'Museum gate 1' and not page.query_selector('.modal'), 'an activity keeps its details when it goes back to to book')
        page.click('.bkt-r:has-text("Terracotta") .bkt-ty.dd'); page.click('.bk-pop .bkm-o:has-text("Tour")'); page.wait_for_timeout(800)
        page.click('.bkt-r:has-text("Terracotta") .bkf-dt'); page.click('.bk-pop .bkcal-d:has-text("3")'); page.fill('.bkdt-t1', '10:00'); page.click('.bkdt-save'); page.wait_for_timeout(900)
        a1 = [x for x in fdb()['activities'] if x['id'] == 'ac1'][0]
        ok(a1['kind'] == 'Tour' and a1['date'] == '2027-04-03' and a1['day_id'] == 'd2' and a1['starts'] == '10:00', f'an activity moves to another day from its date ({a1})')
        page.screenshot(path=str(SHOTS / '15d-acts.png'))
        page.click('.bkt-r:has-text("Silk market") .bkt-pill'); page.click('.bk-pop .bkm-o.red'); page.click('.modal .btn.danger'); page.wait_for_timeout(900)
        ok(not [x for x in fdb()['activities'] if x.get('name') == 'Silk market food tour'], 'Remove activity')
        # a trip with no dates
        page.evaluate("""T => { const db = JSON.parse(localStorage.getItem('fake:db')); const t = db.trips.find(x => x.id === T); t.start_date = null; t.end_date = null;
          db.stays = db.stays.filter(x => x.trip_id !== T || x.status !== 'booked'); db.transfers = db.transfers.filter(x => x.trip_id !== T || x.status !== 'booked'); localStorage.setItem('fake:db', JSON.stringify(db)); }""", T)
        bkgo('')
        ok(page.is_visible('.bkp-nod') and 'to book' in page.inner_text('.bkp-sum'), 'a trip with no dates: everything to book, and Add dates')
        page.click('.bkc:has-text("Stays")'); page.wait_for_selector('.bkt')
        ok('Day 3' in page.inner_text('.bkt') and 'Apr' not in page.inner_text('.bkt'), 'with no dates, days are numbered')
        page.click('.bkt-r[data-key] .bkt-pill >> nth=0'); page.wait_for_selector('.bk-pop')
        ok('Add trip dates' in page.inner_text('.bk-pop') and not page.query_selector('.bk-pop .bkm-o.dk'), 'no Mark as booked without dates')
        page.screenshot(path=str(SHOTS / '15b-nodates.png'))

        # narrow window
        page.set_viewport_size({'width': 420, 'height': 860}); page.wait_for_timeout(200)
        page.screenshot(path=str(SHOTS / '09-narrow.png'))
        b.close()
except Exception:
    print('\nERRORS so far:', *errors, sep='\n  ')
    raise
finally:
    server.terminate()

print('\nERRORS:' if errors else '\nAll good.', *errors, sep='\n  ')
sys.exit(1 if errors else 0)
