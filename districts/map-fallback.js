(function () {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const mode = new URLSearchParams(location.search).get('map');
  const forced = mode === 'fallback' || mode === 'local';
  const localStyle = () => ({ version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#edf1ee' } }] });
  const cartoHost = host => host === 'basemaps.cartocdn.com' || host.endsWith('.basemaps.cartocdn.com');
  async function cartoConfig() {
    if (mode === 'local') return null;
    try {
      const response = await fetch(new URL('basemap/carto.json', base), { cache: 'no-store', signal: AbortSignal.timeout(3500) });
      if (!response.ok) return null;
      const config = await response.json();
      const url = new URL(config.styleUrl);
      if (url.protocol !== 'https:' || !cartoHost(url.hostname) || !url.searchParams.get('key')) return null;
      return { style: url.href, key: url.searchParams.get('key') };
    } catch (_) { return null; }
  }
  function script(src, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      const timer = setTimeout(() => { el.remove(); reject(new Error('Map script timeout')); }, timeout);
      el.onload = () => { clearTimeout(timer); resolve(); };
      el.onerror = () => { clearTimeout(timer); el.remove(); reject(new Error('Map script unavailable')); };
      el.src = src; document.head.append(el);
    });
  }
  function deadline(p, ms) {
    let timer;
    return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Map initialization timeout')), ms); })]).finally(() => clearTimeout(timer));
  }
  function css(url) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = url; document.head.append(link);
  }
  function compat(gl, carto) {
    const collection = () => ({ type: 'FeatureCollection', features: [] });
    class YMapDefaultSchemeLayer {}
    class YMapDefaultFeaturesLayer {}
    class YMapListener { constructor(props) { this.props = props; } }
    class YMapFeature { constructor(props) { this.props = props; } }
    class YMapMarker {
      constructor(props, element) { this.props = { ...props }; this.element = element; }
      mount(map) {
        this.wrap = document.createElement('div');
        this.wrap.className = 'sao-fallback-marker';
        this.wrap.style.cssText = 'width:0;height:0;overflow:visible;';
        this.wrap.style.zIndex = String(this.props.zIndex ?? 1);
        this.wrap.append(this.element);
        const marker = this.marker = new gl.Marker({ element: this.wrap, anchor: 'center', draggable: Boolean(this.props.draggable), clickTolerance: 4 }).setLngLat(this.props.coordinates).addTo(map.impl);
        for (const [event, callback] of [['dragstart','onDragStart'],['drag','onDragMove'],['dragend','onDragEnd']]) {
          marker.on(event, () => {
            const p = marker.getLngLat().toArray();
            this.props.coordinates = p;
            this.props[callback]?.(p);
          });
        }
        // A click in a card or marker must never place a new point underneath it.
        this.wrap.addEventListener('click', e => e.stopPropagation());
      }
      update(props) {
        Object.assign(this.props, props);
        if (!this.marker) return;
        if (props.coordinates) this.marker.setLngLat(props.coordinates);
        if ('draggable' in props) this.marker.setDraggable(Boolean(props.draggable));
        if ('zIndex' in props) this.wrap.style.zIndex = String(props.zIndex);
      }
      unmount() { this.marker?.remove(); this.marker = null; }
    }
    class YMap {
      constructor(container, props, children = []) {
        this.container = container; this.props = props;
        this.features = new Map(); this.children = new Set(); this.listeners = new Set(); this.seq = 0;
        this.dirtyBase = true; this.dirtyMetro = true; this.dirtyLines = true;
        this.cartoPending = Boolean(carto);
        this.impl = new gl.Map({
          container, center: props.location?.center ?? [37.5,55.84],
          zoom: (props.location?.zoom ?? 13) - 1, maxZoom: 21,
          dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false,
          attributionControl: true, style: localStyle(),
          transformRequest: url => {
            if (!carto) return { url };
            try {
              const u = new URL(url, location.href);
              if (u.protocol === 'https:' && cartoHost(u.hostname)) {
                u.searchParams.set('key', carto.key);
                return { url: u.href };
              }
            } catch (_) {}
            return { url };
          }
        });
        this.impl.touchZoomRotate.disableRotation();
        this.impl.addControl(new gl.NavigationControl({ showCompass: false }), 'top-right');
        this.impl.addControl(new gl.ScaleControl({ unit: 'metric' }), 'bottom-left');
        this.impl.on('style.load', () => { this.setup(); this.emitUpdate(); });
        this.impl.once('load', () => { if (carto) void this.activateCarto(); });
        this.impl.on('move', () => this.emitUpdate());
        this.impl.on('idle', () => this.checkCartoContent());
        this.impl.on('click', e => this.click(e));
        this.impl.on('mousemove', e => {
          this.updateCursor(e);
          this.emit('onMouseMove', null, { coordinates: e.lngLat.toArray() });
        });
        this.impl.on('error', e => {
          if (!this.cartoActive) return;
          if (this.cartoSources?.has(e.sourceId)) {
            this.cartoFailures = (this.cartoFailures || 0) + 1;
            if (this.cartoFailures >= 3) this.useLocal();
          } else if (!this.cartoReady && this.cartoVariant === 'light') {
            this.retryVoyager();
          } else if (/(glyph|sprite|tile|pbf)/i.test(e.error?.message || '')) {
            this.cartoFailures = (this.cartoFailures || 0) + 1;
            if (this.cartoFailures >= 3) this.useLocal();
          }
        });
        this.observer = new ResizeObserver(() => this.impl.resize());
        this.observer.observe(container);
        const status = document.createElement('div');
        status.className = 'sao-fallback-status';
        status.textContent = '\u0420\u0435\u0437\u0435\u0440\u0432\u043d\u0430\u044f \u043a\u0430\u0440\u0442\u0430 \u00b7 MapLibre / SAO';
        status.style.cssText = 'position:absolute;top:8px;left:8px;z-index:5;background:white;padding:5px 8px;border-radius:4px;font:12px sans-serif;box-shadow:0 1px 5px #0003;pointer-events:none';
        container.append(status);
        this.status = status;
        for (const child of children) this.addChild(child);
      }
      async activateCarto() {
        try {
          const response = await fetch(carto.style, { signal: AbortSignal.timeout(6500) });
          if (!response.ok) throw new Error('Basemap unavailable');
          const style = await response.json();
          if (style.version !== 8 || !style.sources || !Array.isArray(style.layers)) throw new Error('Invalid map style');
          const sourceIds = Object.keys(style.sources);
          for (const id of sourceIds) {
            const source = style.sources[id];
            if (source.type === 'vector' || source.type === 'raster') {
              source.attribution = source.attribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';
            }
          }
          this.cartoSources = new Set(sourceIds);
          this.cartoOriginal = style;
          const variant = new URLSearchParams(location.search).get('basemap');
          if (variant !== 'voyager' && window.saoLightStyle) {
            try {
              this.startCartoStyle(window.saoLightStyle.apply(style), 'light');
              return;
            } catch (_) { this.clearCartoAttempt(); }
          }
          this.startCartoStyle(style, 'voyager');
        } catch (_) { this.useLocal(); }
      }
      checkCartoContent() {
        // A 200 response can still be an empty authorization placeholder.
        // Check only around the original district viewport, not over arbitrary empty regions.
        if (!this.cartoActive || !this.cartoReady || !this.cartoSources?.has('protomaps') ||
            !this.impl.getSource('protomaps') || !this.impl.areTilesLoaded() || this.impl.getZoom() < 11) return;
        const origin = this.props.location?.center;
        const center = this.impl.getCenter();
        const bounds = this.districtBounds;
        const inDistrict = bounds
          ? center.lng >= bounds[0][0] && center.lng <= bounds[1][0] &&
            center.lat >= bounds[0][1] && center.lat <= bounds[1][1]
          : origin && Math.abs(center.lng - origin[0]) <= 0.1 && Math.abs(center.lat - origin[1]) <= 0.05;
        if (!inDistrict) return;
        if (['roads', 'buildings', 'landuse', 'water', 'places'].some(sourceLayer =>
          this.impl.querySourceFeatures('protomaps', { sourceLayer }).length > 0)) return;
        this.useLocal();
      }
      clearCartoAttempt() {
        clearTimeout(this.cartoTimer);
        if (this.cartoStyleReady) this.impl.off('style.load', this.cartoStyleReady);
        this.cartoStyleReady = null;
      }
      startCartoStyle(style, variant) {
        this.clearCartoAttempt();
        this.cartoPending = false;
        this.cartoActive = true; this.cartoFailures = 0;
        this.cartoVariant = variant; this.cartoReady = false;
        this.cartoStyleReady = () => {
          if (!this.cartoActive) return;
          this.cartoReady = true;
          this.clearCartoAttempt();
          this.status.textContent = variant === 'light' ? 'SAO Maps Light / CARTO' : 'CARTO Voyager / MapLibre';
          window.saoMapBasemap = 'carto';
          window.saoMapStyle = variant;
        };
        this.impl.once('style.load', this.cartoStyleReady);
        this.cartoTimer = setTimeout(() => {
          if (variant === 'light') this.retryVoyager();
          else this.useLocal();
        }, 9000);
        this.impl.setStyle(style, { diff: false });
      }
      retryVoyager() {
        if (!this.cartoActive || this.cartoVariant !== 'light') return;
        this.clearCartoAttempt();
        // MapLibre can emit validation errors synchronously inside setStyle.
        this.cartoVariant = 'retry';
        queueMicrotask(() => {
          if (!this.cartoActive || this.cartoVariant !== 'retry') return;
          try { this.startCartoStyle(this.cartoOriginal, 'voyager'); }
          catch (_) { this.useLocal(); }
        });
      }
      useLocal() {
        this.clearCartoAttempt();
        const needReload = this.cartoActive || this.cartoPending;
        this.cartoActive = false;
        this.cartoPending = false;
        this.cartoReady = false;
        this.status.textContent = 'MapLibre / SAO';
        window.saoMapBasemap = 'local';
        window.saoMapStyle = 'local';
        if (needReload) this.impl.setStyle(localStyle(), { diff: false });
      }
      get zoom() { return this.impl.getZoom() + 1; }
      getContainer() { return this.container; }
      emit(name, ...args) { for (const l of this.listeners) l.props[name]?.(...args); }
      emitUpdate() { this.emit('onUpdate', { location: { zoom: this.zoom, center: this.impl.getCenter().toArray() } }); }
      setup() {
        const m = this.impl;
        const slug = location.pathname.split('/').pop().replace(/\.html$/, '');
        if (!this.cartoActive && !this.cartoPending && /^[a-z-]+$/.test(slug)) {
          for (const [key, color, width] of [['yards','#dfe7dc',1],['odh','#c2cdd1',2],['driveways','#aebfc2',1.8],['sidewalks','#d0d5d3',1],['paths','#bcc9bf',1]]) {
            const id = 'reserve-' + key;
            m.addSource(id, { type: 'geojson', data: new URL('layers/' + slug + '/' + key + '.geojson', base).href });
            m.addLayer({ id: id + '-fill', type: 'fill', source: id, filter: ['==',['geometry-type'],'Polygon'], paint: { 'fill-color': color, 'fill-opacity': 0.45 } });
            m.addLayer({ id: id + '-line', type: 'line', source: id, filter: ['in',['geometry-type'],['literal',['LineString','Polygon']]], paint: { 'line-color': color, 'line-width': width } });
          }
        }
        if (m.getSource('sao-features')) return;
        m.addSource('sao-features', { type: 'geojson', data: collection() });
        m.addSource('sao-metro', { type: 'geojson', data: collection() });
        m.addSource('sao-lines', { type: 'geojson', data: collection() });
        m.addLayer({ id: 'sao-fill', type: 'fill', source: 'sao-features', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get','fill'], 'fill-opacity': ['get','fillOpacity'] } });
        m.addLayer({ id: 'sao-polygon-line', type: 'line', source: 'sao-features', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': ['get','stroke'], 'line-width': ['get','width'], 'line-opacity': ['get','strokeOpacity'] } });
        m.addLayer({ id: 'sao-metro-fill', type: 'fill', source: 'sao-metro', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get','fill'], 'fill-opacity': ['get','fillOpacity'] } });
        m.addLayer({ id: 'sao-metro-line', type: 'line', source: 'sao-metro', filter: ['==', ['geometry-type'], 'Polygon'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get','stroke'], 'line-width': ['get','width'], 'line-opacity': ['get','strokeOpacity'] } });
        m.addLayer({ id: 'sao-line', type: 'line', source: 'sao-lines', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get','stroke'], 'line-width': ['get','width'], 'line-opacity': ['get','strokeOpacity'] } });
        m.addLayer({ id: 'sao-point', type: 'circle', source: 'sao-features', filter: ['==',['geometry-type'],'Point'], paint: { 'circle-color': ['get','fill'], 'circle-radius': 5, 'circle-stroke-color': ['get','stroke'], 'circle-stroke-width': 1 } });
        this.dirtyBase = true;
        this.dirtyMetro = true;
        this.dirtyLines = true;
        this.schedule();
      }
      sourceKind(obj) {
        const type = obj?.props?.geometry?.type;
        if (type === 'LineString' || type === 'MultiLineString') return 'lines';
        if ((type === 'Polygon' || type === 'MultiPolygon') && /^(?:metro-dts-|idn-poly:)/.test(String(obj?.props?.id || ''))) return 'metro';
        return 'base';
      }
      schedule(kind) {
        if (kind === 'lines') this.dirtyLines = true;
        else if (kind === 'metro') this.dirtyMetro = true;
        else if (kind === 'base') this.dirtyBase = true;
        else { this.dirtyBase = true; this.dirtyMetro = true; this.dirtyLines = true; }
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          const baseSource = this.impl.getSource('sao-features');
          const metroSource = this.impl.getSource('sao-metro');
          const lineSource = this.impl.getSource('sao-lines');
          if (!baseSource && !metroSource && !lineSource) return;
          const updateBase = this.dirtyBase && !!baseSource;
          const updateMetro = this.dirtyMetro && !!metroSource;
          const updateLines = this.dirtyLines && !!lineSource;
          if (!updateBase && !updateMetro && !updateLines) return;
          this.dirtyBase = this.dirtyBase && !updateBase;
          this.dirtyMetro = this.dirtyMetro && !updateMetro;
          this.dirtyLines = this.dirtyLines && !updateLines;
          const buckets = {
            base: updateBase ? [] : null,
            metro: updateMetro ? [] : null,
            lines: updateLines ? [] : null,
          };
          for (const [id, obj] of this.features) {
            const p = obj.props, style = p.style ?? {}, stroke = style.stroke?.[0] ?? {};
            if (!p.geometry) continue;
            const target = buckets[this.sourceKind(obj)];
            if (!target) continue;
            target.push({ type: 'Feature', id, geometry: p.geometry, properties: {
              fallbackId: id, fill: style.fill ?? '#3388ff', fillOpacity: style.fillOpacity ?? 0.2,
              stroke: stroke.color ?? style.fill ?? '#3388ff', width: stroke.width ?? 1,
              strokeOpacity: stroke.opacity ?? 1
            } });
          }
          if (buckets.base) baseSource.setData({ type: 'FeatureCollection', features: buckets.base });
          if (buckets.metro) metroSource.setData({ type: 'FeatureCollection', features: buckets.metro });
          if (buckets.lines) lineSource.setData({ type: 'FeatureCollection', features: buckets.lines });
        });
      }
      pickInteractive(point, tolerance = 6) {
        const m = this.impl;
        if (!m.getLayer('sao-fill')) return null;
        const bbox = [[point.x - tolerance, point.y - tolerance], [point.x + tolerance, point.y + tolerance]];
        const nearLayers = ['sao-point', 'sao-line'].filter(id => m.getLayer(id));
        const metroFill = m.getLayer('sao-metro-fill') ? m.queryRenderedFeatures(point, { layers: ['sao-metro-fill'] }) : [];
        const metroEdge = m.getLayer('sao-metro-line') ? m.queryRenderedFeatures(bbox, { layers: ['sao-metro-line'] }) : [];
        const hits = [
          ...(nearLayers.length ? m.queryRenderedFeatures(bbox, { layers: nearLayers }) : []),
          ...metroFill,
          ...metroEdge,
          ...m.queryRenderedFeatures(point, { layers: ['sao-fill'] }),
        ];
        return hits
          .map(f => this.features.get(Number(f.properties.fallbackId)))
          .find(f => f?.props.style?.interactive !== false && f?.props.onClick) || null;
      }
      updateCursor(e) {
        if (!this.features.size || e.originalEvent?.buttons) return;
        const picked = this.pickInteractive(e.point, 5);
        const cursor = picked ? (picked.props.style?.cursor || 'pointer') : '';
        const canvas = this.impl.getCanvas();
        if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
      }
      click(e) {
        const event = { coordinates: e.lngLat.toArray() };
        const picked = this.pickInteractive(e.point, 6);
        if (picked && picked.props.onClick(picked, event) !== false) return;
        this.emit('onClick', null, event);
      }
      addChild(child) {
        if (this.children.has(child)) return this;
        this.children.add(child);
        if (child instanceof YMapMarker) child.mount(this);
        else if (child instanceof YMapListener) this.listeners.add(child);
        else if (child instanceof YMapFeature) {
          child.fallbackId = ++this.seq;
          this.features.set(child.fallbackId, child);
          this.schedule(this.sourceKind(child));
        }
        return this;
      }
      removeChild(child) {
        if (!this.children.delete(child)) return this;
        if (child instanceof YMapMarker) child.unmount();
        else if (child instanceof YMapListener) this.listeners.delete(child);
        else if (child instanceof YMapFeature) {
          this.features.delete(child.fallbackId);
          this.schedule(this.sourceKind(child));
        }
        return this;
      }
      update(props) {
        const l = props.location ?? {}, duration = props.duration ?? l.duration ?? 0;
        if (l.bounds) {
          this.districtBounds ||= l.bounds;
          this.impl.fitBounds(l.bounds, { padding: 28, duration, maxZoom: 20 });
        }
        else if (l.center || Number.isFinite(l.zoom)) this.impl.easeTo({ ...(l.center ? { center: l.center } : {}), ...(Number.isFinite(l.zoom) ? { zoom: l.zoom - 1 } : {}), duration });
        if (props.behaviors) {
          this.impl.dragPan[props.behaviors.includes('drag') ? 'enable' : 'disable']();
          this.impl.scrollZoom[props.behaviors.includes('scrollZoom') ? 'enable' : 'disable']();
          this.impl.touchZoomRotate[props.behaviors.includes('pinchZoom') ? 'enable' : 'disable']();
          this.impl.doubleClickZoom[props.behaviors.includes('doubleTapZoom') ? 'enable' : 'disable']();
        }
      }
    }
    return { ready: Promise.resolve(), YMap, YMapDefaultSchemeLayer, YMapDefaultFeaturesLayer, YMapFeature, YMapMarker, YMapListener };
  }
  window.loadSaoDistrictMap = async function (yandexUrl) {
    if (!forced) {
      try {
        await script(yandexUrl, 7000);
        if (!window.ymaps3) throw new Error('Yandex object absent');
        await deadline(window.ymaps3.ready, 7000);
        window.saoMapApi = window.ymaps3;
        return window.saoMapApi;
      } catch (e) { console.warn('Yandex unavailable; reserve map:', e.message); }
    }
    css(new URL('vendor/maplibre/maplibre-gl.css', base));
    await script(new URL('vendor/maplibre/maplibre-gl.js', base));
    const carto = await cartoConfig();
    if (carto) {
      try { await script(new URL('basemap/sao-light-style.js?v=20261208-2', base), 3500); }
      catch (_) { /* Voyager remains available if the optional style module is missing. */ }
    }
    const api = compat(window.maplibregl, carto);
    // Keep the existing district layer modules on the same compatibility API.
    window.saoMapApi = api;
    window.saoMapProvider = 'maplibre';
    window.saoMapBasemap = 'local';
    window.saoMapStyle = 'local';
    return api;
  };
})();
