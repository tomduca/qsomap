/**
 * Azimuthal equidistant QSO map, centred on the station's QTH. Loaded by
 * js/map.js only when a map page is opened with ?proj=az, after d3 and
 * topojson-client.
 *
 * In this projection every straight line from the centre is the short-path
 * great circle to that point, its angle is the beam heading and its length
 * the true distance. The whole world fits a circle whose edge is the
 * antipode of the QTH.
 *
 * The map fills the window and zooms with the wheel, a pinch, a double
 * click or the +/− buttons; dragging pans it. Clicking a point opens a popup
 * in the same style as the Leaflet maps; points drawn on the same spot (QSOs
 * of one grid square) share one popup that lists them all.
 *
 * map.js turns the log into "marks": { position [lat, lon], color, radius,
 * hollow, dashed, casing, lineWidth, lineOpacity, popup() → HTML }.
 */
(() => {
    const earthRadiusKm = 6371;
    const ringStepsKm = [250, 500, 1000, 2500, 5000];
    const minRingSpacing = 70;      // px: rings get closer steps as the map zooms in
    const maxZoom = 40;
    const hitDistance = 8;          // px around a point that still opens it
    const sameSpot = 3;             // px: points this close share a popup
    const font = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const style = {
        ocean: '#b9d6e3',
        land: '#f1ecd9',
        coast: '#a39a80',
        graticule: 'rgba(255, 255, 255, 0.55)',
        grid: 'rgba(24, 52, 58, 0.32)',
        edge: 'rgba(24, 52, 58, 0.55)',
        text: '#18343a',
        mutedText: '#3d5a61'
    };

    /**
     * Create the map inside container (the page's #map element) for a QTH at
     * qth [lat, lon], labelled label. land is the world-atlas TopoJSON.
     * onPopup(element or null) is told when a popup opens, moves or closes.
     * Returns { draw(marks) }.
     */
    function create(container, { qth, label, land, onPopup = () => {} }) {
        const canvas = document.createElement('canvas');
        canvas.className = 'azimuthal-canvas';
        container.classList.add('azimuthal');
        container.appendChild(canvas);

        // Popups reuse Leaflet's popup CSS, which needs a .leaflet-container around it.
        const popupLayer = document.createElement('div');
        popupLayer.className = 'leaflet-container azimuthal-popups';
        container.appendChild(popupLayer);

        const controls = document.createElement('div');
        controls.className = 'leaflet-bar azimuthal-zoom';
        controls.innerHTML = '<a href="#" role="button" data-zoom="in" title="Zoom in" aria-label="Zoom in">+</a>'
            + '<a href="#" role="button" data-zoom="out" title="Zoom out" aria-label="Zoom out">&minus;</a>'
            + '<a href="#" role="button" data-zoom="reset" title="Whole world" aria-label="Whole world">&#8962;</a>';
        container.appendChild(controls);

        // Projecting the land is slow (hundreds of ms), so it is done once,
        // into paths at a reference scale centred on 0,0. Zooming and resizing
        // this projection only scale and move it, so each frame draws those
        // paths with a canvas transform. Points are projected every frame.
        const projection = d3.geoAzimuthalEquidistant().rotate([-qth[1], -qth[0]]);
        const referenceScale = 1000;
        const reference = d3.geoAzimuthalEquidistant()
            .rotate([-qth[1], -qth[0]])
            .scale(referenceScale)
            .translate([0, 0])
            .precision(1);
        const landPath = new Path2D();
        d3.geoPath(reference, landPath)(topojson.feature(land, land.objects.land));
        const graticulePath = new Path2D();
        d3.geoPath(reference, graticulePath)(d3.geoGraticule10());
        let width = 0;
        let height = 0;
        let baseScale = 1;
        let baseTranslate = [0, 0];
        let transform = d3.zoomIdentity;
        let marks = [];
        let placed = [];            // marks drawn in the last render, with their screen point
        let delaunay = null;
        let selected = null;        // marks of the open popup
        let popup = null;

        const zoom = d3.zoom()
            .scaleExtent([1, maxZoom])
            .on('zoom', event => {
                transform = event.transform;
                schedule();
            });
        const selection = d3.select(canvas).call(zoom);

        /** Fit the whole world in the window; zooming keeps its own scale and offset. */
        function fit() {
            width = container.clientWidth;
            height = container.clientHeight;
            if (!width || !height) return false;
            const ratio = window.devicePixelRatio || 1;
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            canvas.style.width = width + 'px';
            canvas.style.height = height + 'px';
            // Room around the circle for the heading labels.
            const margin = 30;
            projection.fitExtent([[margin, margin], [width - margin, height - margin]], { type: 'Sphere' });
            baseScale = projection.scale();
            baseTranslate = projection.translate();
            zoom.extent([[0, 0], [width, height]]).translateExtent([[0, 0], [width, height]]);
            return true;
        }

        function render() {
            if (!width || !height) return;
            const ratio = window.devicePixelRatio || 1;
            const context = canvas.getContext('2d');
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, width, height);

            projection
                .scale(baseScale * transform.k)
                .translate([transform.x + transform.k * baseTranslate[0], transform.y + transform.k * baseTranslate[1]]);
            const [cx, cy] = projection.translate();
            // Distance on the map is scale × angle in radians: the antipode is at π.
            const kmToPx = projection.scale() / earthRadiusKm;
            const radius = projection.scale() * Math.PI;
            const ringStep = ringStepsKm.find(km => km * kmToPx >= minRingSpacing) || ringStepsKm[ringStepsKm.length - 1];
            context.beginPath();
            context.arc(cx, cy, radius, 0, Math.PI * 2);
            context.fillStyle = style.ocean;
            context.fill();

            const factor = projection.scale() / referenceScale;
            context.save();
            context.transform(factor, 0, 0, factor, cx, cy);
            context.lineWidth = 0.5 / factor;
            context.strokeStyle = style.graticule;
            context.stroke(graticulePath);
            context.fillStyle = style.land;
            context.fill(landPath);
            context.strokeStyle = style.coast;
            context.stroke(landPath);
            context.restore();

            drawGrid(context, cx, cy, radius, kmToPx, ringStep);
            drawMarks(context, cx, cy);
            drawLabels(context, cx, cy, radius, kmToPx, ringStep);
            drawQth(context, cx, cy);
            placePopup();
        }

        let pending = false;
        function schedule() {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => {
                pending = false;
                render();
            });
        }

        /** Distance rings and heading lines every 30°. */
        function drawGrid(context, cx, cy, radius, kmToPx, ringStep) {
            context.save();
            context.strokeStyle = style.grid;
            context.lineWidth = 0.8;
            context.setLineDash([4, 4]);
            for (let km = ringStep; km * kmToPx < radius - 2; km += ringStep) {
                context.beginPath();
                context.arc(cx, cy, km * kmToPx, 0, Math.PI * 2);
                context.stroke();
            }
            context.setLineDash([]);
            for (let heading = 0; heading < 360; heading += 30) {
                const angle = heading * Math.PI / 180;
                context.beginPath();
                context.moveTo(cx, cy);
                context.lineTo(cx + radius * Math.sin(angle), cy - radius * Math.cos(angle));
                context.stroke();
            }
            context.beginPath();
            context.arc(cx, cy, radius, 0, Math.PI * 2);
            context.strokeStyle = style.edge;
            context.lineWidth = 1.2;
            context.stroke();
            context.restore();
        }

        /** Heading labels around the circle and ring distances along the north line, over the paths. */
        function drawLabels(context, cx, cy, radius, kmToPx, ringStep) {
            context.save();
            context.fillStyle = style.text;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            const cardinal = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
            for (let heading = 0; heading < 360; heading += 30) {
                const angle = heading * Math.PI / 180;
                const distance = radius + 15;
                context.font = (cardinal[heading] ? 'bold 13px ' : '12px ') + font;
                context.fillText(cardinal[heading] || heading + '°', cx + distance * Math.sin(angle), cy - distance * Math.cos(angle));
            }

            context.font = '11px ' + font;
            context.fillStyle = style.mutedText;
            context.textAlign = 'left';
            context.textBaseline = 'bottom';
            context.lineWidth = 3;
            context.strokeStyle = 'rgba(255, 255, 255, 0.8)';
            for (let km = ringStep; km * kmToPx < radius - 2; km += ringStep) {
                const y = cy - km * kmToPx - 2;
                if (y < 0 || y > height + 12) continue;
                const text = km.toLocaleString('en-US') + ' km';
                context.strokeText(text, cx + 4, y);
                context.fillText(text, cx + 4, y);
            }
            context.restore();
        }

        /** Paths first, points on top; the points of the open popup get a ring. */
        function drawMarks(context, cx, cy) {
            placed = [];
            marks.forEach(mark => {
                const point = projection([mark.position[1], mark.position[0]]);
                if (point && Number.isFinite(point[0]) && Number.isFinite(point[1])) placed.push({ mark, point });
            });
            delaunay = placed.length ? d3.Delaunay.from(placed, item => item.point[0], item => item.point[1]) : null;

            context.save();
            context.lineCap = 'round';
            placed.forEach(({ mark, point }) => {
                if (mark.casing) {
                    context.beginPath();
                    context.moveTo(cx, cy);
                    context.lineTo(point[0], point[1]);
                    context.setLineDash([]);
                    context.strokeStyle = 'rgba(255, 255, 255, 0.55)';
                    context.lineWidth = 3.5;
                    context.stroke();
                }
                context.beginPath();
                context.moveTo(cx, cy);
                context.lineTo(point[0], point[1]);
                context.setLineDash(mark.dashed ? [4, 4] : []);
                context.globalAlpha = mark.lineOpacity ?? 0.65;
                context.strokeStyle = mark.color;
                context.lineWidth = mark.lineWidth || 1;
                context.stroke();
                context.globalAlpha = 1;
            });
            context.setLineDash([]);
            placed.forEach(({ mark, point }) => {
                context.beginPath();
                context.arc(point[0], point[1], mark.radius || 3, 0, Math.PI * 2);
                if (mark.hollow) {
                    context.fillStyle = 'rgba(255, 255, 255, 0.9)';
                    context.fill();
                    context.strokeStyle = mark.color;
                    context.lineWidth = 2;
                } else {
                    context.fillStyle = mark.color;
                    context.globalAlpha = 0.92;
                    context.fill();
                    context.globalAlpha = 1;
                    context.strokeStyle = '#ffffff';
                    context.lineWidth = 1;
                }
                context.stroke();
            });
            if (selected) {
                placed.filter(({ mark }) => selected.includes(mark)).forEach(({ mark, point }) => {
                    context.beginPath();
                    context.arc(point[0], point[1], (mark.radius || 3) + 3, 0, Math.PI * 2);
                    context.strokeStyle = style.text;
                    context.lineWidth = 2;
                    context.stroke();
                });
            }
            context.restore();
        }

        function drawQth(context, cx, cy) {
            context.save();
            context.beginPath();
            context.arc(cx, cy, 5, 0, Math.PI * 2);
            context.fillStyle = '#f3c969';
            context.fill();
            context.strokeStyle = '#18343a';
            context.lineWidth = 1.5;
            context.stroke();
            if (label) {
                context.font = 'bold 12px ' + font;
                context.textAlign = 'left';
                context.textBaseline = 'middle';
                context.lineWidth = 3;
                context.strokeStyle = 'rgba(255, 255, 255, 0.85)';
                context.strokeText(label, cx + 9, cy);
                context.fillStyle = style.text;
                context.fillText(label, cx + 9, cy);
            }
            context.restore();
        }

        /** Placed marks under the screen point [x, y]: the nearest one and those on its spot. */
        function marksAt(x, y) {
            if (!delaunay) return [];
            const nearest = placed[delaunay.find(x, y)];
            const reach = Math.max(hitDistance, (nearest.mark.radius || 3) + 3);
            if (Math.hypot(nearest.point[0] - x, nearest.point[1] - y) > reach) return [];
            return placed.filter(({ point }) => Math.hypot(point[0] - nearest.point[0], point[1] - nearest.point[1]) <= sameSpot);
        }

        function openPopup(items) {
            closePopup(false);
            selected = items.map(({ mark }) => mark);
            popup = document.createElement('div');
            popup.className = 'leaflet-popup azimuthal-popup';
            popup.innerHTML = '<div class="leaflet-popup-content-wrapper"><div class="leaflet-popup-content"></div></div>'
                + '<div class="leaflet-popup-tip-container"><div class="leaflet-popup-tip"></div></div>'
                + '<a class="leaflet-popup-close-button" role="button" aria-label="Close popup" href="#"><span aria-hidden="true">&#215;</span></a>';
            popup.querySelector('.leaflet-popup-content').innerHTML = selected
                .map(mark => '<div class="azimuthal-popup-item">' + mark.popup() + '</div>').join('');
            popup.querySelector('.leaflet-popup-close-button').addEventListener('click', event => {
                event.preventDefault();
                closePopup();
            });
            popupLayer.appendChild(popup);
            render();
        }

        function closePopup(redraw = true) {
            if (!popup) return;
            popup.remove();
            popup = null;
            selected = null;
            onPopup(null);
            if (redraw) render();
        }

        /**
         * Keep the open popup on its point: above it when there is room, else
         * below; a popup too tall for either side scrolls; it slides sideways
         * to stay inside the map. It closes when its point leaves the map.
         */
        function placePopup() {
            if (!popup) return;
            const item = placed.find(({ mark }) => mark === selected[0]);
            if (!item || item.point[0] < 0 || item.point[0] > width || item.point[1] < 0 || item.point[1] > height) {
                closePopup(false);
                return;
            }
            const [x, y] = item.point;
            const margin = 10;
            const tip = 20;
            const wrapper = popup.querySelector('.leaflet-popup-content-wrapper');
            wrapper.style.maxHeight = '';
            wrapper.style.overflowY = '';
            popup.classList.remove('popup-below');
            const above = y - margin - tip;
            const below = height - y - margin - tip;
            const opensBelow = popup.offsetHeight > above && below > above;
            const room = opensBelow ? below : above;
            if (popup.offsetHeight > room) {
                wrapper.style.maxHeight = Math.max(80, room) + 'px';
                wrapper.style.overflowY = 'auto';
            }
            const boxWidth = popup.offsetWidth;
            const left = Math.min(Math.max(margin, x - boxWidth / 2), Math.max(margin, width - margin - boxWidth));
            popup.style.left = left + 'px';
            popup.querySelector('.leaflet-popup-tip-container').style.left = (x - left) + 'px';
            if (opensBelow) {
                popup.classList.add('popup-below');
                popup.style.top = (y + tip) + 'px';
            } else {
                popup.style.top = (y - tip - popup.offsetHeight) + 'px';
            }
            onPopup(popup);
        }

        // A click on a point opens its popup; elsewhere it closes the open one.
        // d3-zoom swallows the click that ends a drag.
        canvas.addEventListener('click', event => {
            const rect = canvas.getBoundingClientRect();
            const items = marksAt(event.clientX - rect.left, event.clientY - rect.top);
            if (items.length) openPopup(items);
            else closePopup();
        });
        canvas.addEventListener('mousemove', event => {
            const rect = canvas.getBoundingClientRect();
            canvas.classList.toggle('over-point', marksAt(event.clientX - rect.left, event.clientY - rect.top).length > 0);
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') closePopup();
        });
        controls.addEventListener('click', event => {
            const button = event.target.closest('a');
            if (!button) return;
            event.preventDefault();
            const action = button.dataset.zoom;
            if (action === 'reset') selection.transition().duration(300).call(zoom.transform, d3.zoomIdentity);
            else selection.transition().duration(250).call(zoom.scaleBy, action === 'in' ? 2 : 0.5);
        });

        window.addEventListener('resize', () => {
            if (fit()) schedule();
        });

        return {
            draw(newMarks) {
                closePopup(false);
                marks = newMarks;
                if (!width && !fit()) return;
                render();
            }
        };
    }

    window.QsoAzimuthal = { create };
})();
