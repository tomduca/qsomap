/**
 * Azimuthal equidistant QSO map, centred on the station's QTH. Loaded by
 * js/map.js only when a map page is opened with ?proj=az, after d3-array,
 * d3-geo and topojson-client.
 *
 * In this projection every straight line from the centre is the short-path
 * great circle to that point, its angle is the beam heading and its length
 * the true distance. The whole world fits a circle whose edge is the
 * antipode of the QTH.
 *
 * This first stage is a picture: it fills the window, redraws when it
 * resizes, and has no zoom or popups. map.js turns the log into "marks"
 * ({position [lat, lon], color, radius, hollow, dashed, casing, lineOpacity,
 * data}); data is kept for a later stage that adds popups.
 */
(() => {
    const earthRadiusKm = 6371;
    const ringStepKm = 5000;
    const style = {
        outside: '#dfe7ea',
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
     * Returns { draw(marks) }.
     */
    function create(container, { qth, label, land }) {
        const canvas = document.createElement('canvas');
        canvas.className = 'azimuthal-canvas';
        container.classList.add('azimuthal');
        container.appendChild(canvas);

        const landShape = topojson.feature(land, land.objects.land);
        const graticule = d3.geoGraticule10();
        const projection = d3.geoAzimuthalEquidistant()
            .rotate([-qth[1], -qth[0]])
            .precision(0.3);
        let marks = [];

        function render() {
            const width = container.clientWidth;
            const height = container.clientHeight;
            if (!width || !height) return;
            const ratio = window.devicePixelRatio || 1;
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
            canvas.style.width = width + 'px';
            canvas.style.height = height + 'px';
            const context = canvas.getContext('2d');
            context.setTransform(ratio, 0, 0, ratio, 0, 0);
            context.clearRect(0, 0, width, height);

            // Room around the circle for the heading labels.
            const margin = 30;
            projection.fitExtent([[margin, margin], [width - margin, height - margin]], { type: 'Sphere' });
            const [cx, cy] = projection.translate();
            // Distance on the map is scale × angle in radians: the antipode is at π.
            const kmToPx = projection.scale() / earthRadiusKm;
            const radius = projection.scale() * Math.PI;
            const path = d3.geoPath(projection, context);

            context.beginPath();
            path({ type: 'Sphere' });
            context.fillStyle = style.ocean;
            context.fill();

            context.beginPath();
            path(graticule);
            context.strokeStyle = style.graticule;
            context.lineWidth = 0.5;
            context.stroke();

            context.beginPath();
            path(landShape);
            context.fillStyle = style.land;
            context.fill();
            context.strokeStyle = style.coast;
            context.lineWidth = 0.5;
            context.stroke();

            drawGrid(context, cx, cy, radius, kmToPx);
            drawMarks(context, projection, cx, cy);
            drawLabels(context, cx, cy, radius, kmToPx);
            drawQth(context, cx, cy);
        }

        /** Distance rings and heading lines every 30°. */
        function drawGrid(context, cx, cy, radius, kmToPx) {
            context.save();
            context.strokeStyle = style.grid;
            context.lineWidth = 0.8;
            context.setLineDash([4, 4]);
            for (let km = ringStepKm; km * kmToPx < radius - 2; km += ringStepKm) {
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
        function drawLabels(context, cx, cy, radius, kmToPx) {
            context.save();
            context.fillStyle = style.text;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            const cardinal = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
            for (let heading = 0; heading < 360; heading += 30) {
                const angle = heading * Math.PI / 180;
                const distance = radius + 15;
                context.font = (cardinal[heading] ? 'bold 13px ' : '12px ') + '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
                context.fillText(cardinal[heading] || heading + '°', cx + distance * Math.sin(angle), cy - distance * Math.cos(angle));
            }

            context.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
            context.fillStyle = style.mutedText;
            context.textAlign = 'left';
            context.textBaseline = 'bottom';
            context.lineWidth = 3;
            context.strokeStyle = 'rgba(255, 255, 255, 0.8)';
            for (let km = ringStepKm; km * kmToPx < radius - 2; km += ringStepKm) {
                const text = km.toLocaleString('en-US') + ' km';
                context.strokeText(text, cx + 4, cy - km * kmToPx - 2);
                context.fillText(text, cx + 4, cy - km * kmToPx - 2);
            }
            context.restore();
        }

        /** Paths first, points on top. */
        function drawMarks(context, projection, cx, cy) {
            const placed = marks
                .map(mark => ({ mark, point: projection([mark.position[1], mark.position[0]]) }))
                .filter(({ point }) => point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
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
                context.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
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

        let pending = false;
        window.addEventListener('resize', () => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => {
                pending = false;
                render();
            });
        });

        return {
            draw(newMarks) {
                marks = newMarks;
                render();
            }
        };
    }

    window.QsoAzimuthal = { create };
})();
