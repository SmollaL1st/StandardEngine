import { h } from './dom';

/** Every control has an element to place and a `sync` that shows the current setting. */
export interface Control { element: HTMLElement; sync(): void }

type Keys<T, V> = { [K in keyof T]: T[K] extends V ? K : never }[keyof T] & string;

interface SliderOptions { min: number; max: number; step: number; reset: number; format: (value: number) => string; track?: string }

/** A bar that is its own label and value; the filled part is the setting. Double click restores the default. */
export function slider<T extends object, K extends Keys<T, number>>(target: T, key: K, label: string, o: SliderOptions, changed: () => void): Control {
    const get = () => target[key] as number, set = (value: number) => { (target as Record<string, unknown>)[key] = value; sync(); changed(); };
    const output = h('output', { class: 'bar-value' });
    const input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, 'aria-label': label });
    input.addEventListener('input', () => set(Number(input.value)));
    input.addEventListener('dblclick', () => set(o.reset));
    const element = h('label', { class: o.track ? `bar ${o.track}` : 'bar' }, h('span', { class: 'bar-label' }, label), output, input);
    const sync = () => {
        const value = get();
        input.value = String(value); output.textContent = o.format(value);
        input.setAttribute('aria-valuetext', o.format(value));
        element.style.setProperty('--fill', String((value - o.min) / (o.max - o.min)));
    };
    return { element, sync };
}

/** One choice out of a few. */
export function choice<T extends object, K extends keyof T & string>(target: T, key: K, label: string, options: [T[K], string][], changed: () => void, look = 'segments'): Control {
    const name = `${key}-${Math.random().toString(36).slice(2, 7)}`;
    const inputs = options.map(([value, text]) => {
        const input = h('input', { type: 'radio', name, value: String(value) });
        input.addEventListener('change', () => { target[key] = value; changed(); });
        return { value, input, item: h('label', { 'data-value': String(value) }, input, h('span', {}, text)) };
    });
    const element = h('fieldset', { class: look }, h('legend', {}, label), ...inputs.map(i => i.item));
    return { element, sync: () => { for (const i of inputs) i.input.checked = target[key] === i.value; } };
}

export function toggle<T extends object, K extends Keys<T, boolean>>(target: T, key: K, label: string, changed: () => void): Control {
    const input = h('input', { type: 'checkbox', role: 'switch' });
    input.addEventListener('change', () => { (target as Record<string, unknown>)[key] = input.checked; changed(); });
    return { element: h('label', { class: 'toggle' }, h('span', {}, label), input), sync: () => { input.checked = target[key] as boolean; } };
}

/** Light direction as a lit ball: drag the highlight to where the light should come from. */
export function lightBall(target: { azimuth: number; elevation: number }, changed: () => void): Control {
    const puck = h('i', { class: 'ball-puck' });
    const element = h('div', { class: 'ball', tabindex: 0, role: 'slider', 'aria-label': 'Направление света', 'aria-valuemin': -90, 'aria-valuemax': 90 }, puck);
    const place = (x: number, y: number) => {
        y = Math.max(0.03, y);
        const r = Math.hypot(x, y), s = r > 0.985 ? 0.985 / r : 1; x *= s; y *= s;
        target.elevation = Math.round(Math.asin(y) * 180 / Math.PI);
        target.azimuth = Math.round(Math.atan2(x, Math.sqrt(Math.max(0, 1 - x * x - y * y))) * 180 / Math.PI);
        sync(); changed();
    };
    const position = () => {
        const a = target.azimuth * Math.PI / 180, e = target.elevation * Math.PI / 180;
        return [Math.sin(a) * Math.cos(e), Math.sin(e)];
    };
    const drag = (event: PointerEvent) => {
        const box = element.getBoundingClientRect();
        place(((event.clientX - box.left) / box.width * 2 - 1) / 0.9, (1 - (event.clientY - box.top) / box.height * 2) / 0.9);
    };
    element.addEventListener('pointerdown', event => { element.setPointerCapture(event.pointerId); drag(event); });
    element.addEventListener('pointermove', event => { if (element.hasPointerCapture(event.pointerId)) drag(event); });
    element.addEventListener('keydown', event => {
        const step = { ArrowLeft: [-0.06, 0], ArrowRight: [0.06, 0], ArrowUp: [0, 0.06], ArrowDown: [0, -0.06] }[event.key];
        if (!step) return;
        event.preventDefault();
        const [x, y] = position(); place(x + step[0], y + step[1]);
    });
    const sync = () => {
        const [x, y] = position();
        element.style.setProperty('--x', `${50 + x * 45}%`); element.style.setProperty('--y', `${50 - y * 45}%`);
        const { azimuth: a, elevation } = target;
        element.setAttribute('aria-valuenow', String(a));
        element.setAttribute('aria-valuetext', `${Math.abs(a) < 8 ? 'спереди' : a < 0 ? 'слева' : 'справа'}, высота ${elevation}°`);
    };
    return { element, sync };
}
