import { Vec3, identity, lerp, multiply, rotationY, translation, type Mat4 } from '../core/math';
import type { RGB } from '../core/color';
import { DIAGONAL, Dome } from '../cloth/Dome';
import { Sway } from '../cloth/Sway';
import { Camera } from '../render/Camera';
import { blitTile, canvasToBlob, cropViewProjection, outputSize, pad, projectBounds, tileRect, tiles, type NdcRect } from '../render/Export';
import { buildRig } from '../render/Lighting';
import { Renderer, type Exposure, type Frame } from '../render/Renderer';
import { Fringe, type FringeStyle } from '../scene/Fringe';
import { Geometry, Mesh, material, type ImageTexture } from '../scene/Mesh';
import { disk } from '../scene/Primitives';
import { APEX, FOOTPRINT, TOP, buildCord, buildStand } from '../scene/Stand';
import type { Settings } from './Settings';

/** Yarn is mostly coloured diffuse light; polished metal needs its brighter mirror colour. */
const YARN: Record<'gold' | 'silver', RGB> = { gold: [0.8, 0.53, 0.17], silver: [0.62, 0.63, 0.65] };
const METAL: Record<'gold' | 'silver', { color: RGB; roughness: number }> = {
    gold: { color: [1.0, 0.68, 0.25], roughness: 0.2 }, silver: { color: [0.9, 0.9, 0.91], roughness: 0.14 },
};
/** Passes in a finished still image on screen and in an exported file. */
const STILL = 144;
const EXPORT = 104;
/** The still image replaces the preview once single directions of light no longer show in it. */
const CLEAN = 48;

/** Yields to the page without the delays that browsers add to timers. */
const breathe = () => new Promise<void>(resolve => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });

export type Part = 'shape' | 'fringe' | 'surface' | 'light' | 'view';

/** The scene and everything that moves or renders in it. Knows nothing about the interface. */
export class Studio {
    readonly renderer: Renderer;
    readonly camera = new Camera();
    private readonly settings: Settings;
    private texture: ImageTexture | null = null;
    private aspect = 1.5;
    private dome: Dome;
    private readonly sway = new Sway();
    private fringe: Fringe;
    private readonly metal = material('metal', [1, 0.72, 0.31], { roughness: 0.2 });
    private readonly cloth = new Mesh('cloth', new Geometry(), material('cloth', [1, 1, 1]));
    private readonly floor = new Mesh('floor', new Geometry(disk(40, 0)), material('floor', [0, 0, 0]));
    private readonly stand = buildStand(this.metal);
    private cord: Mesh[] = [];
    /** Resting vertices of the cord and tassels, which ride on the cloth. */
    private cordRest: Float32Array[] = [];
    private yaw = 0;
    private turnSpeed = 0;
    private turnPending = 0;
    private held = false;
    private exposure: Exposure | null = null;
    private moving = true;
    private stale = true;
    private busy = false;
    private animation = 0;
    private last = 0;
    private readonly resize: ResizeObserver;

    constructor(canvas: HTMLCanvasElement, settings: Settings) {
        this.settings = settings;
        this.renderer = new Renderer(canvas);
        this.floor.castShadow = false;
        this.dome = new Dome(this.aspect, settings.shape);
        this.fringe = new Fringe(this.dome, this.fringeStyle());
        this.camera.attach(canvas);
        this.camera.onChange = () => this.refresh();
        this.camera.onTurn = angle => { this.turnPending += angle; this.held = true; };
        this.camera.onRelease = () => { this.held = false; };
        this.resize = new ResizeObserver(() => { this.fit(); this.refresh(); });
        this.resize.observe(canvas);
        canvas.addEventListener('rendererrestored', () => { this.exposure = null; this.refresh(); });
        this.adopt();
        this.fit();
    }

    start() { this.last = performance.now(); this.animation = requestAnimationFrame(this.tick); }

    // ------------------------------------------------------------------- scene

    setImage(texture: ImageTexture) {
        this.texture?.dispose();
        this.texture = texture;
        const aspect = texture.width / texture.height;
        if (Math.abs(aspect - this.aspect) > 1e-3) {
            this.aspect = aspect;
            this.dome.dispose();
            this.dome = new Dome(aspect, this.settings.shape);
            this.fringe.configure(this.dome, this.fringeStyle());
            this.sway.reset();
        }
        this.adopt();
    }

    /** Applies changed settings to the scene. */
    apply(part: Part) {
        if (part === 'shape') { this.dome.shape(this.settings.shape, true); this.moving = true; }
        if (part === 'fringe') { this.fringe.configure(this.dome, this.fringeStyle()); this.adopt(); }
        if (part === 'surface') this.adopt();
        this.refresh();
    }

    /** A gust of air for a new arrangement of folds. */
    ruffle() { this.sway.nudge(0.55); }

    resetView() { this.turnTo(0); this.camera.reset(); }

    private turnTo(yaw: number) {
        const full = Math.PI * 2, delta = ((yaw - this.yaw) % full + full * 1.5) % full - full / 2;
        this.turnPending = delta;
    }

    private fringeStyle(): FringeStyle {
        const f = this.settings.fringe;
        return { visible: f.color !== 'none', length: f.length / 100, density: f.density * 10, color: YARN[f.color === 'silver' ? 'silver' : 'gold'] };
    }

    /** Connects meshes and materials to the current cloth and settings. */
    private adopt() {
        const { flag, fringe } = this.settings, tone = fringe.color === 'silver' ? 'silver' : 'gold', m = this.cloth.material;
        this.metal.color = METAL[tone].color; this.metal.roughness = METAL[tone].roughness;
        this.cloth.geometry = this.dome.geometry;
        m.texture = this.texture; m.size = [this.dome.width, this.dome.height];
        // Winding the other way mirrors the cloth; flipping the picture back keeps it readable.
        m.flipU = flag.mirror !== flag.flipImage;
        m.specular = flag.gloss; m.roughness = lerp(0.62, 0.3, flag.gloss);
        m.braid = fringe.color === 'none' ? [0, 0, 0] : YARN[tone];
        this.cord.forEach(c => c.geometry.dispose());
        this.cord = fringe.cord ? buildCord(this.dome, material('cord', YARN[tone], { stripes: [3, 150] }), material('cord', YARN[tone], { stripes: [60, 0] })) : [];
        this.cordRest = this.cord.map(c => c.geometry.positions.slice());
        this.place();
    }

    private swingCord() {
        this.cord.forEach((mesh, k) => {
            const p = mesh.geometry.positions, rest = this.cordRest[k], d = this.sway.sample;
            for (let i = 0; i < p.length; i += 3) {
                const x = rest[i], z = rest[i + 2], r = Math.hypot(x, z) || 1;
                this.sway.at((Math.atan2(-z, x) / (Math.PI * 2) + 1) % 1, -rest[i + 1] / DIAGONAL);
                p[i] = x + (x * d[0] - z * d[1]) / r; p[i + 1] = rest[i + 1] + d[2]; p[i + 2] = z + (z * d[0] + x * d[1]) / r;
            }
            mesh.geometry.touch();
        });
    }

    private place() {
        const mirror = identity();
        if (this.settings.flag.mirror) mirror[0] = -1;
        const turned = multiply(rotationY(this.yaw), mirror), hung = multiply(turned, translation(0, APEX, 0));
        for (const mesh of this.stand) mesh.model = turned;
        for (const mesh of [this.cloth, this.fringe.mesh, ...this.cord]) mesh.model = hung;
        this.stale = true;
    }

    private fit() {
        const c = this.renderer.canvas;
        this.camera.frame(new Vec3(0, TOP * 0.492, 0), TOP, 0.95, c.clientWidth / Math.max(1, c.clientHeight), 1.12);
    }

    refresh() { this.stale = true; }

    // -------------------------------------------------------------------- loop

    private tick = (time: number) => {
        this.animation = requestAnimationFrame(this.tick);
        const dt = Math.min(0.05, Math.max(0.001, (time - this.last) / 1000));
        this.last = time;
        if (!this.busy && !this.renderer.isLost) this.advance(dt);
    };

    /** One step of motion and drawing. Public so that tests and tools can drive it without a display. */
    advance(dt: number) {
        // The staff follows the hand closely; a released turn runs out softly.
        const share = 1 - Math.exp(-dt * (this.held ? 26 : 9)), turn = this.turnPending * share;
        this.turnPending -= turn;
        if (Math.abs(this.turnPending) < 1e-4) this.turnPending = 0;
        this.turnSpeed = turn / dt;
        if (turn) { this.yaw += turn; this.place(); }

        const { wind } = this.settings.shape, mirror = this.settings.flag.mirror ? -1 : 1;
        const morphing = this.dome.advance(dt);
        // Wind comes from the left of the picture, whichever way the flag is turned.
        const swinging = this.sway.step(dt, this.turnSpeed * mirror, wind, mirror * (-0.35 - this.yaw));
        this.moving = morphing || swinging || turn !== 0;
        if (morphing || swinging) { this.dome.update(this.sway); this.fringe.update(); if (morphing && this.cord.length) this.adopt(); this.swingCord(); this.stale = true; }

        const size = this.renderer.fitCanvas(), frame = this.frame(size.width / size.height, size.ratio);
        if (this.exposure && (this.exposure.width !== size.width || this.exposure.height !== size.height)) { this.renderer.dropExposure(this.exposure); this.exposure = null; }
        if (this.stale) {
            this.stale = false;
            if (this.exposure) this.renderer.resetExposure(this.exposure);
            this.renderer.preview(frame, size.width, size.height);
            return;
        }
        // Nothing moves: refine the picture pass by pass, then stop drawing altogether.
        const e = this.exposure ??= this.renderer.exposure(size.width, size.height), goal = frame.toon ? 16 : STILL;
        if (this.moving || e.count >= goal) return;
        for (let i = 0; i < 3 && e.count < goal; i++) this.renderer.addPass(e, frame);
        if (e.count >= Math.min(goal, CLEAN)) this.renderer.show(e, frame);
    }

    private meshes() { return [this.floor, ...this.stand, this.cloth, this.fringe.mesh, ...this.cord]; }

    private frame(aspect: number, pixelRatio: number): Frame {
        const viewProj = this.camera.viewProjection(aspect);
        return {
            meshes: this.meshes(), viewProj, eye: this.camera.eye.clone(), rig: buildRig(this.settings.light),
            casters: { min: new Vec3(-0.52, 0, -0.52), max: new Vec3(0.52, TOP + 0.01, 0.52) },
            floorShadow: this.settings.view.backdrop === 'dark' ? 0.9 : 0.8,
            toon: this.settings.view.style === 'anime' ? { line: this.settings.view.line * pixelRatio, nearFar: this.camera.nearFar() } : null,
        };
    }

    // ------------------------------------------------------------------ export

    /** World points of everything visible, and of its shadow, for tight framing. */
    private *outline(shadow: boolean): Generator<[number, number, number]> {
        const L = buildRig(this.settings.light).key.dir;
        const world = (m: Mat4, x: number, y: number, z: number): [number, number, number] =>
            [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
        const cast = (p: [number, number, number]): [number, number, number] => { const t = Math.min(p[1] / Math.max(L.y, 0.12), 6); return [p[0] - L.x * t, 0, p[2] - L.z * t]; };
        for (const mesh of this.meshes()) {
            if (!mesh.visible || mesh === this.floor || mesh.threads) continue;
            const p = mesh.geometry.positions;
            for (let i = 0; i < p.length; i += 9) { const q = world(mesh.model, p[i], p[i + 1], p[i + 2]); yield q; if (shadow && i % 36 === 0) yield cast(q); }
        }
        const threads = this.fringe.mesh.threads;
        if (this.fringe.mesh.visible && threads) for (let i = 0; i < threads.count; i++) {
            const f = threads.frames, o = i * 9, l = this.settings.fringe.length / 100;
            yield world(this.fringe.mesh.model, f[o] + f[o + 3] * l * 0.6, f[o + 1] - l, f[o + 2] + f[o + 5] * l * 0.6);
        }
        if (shadow) for (let k = 0; k < 24; k++) yield [Math.cos(k / 24 * Math.PI * 2) * FOOTPRINT * 1.7, 0, Math.sin(k / 24 * Math.PI * 2) * FOOTPRINT * 1.7];
    }

    /** Renders the flag on a transparent background, cropped to it. The floor shadow can be a second image of the same size. */
    async photograph(size: number, shadow: Settings['output']['shadow'], progress: (share: number) => void) {
        if (this.busy) return null;
        this.busy = true;
        try {
            const view = this.renderer.fitCanvas(), aspect = view.width / view.height, frame = this.frame(aspect, view.ratio);
            const withShadow = shadow !== 'none', bounds = projectBounds(frame.viewProj, this.outline(withShadow));
            const rect: NdcRect = bounds ? pad(bounds, withShadow ? 0.05 : 0.015, aspect) : { x0: -1, x1: 1, y0: -1, y1: 1 };
            const { width, height } = outputSize(rect, view.width, view.height, size);
            // Outlines keep their on-screen weight at print size.
            if (frame.toon) frame.toon.line *= width / ((rect.x1 - rect.x0) / 2 * view.width);
            const layers = shadow === 'separate' ? 2 : 1, images: HTMLCanvasElement[] = [];
            for (let layer = 0; layer < layers; layer++) {
                const shot = { ...frame, floorOnly: layer === 1 };
                this.floor.visible = layer === 1 || shadow === 'with';
                images.push(await this.develop(shot, rect, width, height, share => progress((layer + share) / layers)));
            }
            this.floor.visible = true;
            const [image, shade] = await Promise.all(images.map(canvasToBlob));
            return { width, height, image, shade: shade ?? null };
        } finally {
            this.floor.visible = true;
            this.renderer.releaseSlot('export');
            this.busy = false; this.stale = true; this.last = performance.now();
        }
    }

    private async develop(frame: Frame, rect: NdcRect, width: number, height: number, progress: (share: number) => void) {
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('картинка слишком большая для браузера');
        const image = ctx.createImageData(width, height), parts = tiles(width, height, 1536), passes = frame.toon ? 12 : EXPORT;
        const margin = frame.toon ? Math.ceil(frame.toon.line * 1.5) + 2 : 0;
        for (const [k, t] of parts.entries()) {
            const grown = { x: t.x - margin, y: t.y - margin, width: t.width + margin * 2, height: t.height + margin * 2 };
            const tile = { ...frame, viewProj: cropViewProjection(frame.viewProj, tileRect(rect, width, height, grown)) };
            const exposure = this.renderer.exposure(grown.width, grown.height);
            try {
                for (let i = 0; i < passes; i++) {
                    this.renderer.addPass(exposure, tile, 'export');
                    // Let the page breathe and show progress between batches.
                    if (i % 8 === 7) { progress((k + (i + 1) / passes) / parts.length); await breathe(); }
                }
                blitTile(this.renderer.read(exposure, tile, margin), t, image.data, width);
            } finally { this.renderer.dropExposure(exposure); }
        }
        ctx.putImageData(image, 0, 0);
        return canvas;
    }

    dispose() {
        cancelAnimationFrame(this.animation);
        this.resize.disconnect(); this.camera.dispose();
        this.dome.dispose(); this.fringe.dispose(); this.texture?.dispose(); this.renderer.dispose();
    }
}
