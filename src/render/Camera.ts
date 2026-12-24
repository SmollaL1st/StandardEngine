import { Vec3, clamp, lookAt, multiply, perspective, radians, type Mat4 } from '../core/math';

const FOCAL = 62;

/**
 * Camera in front of the flag. It only tilts, pans and zooms: dragging sideways
 * turns the flag itself (`onTurn`), so the light stays where the user put it and
 * the cloth reacts to the turn.
 */
export class Camera {
    readonly target = new Vec3(0, 1, 0);
    readonly eye = new Vec3();
    pitch = 0.04;
    distance = 6;
    onChange: () => void = () => undefined;
    onTurn: (radians: number) => void = () => undefined;
    onRelease: () => void = () => undefined;
    private readonly home = { centre: new Vec3(0, 1, 0), height: 2, margin: 1 };
    private zoomed = false;
    private canvas?: HTMLCanvasElement;
    private readonly pointers = new Map<number, { x: number; y: number }>();
    private pan = false;
    private pinch = 0;

    get fov() { return 2 * Math.atan(12 / FOCAL); }

    /** Frames an object of this size; `aspect` keeps it inside narrow windows. */
    frame(centre: Vec3, height: number, width: number, aspect: number, margin: number) {
        this.home.centre.copy(centre); this.home.height = Math.max(height, width / Math.max(0.1, aspect)); this.home.margin = margin;
        if (!this.zoomed) this.reset(false);
    }

    reset(level = true) {
        this.zoomed = false;
        this.target.copy(this.home.centre);
        this.distance = this.home.height * this.home.margin / (2 * Math.tan(this.fov / 2));
        if (level) this.pitch = 0.04;
        this.onChange();
    }

    nearFar(): [number, number] { return [this.distance * 0.05, this.distance * 8 + 20]; }

    viewProjection(aspect: number): Mat4 {
        const c = Math.cos(this.pitch);
        this.eye.set(this.target.x, this.target.y + Math.sin(this.pitch) * this.distance, this.target.z + c * this.distance);
        return multiply(perspective(this.fov, aspect, ...this.nearFar()), lookAt(this.eye, this.target));
    }

    attach(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        canvas.addEventListener('pointerdown', this.down); canvas.addEventListener('pointermove', this.move);
        canvas.addEventListener('pointerup', this.up); canvas.addEventListener('pointercancel', this.up);
        canvas.addEventListener('wheel', this.wheel, { passive: false });
        canvas.addEventListener('contextmenu', this.context); canvas.addEventListener('keydown', this.key);
        canvas.addEventListener('dblclick', this.home2);
    }

    private zoom(factor: number) { this.zoomed = true; this.distance = clamp(this.distance * factor, 0.35, 30); this.onChange(); }
    private shift(dx: number, dy: number) {
        const scale = this.distance * Math.tan(this.fov / 2) * 2 / Math.max(1, this.canvas?.clientHeight ?? 600);
        this.zoomed = true;
        this.target.x = clamp(this.target.x - dx * scale, -2, 2); this.target.y = clamp(this.target.y + dy * scale, -0.3, 2.6);
        this.onChange();
    }
    private tilt(amount: number) { this.pitch = clamp(this.pitch + amount, radians(-10), radians(50)); this.onChange(); }

    private down = (e: PointerEvent) => {
        this.canvas?.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.pan = e.button === 2 || e.button === 1 || e.shiftKey;
        this.pinch = this.spread();
    };
    private move = (e: PointerEvent) => {
        const p = this.pointers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        if (this.pointers.size === 2) {
            const d = this.spread();
            if (d > 0 && this.pinch > 0) this.zoom(this.pinch / d);
            this.pinch = d; this.shift(dx / 2, dy / 2);
        } else if (this.pan) this.shift(dx, dy);
        else { this.onTurn(dx * 0.0085); this.tilt(dy * 0.003); }
    };
    private spread() { const [a, b] = [...this.pointers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; }
    private up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); if (!this.pointers.size) this.onRelease(); };
    private wheel = (e: WheelEvent) => { e.preventDefault(); this.zoom(Math.exp(clamp(e.deltaY, -200, 200) * 0.0012)); };
    private context = (e: Event) => e.preventDefault();
    private home2 = () => this.reset();
    private key = (e: KeyboardEvent) => {
        const turn = { ArrowLeft: -0.12, ArrowRight: 0.12 }[e.key], tilt = { ArrowUp: 0.05, ArrowDown: -0.05 }[e.key], zoom = { '+': 0.9, '=': 0.9, '-': 1.1 }[e.key];
        if (turn) this.onTurn(turn); else if (tilt) this.tilt(tilt); else if (zoom) this.zoom(zoom); else if (e.key === '0') this.reset(); else return;
        e.preventDefault();
    };

    dispose() {
        const c = this.canvas;
        if (!c) return;
        c.removeEventListener('pointerdown', this.down); c.removeEventListener('pointermove', this.move);
        c.removeEventListener('pointerup', this.up); c.removeEventListener('pointercancel', this.up);
        c.removeEventListener('wheel', this.wheel); c.removeEventListener('contextmenu', this.context);
        c.removeEventListener('keydown', this.key); c.removeEventListener('dblclick', this.home2);
    }
}
