/** Shared by the colour and depth passes, so threads cast exactly the shadow they show. */
const vertexInputs = (threads: boolean) => `
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;
layout(location=3) in vec3 aTangent;
layout(location=4) in vec2 aAO;
uniform mat4 uViewProj;
uniform mat4 uModel;
${threads ? `
layout(location=5) in vec3 iRoot;
layout(location=6) in vec3 iOut;
layout(location=7) in vec3 iFace;
layout(location=8) in vec4 iSeed;
uniform vec2 uThread;
// A limp twisted thread: it leaves the hem square to the edge and falls under its own weight.
void place(out vec3 position, out vec3 normal, out vec3 tangent, out vec2 uv, out vec2 ao) {
    float t = aUV.y, len = uThread.x * iSeed.x;
    vec3 along = normalize(cross(iFace, iOut)), down = vec3(0.0, -1.0, 0.0);
    vec3 d0 = normalize(iOut + down * 0.12 + iFace * iSeed.y * 0.16 + along * iSeed.z * 0.045);
    vec3 d1 = normalize(down + iOut * 0.42 + iFace * iSeed.y * 0.05 + along * iSeed.z * 0.03);
    float turn = t * t - t * t * t / 3.0;
    vec3 centre = iRoot - iOut * 0.003 + iFace * iSeed.y * 0.0011 + len * (d0 * (t - turn) + d1 * turn);
    tangent = normalize(mix(d0, d1, 2.0 * t - t * t));
    vec3 side = normalize(cross(tangent, iFace) + 1e-5), up = cross(side, tangent);
    float a = aUV.x * 6.2831853;
    normal = side * cos(a) + up * sin(a);
    position = centre + normal * uThread.y * (1.0 - 0.2 * t);
    uv = vec2(aUV.x, t * len + iSeed.w * 0.002);
    ao = vec2(0.55 * (1.0 - t) * (1.0 - t), iSeed.w);
}` : `
void place(out vec3 position, out vec3 normal, out vec3 tangent, out vec2 uv, out vec2 ao) {
    position = aPosition; normal = aNormal; tangent = aTangent; uv = aUV; ao = aAO;
}`}`;

export const mainVertex = (threads: boolean) => `#version 300 es
precision highp float;
${vertexInputs(threads)}
out vec3 vWorld;
out vec3 vNormal;
out vec3 vTangent;
out vec2 vUV;
out vec2 vAO;
void main() {
    vec3 position, normal, tangent;
    place(position, normal, tangent, vUV, vAO);
    vec4 world = uModel * vec4(position, 1.0);
    mat3 m = mat3(uModel);
    vWorld = world.xyz; vNormal = m * normal; vTangent = m * tangent;
    gl_Position = uViewProj * world;
}`;

export const depthVertex = (threads: boolean) => `#version 300 es
precision highp float;
${vertexInputs(threads)}
out vec2 vUV;
void main() {
    vec3 position, normal, tangent; vec2 ao;
    place(position, normal, tangent, vUV, ao);
    gl_Position = uViewProj * uModel * vec4(position, 1.0);
}`;

export const depthFragment = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform float uTextured;
uniform float uFlipU;
void main() {
    vec2 uv = uFlipU > 0.5 ? vec2(1.0 - vUV.x, vUV.y) : vUV;
    if (uTextured > 0.5 && texture(uTex, uv).a < 0.5) discard;
}`;

export const mainFragment = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vTangent;
in vec2 vUV;
in vec2 vAO;

uniform int uType;             // 0 cloth, 1 metal, 2 cord, 3 floor
uniform vec3 uBase;
uniform float uRough;
uniform float uSpec;
uniform vec2 uStripes;
uniform vec2 uSize;
uniform vec3 uBraid;
uniform float uTextured;
uniform float uFlipU;
uniform sampler2D uTex;

uniform vec3 uEye;
uniform vec3 uDir[3];          // key, fill, rim
uniform vec3 uCol[3];
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uLightTan;       // tangent of the key light's angular radius
uniform float uFloorShadow;

uniform sampler2DShadow uKeyMap;
uniform sampler2D uKeyDepth;
uniform mat4 uKeyVP;
uniform vec4 uKeyInfo;         // extent x, extent y, depth range (m), texel

// Still image: every pass brings one direction of ambient light with its own shadow map.
uniform float uTraced;
uniform sampler2DShadow uSkyMap;
uniform mat4 uSkyVP;
uniform vec4 uSkyInfo;
uniform vec3 uSkyDir;

uniform float uToon;
uniform float uInk;

layout(location=0) out vec4 outColor;   // linear light, premultiplied
layout(location=1) out vec4 outInk;
const float PI = 3.14159265359;

const vec2 DISK[16] = vec2[](
    vec2(-0.9420, -0.3990), vec2(0.9456, -0.7689), vec2(-0.0942, -0.9294), vec2(0.3450, 0.2939),
    vec2(-0.9159, 0.4577), vec2(-0.8154, -0.8791), vec2(-0.3828, 0.2768), vec2(0.9748, 0.7565),
    vec2(0.4432, -0.9751), vec2(0.5374, -0.4737), vec2(-0.2650, -0.4189), vec2(0.7920, 0.1909),
    vec2(-0.2419, 0.9971), vec2(-0.8141, 0.9144), vec2(0.1998, 0.7864), vec2(0.1438, -0.1410));

float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 mapped(mat4 vp, vec4 info, vec3 n, vec3 l) {
    vec3 side = dot(n, l) >= 0.0 ? n : -n;
    vec4 s = vp * vec4(vWorld + side * max(info.x, info.y) * info.w * 1.6, 1.0);
    vec3 c = s.xyz * 0.5 + 0.5;
    c.z = min(c.z, 1.0);
    return c;
}
bool outside(vec3 c) { return c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0; }

float keyShadow(vec3 n) {
    vec3 c = mapped(uKeyVP, uKeyInfo, n, uDir[0]);
    if (outside(c)) return 1.0;
    float bias = 0.0012 / uKeyInfo.z;
    if (uTraced > 0.5) {
        // The light itself is sampled across its area; only smooth over the map's texels here.
        float lit = 0.0;
        for (int i = 0; i < 4; i++) lit += texture(uKeyMap, vec3(c.xy + DISK[i] * uKeyInfo.w * 0.8, c.z - bias));
        return lit * 0.25;
    }
    float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    mat2 rot = mat2(cos(a), sin(a), -sin(a), cos(a));
    vec2 search = vec2(clamp(uLightTan * 1.4, 0.001, 0.3)) / uKeyInfo.xy;
    float blockers = 0.0, sum = 0.0;
    for (int i = 0; i < 16; i++) {
        float d = texture(uKeyDepth, c.xy + rot * DISK[i] * search).r;
        if (d < c.z - bias) { blockers += 1.0; sum += d; }
    }
    if (blockers < 0.5) return 1.0;
    vec2 radius = vec2((c.z - sum / blockers) * uKeyInfo.z * uLightTan) / uKeyInfo.xy + uKeyInfo.w * 1.2;
    float lit = 0.0;
    for (int i = 0; i < 16; i++) lit += texture(uKeyMap, vec3(c.xy + rot * DISK[i] * radius, c.z - bias));
    return lit / 16.0;
}

float skyVisible(vec3 n) {
    vec3 c = mapped(uSkyVP, uSkyInfo, n, uSkyDir);
    if (outside(c)) return 1.0;
    float bias = 0.002 / uSkyInfo.z, lit = 0.0;
    for (int i = 0; i < 4; i++) lit += texture(uSkyMap, vec3(c.xy + DISK[i] * uSkyInfo.w, c.z - bias));
    return lit * 0.25;
}

vec3 hemisphere(vec3 n) { return mix(uGround, uSky, n.y * 0.5 + 0.5); }

// Diffuse light arriving at a surface from the surroundings.
vec3 ambient(vec3 n, float ao, float seen) {
    if (uTraced > 0.5) return (uSkyDir.y >= 0.0 ? uSky : uGround) * 4.0 * max(dot(n, uSkyDir), 0.0) * seen;
    return hemisphere(n) * (1.0 - ao);
}

float box(vec3 r, vec3 l, float w) { return exp((dot(r, l) - 1.0) / w) * 0.045 / w; }

// What polished metal and satin reflect: a pale studio with soft boxes, a window wall and a dark floor line.
vec3 room(vec3 r, float rough) {
    float w = mix(0.012, 0.5, rough * rough), soft = mix(0.05, 0.6, rough);
    vec3 c = mix(uGround * 0.55, uSky * 1.05, smoothstep(-0.12 - soft, 0.25 + soft, r.y));
    float side = r.x / max(length(r.xz), 1e-3), wall = smoothstep(-0.35 - soft, 0.1, r.y) * (1.0 - smoothstep(0.55, 0.9 + soft, r.y));
    c += uSky * 1.5 * wall * (smoothstep(0.62 - soft * 0.5, 0.72 + soft * 0.3, abs(side)) - smoothstep(0.9, 0.98 + soft, abs(side)));
    c *= 1.0 - 0.45 * (1.0 - rough) * exp(-pow((r.y + 0.1) / 0.1, 2.0));
    for (int i = 0; i < 3; i++) c += uCol[i] * box(r, uDir[i], w);
    return c;
}

vec3 envBRDF(vec3 F0, float rough, float nv) {
    vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
    float a004 = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
    vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
    return F0 * ab.x + ab.y;
}

vec3 metalLight(vec3 n, vec3 v, vec3 l, vec3 F0, float a) {
    vec3 h = normalize(l + v);
    float nl = max(dot(n, l), 0.0), nv = max(dot(n, v), 1e-3), nh = max(dot(n, h), 0.0), a2 = a * a;
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float vis = 0.5 / max(nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2), 1e-4);
    return (F0 + (1.0 - F0) * pow(1.0 - max(dot(l, h), 0.0), 5.0)) * a2 / (d * d) * vis * nl;
}

// Satin: long threads float over the weave, so highlights stretch across them.
float satin(vec3 n, vec3 v, vec3 t, vec3 b, vec3 l, float at, float ab) {
    vec3 h = normalize(l + v);
    float nl = max(dot(n, l), 0.0), nv = max(dot(n, v), 0.05), nh = max(dot(n, h), 0.0), lh = max(dot(l, h), 0.05);
    float a2 = at * ab;
    vec3 f = vec3(ab * dot(t, h), at * dot(b, h), a2 * nh);
    float w = a2 / max(dot(f, f), 1e-8);
    float fresnel = 0.07 + 0.93 * pow(1.0 - lh, 5.0);
    return a2 * w * w * fresnel * 0.25 / max(lh * lh * max(nh, 0.3), 1e-3) * nl / max(nv, 0.25) * 0.8;
}

// Metallic yarn: mostly coloured diffuse light with a soft glint along the twist.
vec3 yarn(vec3 base, vec3 n, vec3 v, vec3 t, float sh, float ao, float seen) {
    vec3 c = base * ambient(n, ao, seen) * 0.95;
    for (int i = 0; i < 3; i++) {
        float s = i == 0 ? sh : 1.0 - ao;
        float tl = dot(t, uDir[i]), tv = dot(t, v), sl = sqrt(max(0.0, 1.0 - tl * tl)), sv = sqrt(max(0.0, 1.0 - tv * tv));
        float wrap = max((dot(n, uDir[i]) + 0.25) / 1.25, 0.0);
        float glint = pow(max(0.0, sl * sv - tl * tv), 24.0);
        c += uCol[i] * s * (base * wrap * 0.8 + sqrt(base) * base * glint * 0.75 * wrap);
    }
    return c;
}

// Anime style: two flat tones split by the key light, a hard highlight and a rim.
vec3 toonShade(vec3 base, vec3 n, vec3 v, float sh, float gloss, float metal) {
    float lk = lum(uCol[0]), la = lum(uSky), ndl = dot(n, uDir[0]);
    float w = max(fwidth(ndl), 1e-3);
    float lit = smoothstep(0.42 - w, 0.42 + w, ndl) * smoothstep(0.4, 0.6, sh);
    vec3 tint = mix(vec3(1.0), normalize(uCol[0]) * 1.732, 0.5);
    vec3 dark = base * (0.2 + la * 0.75) * vec3(0.82, 0.84, 1.1), light = base * (0.3 + la * 0.6 + lk * 0.62) * tint;
    vec3 c = mix(dark, light, lit);
    vec3 h = normalize(uDir[0] + v);
    float spec = pow(max(dot(n, h), 0.0), mix(60.0, 26.0, metal)), sw = max(fwidth(spec), 1e-3);
    c += mix(vec3(1.0), base * 1.4 + 0.25, metal) * smoothstep(0.86 - sw, 0.86 + sw, spec) * gloss * 0.32 * lk * lit;
    float edge = 1.0 - max(dot(n, v), 0.0), rw = max(fwidth(edge), 1e-3);
    c += (base * 0.7 + 0.1) * smoothstep(0.72 - rw, 0.72 + rw, edge) * lum(uCol[2]) * 0.5 * smoothstep(-0.1, 0.4, dot(n, uDir[2]));
    return c;
}

void main() {
    vec3 n = normalize(vNormal), v = normalize(uEye - vWorld);
    outInk = vec4(uInk, 0.0, 0.0, 1.0);

    if (uType == 3) {
        // The floor is invisible; only the light missing from it is kept, as alpha.
        vec3 up = vec3(0.0, 1.0, 0.0);
        float sh = keyShadow(up), seen = uTraced > 0.5 ? skyVisible(up) : 1.0;
        vec3 direct = uCol[0] * max(uDir[0].y, 0.0), rest = uCol[1] * max(uDir[1].y, 0.0) + uCol[2] * max(uDir[2].y, 0.0);
        float near = uTraced > 0.5 ? 0.0 : 0.5 * (1.0 - smoothstep(0.11, 0.3, length(vWorld.xz)));
        vec3 open = hemisphere(up) + direct + rest;
        vec3 shaded = ambient(up, near, seen) + direct * sh + rest;
        float alpha = (1.0 - lum(shaded) / max(lum(open), 1e-4)) * uFloorShadow;
        if (uToon > 0.5) alpha = smoothstep(0.18, 0.26, alpha) * 0.34;
        outColor = vec4(0.0, 0.0, 0.0, alpha);
        return;
    }

    if (uType == 0 && !gl_FrontFacing) n = -n;
    float sh = keyShadow(n), seen = uTraced > 0.5 ? skyVisible(n) : 1.0;
    vec3 color = vec3(0.0);

    if (uType == 0) {
        vec2 uv = uFlipU > 0.5 ? vec2(1.0 - vUV.x, vUV.y) : vUV;
        vec4 tex = uTextured > 0.5 ? texture(uTex, uv) : vec4(1.0);
        if (tex.a < 0.5) discard;
        vec3 albedo = min(uBase * tex.rgb, vec3(0.88));
        float ao = clamp(gl_FrontFacing ? vAO.x : vAO.y, 0.0, 0.9);
        vec3 t = normalize(vTangent - n * dot(vTangent, n)), b = cross(n, t);
        vec2 m = vec2(vUV.x, 1.0 - vUV.y) * uSize;
        // Distance to the sewn edges: fly, bottom and top.
        float hem = min(uSize.x - m.x, min(uSize.y - m.y, m.y));
        // Behind the fringe the edge of the cloth shows only in gaps between threads: no ink there.
        if (uBraid.r > 0.0 && hem < 0.024) outInk.r = 0.0;
        if (uBraid.r > 0.0 && hem < 0.0085) {
            // Narrow woven braid: rounded in profile, with a fine herringbone.
            float across = hem / 0.0085, along = hem == uSize.x - m.x ? m.y : m.x;
            float px = fwidth(along) / 0.0024, rib = sin((along + abs(across - 0.5) * 0.0036) / 0.0024 * 6.2831853) * (1.0 - smoothstep(0.25, 0.7, px));
            vec3 dir = hem == uSize.x - m.x ? b : t;
            vec3 bn = normalize(n + dir * rib * 0.35);
            vec3 base = uBraid * (0.94 + 0.14 * rib) * (0.72 + 0.28 * smoothstep(0.0, 0.3, min(across, 1.0 - across)));
            color = uToon > 0.5 ? toonShade(base * 1.15, n, v, sh, 0.0, 1.0) : yarn(base, bn, v, dir, sh, ao, seen);
            outColor = vec4(color, 1.0);
            return;
        }
        if (uToon > 0.5) { outColor = vec4(toonShade(albedo, n, v, sh, uSpec, 0.0), 1.0); return; }

        float px = max(fwidth(m.x), fwidth(m.y));
        vec2 w = m / 0.0009 * 6.2831853;
        n = normalize(n + (t * sin(w.x) * 0.06 + b * sin(w.y + step(0.0, sin(w.x)) * PI) * 0.1) * (1.0 - smoothstep(0.0002, 0.0005, px)));
        // Satin turns diffuse light into highlights: the glossier, the deeper the base colour.
        float keep = 1.0 - 0.3 * uSpec, nv = max(dot(n, v), 1e-3);
        float at = uRough * 0.5 + uLightTan * 0.22, ab = uRough * 1.35 + uLightTan * 0.22;
        // Coloured yarn colours its highlights too.
        vec3 shine = mix(vec3(1.0), albedo / max(lum(albedo), 0.12), 0.45);
        for (int i = 0; i < 3; i++) {
            float s = i == 0 ? sh : (1.0 - ao) * (uTraced > 0.5 ? 0.9 : 1.0);
            float ndl = dot(n, uDir[i]);
            vec3 c = albedo * keep * max((ndl + 0.06) / 1.06, 0.0) + albedo * sqrt(albedo) * max(-ndl, 0.0) * 0.22;
            c += shine * satin(n, v, t, b, uDir[i], at, ab) * uSpec * 2.4;
            color += c * uCol[i] * s;
        }
        color += albedo * keep * (ambient(n, ao, seen) + 0.1 * albedo * hemisphere(n) + 0.16 * ambient(-n, ao, 1.0));
        vec3 r = reflect(-v, n);
        float fresnel = 0.05 + 0.6 * pow(1.0 - nv, 5.0);
        color += shine * room(normalize(r - t * dot(r, t) * 0.45), clamp(uRough * 1.15, 0.2, 0.9)) * fresnel * uSpec * (1.0 - ao) * mix(0.55, 1.0, sh);
    } else if (uType == 1) {
        if (uToon > 0.5) { outColor = vec4(toonShade(pow(uBase, vec3(1.5)) * 0.85, n, v, sh, 1.0, 1.0), 1.0); return; }
        float a = max(uRough * uRough, 0.012) + uLightTan * 0.25, nv = max(dot(n, v), 1e-3);
        for (int i = 0; i < 3; i++) color += metalLight(n, v, uDir[i], uBase, a) * uCol[i] * (i == 0 ? sh : 1.0) * 0.8;
        color += room(reflect(-v, n), uRough) * envBRDF(uBase, uRough, nv) * mix(0.8, 1.0, sh) * 1.7;
        color += uBase * ambient(n, 0.0, seen) * 0.12;
    } else {
        vec3 t = normalize(vTangent);
        float cycles = fwidth(vUV.y) * uStripes.y, fade = 1.0 - smoothstep(0.2, 0.6, cycles);
        float stripe = 0.5 + 0.5 * sin(6.2831853 * (vUV.x * uStripes.x + vUV.y * uStripes.y)) * fade;
        vec3 base = uBase * mix(0.7, 1.16, stripe) * (1.0 - 0.28 * vAO.y);
        n = normalize(n + t * (stripe - 0.5) * 0.7);
        color = uToon > 0.5 ? toonShade(base * 1.15, n, v, sh, 0.0, 1.0) : yarn(base, n, v, t, sh, vAO.x * (uTraced > 0.5 ? 0.35 : 1.0), seen);
    }
    outColor = vec4(color, 1.0);
}`;

export const postVertex = `#version 300 es
void main() {
    gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

export const postFragment = `#version 300 es
precision highp float;
uniform int uMode;             // 0 develop, 1 develop with ink outlines, 2 add, 3 average of developed images
uniform sampler2D uColor;
uniform sampler2D uInkMask;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform float uScale;
uniform float uLine;
uniform vec2 uNearFar;
out vec4 outColor;

float distanceAt(vec2 uv) {
    float z = texture(uDepth, uv).r * 2.0 - 1.0, n = uNearFar.x, f = uNearFar.y;
    return 2.0 * n * f / (f + n - z * (f - n));
}
vec3 tonemap(vec3 c) {
    // Khronos PBR Neutral keeps the colours of the print where they are.
    float x = min(c.r, min(c.g, c.b)), off = x < 0.08 ? x - 6.25 * x * x : 0.04;
    c -= off;
    float peak = max(c.r, max(c.g, c.b));
    if (peak < 0.76) return c;
    float next = 1.0 - 0.0576 / (peak - 0.52);
    c *= next / peak;
    return mix(c, vec3(next), 1.0 - 1.0 / (0.15 * (peak - next) + 1.0));
}
vec3 encode(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
    vec2 uv = gl_FragCoord.xy * uTexel;
    vec4 c = texture(uColor, uv) * uScale;
    if (uMode == 2) { outColor = c; return; }
    if (uMode == 3) { outColor = c; return; }
    float alpha = clamp(c.a, 0.0, 1.0);
    // Sampling leaves a trace of shadow over the whole floor; drop it so the picture ends cleanly.
    if (max(c.r, max(c.g, c.b)) < 1e-4) alpha = max(alpha - 0.016, 0.0) / 0.984;
    vec3 rgb = c.a > 1e-4 ? encode(tonemap(max(c.rgb, 0.0) / c.a)) : vec3(0.0);
    if (uMode == 1) {
        // Lines where depth breaks; only surfaces that allow ink get them, so threads stay clean.
        float zc = distanceAt(uv), ic = texture(uInkMask, uv).r, edge = 0.0;
        for (int k = 0; k < 8; k++) {
            float a = float(k) * 0.3926991;
            vec2 o = vec2(cos(a), sin(a)) * uLine * uTexel;
            float za = distanceAt(uv + o), zb = distanceAt(uv - o), near = min(zc, min(za, zb));
            // Second difference: a smooth surface seen at a grazing angle makes no line.
            if (abs(za + zb - 2.0 * zc) > near * 0.0045 + 0.004) {
                edge = max(edge, za <= zb && za < zc ? texture(uInkMask, uv + o).r : zb < zc ? texture(uInkMask, uv - o).r : ic);
            }
        }
        rgb = mix(vec3(dot(rgb, vec3(0.2126, 0.7152, 0.0722))), rgb, 1.14);
        outColor = vec4(mix(clamp(rgb, 0.0, 1.0) * alpha, vec3(0.05, 0.045, 0.06), edge), max(alpha, edge));
        return;
    }
    float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
    outColor = vec4((rgb + grain / 255.0 * step(0.004, alpha)) * alpha, alpha);
}`;
