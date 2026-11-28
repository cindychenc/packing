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
      if (segs.length) name = title(decodeURIComponent(segs.sort((a, b) => b.length - a.length)[0])).slice(0, 120);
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

  const api = { parse, searches, SITES: SITES.map(s => s[1]) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LISTING = api;
})(typeof self !== 'undefined' ? self : this);
