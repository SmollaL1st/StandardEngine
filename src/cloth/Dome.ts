import { clamp, lerp, radians, smoothstep } from '../core/math';
import { noise1, noise2, rng } from '../core/random';
import { Geometry } from '../scene/Mesh';
import type { Sway } from './Sway';

export interface DomeShape {
    /** 0 is a slim cone, 1 a wide dome. */
    width: number;
    /** 0 is almost smooth, 1 deeply pleated. */
    folds: number;
    /** Chooses one arrangement of folds and wrinkles. */
    seed: number;
}

/** Diagonal of the textile, m. Every aspect ratio is scaled to it, so the standard always looks complete. */
export const DIAGONAL = 1.8;
/** Innermost radius of the cloth around the staff. */
export const CLEARANCE = 0.0165;

const COLUMNS = 420;
const ROWS = 170;
const TABLE = 2048;
/** Pleat depth at mid-height, as a share of the depth at the hem. */
const MIDWAY = 0.8;
/** The belly of the cone uses up a little extra cloth on average. */
const BELLY = 1.07;
const TAU = Math.PI * 2;

/**
 * The dome drape: a flag wound into a cone around its staff.
 *
 * The top hoist corner sits at the top of the staff and every straight line of
 * cloth from that corner (a "ray") keeps its length, so the print is not
 * stretched. The rays circle the staff about 1.4 times; the diagonal of the flag
 * faces the viewer, which puts the middle of the print in front and the lowest
 * corner just above the base. Pleats run along the rays, the seam of the fringe
 * puckers the hem and shallow dents break up the light on the satin.
 *
 * The mesh is a grid of rays (columns) by distance (rows), so the hem is exactly
 * its last row and the top hem its last column.
 * Local frame: the staff axis is x = z = 0, the apex is the origin, +z is the front.
 */
export class Dome {
    readonly width: number;
    readonly height: number;
    readonly geometry = new Geometry();
    readonly columns = COLUMNS + 1;
    readonly rows = ROWS + 1;
    /** Free edge from the bottom of the hoist, round the low corner and up the top hem. */
    readonly hem: { edge: Int32Array; inner: Int32Array; along: Float32Array };
    turns = 0;
    private readonly phi = new Float32Array(COLUMNS + 1);
    private readonly s = new Float32Array(ROWS + 1);
    private rest: Float32Array;
    private from: Float32Array;
    private to: Float32Array;
    /** Per vertex: outward direction (x, z), sway grid coordinates (azimuth, distance). */
    private readonly outward: Float32Array;
    private readonly lattice: Float32Array;
    private morph = 1;

    constructor(aspect: number, shape: DomeShape) {
        const ratio = clamp(aspect, 0.2, 6);
        this.height = DIAGONAL / Math.hypot(ratio, 1);
        this.width = this.height * ratio;
        const n = this.columns * this.rows, W = this.width, H = this.height;
        // Columns are spaced evenly along the hem, with one exactly on the corner.
        const corner = clamp(Math.round(COLUMNS * W / (W + H)), 24, COLUMNS - 24);
        for (let i = 0; i <= COLUMNS; i++) {
            this.phi[i] = i <= corner ? Math.atan2(i / corner * W, H) : Math.atan2(W, H * (1 - (i - corner) / (COLUMNS - corner)));
        }
        // Rows get denser towards the hem, where the seam puckers.
        for (let j = 0; j <= ROWS; j++) { const t = j / ROWS; this.s[j] = 0.5 * t + 0.5 * (1 - (1 - t) ** 1.5); }

        const uvs = new Float32Array(n * 2), indices = new Uint32Array(COLUMNS * ROWS * 6);
        for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= COLUMNS; i++) {
            const k = j * this.columns + i, r = this.s[j] * this.reach(this.phi[i]);
            uvs[k * 2] = r * Math.sin(this.phi[i]) / W; uvs[k * 2 + 1] = 1 - r * Math.cos(this.phi[i]) / H;
        }
        let q = 0;
        for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLUMNS; i++) {
            const a = j * this.columns + i, b = a + 1, c = a + this.columns, d = c + 1;
            indices[q++] = a; indices[q++] = c; indices[q++] = b;
            indices[q++] = b; indices[q++] = c; indices[q++] = d;
        }
        this.geometry.set({
            positions: new Float32Array(n * 3), normals: new Float32Array(n * 3), uvs,
            tangents: new Float32Array(n * 3), ao: new Float32Array(n * 2), indices,
        });
        this.rest = new Float32Array(n * 3); this.from = new Float32Array(n * 3); this.to = new Float32Array(n * 3);
        this.outward = new Float32Array(n * 2); this.lattice = new Float32Array(n * 2);
        this.hem = this.traceHem();
        this.shape(shape, false);
    }

    /** Length of the ray at material angle `phi` (0 = hoist, π/2 = top hem). */
    reach(phi: number) {
        const s = Math.sin(phi), c = Math.cos(phi);
        return Math.min(s > 1e-9 ? this.width / s : Infinity, c > 1e-9 ? this.height / c : Infinity);
    }

    private traceHem() {
        const edge: number[] = [], inner: number[] = [], id = (i: number, j: number) => j * this.columns + i;
        for (let i = 0; i <= COLUMNS; i++) { edge.push(id(i, ROWS)); inner.push(id(i, ROWS - 4)); }
        for (let j = ROWS - 1; j > 4; j--) { edge.push(id(COLUMNS, j)); inner.push(id(COLUMNS - 3, j)); }
        const uv = this.geometry.uvs, along = new Float32Array(edge.length);
        for (let k = 1; k < edge.length; k++) {
            const a = edge[k - 1] * 2, b = edge[k] * 2;
            along[k] = along[k - 1] + Math.hypot((uv[b] - uv[a]) * this.width, (uv[b + 1] - uv[a + 1]) * this.height);
        }
        return { edge: Int32Array.from(edge), inner: Int32Array.from(inner), along };
    }

    /** Computes a new rest shape. With `animate` the cloth eases into it over `advance()` calls. */
    shape(shape: DomeShape, animate: boolean) {
        const random = rng(shape.seed * 7919 + 13), folds = clamp(shape.folds, 0, 1), seed = shape.seed;
        const base = radians(lerp(7, 14.5, clamp(shape.width, 0, 1)));
        const spacing = radians(0.55);

        // Soft pleats around one turn; they repeat every turn so the layers nest.
        const count = 3 + Math.round(folds * 3 + random() * 0.8);
        const pleats = Array.from({ length: count }, (_, k) => ({
            centre: (k + (random() - 0.5) * 0.75) / count * TAU,
            half: Math.PI / count * lerp(0.6, 1.25, random()),
            size: lerp(0.45, 1.15, random()),
        }));
        const profile = new Float64Array(TABLE);
        let mean = 0;
        for (let i = 0; i < TABLE; i++) {
            const a = i / TABLE * TAU;
            for (const p of pleats) {
                const d = Math.abs(((a - p.centre) % TAU + TAU + Math.PI) % TAU - Math.PI) / p.half;
                if (d < 1) profile[i] += p.size * (0.5 + 0.5 * Math.cos(Math.PI * d)) ** 1.25;
            }
            mean += profile[i] / TABLE;
        }
        const pleat = (a: number) => {
            const f = ((a / TAU) % 1 + 1) % 1 * TABLE, i = Math.floor(f) % TABLE, t = f - Math.floor(f);
            return profile[i] * (1 - t) + profile[(i + 1) % TABLE] * t - mean;
        };
        const depth = base * lerp(0.05, 0.62, folds);

        const drift = lerp(-0.16, 0.16, random()), oval = lerp(0.02, 0.07, random()), ovalAt = random() * TAU;
        const leanX = lerp(-0.012, 0.018, random()), leanZ = lerp(0.0, 0.02, random());
        const rough = lerp(0.45, 1.15, folds);

        // Azimuth of every ray, by arc length on the unit sphere: that keeps the print undistorted.
        // Pleats use up cloth and open downwards; their depth at mid-height serves the whole ray.
        const angles: number[] = [0], arcs: number[] = [0], step = TAU / 720;
        let previous = base * BELLY + MIDWAY * depth * pleat(0);
        for (let a = step; arcs[arcs.length - 1] < Math.PI / 2; a += step) {
            const tilt = (base + spacing * a / TAU) * BELLY + MIDWAY * depth * pleat(a);
            arcs.push(arcs[arcs.length - 1] + Math.hypot(tilt - previous, Math.sin(tilt) * (1 + oval * Math.cos(2 * (a - ovalAt))) * step));
            angles.push(a); previous = tilt;
        }
        const azimuthOf = (phi: number) => {
            let lo = 0, hi = arcs.length - 1;
            while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arcs[mid] <= phi) lo = mid; else hi = mid; }
            return lerp(angles[lo], angles[hi], clamp((phi - arcs[lo]) / (arcs[hi] - arcs[lo]), 0, 1));
        };
        this.turns = azimuthOf(Math.PI / 2) / TAU;
        // Bring the diagonal to the front (+z).
        const front = -Math.PI / 2 - azimuthOf(Math.atan2(this.width, this.height));

        const W = this.width, H = this.height, { rest, outward, lattice } = this;
        const target = animate ? this.to : rest;
        for (let i = 0; i <= COLUMNS; i++) {
            const phi = this.phi[i], reach = this.reach(phi), sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
            const wound = azimuthOf(phi), layer = wound / TAU, pleated = depth * pleat(wound);
            // Only the outer turn is seen; the cloth beneath stays calm.
            const surface = smoothstep(this.turns - 1.15, this.turns - 0.95, layer);
            for (let j = 0; j <= ROWS; j++) {
                const r = this.s[j] * reach, x = r / DIAGONAL, k = j * this.columns + i;
                const u = r * sinPhi, v = r * cosPhi;
                // Pleats open downwards; the cone bellies slightly and hangs steeper near the hem.
                const open = lerp(0.3, 1, smoothstep(0.06, 0.85, x));
                const tilt = (base + spacing * layer) * (1 + 0.1 * Math.sin(Math.PI * Math.min(1, x * 0.95)) - 0.04 * x) + pleated * open;
                const azimuth = wound + front + drift * x * x;
                let radius = r * Math.sin(tilt) * (1 + oval * Math.cos(2 * (wound - ovalAt)));
                const hemDistance = Math.min(W - u, H - v, layer > this.turns - 0.5 ? v : 1);
                const nearHem = Math.exp(-Math.max(0, hemDistance) / 0.036);
                const along = H - v < W - u ? u : W + H - v;
                let wrinkle = 0.0095 * smoothstep(0.12, 0.7, x) * noise2(phi * 7.5 + x * 1.4, r * 2.1, seed);
                wrinkle += 0.0034 * smoothstep(0.1, 0.45, x) * noise2(phi * 19 - r * 2.6, r * 4.6, seed + 3);
                wrinkle += 0.0026 * smoothstep(0.02, 0.14, x) * (1 - smoothstep(0.3, 0.66, x)) * noise1(phi * 26, seed + 5);
                wrinkle += 0.0017 * nearHem * Math.sin(along * 104 + 2.6 * noise1(along * 8, seed + 7)) * (0.6 + 0.4 * noise1(along * 3.1, seed + 8));
                wrinkle += 0.007 * nearHem * noise1(along * 5.2, seed + 11);
                radius += wrinkle * rough * lerp(0.15, 1, surface);
                // Near the top the cone is narrower than the staff: the cloth gathers round it.
                const clearance = CLEARANCE + 0.0016 * layer;
                radius = Math.sqrt(Math.max(0, radius) ** 2 + clearance * clearance);
                const cx = Math.cos(azimuth), cz = -Math.sin(azimuth), y = -r * Math.cos(tilt);
                target[k * 3] = cx * radius - leanX * y; target[k * 3 + 1] = y; target[k * 3 + 2] = cz * radius - leanZ * y;
                outward[k * 2] = cx; outward[k * 2 + 1] = cz;
                lattice[k * 2] = ((azimuth / TAU) % 1 + 1) % 1; lattice[k * 2 + 1] = x;
            }
        }
        if (animate) { this.from.set(rest); this.morph = 0; } else this.morph = 1;
        this.update(null);
        this.occlusion();
    }

    get morphing() { return this.morph < 1; }

    /** Moves the cloth between two shapes; returns true while it is still changing. */
    advance(dt: number) {
        if (this.morph >= 1) return false;
        this.morph = Math.min(1, this.morph + dt / 0.65);
        const t = this.morph * this.morph * (3 - 2 * this.morph), { rest, from, to } = this;
        for (let i = 0; i < rest.length; i++) rest[i] = from[i] + (to[i] - from[i]) * t;
        if (this.morph >= 1) { this.update(null); this.occlusion(); }
        return true;
    }

    /** Writes the surface: the rest shape moved by the sway field, then normals and thread directions. */
    update(sway: Sway | null) {
        const p = this.geometry.positions, rest = this.rest;
        if (!sway || sway.calm) p.set(rest);
        else {
            const { outward, lattice } = this, d = sway.sample;
            for (let k = 0, n = p.length / 3; k < n; k++) {
                sway.at(lattice[k * 2], lattice[k * 2 + 1]);
                const cx = outward[k * 2], cz = outward[k * 2 + 1], o = k * 3;
                let x = rest[o] + cx * d[0] - cz * d[1], z = rest[o + 2] + cz * d[0] + cx * d[1];
                const r = Math.hypot(x, z);
                if (r < CLEARANCE) { const s = CLEARANCE / Math.max(r, 1e-6); x *= s; z *= s; }
                p[o] = x; p[o + 1] = rest[o + 1] + d[2]; p[o + 2] = z;
            }
        }
        this.frames();
        this.geometry.touch();
    }

    private frames() {
        const { positions: p, normals: n, uvs } = this.geometry, t = this.geometry.tangents!, c = this.columns;
        for (let j = 0; j <= ROWS; j++) {
            const up = Math.max(0, j - 1), down = Math.min(ROWS, j + 1);
            for (let i = 0; i <= COLUMNS; i++) {
                const l = j * c + Math.max(0, i - 1), r = j * c + Math.min(COLUMNS, i + 1), a = up * c + i, b = down * c + i;
                const ix = p[r * 3] - p[l * 3], iy = p[r * 3 + 1] - p[l * 3 + 1], iz = p[r * 3 + 2] - p[l * 3 + 2];
                const jx = p[b * 3] - p[a * 3], jy = p[b * 3 + 1] - p[a * 3 + 1], jz = p[b * 3 + 2] - p[a * 3 + 2];
                // The printed side: down the ray × towards the top hem faces outwards.
                let nx = jy * iz - jz * iy, ny = jz * ix - jx * iz, nz = jx * iy - jy * ix;
                const nl = Math.hypot(nx, ny, nz) || 1, o = (j * c + i) * 3;
                nx /= nl; ny /= nl; nz /= nl;
                n[o] = nx; n[o + 1] = ny; n[o + 2] = nz;
                // Direction of the threads that run along the top hem (∂P/∂u).
                const vi = uvs[r * 2 + 1] - uvs[l * 2 + 1], vj = uvs[b * 2 + 1] - uvs[a * 2 + 1];
                const tx = ix * vj - jx * vi, ty = iy * vj - jy * vi, tz = iz * vj - jz * vi, tl = Math.hypot(tx, ty, tz) || 1;
                t[o] = tx / tl; t[o + 1] = ty / tl; t[o + 2] = tz / tl;
            }
        }
    }

    /** Fast occlusion for the moving preview; the still image traces it properly. */
    private occlusion() {
        const { positions: p, normals: n } = this.geometry, ao = this.geometry.ao!, c = this.columns, step = 9;
        const outer = azimuthLimit(this.phi, this.turns);
        for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= COLUMNS; i++) {
            const k = j * c + i, l = j * c + Math.max(0, i - step), r = j * c + Math.min(COLUMNS, i + step);
            const lx = (p[l * 3] + p[r * 3]) / 2 - p[k * 3], ly = (p[l * 3 + 1] + p[r * 3 + 1]) / 2 - p[k * 3 + 1], lz = (p[l * 3 + 2] + p[r * 3 + 2]) / 2 - p[k * 3 + 2];
            const span = Math.hypot(p[r * 3] - p[l * 3], p[r * 3 + 1] - p[l * 3 + 1], p[r * 3 + 2] - p[l * 3 + 2]) || 1;
            const hollow = (lx * n[k * 3] + ly * n[k * 3 + 1] + lz * n[k * 3 + 2]) / span;
            ao[k * 2] = clamp(hollow * 2.2, 0, 0.6) + (i < outer ? 0.45 : 0);
            ao[k * 2 + 1] = 0.55;
        }
    }

    /** Point of the outer layer at an azimuth (0..1) and a distance from the apex, for fittings laid on the cloth. */
    outerPoint(azimuth: number, distance: number): [number, number, number] {
        const p = this.geometry.positions, first = azimuthLimit(this.phi, this.turns);
        let best = first * 3, error = Infinity;
        for (let i = first; i <= COLUMNS; i++) {
            const reach = this.reach(this.phi[i]);
            let j = 0;
            while (j < ROWS && this.s[j] * reach < distance) j++;
            const k = j * this.columns + i, e = Math.abs((this.lattice[k * 2] - azimuth + 1.5) % 1 - 0.5);
            if (e < error) { error = e; best = k * 3; }
        }
        return [p[best], p[best + 1], p[best + 2]];
    }

    dispose() { this.geometry.dispose(); }
}

/** First column that belongs to the outer turn. */
function azimuthLimit(phi: Float32Array, turns: number) {
    const inner = Math.max(0, 1 - 1 / Math.max(1, turns)) * Math.PI / 2;
    const i = phi.findIndex(p => p >= inner);
    return i < 0 ? 0 : i;
}
