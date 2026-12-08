(function (root) {
  'use strict';
  const palette = Object.freeze({
    background: '#f5f3ed', building: '#dedbd5', buildingOutline: '#c4c0b9',
    road: '#ffffff', casing: '#d2cbbf', highway: '#ffdf91', highwayCasing: '#dfb66a',
    primary: '#ffe9b5', secondary: '#fff3d4', park: '#cce8b5', water: '#a6d5f5',
    label: '#6e6a63', streetLabel: '#595650', transit: '#275b81'
  });
  const required = { background: 'background', landcover: 'fill', water: 'fill',
    building: 'fill', 'building-top': 'fill', road_minor_fill: 'line', road_mot_fill_noramp: 'line',
    roadname_minor: 'symbol', housenumber: 'symbol' };
  function localize(field) {
    // MapLibre requires zoom expressions at the top level.
    if (Array.isArray(field) && field[0] === 'step' && field[1]?.[0] === 'zoom') {
      return field.map((part, i) => i >= 2 && i % 2 === 0 ? localize(part) : part);
    }
    return ['coalesce', ['get', 'name:ru'], ['get', 'name'], field];
  }
  function apply(original) {
    if (original?.version !== 8 || original.sources?.protomaps?.type !== 'vector' ||
        !Array.isArray(original.layers)) throw new Error('Unsupported Voyager schema');
    const ids = new Map(original.layers.map(layer => [layer.id, layer.type]));
    if (Object.entries(required).some(([id, type]) => ids.get(id) !== type)) {
      throw new Error('Voyager schema changed');
    }
    const style = JSON.parse(JSON.stringify(original));
    style.name = 'SAO Maps Light';
    for (const layer of style.layers) {
      const id = layer.id, paint = layer.paint || (layer.paint = {});
      if (id === 'background') paint['background-color'] = palette.background;
      if (['landcover', 'park_national_park', 'park_nature_reserve'].includes(id)) {
        paint['fill-color'] = { stops: [[8, '#e5eedc'], [11, '#dcebcf'], [15, palette.park]] };
      }
      if (id === 'landuse') paint['fill-color'] = '#e2ead7';
      if (id === 'landuse_residential') paint['fill-color'] = '#f1eee8';
      if (id === 'water') paint['fill-color'] = palette.water;
      if (id === 'water_shadow') paint['fill-color'] = '#98c8e8';
      if (id === 'waterway') paint['line-color'] = palette.water;
      if (id === 'building') paint['fill-color'] = palette.buildingOutline;
      if (id === 'building-top') {
        paint['fill-color'] = palette.building;
        paint['fill-outline-color'] = palette.buildingOutline;
        paint['fill-translate'] = [0, 0];
      }
      const road = /^(road|bridge|tunnel)_(service|minor|sec|pri|trunk|mot)_(case|fill)(?:_n?oramp|_ramp)?$/.exec(id);
      if (road && layer.type === 'line' && layer['source-layer'] === 'roads') {
        const [, , kind, part] = road;
        const major = ['pri', 'trunk', 'mot'].includes(kind);
        paint['line-color'] = part === 'case' ? (major ? palette.highwayCasing : palette.casing) :
          (kind === 'mot' || kind === 'trunk' ? palette.highway :
            kind === 'pri' ? palette.primary : kind === 'sec' ? palette.secondary : palette.road);
      }
      if (layer.type === 'symbol' && layer.layout?.['text-field']) {
        if (id === 'housenumber') {
          paint['text-color'] = palette.label;
          paint['text-halo-color'] = '#f5f3ed';
        } else if (/^(roadname_|place_|watername_|waterway_label$|poi_)/.test(id)) {
          layer.layout['text-field'] = localize(layer.layout['text-field']);
          if (id.startsWith('roadname_')) paint['text-color'] = palette.streetLabel;
          else if (id.startsWith('place_')) paint['text-color'] = palette.label;
          if (id.startsWith('roadname_') || id.startsWith('place_')) {
            paint['text-halo-color'] = '#fffdf8';
          }
        }
        if (id === 'poi_stadium') {
          // Keep stadiums/cemeteries; omit generic attraction labels.
          layer.filter = ['all', layer.filter, ['!=', ['get', 'kind'], 'attraction']];
        }
      }
    }
    // The live Protomaps tile at Aeroport has kind=station and kind=subway_entrance.
    // Station does not identify a transport mode, so use neutral station symbols.
    const poi = style.layers.find(l => l.id === 'poi_park' && l.source === 'protomaps' &&
      l['source-layer'] === 'pois' && Array.isArray(l.layout?.['text-font']));
    if (poi) {
      const namedStation = ['all', ['==', ['get', 'kind'], 'station'],
        ['any', ['has', 'name:ru'], ['has', 'name']], ['==', ['geometry-type'], 'Point']];
      const base = { source: poi.source, 'source-layer': poi['source-layer'] };
      const additions = [
        { ...base, id: 'sao-station-dot', type: 'circle', minzoom: 14, filter: namedStation,
          paint: { 'circle-color': palette.transit, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 4.5],
            'circle-stroke-width': 1.5, 'circle-stroke-color': '#ffffff' } },
        { ...base, id: 'sao-station-label', type: 'symbol', minzoom: 14, filter: namedStation,
          layout: { 'text-field': ['coalesce', ['get', 'name:ru'], ['get', 'name'], ''],
            'text-font': [...poi.layout['text-font']], 'text-size': ['interpolate', ['linear'], ['zoom'], 14, 11, 17, 14],
            'text-anchor': 'bottom', 'text-offset': [0, -0.5], 'text-padding': 4 },
          paint: { 'text-color': palette.transit, 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 } },
        { ...base, id: 'sao-subway-entrance', type: 'circle', minzoom: 17.5,
          filter: ['all', ['==', ['get', 'kind'], 'subway_entrance'], ['==', ['geometry-type'], 'Point']],
          paint: { 'circle-color': palette.transit, 'circle-radius': 2.5, 'circle-stroke-width': 1, 'circle-stroke-color': '#ffffff' } }
      ];
      if (additions.some(l => ids.has(l.id))) throw new Error('Voyager transport layer collision');
      style.layers.splice(style.layers.findIndex(l => l.id === 'housenumber'), 0, ...additions);
    }
    return style;
  }
  const api = Object.freeze({ apply, palette });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.saoLightStyle = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
