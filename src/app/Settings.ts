import { LIGHT_PRESETS, type LightSettings } from '../render/Lighting';

export interface Settings {
    /** `mirror` winds the dome the other way; `flipImage` flips the picture on it. */
    flag: { mirror: boolean; flipImage: boolean; gloss: number };
    shape: { width: number; folds: number; seed: number; wind: number };
    /** Thread length in centimetres and threads per 10 cm of edge. */
    fringe: { color: 'gold' | 'silver' | 'none'; length: number; density: number; cord: boolean };
    light: LightSettings;
    view: { style: 'real' | 'anime'; line: number; backdrop: 'light' | 'dark' | 'checker' };
    output: { size: number; shadow: 'none' | 'with' | 'separate' };
}

export function defaultSettings(): Settings {
    return {
        flag: { mirror: false, flipImage: false, gloss: 0.7 },
        shape: { width: 0.35, folds: 0.5, seed: 5, wind: 0 },
        fringe: { color: 'gold', length: 5, density: 100, cord: false },
        light: { preset: 'studio', ...LIGHT_PRESETS.studio.main },
        view: { style: 'real', line: 2, backdrop: 'light' },
        output: { size: 4096, shadow: 'none' },
    };
}

const KEY = 'standard-engine:settings:v4';

/** Restores saved settings over the defaults, ignoring anything of the wrong shape. */
export function loadSettings(): Settings {
    const settings = defaultSettings();
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Record<string, unknown>>;
        for (const group of Object.keys(settings) as (keyof Settings)[]) {
            const target = settings[group] as unknown as Record<string, unknown>, source = saved[group] ?? {};
            for (const key of Object.keys(target)) if (typeof source[key] === typeof target[key]) target[key] = source[key];
        }
        if (!(settings.light.preset in LIGHT_PRESETS)) settings.light = defaultSettings().light;
    } catch { /* Private mode or damaged data: start from the defaults. */ }
    return settings;
}

export function saveSettings(settings: Settings) {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* Storage may be unavailable. */ }
}
