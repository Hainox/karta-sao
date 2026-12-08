const { test, expect } = require('@playwright/test');
const { apply, palette } = require('../../districts/basemap/sao-light-style.js');
function fixture() {
  const sources = { protomaps: { type: 'vector', tiles: ['https://basemaps.cartocdn.com/{z}/{x}/{y}.mvt'], attribution: 'CARTO / OpenStreetMap' } };
  const make = (id, type, sourceLayer, paint = {}, layout = {}) => ({ id, type, ...(sourceLayer ? { source: 'protomaps', 'source-layer': sourceLayer } : {}), paint, layout });
  const layers = [
    make('background', 'background', null, { 'background-color': '#fbf8f3' }),
    make('landcover', 'fill', 'landuse', { 'fill-color': '#aaaaaa' }),
    make('water', 'fill', 'water'),
    make('building', 'fill', 'buildings'),
    make('building-top', 'fill', 'buildings'),
    make('road_minor_fill', 'line', 'roads', { 'line-width': { stops: [[15,3],[16,4]] } }),
    make('road_mot_fill_noramp', 'line', 'roads'),
    make('roadname_minor', 'symbol', 'roads', {}, { 'text-field': ['get','name'], 'text-font': ['Open Sans Regular'] }),
    make('place_town', 'symbol', 'places', {}, { 'text-field': ['step',['zoom'],['get','name:en'],13,['get','name']] }),
    make('housenumber', 'symbol', 'buildings', {}, { 'text-field': ['get','addr_housenumber'] })
  ];
  return { version: 8, name: 'Voyager', sources, sprite: 'https://basemaps.cartocdn.com/sprite', glyphs: 'https://basemaps.cartocdn.com/{fontstack}/{range}.pbf', layers };
}
test('SAO Maps Light preserves sources, fonts, layer order, expressions and original style', () => {
  const original = fixture(), before = JSON.stringify(original), result = apply(original);
  const layer = id => result.layers.find(l => l.id === id);
  expect(JSON.stringify(original)).toBe(before);
  expect(result.name).toBe('SAO Maps Light');
  expect(result.sources).toEqual(original.sources);
  expect(result.sprite).toBe(original.sprite);
  expect(result.glyphs).toBe(original.glyphs);
  expect(result.layers.map(l => l.id)).toEqual(original.layers.map(l => l.id));
  expect(layer('background').paint['background-color']).toBe(palette.background);
  expect(layer('building-top').paint['fill-color']).toBe(palette.building);
  expect(layer('road_minor_fill').paint['line-color']).toBe(palette.road);
  expect(layer('road_minor_fill').paint['line-width']).toEqual(original.layers[5].paint['line-width']);
  expect(layer('road_mot_fill_noramp').paint['line-color']).toBe(palette.highway);
  expect(layer('roadname_minor').layout['text-font']).toEqual(['Open Sans Regular']);
  expect(layer('roadname_minor').layout['text-field'][1]).toEqual(['get','name:ru']);
  expect(layer('place_town').layout['text-field']).toEqual(['step',['zoom'],['coalesce',['get','name:ru'],['get','name'],['get','name:en']],13,['coalesce',['get','name:ru'],['get','name'],['get','name']]]);
  expect(layer('housenumber').layout['text-field']).toEqual(['get','addr_housenumber']);
});
test('SAO Maps Light rejects changed provider schema instead of partially applying', () => {
  const original = fixture();
  original.layers = original.layers.filter(l => l.id !== 'housenumber');
  expect(() => apply(original)).toThrow('Voyager schema changed');
});

test('SAO Maps Light adds neutral station names and high-zoom subway entrances only with a verified POI source', () => {
  const original = fixture();
  original.layers.splice(-1, 0, { id: 'poi_park', type: 'symbol', source: 'protomaps',
    'source-layer': 'pois', layout: { 'text-font': ['Open Sans Regular'], 'text-field': ['get','name'] } });
  const result = apply(original), additions = result.layers.filter(l => l.id.startsWith('sao-'));
  expect(additions.map(l => l.id)).toEqual(['sao-station-dot','sao-station-label','sao-subway-entrance']);
  expect(result.layers.filter(l => !l.id.startsWith('sao-')).map(l => l.id)).toEqual(original.layers.map(l => l.id));
  expect(additions.every(l => l.source === 'protomaps' && l['source-layer'] === 'pois')).toBe(true);
  expect(additions[1].layout['text-field']).toEqual(['coalesce',['get','name:ru'],['get','name'],'']);
  expect(additions[1].layout['text-font']).toEqual(['Open Sans Regular']);
  expect(additions[2].minzoom).toBe(17.5);
  expect(additions[2].filter[1]).toEqual(['==',['get','kind'],'subway_entrance']);
  expect(original.layers.some(l => l.id.startsWith('sao-'))).toBe(false);
});
