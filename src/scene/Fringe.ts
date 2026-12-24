import { hash } from '../core/random';
import type { RGB } from '../core/color';
import type { Dome } from '../cloth/Dome';
import { Geometry, Mesh, ThreadSet, material, type GeometryData } from './Mesh';

export interface FringeStyle {
    visible: boolean;
    /** Thread length, m. */
    length: number;
    /** Threads per metre of edge. */
    density: number;
    color: RGB;
}

const RINGS = 7;
const SIDES = 5;
const RADIUS = 0.0006;

/** One thread: `uv.y` runs 0..1 from hem to tip, `uv.x` around it. The vertex shader bends and places it. */
function template(): GeometryData {
    const count = RINGS * (SIDES + 1), uvs = new Float32Array(count * 2), indices: number[] = [];
    for (let r = 0; r < RINGS; r++) for (let i = 0; i <= SIDES; i++) {
        const k = r * (SIDES + 1) + i;
        uvs[k * 2] = i / SIDES; uvs[k * 2 + 1] = r / (RINGS - 1);
        if (r < RINGS - 1 && i < SIDES) indices.push(k, k + 1, k + SIDES + 1, k + 1, k + SIDES + 2, k + SIDES + 1);
    }
    return { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), uvs, indices: Uint32Array.from(indices) };
}

/**
 * Twisted fringe on the free edges. The threads are instances of one template;
 * only the point, direction and normal of the hem under each thread are updated
 * when the cloth moves. Roots are fixed in the cloth, so they never slide.
 */
export class Fringe {
    readonly mesh = new Mesh('fringe', new Geometry(template()), material('cord', [1, 0.77, 0.34], { roughness: 0.42, stripes: [1, 26] }));
    private readonly threads = new ThreadSet();
    private segment = new Int32Array();
    private param = new Float32Array();
    private dome: Dome;
    private density = 0;

    constructor(dome: Dome, style: FringeStyle) {
        this.dome = dome;
        this.mesh.threads = this.threads;
        this.configure(dome, style);
    }

    configure(dome: Dome, style: FringeStyle) {
        const rebuild = dome !== this.dome || style.density !== this.density;
        this.dome = dome; this.density = style.density;
        this.mesh.visible = style.visible;
        this.mesh.material.color = style.color;
        this.mesh.material.thread = [style.length, RADIUS];
        if (rebuild) this.sow();
        this.update();
    }

    private sow() {
        const { along } = this.dome.hem, total = along[along.length - 1], t = this.threads;
        const count = t.count = Math.min(16000, Math.max(0, Math.round(total * this.density)));
        this.segment = new Int32Array(count); this.param = new Float32Array(count);
        t.frames = new Float32Array(count * 9); t.seeds = new Float32Array(count * 4);
        let k = 0;
        for (let i = 0; i < count; i++) {
            // A little irregular spacing; perfectly even threads would read as a comb.
            const distance = (i + 0.5 + (hash(i * 3.7 + 1.1) - 0.5) * 0.45) / count * total;
            while (k < along.length - 2 && along[k + 1] < distance) k++;
            this.segment[i] = k;
            this.param[i] = Math.min(1, Math.max(0, (distance - along[k]) / Math.max(1e-9, along[k + 1] - along[k])));
            t.seeds[i * 4] = 0.93 + 0.09 * hash(i * 1.37 + 0.5);
            t.seeds[i * 4 + 1] = hash(i * 7.11 + 2.3) * 2 - 1;
            t.seeds[i * 4 + 2] = hash(i * 3.91 + 9.7) * 2 - 1;
            t.seeds[i * 4 + 3] = hash(i * 9.13 + 1.9);
        }
        t.layout++;
    }

    update() {
        if (!this.mesh.visible) return;
        const { edge, inner, along } = this.dome.hem, corner = this.dome.width, { positions: p, normals: n } = this.dome.geometry, f = this.threads.frames;
        for (let i = 0; i < this.threads.count; i++) {
            const k = this.segment[i], t = this.param[i], a = edge[k] * 3, b = edge[k + 1] * 3, c = inner[k] * 3, d = inner[k + 1] * 3, o = i * 9;
            let ox = 0, oy = 0, oz = 0;
            for (let m = 0; m < 3; m++) {
                f[o + m] = p[a + m] + (p[b + m] - p[a + m]) * t;
                f[o + 6 + m] = n[a + m] + (n[b + m] - n[a + m]) * t;
            }
            ox = f[o] - (p[c] + (p[d] - p[c]) * t); oy = f[o + 1] - (p[c + 1] + (p[d + 1] - p[c + 1]) * t); oz = f[o + 2] - (p[c + 2] + (p[d + 2] - p[c + 2]) * t);
            // Square to the hem, within the cloth.
            let ex = p[b] - p[a], ey = p[b + 1] - p[a + 1], ez = p[b + 2] - p[a + 2];
            const el = Math.hypot(ex, ey, ez) || 1; ex /= el; ey /= el; ez /= el;
            const s = ox * ex + oy * ey + oz * ez; ox -= ex * s; oy -= ey * s; oz -= ez * s;
            const ol = Math.hypot(ox, oy, oz) || 1;
            // Round the low corner the threads fan out instead of leaving a gap.
            const fan = Math.exp(-(((along[k] + (along[k + 1] - along[k]) * t - corner) / 0.028) ** 2));
            ox = ox / ol * (1 - fan); oy = oy / ol * (1 - fan) - fan; oz = oz / ol * (1 - fan);
            const fl = Math.hypot(ox, oy, oz) || 1;
            f[o + 3] = ox / fl; f[o + 4] = oy / fl; f[o + 5] = oz / fl;
        }
        this.threads.revision++;
    }

    dispose() { this.mesh.geometry.dispose(); }
}
