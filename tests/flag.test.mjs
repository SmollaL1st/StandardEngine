import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom',
});
let cloth, sway, fringe, stand, primitives, Export, color, accent, math, lighting;
try {
    [cloth, sway, fringe, stand, primitives, Export, color, accent, math, lighting] = await Promise.all([
        '/src/cloth/Dome.ts', '/src/cloth/Sway.ts', '/src/scene/Fringe.ts', '/src/scene/Stand.ts', '/src/scene/Primitives.ts',
        '/src/render/Export.ts', '/src/core/color.ts', '/src/ui/accent.ts', '/src/core/math.ts', '/src/render/Lighting.ts',
    ].map(path => server.ssrLoadModule(path)));
} finally { await server.close(); }

const SHAPE = { width: 0.35, folds: 0.5, seed: 5 };
const point = (dome, i, j) => dome.geometry.positions.subarray((j * dome.columns + i) * 3, (j * dome.columns + i) * 3 + 3);
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('the print is not stretched: distances on the front of the dome match distances on the picture', () => {
    for (const aspect of [0.6, 1, 1.5, 2.2]) for (const folds of [0, 0.5, 1]) {
        const dome = new cloth.Dome(aspect, { ...SHAPE, folds }), uv = dome.geometry.uvs, P = dome.geometry.positions, strain = [];
        // Below the gathers at the staff, on the outer layer that faces the viewer.
        for (let j = 60; j < dome.rows - 4; j += 4) for (let i = Math.floor(dome.columns * 0.3); i < dome.columns - 4; i += 4) {
            const a = j * dome.columns + i;
            if (P[a * 3 + 2] < 0) continue;
            for (const q of [a + 4, a + 4 * dome.columns]) {
                const flat = Math.hypot((uv[a * 2] - uv[q * 2]) * dome.width, (uv[a * 2 + 1] - uv[q * 2 + 1]) * dome.height);
                strain.push(Math.abs(distance(P.subarray(a * 3, a * 3 + 3), P.subarray(q * 3, q * 3 + 3)) / flat - 1));
            }
        }
        strain.sort((x, y) => x - y);
        const median = strain[Math.floor(strain.length * 0.5)], p95 = strain[Math.floor(strain.length * 0.95)];
        assert.ok(median < 0.03 && p95 < (folds < 1 ? 0.12 : 0.2), `median ${median}, p95 ${p95} at aspect ${aspect}, folds ${folds}`);
        dome.dispose();
    }
});

test('the diagonal faces the viewer, its corner hangs just above the base and the cloth stays off the staff', () => {
    for (const aspect of [0.5, 1, 1.5, 3]) for (const width of [0, 0.35, 1]) for (const seed of [1, 5, 77]) {
        const dome = new cloth.Dome(aspect, { width, folds: 0.5, seed }), p = dome.geometry.positions;
        assert.ok(p.every(Number.isFinite) && dome.geometry.normals.every(Number.isFinite));
        let low = 0;
        for (let k = 0; k < p.length; k += 3) {
            if (p[k + 1] < p[low + 1]) low = k;
            assert.ok(Math.hypot(p[k], p[k + 2]) > 0.0125, 'cloth inside the staff');
        }
        assert.ok(p[low + 2] > Math.abs(p[low]) * 1.2, `corner not in front at ${aspect}, width ${width}: ${p[low]}, ${p[low + 2]}`);
        const height = stand.APEX + p[low + 1];
        assert.ok(height > 0.2 && height < 0.45, `corner at ${height} m`);
        dome.dispose();
    }
});

test('the printed side faces outwards and outer layers lie outside inner ones', () => {
    const dome = new cloth.Dome(1.5, SHAPE), n = dome.geometry.normals, j = 120;
    let outward = 0, count = 0;
    for (let i = 0; i < dome.columns; i++) {
        const p = point(dome, i, j), k = (j * dome.columns + i) * 3;
        if (n[k] * p[0] + n[k + 2] * p[2] > 0) outward++;
        count++;
    }
    assert.ok(outward / count > 0.97, `outward ${outward / count}`);
    assert.ok(dome.turns > 1.1, `turns ${dome.turns}`);
    // Under a point of the outer layer, at the same angle and height, the inner layer is closer to the staff.
    let pairs = 0;
    const perTurn = dome.columns / dome.turns;
    for (let i = Math.ceil(perTurn * 1.05); i < dome.columns; i += 5) for (let row = 40; row < dome.rows; row += 6) {
        const outer = point(dome, i, row), angle = Math.atan2(outer[2], outer[0]);
        for (let q = 0; q < i - perTurn * 0.7; q++) for (let r = Math.max(1, row - 50); r < dome.rows; r += 1) {
            const inner = point(dome, q, r);
            if (Math.abs(inner[1] - outer[1]) > 0.006 || Math.abs(Math.atan2(inner[2], inner[0]) - angle) > 0.02) continue;
            pairs++;
            assert.ok(Math.hypot(outer[0], outer[2]) > Math.hypot(inner[0], inner[2]) - 0.002, 'layers cross');
        }
    }
    assert.ok(pairs > 50, `pairs ${pairs}`);
    dome.dispose();
});

test('a new arrangement of folds eases in and ends exactly at its rest shape', () => {
    const dome = new cloth.Dome(1.5, SHAPE), next = new cloth.Dome(1.5, { ...SHAPE, seed: 99 }), before = dome.geometry.positions.slice();
    dome.shape({ ...SHAPE, seed: 99 }, true);
    let steps = 0;
    while (dome.advance(1 / 60)) { dome.update(null); if (++steps > 100) break; }
    assert.ok(steps > 20 && steps < 60, `steps ${steps}`);
    const p = dome.geometry.positions, change = Math.max(...Array.from(p, (v, k) => Math.abs(v - before[k])).filter((_, k) => k % 97 === 0));
    assert.ok(change > 0.005);
    assert.ok(p.every((v, k) => Math.abs(v - next.geometry.positions[k]) < 1e-5));
});

const largest = s => { let m = 0; for (let a = 0; a < 1; a += 0.07) for (let d = 0; d <= 1; d += 0.1) { s.at(a, d); m = Math.max(m, ...Array.from(s.sample, Math.abs)); } return m; };

test('cloth lags behind a turn, stays within reach and settles back by itself', () => {
    const s = new sway.Sway();
    let peak = 0;
    for (let i = 0; i < 20; i++) { s.step(1 / 60, 7, 0, 0); peak = Math.max(peak, largest(s)); }
    s.at(0.3, 0.9);
    assert.ok(s.sample[1] > 0.01, 'the hem should trail against the turn');
    assert.ok(peak < 0.4, `peak ${peak}`);
    let t = 0;
    while (!s.calm && t < 900) { s.step(1 / 60, 0, 0, 0); t++; }
    assert.ok(s.calm, 'did not come to rest');
    assert.ok(t < 700, `took ${t / 60} s`);
    assert.equal(largest(s), 0);
});

test('wind keeps the cloth moving smoothly, the apex never moves and still air does nothing', () => {
    const s = new sway.Sway();
    assert.equal(s.step(1 / 60, 0, 0, 0), false);
    for (let i = 0; i < 1200; i++) s.step(1 / 60, 0, 1, 0.5);
    const size = largest(s);
    assert.ok(size > 0.004 && size < 0.35, `amplitude ${size}`);
    s.at(0.4, 0); assert.ok(Math.abs(s.sample[0]) < 0.003);
    let previous = null;
    for (let a = 0; a <= 1.0001; a += 0.002) { s.at(a % 1, 0.8); if (previous !== null) assert.ok(Math.abs(s.sample[0] - previous) < 0.006, 'jump in the field'); previous = s.sample[0]; }
});

test('threads follow the requested density and sit on the free edges only', () => {
    const dome = new cloth.Dome(1.5, SHAPE), style = { visible: true, length: 0.05, density: 1000, color: [1, 1, 1] };
    const f = new fringe.Fringe(dome, style), edge = dome.width * 2 + dome.height;
    assert.ok(Math.abs(f.mesh.threads.count / (edge * 1000) - 1) < 0.03, `threads ${f.mesh.threads.count}`);
    f.configure(dome, { ...style, density: 500 });
    assert.ok(Math.abs(f.mesh.threads.count / (edge * 500) - 1) < 0.03);
    const frames = f.mesh.threads.frames, p = dome.geometry.positions;
    for (let i = 0; i < f.mesh.threads.count; i += 53) {
        const root = frames.subarray(i * 9, i * 9 + 3);
        let near = Infinity;
        for (const k of dome.hem.edge) near = Math.min(near, distance(root, p.subarray(k * 3, k * 3 + 3)));
        assert.ok(near < 0.008, `root ${near} m from the hem`);
        assert.ok(Math.abs(Math.hypot(...frames.subarray(i * 9 + 3, i * 9 + 6)) - 1) < 1e-4);
    }
});

test('creases in turned parts keep the normals of both sides', () => {
    // Regression: both normals at a repeated profile point used to be zero, which rendered the staff black.
    const { normals, positions } = primitives.lathe([[0, 0], [1, 0], [1, 0], [1, 2], [1, 2], [0, 2]], 8);
    for (let k = 0; k < normals.length; k += 3) assert.ok(Math.abs(Math.hypot(normals[k], normals[k + 1], normals[k + 2]) - 1) < 1e-5);
    const side = normals.findIndex((_, k) => k % 3 === 0 && positions[k] > 0.99 && normals[k] > 0.99);
    assert.ok(side >= 0, 'no sideways normal on the wall');
});

test('export crop maps the framed rectangle onto the image and tiles cover it exactly once', () => {
    const rect = { x0: -0.3, x1: 0.5, y0: -0.9, y1: 0.7 }, out = math.transformPoint(Export.cropMatrix(rect), rect.x0, rect.y1, 0);
    assert.ok(Math.abs(out[0] + 1) < 1e-6 && Math.abs(out[1] - 1) < 1e-6);
    const size = Export.outputSize(rect, 1600, 900, 4096);
    assert.equal(Math.max(size.width, size.height), 4096);
    const parts = Export.tiles(2500, 1300, 1024), covered = new Uint8Array(2500 * 1300);
    for (const t of parts) for (let y = t.y; y < t.y + t.height; y++) for (let x = t.x; x < t.x + t.width; x++) covered[y * 2500 + x]++;
    assert.ok(covered.every(c => c === 1));
    // Anime tiles overlap; the grown rectangle keeps the pixel scale.
    const t = parts[1], m = 12, px = (rect.x1 - rect.x0) / 2500, inner = Export.tileRect(rect, 2500, 1300, t);
    const grown = Export.tileRect(rect, 2500, 1300, { x: t.x - m, y: t.y - m, width: t.width + 2 * m, height: t.height + 2 * m });
    assert.ok(Math.abs((inner.x0 - grown.x0) / px - m) < 1e-6 && Math.abs((grown.x1 - inner.x1) / px - m) < 1e-6);
});

test('read-back flips rows and removes premultiplied alpha', () => {
    const source = new Uint8Array([100, 50, 0, 128, 0, 0, 0, 0, 255, 255, 255, 255, 10, 20, 30, 255]), target = new Uint8ClampedArray(16);
    Export.blitTile(source, { x: 0, y: 0, width: 2, height: 2 }, target, 2);
    assert.deepEqual(Array.from(target.slice(0, 8)), [255, 255, 255, 255, 10, 20, 30, 255]);
    assert.deepEqual(Array.from(target.slice(8, 12)), [199, 100, 0, 128]);
    assert.equal(target[15], 0);
});

test('light directions and warmth behave as labelled', () => {
    assert.ok(lighting.lightDirection(-60, 20).x < -0.5 && lighting.lightDirection(0, 20).z > 0.9);
    const [wr, , wb] = color.kelvinToLinear(lighting.warmthToKelvin(1)), [cr, , cb] = color.kelvinToLinear(lighting.warmthToKelvin(-1));
    assert.ok(wr > wb && cb > cr);
    const neutral = color.kelvinToLinear(lighting.warmthToKelvin(0));
    assert.ok(Math.max(...neutral) / Math.min(...neutral) < 1.1, `neutral light is tinted: ${neutral}`);
});

test('the interface takes the main colour of a flag and readable text for it', () => {
    const image = (...colors) => colors.flatMap(([rgb, n]) => Array.from({ length: n }, () => [...rgb, 255]).flat());
    assert.deepEqual(accent.prominentColor(image([[10, 71, 201], 80], [[255, 224, 0], 12])), { color: 'rgb(10 71 201)', text: 'light' });
    assert.equal(accent.prominentColor(image([[255, 162, 0], 60], [[255, 255, 255], 40])).text, 'dark');
    assert.equal(accent.prominentColor(image([[255, 255, 255], 50], [[20, 20, 22], 50])), null);
});
