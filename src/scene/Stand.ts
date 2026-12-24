import { Vec3 } from '../core/math';
import { CLEARANCE, DIAGONAL, type Dome } from '../cloth/Dome';
import { Geometry, Mesh, type GeometryData, type Material } from './Mesh';
import { flattenZ, lathe, merge, sphere, translate, tube, type Profile } from './Primitives';

/** Height of the top hoist corner: the lowest corner of the flag ends a hand's breadth above the base. */
export const APEX = DIAGONAL + 0.26;
export const TOP = APEX + 0.235;
export const FOOTPRINT = 0.15;

function ring(radius: number, y: number, height: number): GeometryData {
    const b = height * 0.22;
    return lathe([[0, y], [radius - b, y], [radius - b, y], [radius, y + b], [radius, y + height - b], [radius - b, y + height], [radius - b, y + height], [0, y + height]]);
}

/** Staff, weighted base, the cap that gathers the top of the cloth, and a spear finial. */
export function buildStand(metal: Material): Mesh[] {
    const rp = 0.0125, R = FOOTPRINT, y = APEX;
    const staff = lathe([[0, 0.05], [rp, 0.05], [rp, 0.05], [rp, y], [rp, y], [0, y]], 48);
    const base = lathe([[0, 0], [R, 0], [R, 0], [R, 0.007], [R, 0.007], [R * 0.985, 0.0115], [R * 0.95, 0.014], [R * 0.95, 0.014],
        [R * 0.55, 0.021], [R * 0.24, 0.032], [0.024, 0.047], [0.02, 0.062], [0.02, 0.062], [0.0215, 0.066], [0.0215, 0.074], [0.02, 0.078],
        [0.02, 0.078], [0.0165, 0.083], [0, 0.083]], 128);
    // The cap covers the gathers where the cone is narrower than the staff.
    const c = CLEARANCE;
    const cap: Profile = [[0, y - 0.05], [c + 0.0125, y - 0.05], [c + 0.0125, y - 0.05], [c + 0.0135, y - 0.046], [c + 0.0095, y - 0.03],
        [c + 0.004, y - 0.004], [c + 0.002, y + 0.012], [c + 0.002, y + 0.012], [c + 0.005, y + 0.015], [c + 0.005, y + 0.021], [c + 0.001, y + 0.025],
        [0.0085, y + 0.031], [0.007, y + 0.04], [0, y + 0.04]];
    const blade: Profile = [[0, y + 0.066]];
    for (let i = 0; i <= 28; i++) {
        const t = i / 28;
        blade.push([0.033 * Math.sin(Math.PI * t ** 0.6) ** 0.95 + 0.0032 * (1 - t), y + 0.07 + 0.162 * t]);
    }
    blade.push([0, y + 0.234]);
    const parts = [staff, base, lathe(cap, 96), sphere(0.0145, y + 0.053), ring(0.0098, y + 0.064, 0.006), flattenZ(lathe(blade, 64), 0.2)];
    return [new Mesh('stand', new Geometry(merge(parts)), metal)];
}

/** Cord tied under the cap; its two tassels lie on the front of the cloth. */
export function buildCord(dome: Dome, cord: Material, tassel: Material): Mesh[] {
    const cords: GeometryData[] = [], tassels: GeometryData[] = [];
    for (const [azimuth, length] of [[0.6, 0.42], [0.635, 0.54]] as const) {
        const points: Vec3[] = [];
        for (let i = 0; i <= 36; i++) {
            const d = 0.035 + (length - 0.035) * i / 36, [x, y, z] = dome.outerPoint(azimuth, d), r = Math.hypot(x, z) || 1;
            const lift = 0.0045 + 0.012 * (i / 36) ** 2;
            points.push(new Vec3(x / r * (r + lift), y, z / r * (r + lift)));
        }
        // Even out the steps of the surface grid.
        for (let pass = 0; pass < 6; pass++) for (let i = 1; i < points.length - 1; i++) {
            points[i].x = (points[i - 1].x + points[i].x * 2 + points[i + 1].x) / 4;
            points[i].z = (points[i - 1].z + points[i].z * 2 + points[i + 1].z) / 4;
        }
        cords.push(tube(points, 0.0027, 10));
        const end = points[points.length - 1], L = 0.092;
        const skirt: Profile = [[0, -L], [0.0165, -L], [0.0165, -L], [0.0172, -L * 0.93], [0.0155, -L * 0.55], [0.0125, -L * 0.22], [0.0085, -L * 0.05], [0.007, 0], [0, 0]];
        tassels.push(translate(lathe(skirt, 48), end.x, end.y - 0.02, end.z), translate(sphere(0.0105, end.y - 0.007, 16, 32), end.x, 0, end.z),
            translate(ring(0.0088, end.y - 0.024, 0.006), end.x, 0, end.z));
    }
    return [new Mesh('cord', new Geometry(merge(cords)), cord), new Mesh('tassels', new Geometry(merge(tassels)), tassel)];
}
