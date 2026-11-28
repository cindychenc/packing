/* Suitcase · what a booking link says on its own: which site, the dates in it, and a name when the path has one.
   Used by "Auto fill" in a day's Stay form before (and without) the parse-listing function. Browser and Node. */
(function (root) {
  const SITES = [['booking.com', 'Booking.com'], ['hostelworld', 'Hostelworld'], ['agoda', 'Agoda'], ['expedia', 'Expedia'], ['hotels.com', 'Hotels.com'],
    ['trip.com', 'Trip.com'], ['airbnb', 'Airbnb'], ['vrbo', 'VRBO']];
  const RENTALS = ['Airbnb', 'VRBO'];
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const title = w => w.replace(/\.(html?|php)$/i, '').replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase());

  // → { ok, url, site, rental, name, checkin, checkout } ; ok false when it isn't a web link
  function parse(text) {
    let v = String(text || '').trim();
    if (v && !/^https?:\/\//i.test(v) && /^[\w-]+(\.[\w-]+)+(\/|$)/.test(v)) v = 'https://' + v;
    let u; try { u = new URL(v); } catch (e) { return { ok: false }; }
    if (!/^https?:$/.test(u.protocol) || !/\./.test(u.hostname)) return { ok: false };
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const hit = SITES.find(s => host.includes(s[0]));
    const site = hit ? hit[1] : '', rental = RENTALS.includes(site);
    // a name only from paths that carry one (Booking.com /hotel/cn/zhangye-binhe.html, Hostelworld /hostels/p/123/name)
    let name = '';
    if (!rental) {
      const segs = u.pathname.split('/').filter(z => /[a-z]{3,}-[a-z]/i.test(z) && !/^(hotel|hostels?|rooms|pwa|search)$/i.test(z));
      if (segs.length) {
        let s = decodeURIComponent(segs.sort((a, b) => b.length - a.length)[0])
          .replace(/\.(html?|php)$/i, '').replace(/\.[a-z]{2}(-[a-z]{2})?$/i, '')   // Booking.com: name.en-gb.html
          .replace(/(^|-)amp(-|$)/gi, '$1&$2').replace(/-39-/g, "'");          // &amp; and &#39; spelled into the path
        name = title(s).replace(/\s*&\s*/g, '&').replace(/\b(\w)&(\w)\b/g, '$1&$2').replace(/' (\w)/g, "'$1").slice(0, 120);
        name = name.replace(/'(\w)/g, (m, c) => "'" + c.toUpperCase());
      }
    }
    const g = k => u.searchParams.get(k);
    let checkin = g('checkin') || g('check_in') || g('checkIn') || g('startDate') || g('chkin') || '';
    let checkout = g('checkout') || g('check_out') || g('checkOut') || g('endDate') || g('chkout') || '';
    if (!isDate(checkin) || !isDate(checkout) || checkout <= checkin) { checkin = ''; checkout = ''; }
    return { ok: true, url: u.toString(), site, rental, name, checkin, checkout };
  }

  // Booking sites to search a stop on, with its dates when the trip has them.
  function searches(place, checkin, checkout) {
    const q = encodeURIComponent(place || ''), d = checkin && checkout;
    return [
      { name: 'Booking.com', href: 'https://www.booking.com/searchresults.html?ss=' + q + (d ? '&checkin=' + checkin + '&checkout=' + checkout : '') },
      { name: 'Airbnb', href: 'https://www.airbnb.com/s/' + q + '/homes' + (d ? '?checkin=' + checkin + '&checkout=' + checkout : '') },
      { name: 'Hotels.ca', href: 'https://ca.hotels.com/Hotel-Search?destination=' + q + (d ? '&startDate=' + checkin + '&endDate=' + checkout : '') }
    ];
  }

  /* Where to book a transfer, by region (from the stop's country) and type. Google Flights and Rome2Rio take the places in the link;
     the rest need their own station codes, so they open on their home page. Rome2Rio ("every way to get there") is always last. */
  const REGIONS = { cn: ['china'], ca: ['kyrgyzstan', 'kazakhstan', 'tajikistan', 'uzbekistan', 'turkmenistan'], cau: ['georgia', 'armenia', 'azerbaijan'] };
  const REGION_NAME = { cn: 'China', ca: 'Central Asia', cau: 'the Caucasus', world: 'this trip' };
  const regionOf = country => { const c = String(country || '').toLowerCase(); return Object.keys(REGIONS).find(k => REGIONS[k].includes(c)) || 'world'; };
  const enc = encodeURIComponent;
  const GF = (a, b, d) => 'https://www.google.com/travel/flights?q=' + enc('Flights from ' + a + ' to ' + b + (d ? ' on ' + d : ''));
  const BY = {
    cn: { train: [['Trip.com Trains', 'https://trains.trip.com/'], ['China Railway 12306', 'https://www.12306.cn/en/index.html']], flight: [['Trip.com Flights', 'https://www.trip.com/flights/'], ['Google Flights', GF]],
      bus: [['Trip.com Bus', 'https://www.trip.com/bus/']], car: [['Trip.com Car Rental', 'https://www.trip.com/carhire/']] },
    ca: { train: [['Uzbekistan Railways', 'https://eticket.railway.uz/en/home'], ['Tickets.kz', 'https://tickets.kz/en']], flight: [['Google Flights', GF], ['Skyscanner', 'https://www.skyscanner.com/']],
      bus: [['Tickets.kz', 'https://tickets.kz/en']], car: [['Localrent', 'https://localrent.com/en/']] },
    cau: { train: [['Georgian Railway', 'https://www.railway.ge/en/']], flight: [['Google Flights', GF], ['Skyscanner', 'https://www.skyscanner.com/']], car: [['Localrent', 'https://localrent.com/en/']] },
    world: { train: [['Trainline', 'https://www.thetrainline.com/'], ['Omio', 'https://www.omio.com/']], flight: [['Google Flights', GF], ['Skyscanner', 'https://www.skyscanner.com/']],
      bus: [['Busbud', 'https://www.busbud.com/'], ['FlixBus', 'https://global.flixbus.com/']], car: [['Rentalcars.com', 'https://www.rentalcars.com/'], ['Discover Cars', 'https://www.discovercars.com/']],
      boat: [['Direct Ferries', 'https://www.directferries.com/']] } };
  function transferSites(type, country, from, to, date) {
    const r = regionOf(country), list = ((BY[r] || {})[type] || BY.world[type] || []).slice();
    if (from && to) list.push(['Rome2Rio', (a, b) => 'https://www.rome2rio.com/map/' + enc(a) + '/' + enc(b), 'Every way to get there']);
    return { region: REGION_NAME[r], sites: list.map(o => { const pre = typeof o[1] === 'function';
      return { name: o[0], href: pre ? o[1](from || '', to || '', date || '') : o[1], sub: o[2] || (pre ? 'Search filled in' : 'Opens the site') }; }) };
  }

  const api = { parse, searches, transferSites, regionOf, SITES: SITES.map(s => s[1]) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LISTING = api;
})(typeof self !== 'undefined' ? self : this);
