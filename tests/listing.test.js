// node tests/listing.test.js
const assert = require('assert');
const L = require('../listing.js');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('Booking.com: site, name from the path, dates', () => {
  const r = L.parse('https://www.booking.com/hotel/cn/zhangye-binhe-grand.html?aid=1&checkin=2027-04-04&checkout=2027-04-07');
  assert.deepStrictEqual([r.ok, r.site, r.rental, r.name, r.checkin, r.checkout], [true, 'Booking.com', false, 'Zhangye Binhe Grand', '2027-04-04', '2027-04-07']);
});
t('no scheme still works', () => {
  const r = L.parse('hostelworld.com/hostels/p/12345/dunhuang-silk-road-youth-hostel');
  assert.strictEqual(r.ok, true); assert.strictEqual(r.site, 'Hostelworld'); assert.strictEqual(r.name, 'Dunhuang Silk Road Youth Hostel');
});
t('Airbnb and VRBO are rentals, with no name from the path', () => {
  const a = L.parse('https://www.airbnb.com/rooms/48213377?check_in=2027-04-08&check_out=2027-04-10');
  assert.deepStrictEqual([a.site, a.rental, a.name, a.checkin, a.checkout], ['Airbnb', true, '', '2027-04-08', '2027-04-10']);
  const v = L.parse('https://www.vrbo.com/1234567?startDate=2027-04-05&endDate=2027-04-07');
  assert.deepStrictEqual([v.site, v.rental, v.checkin], ['VRBO', true, '2027-04-05']);
});
t('bad dates are dropped; text that is not a link fails', () => {
  assert.strictEqual(L.parse('https://www.booking.com/hotel/x/a-b.html?checkin=2027-04-07&checkout=2027-04-04').checkin, '');
  assert.strictEqual(L.parse('not a link').ok, false);
  assert.strictEqual(L.parse('javascript:alert(1)').ok, false);
  assert.strictEqual(L.parse('https://example.org/x').site, '');
});
t('searches carry the place and the dates', () => {
  const s = L.searches('Zhangye', '2027-04-04', '2027-04-07');
  assert.strictEqual(s.length, 3);
  assert.ok(s[0].href.includes('ss=Zhangye') && s[0].href.includes('checkin=2027-04-04'));
  assert.ok(!L.searches('Zhangye').some(x => /checkin|startDate/.test(x.href)));
});
t('Booking.com slugs with entities and a language suffix', () => {
  assert.strictEqual(L.parse('https://www.booking.com/hotel/it/b-amp-b-milano-sant-39-ambrogio.en-gb.html?aid=1').name, "B&B Milano Sant'Ambrogio");
  assert.strictEqual(L.parse('https://www.booking.com/hotel/fr/hotel-amparo.fr.html').name, 'Hotel Amparo');
});
t('transfer sites by region, with Rome2Rio last', () => {
  const cn = L.transferSites('train', 'China', "Xi'an", 'Zhangye');
  assert.strictEqual(cn.region, 'China'); assert.deepStrictEqual(cn.sites.map(s => s.name), ['Trip.com Trains', 'China Railway 12306', 'Rome2Rio']);
  assert.ok(cn.sites[2].href.endsWith("/map/Xi'an/Zhangye"));
  const fl = L.transferSites('flight', 'Peru', 'Lima', 'Cusco', '2027-04-05');
  assert.strictEqual(fl.region, 'this trip'); assert.ok(fl.sites[0].href.includes('Lima%20to%20Cusco%20on%202027-04-05') && fl.sites[0].sub === 'Search filled in');
  assert.strictEqual(L.transferSites('bus', 'Georgia', 'Tbilisi', 'Sheki').sites[0].name, 'Busbud');   // no Caucasus bus site: the general list
});
console.log(n + ' passed');
