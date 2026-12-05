// Builds map/suitcase-pastel.json: Mapbox streets-v12 with mapstyle.js applied, ready to upload in Mapbox Studio
// (Styles → New style → Upload). The uploaded style is used for the still map images and the live maps (config.js mapStyle).
// Run: node scripts/build-mapstyle.cjs <path to streets-v12.json>   (from the @mapbox/mapbox-gl-styles package)
const fs = require('fs'), path = require('path');
const base = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
global.window = {}; eval(fs.readFileSync(path.join(__dirname, '..', 'mapstyle.js'), 'utf8'));
const byId = Object.fromEntries(base.layers.map(l => [l.id, l]));
window.SuitcaseMapStyle.apply({ getStyle: () => base, getFilter: id => byId[id].filter,
  setPaintProperty: (id, p, v) => { (byId[id].paint = byId[id].paint || {})[p] = v; },
  setLayoutProperty: (id, p, v) => { (byId[id].layout = byId[id].layout || {})[p] = v; },
  setFilter: (id, f) => { byId[id].filter = f; }, setLayerZoomRange: (id, a, b) => { byId[id].minzoom = a; byId[id].maxzoom = b; } });
const out = { version: 8, name: 'Suitcase pastel', metadata: { 'suitcase:built-from': 'mapbox streets-v12 + mapstyle.js' },
  center: [-123.12, 49.28], zoom: 12, sources: base.sources, sprite: base.sprite, glyphs: base.glyphs, layers: base.layers };
if (base.projection) out.projection = base.projection;
fs.writeFileSync(path.join(__dirname, '..', 'map', 'suitcase-pastel.json'), JSON.stringify(out, null, 1));
console.log('map/suitcase-pastel.json', out.layers.length, 'layers');
