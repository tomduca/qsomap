/**
 * Interactive QSO map (Leaflet). The view is chosen by <body data-view>:
 *   ssb  - phone QSOs (SSB, AM, FM)
 *   cw   - CW
 *   rtty - RTTY
 *   ft   - FT8 and FT4
 *   qsl  - confirmed QSOs in any mode (QSL_RCVD = Y)
 *   dxcc - DXCC entities with a confirmed QSO, one point per entity, from
 *          the cache's "entities" (first confirmed QSO of each, in a preferred mode if picked)
 * Other modes (PSK, JT65...) only appear on the QSL map once confirmed.
 * The station is the bare callsign in the query string (map-ssb.html?LU2MET);
 * without one, cache.php serves the installation's default station. Data
 * comes from cache.php, i.e. the station's qso_cache.json built by
 * scripts/build_cache.php. Big logs come grouped by grid square ("groups"
 * instead of "qsos"): the map then shows one point per square, sized by its
 * QSOs, and says so in the status bar.
 * With ?proj=az every view is drawn instead as an azimuthal equidistant map
 * centred on the QTH (js/azimuthal.js, loaded only then), with zoom and the
 * same popups; the navigation box switches between both.
 */
(() => {
    // Pages and their modes, in the order of the navigation links. A QSO
    // matches on MODE or SUBMODE (FT4 is logged as MFSK with SUBMODE FT4).
    const views = {
        ssb: { name: 'Phone', page: 'map-ssb.html', modes: ['SSB', 'USB', 'LSB', 'FM', 'AM'] },
        cw: { name: 'CW', page: 'map-cw.html', modes: ['CW'] },
        rtty: { name: 'RTTY', page: 'map-rtty.html', modes: ['RTTY'] },
        ft: { name: 'FT', page: 'map-ft.html', modes: ['FT8', 'FT4'] },
        qsl: { name: 'QSL LoTW', page: 'map-qsl.html', modes: null },
        dxcc: { name: 'DXCC', page: 'map-dxcc.html', modes: null }
    };
    const view = views[document.body.dataset.view] ? document.body.dataset.view : 'ssb';
    const repositoryUrl = 'https://github.com/tomduca/qsomap';
    const bandColors = {
        '10M': '#e45756',
        '15M': '#f28e2b',
        '20M': '#59a14f',
        '40M': '#4e79a7',
        '80M': '#7b61a8'
    };
    const status = document.getElementById('map-status');
    const stationCall = [...new URLSearchParams(location.search)]
        .find(([name, value]) => value === '' && /^(?=.*\d)(?=.*[a-z])[a-z0-9]{3,10}$/i.test(name))?.[0].toUpperCase() || '';
    const stationQuery = stationCall ? '?' + stationCall : '';
    let stationName = stationCall;
    let qthPosition = null;     // [lat, lon] of the station's grid, set by start()
    // ?proj=az shows the azimuthal map (js/azimuthal.js) instead of Leaflet.
    const azimuthal = new URLSearchParams(location.search).get('proj') === 'az';
    const azimuthalScripts = [
        'https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js',
        'https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js',
        'js/azimuthal.js?v=2'
    ];
    const landUrl = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-50m.json';

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[character]));
    }

    /** Centre of a Maidenhead locator (4, 6 or 8 chars) as [lat, lon], or null. */
    function gridCentre(grid) {
        const value = String(grid || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (value.length < 4 || value.length % 2 !== 0) return null;
        let latitude = 0;
        let longitude = 0;
        let latitudeSize = 10;
        let longitudeSize = 20;
        for (let index = 0; index < value.length / 2; index += 1) {
            const first = value[index * 2];
            const second = value[index * 2 + 1];
            const isLetter = index % 2 === 0;
            const longitudeIndex = isLetter ? first.charCodeAt(0) - 65 : Number(first);
            const latitudeIndex = isLetter ? second.charCodeAt(0) - 65 : Number(second);
            const maxIndex = isLetter ? (index === 0 ? 17 : 23) : 9;
            if (!Number.isInteger(longitudeIndex) || !Number.isInteger(latitudeIndex) || longitudeIndex < 0 || longitudeIndex > maxIndex || latitudeIndex < 0 || latitudeIndex > maxIndex) return null;
            longitude += longitudeIndex * longitudeSize;
            latitude += latitudeIndex * latitudeSize;
            if (index < value.length / 2 - 1) {
                const divisor = isLetter ? 10 : 24;
                longitudeSize /= divisor;
                latitudeSize /= divisor;
            }
        }
        return [latitude - 90 + latitudeSize / 2, longitude - 180 + longitudeSize / 2];
    }

    function isIncluded(qso) {
        const modes = views[view].modes;
        if (!modes) return String(qso.qsl_rcvd || '').toUpperCase() === 'Y';
        return [qso.mode, qso.submode].some(mode => modes.includes(String(mode || '').toUpperCase()));
    }

    function bandColor(band) {
        return bandColors[String(band || '').toUpperCase()] || '#68747d';
    }

    /** Shift a longitude by 360° so it is the closest copy to originLongitude. */
    function shortestLongitude(longitude, originLongitude) {
        return originLongitude + ((((longitude - originLongitude) + 540) % 360) - 180);
    }

    /** Points along the great circle between two [lat, lon] positions. */
    function greatCirclePoints(start, end, pointCount = 64) {
        const toVector = ([lat, lon]) => {
            const phi = lat * Math.PI / 180;
            const lambda = lon * Math.PI / 180;
            return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
        };
        const a = toVector(start);
        const b = toVector(end);
        const angle = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
        if (angle < 0.000001) return [start, end];
        const sine = Math.sin(angle);
        const points = [];
        let previousLongitude = start[1];
        for (let index = 0; index <= pointCount; index += 1) {
            const fraction = index / pointCount;
            const w1 = Math.sin((1 - fraction) * angle) / sine;
            const w2 = Math.sin(fraction * angle) / sine;
            const [x, y, z] = [0, 1, 2].map(axis => w1 * a[axis] + w2 * b[axis]);
            previousLongitude = shortestLongitude(Math.atan2(y, x) * 180 / Math.PI, previousLongitude);
            points.push([Math.atan2(z, Math.sqrt(x * x + y * y)) * 180 / Math.PI, previousLongitude]);
        }
        return points;
    }

    /** " (1,234 km)": great-circle distance from the QTH to a [lat, lon] position. */
    function distanceText(position) {
        const [lat1, lon1, lat2, lon2] = [...qthPosition, ...position].map(degrees => degrees * Math.PI / 180);
        const h = Math.sin((lat2 - lat1) / 2) ** 2
            + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2;
        const km = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
        return ' (' + Math.round(km).toLocaleString('en-US') + ' km)';
    }

    function formatDate(qso) {
        const date = String(qso.date || '');
        const time = String(qso.time || '').padStart(6, '0');
        if (date.length !== 8 || time.length < 4) return '';
        return date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8)
            + ' ' + time.slice(0, 2) + ':' + time.slice(2, 4) + ' UTC';
    }

    function dxccText(qso) {
        const code = String(qso.dxcc || '').trim();
        const entity = typeof DXCC_DATA !== 'undefined' && DXCC_DATA[code];
        return entity ? entity.name + ' (' + code + ')' : code;
    }

    /**
     * QRZ.com page of a callsign. The slashes of a portable call (UR7FM/MM,
     * EA8/DL1ABC) stay as they are: QRZ does not find the call with %2F.
     */
    function qrzUrl(call) {
        return 'https://www.qrz.com/db/' + String(call).split('/').map(encodeURIComponent).join('/');
    }

    function popupFor(group) {
        const first = group.items[0];
        let html = '<div class="popup-title"><a href="' + escapeHtml(qrzUrl(group.call)) + '" target="_blank" rel="noopener"><strong>'
            + escapeHtml(group.call) + '</strong></a>';
        if (first.name) html += ' &nbsp;' + escapeHtml(first.name);
        html += '</div><div>' + escapeHtml(group.grid + distanceText(group.position));
        if (first.qth) html += ' &nbsp;' + escapeHtml(first.qth);
        if (first.dxcc) html += '<br>DXCC: ' + escapeHtml(dxccText(first));
        if (first.sig || first.sig_info) html += '<br>' + escapeHtml([first.sig, first.sig_info].filter(Boolean).join(': '));
        html += '<br>Band: ' + escapeHtml(group.band || 'n/a') + '</div><table class="popup-table"><thead><tr><th>Date</th><th>Frequency</th><th>Mode</th></tr></thead><tbody>';
        group.items.forEach(qso => {
            const frequency = qso.freq === null || qso.freq === undefined || qso.freq === '' ? '' : Number(qso.freq).toFixed(3) + ' MHz';
            html += '<tr><td>' + escapeHtml(formatDate(qso)) + '</td><td>' + escapeHtml(frequency)
                + '</td><td>' + escapeHtml(qso.mode || '') + '</td></tr>';
            if (qso.comment) html += '<tr><td colspan="3" class="popup-comment">' + escapeHtml(qso.comment) + '</td></tr>';
        });
        return html + '</tbody></table>';
    }

    // Mode the DXCC map prefers for each entity's QSO: ?pref= in the URL,
    // else the last one picked in this browser, else any mode (the first QSO).
    const entityModes = { any: 'Any', cw: 'CW', ssb: 'Phone', rtty: 'RTTY', ft: 'FT' };

    /** QSO the DXCC map shows for an entity, and whether it is in the preferred mode. */
    function entityQso(entity, preference) {
        const inMode = preference !== 'any' && entity.by_mode ? entity.by_mode[preference] : null;
        return { qso: inMode || entity.first || {}, inMode: preference === 'any' || Boolean(inMode) };
    }

    /** Popup of a confirmed DXCC entity: name, number and the QSO shown. */
    function popupForEntity(entity, preference) {
        const known = typeof DXCC_DATA !== 'undefined' && DXCC_DATA[entity.dxcc];
        const { qso: first, inMode } = entityQso(entity, preference);
        const title = preference === 'any' ? 'First confirmed QSO'
            : inMode ? 'First confirmed ' + entityModes[preference] + ' QSO'
            : 'No confirmed ' + entityModes[preference] + ' QSO. First confirmed QSO';
        let html = '<div class="popup-title">' + (known && known.flag ? escapeHtml(known.flag) + ' ' : '')
            + '<strong>' + escapeHtml(known ? known.name : 'DXCC ' + entity.dxcc) + '</strong></div>'
            + '<div>DXCC #' + escapeHtml(entity.dxcc) + ' &nbsp;' + escapeHtml(entity.n + (entity.n === 1 ? ' confirmed QSO' : ' confirmed QSOs')) + '</div>';
        html += '<table class="popup-table"><thead><tr><th colspan="2">' + escapeHtml(title) + '</th></tr></thead><tbody>'
            + '<tr><td>Date</td><td>' + escapeHtml(formatDate(first)) + '</td></tr>'
            + '<tr><td>Band</td><td>' + escapeHtml(first.band || 'n/a') + (first.mode ? ' &nbsp;' + escapeHtml(first.mode) : '') + '</td></tr>';
        if (first.call) {
            html += '<tr><td>Call</td><td><a href="' + escapeHtml(qrzUrl(first.call)) + '" target="_blank" rel="noopener">'
                + escapeHtml(first.call) + '</a></td></tr>';
        }
        return html + '</tbody></table>';
    }

    /**
     * Draw one point and path per confirmed DXCC entity into layer, at the
     * entity's position (cty.csv), or its first confirmed QSO's grid when it
     * has none. Entities without a QSO in the preferred mode get a hollow point
     * and a dashed path. Crimson contrasts with the sea, land and desert of
     * the base map. Returns [entities shown, of them in the preferred mode].
     */
    function drawEntities(layer, entities, qthPosition, oms, preference) {
        const color = '#d7263d';
        let shown = 0;
        let inPreferred = 0;
        entities.forEach(entity => {
            const point = Array.isArray(entity.pos) ? entity.pos : gridCentre(entity.first && entity.first.grid);
            if (!point) return;
            const { inMode } = entityQso(entity, preference);
            const position = [point[0], shortestLongitude(point[1], qthPosition[1])];
            // A light casing under each path keeps it visible on any part of the map.
            const path = greatCirclePoints(qthPosition, position);
            L.polyline(path, { color: '#ffffff', weight: 3.5, opacity: 0.55, interactive: false }).addTo(layer);
            L.polyline(path, inMode
                ? { color, weight: 1.5, opacity: 0.9, interactive: false }
                : { color, weight: 1.5, opacity: 0.9, dashArray: '4 4', interactive: false }).addTo(layer);
            const marker = L.circleMarker(position, inMode
                ? { radius: 5, color: '#ffffff', weight: 1, fillColor: color, fillOpacity: 0.95 }
                : { radius: 4, color, weight: 2, fillColor: '#ffffff', fillOpacity: 0.9 })
                .bindPopup(popupForEntity(entity, preference))
                .addTo(layer);
            oms.addMarker(marker);
            shown += 1;
            if (inMode) inPreferred += 1;
        });
        return [shown, inPreferred];
    }

    /**
     * Mode the DXCC view starts with: ?pref=, else the last one picked in this
     * browser, else any. Caches built before 2.7.0 have no QSO per mode: then
     * always any, and no selector until the next rebuild.
     */
    function entityPreference(entities) {
        if (!entities.some(entity => entity.by_mode)) return null;
        const fromUrl = new URLSearchParams(location.search).get('pref');
        return [fromUrl, storage('qsomap-dxcc-pref')].find(value => entityModes[value]) || 'any';
    }

    /** Status line of the DXCC view, with the selector when preference is not null. */
    function setEntityStatus(shown, inPreferred, preference, clickNote, onPick) {
        const mode = preference || 'any';
        const count = shown + (shown === 1 ? ' confirmed DXCC entity' : ' confirmed DXCC entities');
        setStatus(mode === 'any' ? count : count + ': ' + inPreferred + ' in ' + entityModes[mode]
            + ', ' + (shown - inPreferred) + ' only in other modes', false,
            mode === 'any' ? clickNote
                : 'Hollow points have no confirmed ' + entityModes[mode] + ' QSO and show the first one in any mode.');
        if (preference === null) return;
        const picker = document.createElement('div');
        picker.className = 'mode-picker';
        picker.innerHTML = '<span>First QSO in</span>' + Object.entries(entityModes).map(([key, name]) =>
            '<button type="button" data-pref="' + key + '"' + (key === preference ? ' aria-pressed="true"' : '') + '>'
            + escapeHtml(name) + '</button>').join('');
        picker.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button || button.dataset.pref === preference) return;
            const picked = button.dataset.pref;
            storage('qsomap-dxcc-pref', picked === 'any' ? null : picked);
            const url = new URL(location.href);
            if (picked === 'any') url.searchParams.delete('pref');
            else url.searchParams.set('pref', picked);
            history.replaceState(null, '', url.toString().replace(/=(?=&|$)/g, ''));
            onPick(picked);
        });
        status.appendChild(picker);
    }

    /** Draw the DXCC view with a mode selector in the status box; redraws when it changes. */
    function showEntities(map, entities, qthPosition, oms) {
        let preference = entityPreference(entities);
        const layer = L.layerGroup().addTo(map);
        const draw = () => {
            layer.clearLayers();
            oms.clearMarkers();
            map.closePopup();
            const [shown, inPreferred] = drawEntities(layer, entities, qthPosition, oms, preference || 'any');
            setEntityStatus(shown, inPreferred, preference, 'Click an entity for its first confirmed QSO.', picked => {
                preference = picked;
                draw();
            });
        };
        draw();
    }

    /** Popup of a grid square of a grouped (big) log. */
    function popupForSquare(square) {
        const bands = [...square.bands.entries()].sort((a, b) => b[1] - a[1]);
        let html = '<div class="popup-title"><strong>' + escapeHtml(square.grid) + '</strong>' + escapeHtml(distanceText(square.position)) + ' &nbsp;'
            + escapeHtml(square.total + (square.total === 1 ? ' QSO' : ' QSOs')) + '</div>';
        const entities = [...square.dxcc].map(code => dxccText({ dxcc: code })).filter(Boolean);
        if (entities.length) html += '<div>DXCC: ' + escapeHtml(entities.join(', ')) + '</div>';
        html += '<table class="popup-table"><thead><tr><th>Band</th><th>QSOs</th></tr></thead><tbody>';
        bands.forEach(([band, count]) => {
            html += '<tr><td>' + escapeHtml(band || 'n/a') + '</td><td>' + count + '</td></tr>';
        });
        html += '</tbody></table>';
        if (square.calls.size) {
            html += '<div class="popup-calls">Latest: ' + [...square.calls].slice(0, 12).map(call => '<a href="'
                + escapeHtml(qrzUrl(call)) + '" target="_blank" rel="noopener">' + escapeHtml(call) + '</a>').join(', ') + '</div>';
        }
        return html;
    }

    /** Grid squares of a grouped cache with QSOs in this view, by grid. */
    function squaresOf(groups) {
        const squares = new Map();
        groups.forEach(group => {
            const count = view === 'qsl' ? group.q : (group.class === view ? group.n : 0);
            if (!count) return;
            const position = gridCentre(group.grid);
            if (!position) return;
            if (!squares.has(group.grid)) squares.set(group.grid, { grid: group.grid, position, total: 0, bands: new Map(), calls: new Set(), dxcc: new Set() });
            const square = squares.get(group.grid);
            square.total += count;
            square.bands.set(group.band, (square.bands.get(group.band) || 0) + count);
            (view === 'qsl' ? group.qsl_calls : group.calls).forEach(call => square.calls.add(call));
            group.dxcc.forEach(code => square.dxcc.add(code));
        });
        return squares;
    }

    /** Band of a square with most QSOs. */
    function squareBand(square) {
        return [...square.bands.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    /** Radius of a square's point, growing with its QSOs. */
    function squareRadius(square) {
        return Math.min(9, 3 + Math.log10(square.total) * 2);
    }

    /**
     * Draw a grouped cache: one point and path per grid square, in the color
     * of its band with most QSOs. Returns [squares, QSOs] shown.
     */
    function drawSquares(map, groups, qthPosition) {
        const squares = squaresOf(groups);
        // Canvas instead of SVG: thousands of paths stay smooth.
        const renderer = L.canvas({ padding: 0.5 });
        let total = 0;
        squares.forEach(square => {
            total += square.total;
            const color = bandColor(squareBand(square));
            const position = [square.position[0], shortestLongitude(square.position[1], qthPosition[1])];
            L.polyline(greatCirclePoints(qthPosition, position, 32), { renderer, color, weight: 1, opacity: 0.35, interactive: false }).addTo(map);
            L.circleMarker(position, {
                renderer, radius: squareRadius(square), color: '#ffffff', weight: 1, fillColor: color, fillOpacity: 0.92
            }).bindPopup(popupForSquare(square)).addTo(map);
        });
        return [squares.size, total];
    }

    /**
     * Keep popups inside the map. Leaflet opens them above their point and
     * pans the map to make room, but this map cannot move past the poles, so a
     * popup near the top edge would be cut off. Such a popup opens below its
     * point instead; one too tall for either side opens where there is more
     * room and scrolls. Panning is left for the sides only.
     */
    function keepPopupsInsideMap() {
        const margin = 10;      // px kept free between a popup and the map edge
        const tip = 14;         // px the tip adds beyond the popup box
        const leafletUpdate = L.Popup.prototype._updatePosition;
        L.Popup.include({
            _updatePosition() {
                leafletUpdate.call(this);
                if (!this._map || !this._container) return;
                const container = this._container;
                const wrapper = this._wrapper;
                container.classList.remove('popup-below');
                container.style.top = '';
                wrapper.style.maxHeight = '';
                wrapper.style.overflowY = '';
                const pointY = this._map.latLngToContainerPoint(this._latlng).y;
                const above = pointY - margin;
                const below = this._map.getSize().y - pointY - margin;
                const needed = container.offsetHeight + tip;
                if (needed <= above) {
                    fadeBoxesUnder(container);
                    return;
                }
                const opensBelow = below > above;
                const room = opensBelow ? below : above;
                if (needed > room) {
                    wrapper.style.maxHeight = Math.max(80, room - tip) + 'px';
                    wrapper.style.overflowY = 'auto';
                }
                if (opensBelow) {
                    // Mirror Leaflet's offset: the same distance, measured downwards.
                    container.classList.add('popup-below');
                    container.style.top = container.style.bottom;
                    container.style.bottom = 'auto';
                }
                fadeBoxesUnder(container);
            },
            _adjustPan() {
                if (!this.options.autoPan || !this._map) return;
                if (this._map._panAnim) this._map._panAnim.stop();
                if (this._autopanning) {
                    this._autopanning = false;
                    return;
                }
                const map = this._map;
                const padding = L.point(this.options.autoPanPadding).x;
                const left = map.latLngToContainerPoint(this._latlng).x + this._containerLeft;
                const right = left + this._containerWidth;
                let dx = 0;
                if (right + padding > map.getSize().x) dx = right + padding - map.getSize().x;
                if (left - dx - padding < 0) dx = left - padding;
                if (dx) {
                    if (this.options.keepInView) this._autopanning = true;
                    map.fire('autopanstart').panBy([dx, 0]);
                }
            }
        });
    }

    /**
     * The status and navigation boxes float over the map: while an open popup
     * passes under one, the box fades so the popup can be read.
     */
    function fadeBoxesUnder(popup) {
        const rect = popup && popup.isConnected ? popup.getBoundingClientRect() : null;
        document.querySelectorAll('.map-status').forEach(box => {
            const boxRect = box.getBoundingClientRect();
            const overlaps = rect !== null && boxRect.left < rect.right && boxRect.right > rect.left
                && boxRect.top < rect.bottom && boxRect.bottom > rect.top;
            box.classList.toggle('under-popup', overlaps);
        });
    }

    /**
     * The navigation box sits at the bottom left and Leaflet's attribution at
     * the bottom right. On a narrow screen they meet and the attribution
     * covers the links: then the box moves up, just above the attribution.
     */
    function placeNavAboveAttribution() {
        const nav = document.querySelector('.map-nav');
        const attribution = document.querySelector('.leaflet-control-attribution');
        if (!nav || !attribution) return;
        nav.style.bottom = '';
        const navRect = nav.getBoundingClientRect();
        const attributionRect = attribution.getBoundingClientRect();
        if (navRect.right > attributionRect.left && navRect.bottom > attributionRect.top) {
            nav.style.bottom = (window.innerHeight - attributionRect.top + 6) + 'px';
        }
    }

    function setStatus(message, isError = false, note = '') {
        status.innerHTML = '<strong>' + escapeHtml((stationName + ' ' + views[view].name).trim()) + '</strong><span class="' + (isError ? 'error' : '') + '">'
            + escapeHtml(message) + '</span>' + (note ? '<span class="map-note">' + escapeHtml(note) + '</span>' : '');
    }

    /**
     * Add entities from data/dxcc.json (refreshed monthly by scripts/update_dxcc.php)
     * that js/dxcc.js does not know yet. Names already in js/dxcc.js are kept.
     */
    async function loadDxccUpdates() {
        if (typeof DXCC_DATA === 'undefined') return;
        try {
            const response = await fetch('data/dxcc.json?v=' + new Date().toISOString().slice(0, 10));
            if (!response.ok) return;
            Object.entries(await response.json()).forEach(([code, name]) => {
                if (!DXCC_DATA[code]) DXCC_DATA[code] = { name, flag: '' };
            });
        } catch (error) {
            // Optional file: without it the base list is used.
        }
    }

    /** localStorage that never throws (private windows, blocked storage). */
    function storage(key, value) {
        try {
            if (value === undefined) return localStorage.getItem(key);
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        } catch (error) {
            return null;
        }
    }

    /**
     * Update banner, shown only to the owner: opening a map once with ?owner
     * marks this browser (?owner=0 unmarks it). data/update.json is written
     * daily by scripts/check_update.php.
     */
    async function showUpdateBanner() {
        const owner = new URLSearchParams(location.search).get('owner');
        if (owner !== null) storage('qsomap-owner', owner === '0' ? null : '1');
        if (storage('qsomap-owner') !== '1') return;

        const response = await fetch('data/update.json?v=' + Date.now());
        if (!response.ok) return;
        const update = await response.json();
        if (!update.available || storage('qsomap-dismissed') === update.latest) return;

        const banner = document.createElement('div');
        banner.className = 'update-banner';
        banner.innerHTML = 'QSO Map v' + escapeHtml(update.latest) + ' is available (installed: v'
            + escapeHtml(update.current) + '). <a href="' + escapeHtml(update.url)
            + '" target="_blank" rel="noopener">See what changed</a>'
            + '<button type="button" aria-label="Dismiss">&times;</button>';
        banner.querySelector('button').addEventListener('click', () => {
            storage('qsomap-dismissed', update.latest);
            banner.remove();
            document.body.classList.remove('has-update-banner');
        });
        document.body.prepend(banner);
        document.body.classList.add('has-update-banner');
    }

    /** "Map: Classic · Azimuthal" links of the navigation box; they keep the rest of the query. */
    function projectionLinks() {
        const link = (toAzimuthal, name) => {
            const url = new URL(location.href);
            if (toAzimuthal) url.searchParams.set('proj', 'az');
            else url.searchParams.delete('proj');
            // A bare callsign (?LU2MET) must not become ?LU2MET=.
            const href = url.pathname.split('/').pop() + url.search.replace(/=(?=&|$)/g, '');
            return '<a href="' + escapeHtml(href) + '"' + (toAzimuthal === azimuthal ? ' aria-current="page"' : '') + '>' + name + '</a>';
        };
        return '<span class="map-projection">Map: ' + link(false, 'Classic') + link(true, 'Azimuthal') + '</span>';
    }

    /** Load scripts one after the other (each may need the previous one). */
    async function loadScripts(urls) {
        for (const url of urls) {
            await new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = url;
                script.onload = resolve;
                script.onerror = () => reject(new Error('Could not load the azimuthal map'));
                document.head.appendChild(script);
            });
        }
    }

    /**
     * Azimuthal view (?proj=az): the same QSOs, entities or squares as the
     * Leaflet map, drawn by js/azimuthal.js as marks around the QTH, with the
     * same popups.
     */
    async function showAzimuthal(cache, station, qthPosition, dxccUpdates) {
        setStatus('Loading the azimuthal map...');
        document.body.classList.add('azimuthal-view');
        const [land] = await Promise.all([
            fetch(landUrl).then(response => {
                if (!response.ok) throw new Error('Could not load the world map');
                return response.json();
            }),
            loadScripts(azimuthalScripts),
            dxccUpdates
        ]);
        const map = QsoAzimuthal.create(document.getElementById('map'), {
            qth: qthPosition,
            label: String(station.callsign || stationName),
            land,
            onPopup: fadeBoxesUnder
        });
        const note = 'Lines from the QTH are short-path headings. Scroll or pinch to zoom.';

        if (view === 'dxcc') {
            if (!Array.isArray(cache.entities)) throw new Error('No DXCC data yet: it appears after the next sync of this station');
            let preference = entityPreference(cache.entities);
            const draw = () => {
                const color = '#d7263d';
                const marks = [];
                let inPreferred = 0;
                cache.entities.forEach(entity => {
                    const point = Array.isArray(entity.pos) ? entity.pos : gridCentre(entity.first && entity.first.grid);
                    if (!point) return;
                    const { inMode } = entityQso(entity, preference || 'any');
                    if (inMode) inPreferred += 1;
                    marks.push({
                        position: point, color, casing: true, lineWidth: 1.5, lineOpacity: 0.9,
                        radius: inMode ? 5 : 4, hollow: !inMode, dashed: !inMode,
                        popup: () => popupForEntity(entity, preference || 'any')
                    });
                });
                map.draw(marks);
                setEntityStatus(marks.length, inPreferred, preference, 'Click an entity for its first confirmed QSO. ' + note, picked => {
                    preference = picked;
                    draw();
                });
            };
            draw();
            return;
        }

        if (cache.groups) {
            const squares = squaresOf(cache.groups);
            const marks = [...squares.values()].map(square => ({
                position: square.position, color: bandColor(squareBand(square)), radius: squareRadius(square),
                lineOpacity: 0.35, popup: () => popupForSquare(square)
            }));
            map.draw(marks);
            const total = [...squares.values()].reduce((sum, square) => sum + square.total, 0);
            setStatus(squares.size + ' grid squares, ' + total + ' QSOs', false,
                'Big log, grouped by grid square: click one for its QSOs. ' + note);
            return;
        }

        const groups = qsoGroups(cache.qsos);
        map.draw([...groups.values()].map(group => ({
            position: group.position, color: bandColor(group.band), radius: 3, lineOpacity: 0.65,
            popup: () => popupFor(group)
        })));
        const totalQsos = [...groups.values()].reduce((total, group) => total + group.items.length, 0);
        setStatus(groups.size + ' locations, ' + totalQsos + ' QSOs', false, 'Click a point for its QSOs. ' + note);
    }

    /** One group per callsign + grid + band of the QSOs in this view; its popup lists every QSO. */
    function qsoGroups(qsos) {
        const groups = new Map();
        (qsos || []).filter(qso => qso.grid && isIncluded(qso)).forEach(qso => {
            const position = gridCentre(qso.grid);
            if (!position) return;
            const band = String(qso.band || '').toUpperCase();
            const key = String(qso.call || '') + '-' + String(qso.grid).toUpperCase() + '-' + band;
            if (!groups.has(key)) groups.set(key, { call: qso.call, grid: qso.grid, band, position, items: [] });
            groups.get(key).items.push(qso);
        });
        return groups;
    }

    async function start() {
        setStatus('Loading QSOs...');
        keepPopupsInsideMap();
        const dxccUpdates = loadDxccUpdates();
        const viewQuery = stationQuery + (azimuthal ? (stationQuery ? '&' : '?') + 'proj=az' : '');
        document.querySelector('.map-nav').innerHTML = Object.values(views)
            .map(item => '<a href="' + item.page + viewQuery + '"' + (item === views[view] ? ' aria-current="page"' : '') + '>'
                + escapeHtml(item.name) + '</a>').join('')
            + projectionLinks()
            + '<a class="map-credit" href="' + repositoryUrl + '" target="_blank" rel="noopener">QSO Map on GitHub</a>';
        const response = await fetch('cache.php' + (stationQuery || '?') + '&v=' + Date.now());
        if (response.status === 404) throw new Error(stationCall ? 'Unknown station ' + stationCall + ', or its map is not ready yet' : 'No station selected');
        if (!response.ok) throw new Error('Could not load the map data');
        const cache = await response.json();

        const station = cache.station || {};
        qthPosition = gridCentre(station.grid);
        if (!qthPosition) throw new Error('Invalid QTH grid: set map.my_grid and rebuild the cache');
        stationName = String(station.callsign || stationName);
        document.title = (stationName + ' ' + views[view].name).trim() + ' | QSO Map';

        if (azimuthal) {
            await showAzimuthal(cache, station, qthPosition, dxccUpdates);
            return;
        }

        // Zooming out stops when the whole world (pole to pole, ±85° in Web
        // Mercator) fits the height of the window; the map does not scroll
        // above or below it. Tiles are 256 px, twice as tall per zoom level.
        const worldFitZoom = () => Math.max(0, Math.log2(document.getElementById('map').clientHeight / 256));
        const map = L.map('map', {
            minZoom: worldFitZoom(),
            maxZoom: 17,
            maxBounds: [[-85.06, -100000], [85.06, 100000]],
            maxBoundsViscosity: 1,
        });
        map.on('resize', () => map.setMinZoom(worldFitZoom()));
        map.on('popupclose', () => fadeBoxesUnder(null));
        map.on('move', () => {
            const popup = document.querySelector('.leaflet-popup');
            if (popup) fadeBoxesUnder(popup);
        });
        L.tileLayer.provider('Esri.NatGeoWorldMap', { maxZoom: 17 }).addTo(map);
        placeNavAboveAttribution();
        map.on('resize', placeNavAboveAttribution);
        const oms = new OverlappingMarkerSpiderfier(map, { nearbyDistance: 20, keepSpiderfied: true });
        L.circleMarker(qthPosition, { radius: 4, color: '#18343a', fillColor: '#f3c969', fillOpacity: 1, weight: 1 })
            .bindTooltip(station.callsign + ' (' + String(station.grid).toUpperCase() + ')').addTo(map);

        if (view === 'dxcc') {
            if (!Array.isArray(cache.entities)) throw new Error('No DXCC data yet: it appears after the next sync of this station');
            await dxccUpdates;
            showEntities(map, cache.entities, qthPosition, oms);
            map.setView(qthPosition, 3);
            return;
        }

        if (cache.groups) {
            await dxccUpdates;
            const [squares, total] = drawSquares(map, cache.groups, qthPosition);
            map.setView(qthPosition, 3);
            setStatus(squares + ' grid squares, ' + total + ' QSOs', false,
                'This log is too big to show each QSO, so they are grouped by grid square. Click a square for its QSOs per band and latest callsigns.');
            return;
        }

        // One marker per callsign + grid + band; its popup lists every QSO.
        const groups = qsoGroups(cache.qsos);

        await dxccUpdates;
        groups.forEach(group => {
            const color = bandColor(group.band);
            // Draw each contact on the world copy closest to the QTH so paths take the short way.
            const position = [group.position[0], shortestLongitude(group.position[1], qthPosition[1])];
            const marker = L.circleMarker(position, { radius: 3, color: '#ffffff', weight: 1, fillColor: color, fillOpacity: 0.92 })
                .bindPopup(popupFor(group))
                .addTo(map);
            oms.addMarker(marker);
            L.polyline(greatCirclePoints(qthPosition, position), { color, weight: 1, opacity: 0.65 }).addTo(map);
        });

        map.setView(qthPosition, 3);
        const totalQsos = [...groups.values()].reduce((total, group) => total + group.items.length, 0);
        setStatus(groups.size + ' locations, ' + totalQsos + ' QSOs');
    }

    start().catch(error => setStatus(error.message, true));
    showUpdateBanner().catch(() => {});
})();
