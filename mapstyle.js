/* Suitcase base map: "pastel Japanese cartography".
   A calm, flat travel-atlas look laid over Mapbox light-v11, using its own vector layers and zoom-based expressions.
   Only the base style's layers are touched (the "composite" source and the background): the app's own layers
   (routes, pins, labels for stops) are added afterwards, stay independent, and keep their own colours.
   Works anywhere light-v11 does: cities, countryside, coasts and mountains. A layer a style doesn't have is skipped.

   Use:  map.on('style.load', () => SuitcaseMapStyle.apply(map))   or call apply(map) in 'load' before adding app layers. */
(function () {
  const P = {
    water: '#BED8DF', waterLine: '#A8CAD4', waterText: '#4E7C8B',
    park: '#C9D6A5', forest: '#B7C797', land: '#F3EBDD', building: '#E8DECE', buildingEdge: '#DDD0BC',
    local: '#FFFCF6', localCase: '#E9DDC9', mid: '#E9DCC4', major: '#D8C7AD', majorCase: '#C8B593',
    transit: '#528EAA', text: '#383830', text2: '#858278', ui: '#F9F4EA',
    sand: '#F0E4C8', ice: '#F7F6F1', border: '#AFA48F', border2: '#D2C5AE'
  };
  const Z = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
  const ITALIC = ['DIN Pro Italic', 'Arial Unicode MS Regular'];
  // points of interest worth keeping on a travel map; shops, food and services are left out
  const POI_KEEP = ['park_like', 'landmark', 'historic', 'arts_and_entertainment', 'visitor_amenity', 'religion', 'education', 'medical', 'sport_and_leisure'];

  function apply(m) {
    const style = m.getStyle && m.getStyle(); if (!style) return;
    const paint = (id, p, v) => { try { m.setPaintProperty(id, p, v); } catch (e) { /* not in this layer */ } };
    const lay = (id, p, v) => { try { m.setLayoutProperty(id, p, v); } catch (e) { /* not in this layer */ } };
    (style.layers || []).forEach(l => {
      const id = l.id, t = l.type;
      if (t !== 'background' && l.source !== 'composite') return;   // the app's layers stay as they are
      if (t === 'background') { paint(id, 'background-color', P.land); return; }
      if (t === 'fill-extrusion') { lay(id, 'visibility', 'none'); return; }   // flat map: no 3D buildings
      if (t === 'hillshade') { paint(id, 'hillshade-shadow-color', '#D9CCB5'); paint(id, 'hillshade-highlight-color', P.local); paint(id, 'hillshade-accent-color', '#D9CCB5'); paint(id, 'hillshade-exaggeration', 0.12); return; }

      if (t === 'circle') { paint(id, 'circle-color', P.local); paint(id, 'circle-stroke-color', P.localCase); return; }   // road turning circles
      if (t === 'fill') {
        paint(id, 'fill-antialias', true);
        if (/pattern/.test(id)) { lay(id, 'visibility', 'none'); return; }   // flat: no hatching
        if (/hillshade/.test(id)) {   // mountains read faintly, fading out in towns
          paint(id, 'fill-color', ['match', ['get', 'class'], 'shadow', 'rgba(120, 100, 70, 0.07)', 'rgba(255, 252, 246, 0.14)']); paint(id, 'fill-opacity', Z(3, 1, 13, 0.6, 16, 0)); return; }
        if (/road|pedestrian/.test(id)) { paint(id, 'fill-color', P.local); paint(id, 'fill-outline-color', P.localCase); return; }
        if (/^water|water$/.test(id) || /water-shadow/.test(id)) { paint(id, 'fill-color', P.water); paint(id, 'fill-translate', [0, 0]); paint(id, 'fill-opacity', 1); }
        else if (/national-park/.test(id)) { paint(id, 'fill-color', P.park); paint(id, 'fill-opacity', Z(5, 0.5, 10, 0.8)); }
        else if (/landcover/.test(id)) {   // the wide countryside greens: light at low zoom so mountains and farmland read without shouting
          paint(id, 'fill-color', ['match', ['get', 'class'], ['wood'], P.forest, ['scrub', 'grass', 'crop'], P.park, ['snow'], P.ice, P.land]);
          paint(id, 'fill-opacity', Z(2, 0.55, 8, 0.45, 13, 0.3));
        } else if (/landuse|pitch/.test(id)) {
          paint(id, 'fill-color', ['match', ['get', 'class'],
            ['park', 'pitch', 'grass', 'garden', 'golf_course', 'cemetery', 'playground', 'dog_park'], P.park,
            ['wood', 'scrub'], P.forest, ['sand', 'beach'], P.sand, ['glacier'], P.ice,
            ['hospital', 'school', 'university', 'parking', 'commercial_area', 'industrial'], '#EFE4D2', P.land]);
          paint(id, 'fill-opacity', Z(8, 0, 10, 1));
        } else if (/building/.test(id)) { paint(id, 'fill-color', P.building); paint(id, 'fill-outline-color', P.buildingEdge); paint(id, 'fill-opacity', Z(14, 0, 15, 1)); }
        else if (/aeroway|structure/.test(id)) paint(id, 'fill-color', '#EDE2D0');
        else if (/land/.test(id)) paint(id, 'fill-color', P.land);
        return;
      }

      if (t === 'line') {
        if (/admin-0/.test(id)) { paint(id, 'line-color', P.border); paint(id, 'line-dasharray', [3, 2]); paint(id, 'line-opacity', 0.9); }
        else if (/admin-1/.test(id)) { paint(id, 'line-color', P.border2); paint(id, 'line-dasharray', [2, 3]); }
        else if (/admin/.test(id)) paint(id, 'line-color', P.border2);
        else if (/ferry/.test(id)) { paint(id, 'line-color', '#8FB6C3'); paint(id, 'line-dasharray', [3, 3]); }
        else if (/water|river|stream|canal/.test(id)) paint(id, 'line-color', P.waterLine);
        else if (/rail|transit|aerialway/.test(id)) { paint(id, 'line-color', P.transit); paint(id, 'line-opacity', Z(10, 0.35, 14, 0.6)); }
        else if (/aeroway/.test(id)) paint(id, 'line-color', '#E3D6C1');
        else if (/structure/.test(id)) paint(id, 'line-color', P.land);   // piers and breakwaters
        else if (/pitch|golf/.test(id)) paint(id, 'line-color', '#B5C68E');
        else if (/road|bridge|tunnel|path|street|steps|pedestrian/.test(id)) {
          const big = /motorway|trunk|primary/.test(id), mid = /secondary|tertiary/.test(id), cased = /case/.test(id);
          paint(id, 'line-color', big ? (cased ? P.majorCase : P.major) : mid ? (cased ? P.major : P.mid) : (cased ? P.localCase : P.local));
          if (/tunnel/.test(id)) paint(id, 'line-opacity', 0.6);
          if (/path|steps|pedestrian/.test(id)) paint(id, 'line-opacity', Z(14, 0, 15, 0.9));
        }
        return;
      }

      if (t === 'symbol') {
        const water = /water|marine|ocean|sea|lake|bay/.test(id) && !/waterway/.test(id) || /waterway-label/.test(id);
        paint(id, 'text-halo-color', water ? P.water : P.land); paint(id, 'text-halo-width', 1.2); paint(id, 'text-halo-blur', 0);
        if (water) {   // bodies of water: italic and letter-spaced
          paint(id, 'text-color', P.waterText); lay(id, 'text-font', ITALIC); lay(id, 'text-letter-spacing', /waterway/.test(id) ? 0.1 : 0.25);
        } else if (/country|state|settlement-major|settlement-label|place-city/.test(id)) {
          paint(id, 'text-color', P.text); lay(id, 'text-letter-spacing', /country|state/.test(id) ? 0.15 : 0.04);
        } else if (/subdivision|neighbourhood|neighborhood/.test(id)) {
          paint(id, 'text-color', P.text2); lay(id, 'text-letter-spacing', 0.18);
        } else if (/settlement|place/.test(id)) paint(id, 'text-color', P.text);
        else if (/natural|peak|mountain/.test(id)) { paint(id, 'text-color', '#6F7656'); lay(id, 'text-letter-spacing', 0.06); }
        else if (/road|street/.test(id)) { paint(id, 'text-color', P.text2); paint(id, 'text-halo-color', P.local); }
        else if (/transit|airport/.test(id)) { paint(id, 'text-color', P.transit); paint(id, 'icon-color', P.transit); paint(id, 'icon-opacity', 0.85); }
        else if (/poi/.test(id)) {   // fewer, quieter places: landmarks, parks and sights only, from street level in
          paint(id, 'text-color', P.text2); paint(id, 'icon-color', P.text2); paint(id, 'icon-opacity', 0.7);
          try { const f = m.getFilter(id); m.setFilter(id, ['all', ...(f ? [f] : []), ['match', ['get', 'class'], POI_KEEP, true, false]]); } catch (e) { /* keep the style's filter */ }
          try { m.setLayerZoomRange(id, 14, 24); } catch (e) { /* keep its range */ }
        } else paint(id, 'text-color', P.text2);
      }
    });
  }

  window.SuitcaseMapStyle = { PALETTE: P, apply };
})();
