import { Vec3, lerp, radians } from '../core/math';
import { kelvinToLinear, scaleRgb } from '../core/color';
import type { LightRig } from './Renderer';

export interface LightSettings {
    /** Look that supplies the secondary lights; the values below can be changed freely on top of it. */
    preset: PresetId;
    /** Direction of the light, degrees: 0 from the camera, −90 from the left. */
    azimuth: number;
    elevation: number;
    brightness: number;
    /** −1 cold … 1 warm. */
    warmth: number;
    /** 0 hard … 1 very soft shadows. */
    softness: number;
}
export type PresetId = 'studio' | 'office' | 'window' | 'stage';

interface Preset { label: string; main: Omit<LightSettings, 'preset'>; fill: number; rim: number; ambient: number }

export const LIGHT_PRESETS: Record<PresetId, Preset> = {
    studio: { label: 'Студия', main: { azimuth: -42, elevation: 36, brightness: 1, warmth: 0, softness: 0.5 }, fill: 0.1, rim: 0.5, ambient: 0.27 },
    office: { label: 'Кабинет', main: { azimuth: -28, elevation: 56, brightness: 0.95, warmth: 0.45, softness: 0.65 }, fill: 0.18, rim: 0.2, ambient: 0.34 },
    window: { label: 'Окно', main: { azimuth: -78, elevation: 24, brightness: 1.25, warmth: -0.35, softness: 0.8 }, fill: 0.04, rim: 0.15, ambient: 0.24 },
    stage: { label: 'Сцена', main: { azimuth: -58, elevation: 40, brightness: 1.35, warmth: 0.1, softness: 0.22 }, fill: 0.02, rim: 1.1, ambient: 0.08 },
};

/** Direction towards a light given relative to the camera, which always looks along −z. */
export function lightDirection(azimuth: number, elevation: number) {
    const a = radians(azimuth), e = radians(elevation);
    return new Vec3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}

export const warmthToKelvin = (warmth: number) => warmth >= 0 ? lerp(6500, 2900, warmth) : lerp(6500, 11000, -warmth);

export function buildRig(s: LightSettings): LightRig {
    const p = LIGHT_PRESETS[s.preset], main = kelvinToLinear(warmthToKelvin(s.warmth)), around = kelvinToLinear(warmthToKelvin(s.warmth * 0.45));
    // Opposite the main light there is a weak fill and a rim that separates the flag from the background.
    const side = s.azimuth <= 0 ? 1 : -1;
    return {
        key: { dir: lightDirection(s.azimuth, s.elevation), color: scaleRgb(main, 1.02 * s.brightness) },
        fill: { dir: lightDirection(side * 48, 12), color: scaleRgb(around, p.fill * s.brightness) },
        rim: { dir: lightDirection(side * 142, 32), color: scaleRgb(kelvinToLinear(7000), p.rim * s.brightness) },
        sky: scaleRgb(around, p.ambient * s.brightness),
        ground: scaleRgb(around, p.ambient * 0.62 * s.brightness),
        radius: radians(0.5 + s.softness * s.softness * 13),
    };
}
