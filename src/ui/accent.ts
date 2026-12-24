/** Relative luminance of an sRGB colour. */
const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/**
 * The most prominent real colour of a picture, given RGBA pixels, and whether
 * dark or light text reads better on it. Greys and near-blacks are ignored; a
 * picture without colour gives null.
 */
export function prominentColor(pixels: ArrayLike<number>): { color: string; text: 'dark' | 'light' } | null {
    const bins = new Map<number, { weight: number; sum: number[] }>();
    let counted = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 128) continue;
        counted++;
        const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]], max = Math.max(...rgb), min = Math.min(...rgb), chroma = max - min;
        if (chroma < 45 || max < 60) continue;
        const [r, g, b] = rgb, hue = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
        const bin = Math.floor(hue * 3), entry = bins.get(bin) ?? { weight: 0, sum: [0, 0, 0] }, weight = chroma / 255;
        entry.weight += weight; rgb.forEach((c, k) => { entry.sum[k] += c * weight; });
        bins.set(bin, entry);
    }
    const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0];
    if (!best || best.weight < counted * 0.02) return null;
    const rgb = best.sum.map(c => Math.round(c / best.weight)), l = luminance(rgb);
    return { color: `rgb(${rgb.join(' ')})`, text: (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? 'dark' : 'light' };
}

export function colorOf(source: CanvasImageSource) {
    const canvas = document.createElement('canvas');
    canvas.width = 48; canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(source, 0, 0, 48, 32);
    return prominentColor(ctx.getImageData(0, 0, 48, 32).data);
}
