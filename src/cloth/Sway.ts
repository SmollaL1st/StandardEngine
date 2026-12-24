import { clamp } from '../core/math';
import { noise2 } from '../core/random';
import { DIAGONAL } from './Dome';

const AROUND = 32;
const DOWN = 12;
const STEP = 1 / 120;
const TAU = Math.PI * 2;

/**
 * Motion of the hanging cloth as small displacements from its rest shape.
 *
 * A lattice around and down the dome behaves like a ring of coupled pendulums:
 * gravity pulls each point back (stiffer near the top, since ω² = g / r), the
 * neighbours carry waves through the cloth, air and wind push on it, and turning
 * the staff drags it along late. Whatever happens, it settles back into the
 * rest shape, so the drape never tangles. Every layer of the cone samples the
 * same field and therefore moves together.
 */
export class Sway {
    /** Result of the last `at()`: outward, sideways (against the winding) and upward displacement, m. */
    readonly sample = new Float32Array(3);
    calm = true;
    private readonly out = new Float32Array(AROUND * (DOWN + 1));
    private readonly side = new Float32Array(AROUND * (DOWN + 1));
    private readonly outV = new Float32Array(AROUND * (DOWN + 1));
    private readonly sideV = new Float32Array(AROUND * (DOWN + 1));
    private time = 0;
    private pending = 0;
    private spin = 0;

    /** Advances by `dt`. `spin` is the turning speed of the staff, rad/s; wind is 0..1 from `windAngle`. */
    step(dt: number, spin: number, wind: number, windAngle: number) {
        if (this.calm && wind <= 0 && Math.abs(spin) < 1e-4 && Math.abs(this.spin) < 1e-4) { this.spin = spin; return false; }
        this.calm = false;
        this.pending = Math.min(this.pending + dt, STEP * 12);
        const steps = Math.floor(this.pending / STEP + 1e-9);
        if (!steps) return true;
        this.pending -= steps * STEP;
        const before = this.spin, acceleration = clamp((spin - before) / (steps * STEP), -60, 60);
        for (let s = 0; s < steps; s++) this.substep(before + (spin - before) * (s + 1) / steps, acceleration, wind, windAngle);
        this.spin = spin;
        if (wind <= 0 && Math.abs(spin) < 1e-4) {
            let energy = 0;
            for (let k = 0; k < this.out.length; k++) {
                energy = Math.max(energy, Math.abs(this.out[k]), Math.abs(this.side[k]), Math.abs(this.outV[k]) * 0.2, Math.abs(this.sideV[k]) * 0.2);
            }
            if (energy < 0.0007) this.reset();
        }
        return true;
    }

    private substep(spin: number, acceleration: number, wind: number, windAngle: number) {
        const { out, side, outV, sideV } = this, h = STEP, t = this.time += h;
        const gust = wind * wind * (3.4 + 1.5 * Math.sin(t * 0.83) + 1.0 * Math.sin(t * 1.91 + 1.3)) + wind * 0.9;
        for (let j = 1; j <= DOWN; j++) {
            const r = j / DOWN * DIAGONAL, stiffness = 9.81 / r + 5, radius = r * 0.16;
            const damping = 1.5 + 0.9 / r;
            for (let i = 0; i < AROUND; i++) {
                const k = j * AROUND + i, l = j * AROUND + (i + AROUND - 1) % AROUND, q = j * AROUND + (i + 1) % AROUND;
                const above = k - AROUND, below = j < DOWN ? k + AROUND : above;
                const a = i / AROUND * TAU, facing = Math.cos(a - windAngle);
                // The windward side presses on the cone, the lee side billows; ripples travel downwards.
                const ripple = noise2(i / AROUND * 7, r * 2.4 - t * 2.1, 3) + 0.6 * noise2(i / AROUND * 15, r * 4.2 - t * 3.7, 8);
                const push = gust * (facing * (facing < 0 ? 0.3 : 0.75) + 0.62 * ripple);
                const shove = gust * (0.45 * Math.sin(a - windAngle) + 0.4 * noise2(r * 1.7 - t * 1.6, i / AROUND * 5, 21));
                const ao = -stiffness * out[k] + 150 * (out[l] + out[q] - 2 * out[k]) + 95 * (out[above] + out[below] - 2 * out[k])
                    - damping * outV[k] + push + spin * spin * radius * 0.6 - spin * sideV[k];
                const as = -stiffness * side[k] + 60 * (side[l] + side[q] - 2 * side[k]) + 95 * (side[above] + side[below] - 2 * side[k])
                    - damping * sideV[k] + shove + acceleration * radius * 0.9 + spin * outV[k];
                outV[k] += ao * h; sideV[k] += as * h;
            }
        }
        for (let j = 1; j <= DOWN; j++) {
            const r = j / DOWN * DIAGONAL, limitOut = r * 0.16, limitIn = r * 0.055, limitSide = r * 0.2;
            for (let i = 0; i < AROUND; i++) {
                const k = j * AROUND + i;
                out[k] += outV[k] * h; side[k] += sideV[k] * h;
                // The staff and the inner layers are in the way: the cloth cannot sink far inwards.
                if (out[k] > limitOut || out[k] < -limitIn) { out[k] = clamp(out[k], -limitIn, limitOut); outV[k] *= -0.1; }
                if (Math.abs(side[k]) > limitSide) { side[k] = clamp(side[k], -limitSide, limitSide); sideV[k] *= -0.1; }
            }
        }
    }

    /** Small push, as if someone brushed past; used when the folds are rearranged. */
    nudge(strength: number) {
        this.calm = false;
        for (let j = 1; j <= DOWN; j++) for (let i = 0; i < AROUND; i++) {
            const k = j * AROUND + i, r = j / DOWN;
            this.outV[k] += strength * r * noise2(i / AROUND * 5, r * 3, 40);
            this.sideV[k] += strength * r * 0.7 * noise2(i / AROUND * 4, r * 2, 41);
        }
    }

    /**
     * Displacement at azimuth 0..1 (periodic) and distance 0..1 of the diagonal.
     * Quadratic B-spline over 3 × 3 points: smooth slopes, so the lattice never shows in the highlights.
     */
    at(azimuth: number, distance: number) {
        const x = azimuth * AROUND, y = Math.min(distance, 1) * DOWN, i = Math.round(x), j = Math.min(DOWN, Math.round(y));
        const fx = x - i, fy = y - j, x0 = 0.5 * (0.5 - fx) ** 2, x2 = 0.5 * (0.5 + fx) ** 2, x1 = 1 - x0 - x2;
        const y0 = 0.5 * (0.5 - fy) ** 2, y2 = 0.5 * (0.5 + fy) ** 2, y1 = 1 - y0 - y2;
        const a = (i + AROUND - 1) % AROUND, b = i % AROUND, c = (i + 1) % AROUND, { out, side, sample } = this;
        const u = Math.max(0, j - 1) * AROUND, v = j * AROUND, w = Math.min(DOWN, j + 1) * AROUND;
        const o = y0 * (x0 * out[u + a] + x1 * out[u + b] + x2 * out[u + c]) + y1 * (x0 * out[v + a] + x1 * out[v + b] + x2 * out[v + c])
            + y2 * (x0 * out[w + a] + x1 * out[w + b] + x2 * out[w + c]);
        const s = y0 * (x0 * side[u + a] + x1 * side[u + b] + x2 * side[u + c]) + y1 * (x0 * side[v + a] + x1 * side[v + b] + x2 * side[v + c])
            + y2 * (x0 * side[w + a] + x1 * side[w + b] + x2 * side[w + c]);
        // Swinging sideways lifts the hem, as on any pendulum.
        sample[0] = o; sample[1] = s; sample[2] = (o * o + s * s) / (2 * Math.max(0.15, distance * DIAGONAL));
    }

    reset() {
        this.out.fill(0); this.side.fill(0); this.outV.fill(0); this.sideV.fill(0);
        this.calm = true; this.pending = 0;
    }
}
