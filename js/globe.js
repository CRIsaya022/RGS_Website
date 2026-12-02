// ===== GLOBE =====
// A slowly rotating, translucent dotted globe with a marker for Tanzania and
// for each university where a scholar studies. It sits behind the home hero
// and inside the stats card on the achievements page (which also shows the
// university names: data-labels="true").
// To add a university, add a line to PLACES below.
function initGlobe(stage) {
    const canvas = stage.querySelector('canvas');
    const land = window.RGS_GLOBE_LAND;
    if (!canvas || !land || !canvas.getContext) return;
    const showLabels = stage.dataset.labels === 'true';

    const ctx = canvas.getContext('2d');
    const RAD = Math.PI / 180;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const HOME = { lat: -6.79, lon: 39.21 }; // Dar es Salaam, Tanzania
    const PLACES = [
        { name: 'NYU Abu Dhabi', lat: 24.52, lon: 54.43, side: 1 },
        { name: 'Koç', lat: 41.21, lon: 29.07, side: 1 },
        { name: 'UCL', lat: 51.52, lon: -0.13, side: -1 },
        { name: 'Tufts', lat: 42.41, lon: -71.12, side: 1 },
        { name: 'Alfred', lat: 42.25, lon: -77.79, side: -1 },
        { name: 'Minerva', lat: 37.79, lon: -122.41, side: -1 }
    ];

    const WHITE = '255, 255, 255';
    const GREEN = '25, 114, 58'; // --primary-color

    const DEFAULT_LAT = 16;        // resting tilt, keeps Europe and Tanzania in view
    const ROTATION_SPEED = 4;      // degrees per second
    const RESUME_AFTER_DRAG = 2.5; // seconds

    // ----- geometry helpers -----
    function toVector(lat, lon) {
        const phi = lat * RAD, lambda = lon * RAD;
        return [Math.cos(phi) * Math.sin(lambda), Math.sin(phi), Math.cos(phi) * Math.cos(lambda)];
    }

    function slerp(a, b, t) {
        const dot = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
        const omega = Math.acos(dot);
        if (omega < 1e-6) return a.slice();
        const s = Math.sin(omega);
        const ka = Math.sin((1 - t) * omega) / s, kb = Math.sin(t * omega) / s;
        return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb];
    }

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const easeInOut = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
    const easeOut = t => 1 - Math.pow(1 - t, 3);

    // ----- land dots -----
    const dots = (function decodeLand() {
        const out = [];
        land.rows.forEach((row, rowIndex) => {
            if (!row) return;
            const [countText, hex] = row.split(':');
            const count = parseInt(countText, 10);
            const lat = -90 + land.step * (rowIndex + 0.5);
            const offset = rowIndex % 2 ? 0.5 : 0;
            for (let k = 0; k < count; k++) {
                const nibble = parseInt(hex[k >> 2], 16);
                if (nibble & (8 >> (k & 3))) {
                    const v = toVector(lat, -180 + 360 * (k + offset) / count);
                    out.push(v[0], v[1], v[2]);
                }
            }
        });
        return new Float32Array(out);
    })();

    // ----- places -----
    const home = toVector(HOME.lat, HOME.lon);
    const ARC_STEPS = 56;
    const places = PLACES.map((place, index) => {
        const vector = toVector(place.lat, place.lon);
        const angle = Math.acos(clamp(home[0] * vector[0] + home[1] * vector[1] + home[2] * vector[2], -1, 1));
        const lift = 0.08 + 0.2 * (angle / Math.PI);
        const arc = [];
        for (let i = 0; i <= ARC_STEPS; i++) {
            const t = i / ARC_STEPS;
            const p = slerp(home, vector, t);
            const altitude = 1 + lift * Math.sin(Math.PI * t);
            arc.push([p[0] * altitude, p[1] * altitude, p[2] * altitude]);
        }
        return { index, vector, arc, name: place.name, side: place.side };
    });

    // ----- state -----
    let size = 0, radius = 0, cx = 0, cy = 0, dpr = 1;
    let lon0 = 30, lat0 = DEFAULT_LAT;
    let dragging = false;
    let resumeAt = 0;
    let autoSpeed = 0;
    let startTime = null, lastTime = null;
    let running = false, visible = true, frame = null;
    let sinLon = 0, cosLon = 1, sinLat = 0, cosLat = 1;

    function project(v) {
        // rotate around the vertical axis, then tilt
        const x = v[0] * cosLon - v[2] * sinLon;
        const z1 = v[0] * sinLon + v[2] * cosLon;
        const y = v[1] * cosLat - z1 * sinLat;
        const z = v[1] * sinLat + z1 * cosLat;
        return [cx + x * radius, cy - y * radius, z, x, y];
    }

    function resize() {
        const box = stage.getBoundingClientRect();
        size = Math.round(box.width);
        if (!size) return;
        // the canvas is large, so cap the pixel density to keep it light
        dpr = Math.min(window.devicePixelRatio || 1, size > 800 ? 1.5 : 2);
        canvas.width = Math.round(size * dpr);
        canvas.height = Math.round(size * dpr);
        radius = size * 0.385; // leaves room for routes that rise above the surface
        cx = size / 2;
        cy = size / 2;
        // resizing clears the canvas, so repaint straight away to avoid a blank frame
        draw(lastTime === null ? performance.now() : lastTime);
    }

    // ----- drawing -----
    function drawSphere() {
        // a faint glassy body: brighter where the light falls, clear toward the edge
        const body = ctx.createRadialGradient(cx - radius * 0.38, cy - radius * 0.45, radius * 0.05, cx, cy, radius);
        body.addColorStop(0, `rgba(${WHITE}, 0.17)`);
        body.addColorStop(0.6, `rgba(${WHITE}, 0.09)`);
        body.addColorStop(1, `rgba(${WHITE}, 0.04)`);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = body;
        ctx.fill();

        const rim = ctx.createRadialGradient(cx, cy, radius * 0.8, cx, cy, radius);
        rim.addColorStop(0, `rgba(${WHITE}, 0)`);
        rim.addColorStop(1, `rgba(${WHITE}, 0.14)`);
        ctx.fillStyle = rim;
        ctx.fill();

        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(${WHITE}, 0.42)`;
        ctx.stroke();
    }

    function drawDots(reveal) {
        const base = Math.max(0.9, radius * 0.0058);
        // four depth bands so dots fade and shrink toward the edge
        const bands = [[], [], [], []];
        for (let i = 0; i < dots.length; i += 3) {
            const x = dots[i] * cosLon - dots[i + 2] * sinLon;
            const z1 = dots[i] * sinLon + dots[i + 2] * cosLon;
            const z = dots[i + 1] * sinLat + z1 * cosLat;
            if (z <= 0.02) continue;
            const y = dots[i + 1] * cosLat - z1 * sinLat;
            const band = z > 0.6 ? 0 : z > 0.35 ? 1 : z > 0.16 ? 2 : 3;
            bands[band].push(cx + x * radius, cy - y * radius, base * (0.5 + 0.5 * z));
        }
        const alphas = [0.46, 0.35, 0.23, 0.11];
        bands.forEach((band, b) => {
            ctx.beginPath();
            for (let i = 0; i < band.length; i += 3) {
                ctx.moveTo(band[i] + band[i + 2], band[i + 1]);
                ctx.arc(band[i], band[i + 1], band[i + 2], 0, Math.PI * 2);
            }
            ctx.fillStyle = `rgba(${WHITE}, ${alphas[b] * reveal})`;
            ctx.fill();
        });
    }

    // Strokes the part of a route between fractions `from` and `to`, skipping
    // points hidden behind the globe.
    function strokeArc(place, from, to, style, width) {
        if (to <= from) return;
        const first = Math.floor(from * ARC_STEPS), last = Math.ceil(to * ARC_STEPS);
        let drawing = false;
        ctx.beginPath();
        for (let i = first; i <= last; i++) {
            const p = project(place.arc[i]);
            const shown = p[2] > 0 || Math.hypot(p[3], p[4]) > 1;
            if (!shown) { drawing = false; continue; }
            if (drawing) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
            drawing = true;
        }
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
    }

    function drawMarker(p, scale, alpha, ring, isHome) {
        const core = (isHome ? 5.5 : 4.5) * (radius < 190 ? 0.8 : 1) * scale;
        if (ring > 0 && ring < 1) {
            ctx.beginPath();
            ctx.arc(p[0], p[1], core + 16 * easeOut(ring), 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${WHITE}, ${0.7 * (1 - ring) * alpha})`;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(p[0], p[1], core + 2.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgb(${WHITE})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p[0], p[1], core, 0, Math.PI * 2);
        ctx.fillStyle = `rgb(${GREEN})`;
        ctx.fill();
        if (isHome) {
            ctx.beginPath();
            ctx.arc(p[0], p[1], core + 7, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${WHITE}, 0.7)`;
            ctx.lineWidth = 1.25;
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
    }

    // Names beside the pins (achievements card only). A name that would run
    // into one already placed tries the other side, then is left out.
    function drawLabels(labels) {
        if (!showLabels || radius < 140) return;
        ctx.font = `600 ${radius < 200 ? 11.5 : 12.5}px Montserrat, "Open Sans", sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        const placed = [];
        const boxFor = (label, side) => {
            const width = ctx.measureText(label.text).width;
            const left = side > 0 ? label.x + 12 : label.x - 12 - width;
            return { left, top: label.y - 9, width, height: 18 };
        };
        const clash = box => box.left < 4 || box.left + box.width > size - 4 || placed.some(p =>
            box.left < p.left + p.width + 6 && p.left < box.left + box.width + 6 &&
            box.top < p.top + p.height + 2 && p.top < box.top + box.height + 2);

        labels.sort((a, b) => b.depth - a.depth).forEach(label => {
            let box = boxFor(label, label.side);
            if (clash(box)) {
                box = boxFor(label, -label.side);
                if (clash(box)) return;
            }
            placed.push(box);
            ctx.globalAlpha = label.alpha;
            ctx.shadowColor = 'rgba(8, 50, 25, 0.55)';
            ctx.shadowBlur = 4;
            ctx.shadowOffsetY = 1;
            ctx.fillStyle = `rgb(${WHITE})`;
            ctx.fillText(label.text, box.left, label.y + 0.5);
        });
        ctx.globalAlpha = 1;
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
    }

    function draw(now) {
        if (!size) return;
        const still = reducedMotion.matches;
        const elapsed = still || startTime === null ? 1e6 : (now - startTime) / 1000;

        sinLon = Math.sin(lon0 * RAD); cosLon = Math.cos(lon0 * RAD);
        sinLat = Math.sin(lat0 * RAD); cosLat = Math.cos(lat0 * RAD);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size, size);

        drawSphere();
        drawDots(still ? 1 : easeOut(clamp(elapsed / 0.9, 0, 1)));

        const labels = [];

        places.forEach(place => {
            // routes draw outward from Tanzania one after another on arrival
            const reveal = still ? 1 : easeInOut(clamp((elapsed - 0.5 - place.index * 0.22) / 1.1, 0, 1));
            strokeArc(place, 0, reveal, `rgba(${WHITE}, 0.38)`, 1.25);

            // a pulse travels each route in turn, then rings the marker
            let ring = 0;
            if (!still && reveal === 1) {
                const cycle = ((elapsed - place.index * 0.9) % 6 + 6) % 6;
                if (cycle < 1.8) {
                    const head = easeInOut(cycle / 1.8);
                    strokeArc(place, Math.max(0, head - 0.2), head, `rgba(${WHITE}, 0.4)`, 1.75);
                    strokeArc(place, Math.max(0, head - 0.07), head, `rgba(${WHITE}, 1)`, 2.25);
                } else {
                    ring = (cycle - 1.8) / 1.0;
                }
            }

            const p = project(place.vector);
            if (p[2] > 0.04 && reveal > 0.98) {
                const alpha = clamp((p[2] - 0.04) / 0.22, 0, 1);
                const pop = still ? 1 : easeOut(clamp((elapsed - 1.5 - place.index * 0.22) / 0.4, 0, 1));
                drawMarker(p, pop, alpha, ring, false);
                if (pop > 0.5) labels.push({ text: place.name, x: p[0], y: p[1], side: place.side, alpha, depth: p[2] });
            }
        });

        const h = project(home);
        if (h[2] > 0.04) {
            const alpha = clamp((h[2] - 0.04) / 0.22, 0, 1);
            drawMarker(h, 1, alpha, 0, true);
            labels.push({ text: 'Tanzania', x: h[0] + 6, y: h[1], side: 1, alpha, depth: 2 });
        }

        drawLabels(labels);
    }

    // ----- animation loop -----
    function tick(now) {
        frame = null;
        if (startTime === null) startTime = now;
        const dt = Math.min(0.05, lastTime === null ? 0 : (now - lastTime) / 1000);
        lastTime = now;

        if (!dragging && now >= resumeAt) {
            if (!reducedMotion.matches) {
                // ease back up to cruising speed after a drag
                autoSpeed += (ROTATION_SPEED - autoSpeed) * (1 - Math.exp(-dt * 1.5));
                lon0 -= autoSpeed * dt;
            }
            lat0 += (DEFAULT_LAT - lat0) * (1 - Math.exp(-dt * 1.2));
        }

        draw(now);
        if (running) frame = requestAnimationFrame(tick);
    }

    function start() {
        if (running || !visible || document.hidden) return;
        running = true;
        lastTime = null;
        frame = requestAnimationFrame(tick);
    }

    function stop() {
        running = false;
        if (frame) cancelAnimationFrame(frame);
        frame = null;
    }

    // ----- drag to spin -----
    let drag = null;

    canvas.addEventListener('pointerdown', event => {
        drag = { x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch' };
        canvas.setPointerCapture(event.pointerId);
    });

    canvas.addEventListener('pointermove', event => {
        if (!drag) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (!dragging && Math.hypot(dx, dy) < 4) return;
        dragging = true;
        canvas.style.cursor = 'grabbing';
        lon0 -= (dx / radius) / RAD;
        // on touch, vertical movement is left to page scrolling
        if (!drag.touch) lat0 = clamp(lat0 + (dy / radius) / RAD, -30, 60);
        drag.x = event.clientX;
        drag.y = event.clientY;
    });

    function endDrag() {
        if (dragging) {
            autoSpeed = 0;
            resumeAt = performance.now() + RESUME_AFTER_DRAG * 1000;
        }
        drag = null;
        dragging = false;
        canvas.style.cursor = '';
    }

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // ----- lifecycle -----
    if ('ResizeObserver' in window) {
        new ResizeObserver(resize).observe(stage);
    } else {
        window.addEventListener('resize', resize);
    }

    if ('IntersectionObserver' in window) {
        new IntersectionObserver(entries => {
            visible = entries[0].isIntersecting;
            if (visible) start(); else stop();
        }).observe(stage);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stop(); else start();
    });

    resize();
    start();
}

document.querySelectorAll('.home-globe, .stats-globe').forEach(initGlobe);
