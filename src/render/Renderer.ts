import { Vec3, lookAt, multiply, orthographic, transformPoint, type Mat4 } from '../core/math';
import type { RGB } from '../core/color';
import type { Geometry, ImageTexture, Mesh, ThreadSet } from '../scene/Mesh';
import { depthFragment, depthVertex, mainFragment, mainVertex, postFragment, postVertex } from './shaders';

export interface Light { dir: Vec3; color: RGB }
export interface LightRig {
    key: Light;
    fill: Light;
    rim: Light;
    sky: RGB;
    ground: RGB;
    /** Angular radius of the key light, radians: larger gives softer shadows. */
    radius: number;
}

export interface Frame {
    meshes: Mesh[];
    viewProj: Mat4;
    eye: Vec3;
    rig: LightRig;
    /** World box around everything that casts a shadow. */
    casters: { min: Vec3; max: Vec3 };
    floorShadow: number;
    /** Draw only the floor shadow, for a separate layer. */
    floorOnly?: boolean;
    /** Anime style: ink lines `line` pixels wide. */
    toon?: { line: number; nearFar: [number, number] } | null;
}

/** Sum of jittered passes; see `Renderer.addPass`. */
export interface Exposure { width: number; height: number; count: number; texture: WebGLTexture; framebuffer: WebGLFramebuffer; developed: boolean }

interface Buffers { vao: WebGLVertexArrayObject; buffers: (WebGLBuffer | null)[]; revision: number; layout: number; count: number; threadRevision: number; threadLayout: number }
interface DepthMap { size: number; texture: WebGLTexture; framebuffer: WebGLFramebuffer; vp: Mat4; info: [number, number, number, number] }
interface SceneTarget {
    width: number; height: number; samples: number; msaa: WebGLFramebuffer; resolved: WebGLFramebuffer;
    renderbuffers: WebGLRenderbuffer[]; color: WebGLTexture; ink: WebGLTexture; depth: WebGLTexture;
}
interface Program { program: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }

const TYPES = { cloth: 0, metal: 1, cord: 2, floor: 3 } as const;
/** Mirrored model matrices reverse triangle winding. */
const mirrored = (m: Mat4) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0;
/** Low-discrepancy sequence, so any number of passes covers its domain evenly. */
const halton = (index: number, base: number) => {
    let f = 1, r = 0;
    for (let i = index; i > 0; i = Math.floor(i / base)) { f /= base; r += f * (i % base); }
    return r;
};

/**
 * WebGL 2 renderer with two ways to draw the same frame.
 *
 * `preview` is one fast pass for motion. `addPass` adds one jittered pass to an
 * exposure: another point of the area light, another direction of ambient light
 * with its own shadow map and another sub-pixel offset. A few dozen passes give
 * true soft shadows, shading inside the folds and clean edges on fine threads.
 */
export class Renderer {
    readonly gl: WebGL2RenderingContext;
    readonly canvas: HTMLCanvasElement;
    readonly maxTexture: number;
    private readonly maxSamples: number;
    private main: Program[] = [];
    private depth: Program[] = [];
    private post!: Program;
    private empty!: WebGLVertexArrayObject;
    private keyMap!: DepthMap;
    private skyMap!: DepthMap;
    private compare!: WebGLSampler;
    private raw!: WebGLSampler;
    private white!: WebGLTexture;
    private preciseSum = false;
    private readonly meshes = new Map<Geometry, Buffers>();
    private readonly textures = new Map<ImageTexture, WebGLTexture>();
    private readonly targets = new Map<string, SceneTarget>();
    private lost = false;

    constructor(canvas: HTMLCanvasElement) {
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true });
        if (!gl) throw new Error('Нужен браузер с поддержкой WebGL 2.');
        this.gl = gl; this.canvas = canvas;
        this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
        this.maxSamples = gl.getParameter(gl.MAX_SAMPLES) as number;
        this.initialize();
        canvas.addEventListener('webglcontextlost', this.onLost);
        canvas.addEventListener('webglcontextrestored', this.onRestored);
    }

    get isLost() { return this.lost; }

    private compile(vertex: string, fragment: string): Program {
        const gl = this.gl, program = gl.createProgram()!;
        for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source); gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Shader: ${gl.getShaderInfoLog(shader)}`);
            gl.attachShader(program, shader); gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Program: ${gl.getProgramInfoLog(program)}`);
        const u: Program['u'] = {}, count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
        for (let i = 0; i < count; i++) {
            const name = gl.getActiveUniform(program, i)!.name.replace(/\[0\]$/, '');
            u[name] = gl.getUniformLocation(program, name);
        }
        return { program, u };
    }

    private initialize() {
        const gl = this.gl;
        if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('Видеокарта не поддерживает нужный формат изображения.');
        this.preciseSum = !!gl.getExtension('EXT_float_blend') && !!gl.getExtension('EXT_color_buffer_float');
        this.main = [this.compile(mainVertex(false), mainFragment), this.compile(mainVertex(true), mainFragment)];
        this.depth = [this.compile(depthVertex(false), depthFragment), this.compile(depthVertex(true), depthFragment)];
        this.post = this.compile(postVertex, postFragment);
        this.empty = gl.createVertexArray()!;
        this.keyMap = this.depthMap(this.maxTexture >= 8192 ? 3072 : 2048);
        this.skyMap = this.depthMap(1536);
        const sampler = (values: [number, number][]) => {
            const s = gl.createSampler()!;
            for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], ...values]) gl.samplerParameteri(s, k, v);
            return s;
        };
        this.compare = sampler([[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
            [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]);
        this.raw = sampler([[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_COMPARE_MODE, gl.NONE]]);
        this.white = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, this.white);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
        gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    }

    private depthMap(size: number): DepthMap {
        const gl = this.gl, texture = gl.createTexture()!, framebuffer = gl.createFramebuffer()!;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
        gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { size, texture, framebuffer, vp: new Float32Array(16), info: [1, 1, 1, 1 / size] };
    }

    // --------------------------------------------------------------- resources

    private sync(mesh: Mesh) {
        const gl = this.gl, geometry = mesh.geometry, threads = mesh.threads;
        let res = this.meshes.get(geometry);
        if (res && res.layout !== geometry.layout) { this.forget(geometry, res); res = undefined; }
        if (!res) {
            res = { vao: gl.createVertexArray()!, buffers: [], revision: geometry.revision, layout: geometry.layout, count: geometry.indices.length, threadRevision: -1, threadLayout: -1 };
            gl.bindVertexArray(res.vao);
            const attributes: [Float32Array | null, number][] = [[geometry.positions, 3], [geometry.normals, 3], [geometry.uvs, 2], [geometry.tangents, 3], [geometry.ao, 2]];
            attributes.forEach(([data, size], location) => {
                if (!data?.length) { res!.buffers[location] = null; return; }
                const buffer = res!.buffers[location] = gl.createBuffer()!;
                gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
                gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
            });
            const index = res.buffers[5] = gl.createBuffer()!;
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
            this.meshes.set(geometry, res);
        } else {
            gl.bindVertexArray(res.vao);
            if (res.revision !== geometry.revision) {
                [geometry.positions, geometry.normals, geometry.uvs, geometry.tangents, geometry.ao].forEach((data, i) => {
                    if (!data || !res!.buffers[i]) return;
                    gl.bindBuffer(gl.ARRAY_BUFFER, res!.buffers[i]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
                });
                res.revision = geometry.revision;
            }
        }
        if (threads) this.syncThreads(res, threads);
        if (!res.buffers[3]) gl.vertexAttrib3f(3, 1, 0, 0);
        if (!res.buffers[4]) gl.vertexAttrib2f(4, 0, 0);
        return res;
    }

    private syncThreads(res: Buffers, t: ThreadSet) {
        const gl = this.gl;
        if (res.threadLayout !== t.layout) {
            for (const slot of [6, 7]) if (res.buffers[slot]) gl.deleteBuffer(res.buffers[slot]);
            res.buffers[6] = gl.createBuffer()!; res.buffers[7] = gl.createBuffer()!;
            gl.bindBuffer(gl.ARRAY_BUFFER, res.buffers[6]); gl.bufferData(gl.ARRAY_BUFFER, t.frames, gl.DYNAMIC_DRAW);
            for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(5 + i); gl.vertexAttribPointer(5 + i, 3, gl.FLOAT, false, 36, i * 12); gl.vertexAttribDivisor(5 + i, 1); }
            gl.bindBuffer(gl.ARRAY_BUFFER, res.buffers[7]); gl.bufferData(gl.ARRAY_BUFFER, t.seeds, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(8); gl.vertexAttribPointer(8, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(8, 1);
            res.threadLayout = t.layout; res.threadRevision = t.revision;
        } else if (res.threadRevision !== t.revision) {
            gl.bindBuffer(gl.ARRAY_BUFFER, res.buffers[6]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, t.frames);
            res.threadRevision = t.revision;
        }
    }

    private forget(geometry: Geometry, res: Buffers) {
        res.buffers.forEach(b => b && this.gl.deleteBuffer(b)); this.gl.deleteVertexArray(res.vao);
        this.meshes.delete(geometry);
    }

    private texture(asset: ImageTexture | null) {
        if (!asset || asset.disposed) return this.white;
        const existing = this.textures.get(asset);
        if (existing) return existing;
        const gl = this.gl, texture = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        // sRGB storage: filtering and mipmaps happen in linear light.
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, asset.source);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const ext = gl.getExtension('EXT_texture_filter_anisotropic');
        if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        this.textures.set(asset, texture);
        return texture;
    }

    private image(internal: number, format: number, type: number, width: number, height: number) {
        const gl = this.gl, texture = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, null);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        return texture;
    }

    /** Multisampled scene buffers and their single-sample copies, reused while the size stays the same. */
    private sceneTarget(name: string, width: number, height: number, samples: number) {
        const gl = this.gl, old = this.targets.get(name);
        if (old && old.width === width && old.height === height) return old;
        if (old) this.dropTarget(name, old);
        const count = Math.min(samples, this.maxSamples), msaa = gl.createFramebuffer()!, resolved = gl.createFramebuffer()!;
        const renderbuffers = [gl.RGBA16F, gl.R8, gl.DEPTH_COMPONENT24].map(format => {
            const r = gl.createRenderbuffer()!;
            gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, count, format, width, height);
            return r;
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, msaa);
        [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.DEPTH_ATTACHMENT].forEach((slot, i) => gl.framebufferRenderbuffer(gl.FRAMEBUFFER, slot, gl.RENDERBUFFER, renderbuffers[i]));
        const color = this.image(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, width, height), ink = this.image(gl.R8, gl.RED, gl.UNSIGNED_BYTE, width, height);
        const depth = this.image(gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, resolved);
        [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.DEPTH_ATTACHMENT].forEach((slot, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, gl.TEXTURE_2D, [color, ink, depth][i], 0));
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Не удалось создать буфер изображения.');
        const target: SceneTarget = { width, height, samples: count, msaa, resolved, renderbuffers, color, ink, depth };
        this.targets.set(name, target);
        return target;
    }

    private dropTarget(name: string, t: SceneTarget) {
        const gl = this.gl;
        gl.deleteFramebuffer(t.msaa); gl.deleteFramebuffer(t.resolved);
        t.renderbuffers.forEach(r => gl.deleteRenderbuffer(r));
        for (const texture of [t.color, t.ink, t.depth]) gl.deleteTexture(texture);
        this.targets.delete(name);
    }

    /** Resizes the canvas backing store to its CSS size and returns it in pixels. */
    fitCanvas() {
        const ratio = Math.min(window.devicePixelRatio || 1, 2), c = this.canvas;
        const width = Math.max(1, Math.round(c.clientWidth * ratio)), height = Math.max(1, Math.round(c.clientHeight * ratio));
        if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
        return { width, height, ratio };
    }

    // ----------------------------------------------------------------- drawing

    private drawMeshes(programs: Program[], frame: Frame, depthOnly: boolean, viewProj: Mat4) {
        const gl = this.gl;
        let current: Program | null = null;
        for (const mesh of frame.meshes) {
            const m = mesh.material, floor = m.type === 'floor';
            if (!mesh.visible || mesh.geometry.disposed || (mesh.threads && !mesh.threads.count)) continue;
            if (depthOnly ? !mesh.castShadow : !!frame.floorOnly && !floor) continue;
            const p = programs[mesh.threads ? 1 : 0], u = p.u;
            if (p !== current) { gl.useProgram(p.program); gl.uniformMatrix4fv(u.uViewProj, false, viewProj); gl.uniform1i(u.uTex, 0); current = p; }
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture(m.texture));
            gl.uniform1f(u.uTextured, m.texture ? 1 : 0); gl.uniform1f(u.uFlipU, m.flipU ? 1 : 0);
            gl.uniformMatrix4fv(u.uModel, false, mesh.model);
            if (mesh.threads) gl.uniform2fv(u.uThread, m.thread);
            if (!depthOnly) {
                gl.uniform1i(u.uType, TYPES[m.type]); gl.uniform3fv(u.uBase, m.color);
                gl.uniform1f(u.uRough, m.roughness); gl.uniform1f(u.uSpec, m.specular);
                gl.uniform2fv(u.uStripes, m.stripes); gl.uniform2fv(u.uSize, m.size); gl.uniform3fv(u.uBraid, m.braid);
                gl.uniform1f(u.uInk, m.type === 'cloth' || m.type === 'metal' ? 1 : 0);
                // The floor only darkens what lies behind it, so it must not hide anything.
                gl.depthMask(!floor);
            }
            gl.frontFace(mirrored(mesh.model) ? gl.CW : gl.CCW);
            const res = this.sync(mesh);
            if (mesh.threads) gl.drawElementsInstanced(gl.TRIANGLES, res.count, gl.UNSIGNED_INT, 0, mesh.threads.count);
            else gl.drawElements(gl.TRIANGLES, res.count, gl.UNSIGNED_INT, 0);
        }
        gl.frontFace(gl.CCW); gl.depthMask(true);
        gl.bindVertexArray(null);
    }

    private castShadows(map: DepthMap, dir: Vec3, frame: Frame) {
        const gl = this.gl, { min, max } = frame.casters;
        const centre = new Vec3().lerpVectors(min, max, 0.5), far = min.distanceTo(max);
        const view = lookAt(centre.clone().addScaled(dir, far), centre), out = new Float64Array(4);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
            transformPoint(view, x, y, z, out);
            for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], out[k]); hi[k] = Math.max(hi[k], out[k]); }
        }
        // Receivers further away than the far plane are clamped to it in the shader, so the map can hug the casters.
        const edge = 0.02, near = -hi[2] - edge, back = -lo[2] + edge;
        map.vp = multiply(orthographic(lo[0] - edge, hi[0] + edge, lo[1] - edge, hi[1] + edge, near, back), view);
        map.info = [hi[0] - lo[0] + edge * 2, hi[1] - lo[1] + edge * 2, back - near, 1 / map.size];
        gl.bindFramebuffer(gl.FRAMEBUFFER, map.framebuffer);
        gl.viewport(0, 0, map.size, map.size);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
        this.drawMeshes(this.depth, frame, true, map.vp);
        gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    private drawScene(frame: Frame, target: SceneTarget, viewProj: Mat4, traced: { sky: Vec3; key: Vec3 } | null) {
        const gl = this.gl, rig = frame.rig, key = traced?.key ?? rig.key.dir;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.msaa);
        gl.viewport(0, 0, target.width, target.height);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const maps: [number, WebGLTexture, WebGLSampler][] = [[1, this.keyMap.texture, this.compare], [2, this.keyMap.texture, this.raw], [3, this.skyMap.texture, this.compare]];
        for (const [unit, texture, sampler] of maps) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); gl.bindSampler(unit, sampler); }
        const lights = [{ dir: key, color: rig.key.color }, rig.fill, rig.rim];
        for (const { program, u } of this.main) {
            gl.useProgram(program);
            gl.uniform3f(u.uEye, frame.eye.x, frame.eye.y, frame.eye.z);
            gl.uniform3fv(u.uDir, lights.flatMap(l => [l.dir.x, l.dir.y, l.dir.z]));
            gl.uniform3fv(u.uCol, lights.flatMap(l => l.color));
            gl.uniform3fv(u.uSky, rig.sky); gl.uniform3fv(u.uGround, rig.ground);
            // Drawn shadows have a firm edge.
            gl.uniform1f(u.uLightTan, frame.toon ? 0.004 : Math.tan(rig.radius)); gl.uniform1f(u.uFloorShadow, frame.floorShadow);
            gl.uniform1i(u.uKeyMap, 1); gl.uniform1i(u.uKeyDepth, 2); gl.uniform1i(u.uSkyMap, 3);
            gl.uniformMatrix4fv(u.uKeyVP, false, this.keyMap.vp); gl.uniform4fv(u.uKeyInfo, this.keyMap.info);
            gl.uniformMatrix4fv(u.uSkyVP, false, this.skyMap.vp); gl.uniform4fv(u.uSkyInfo, this.skyMap.info);
            gl.uniform1f(u.uTraced, traced ? 1 : 0);
            if (traced) gl.uniform3f(u.uSkyDir, traced.sky.x, traced.sky.y, traced.sky.z);
            gl.uniform1f(u.uToon, frame.toon ? 1 : 0);
        }
        this.drawMeshes(this.main, frame, false, viewProj);
        for (const [unit] of maps) gl.bindSampler(unit, null);

        const w = target.width, h = target.height;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.msaa); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.resolved);
        gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE]);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | (frame.toon ? gl.DEPTH_BUFFER_BIT : 0), gl.NEAREST);
        if (frame.toon) {
            gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
            gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /** Full-screen pass. Modes: 0 develop, 1 develop with ink, 2 add, 3 average of developed images. */
    private develop(mode: number, source: WebGLTexture, target: WebGLFramebuffer | null, width: number, height: number, scale: number, frame: Frame, scene?: SceneTarget) {
        const gl = this.gl, u = this.post.u;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, width, height);
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(this.post.program);
        [source, scene?.ink ?? this.white, scene?.depth ?? this.white].forEach((texture, i) => { gl.activeTexture(gl.TEXTURE4 + i); gl.bindTexture(gl.TEXTURE_2D, texture); });
        gl.uniform1i(u.uColor, 4); gl.uniform1i(u.uInkMask, 5); gl.uniform1i(u.uDepth, 6);
        gl.uniform1i(u.uMode, mode); gl.uniform1f(u.uScale, scale); gl.uniform2f(u.uTexel, 1 / width, 1 / height);
        gl.uniform1f(u.uLine, Math.max(0.5, frame.toon?.line ?? 1)); gl.uniform2fv(u.uNearFar, frame.toon?.nearFar ?? [0.1, 100]);
        gl.bindVertexArray(this.empty); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
        for (let i = 4; i < 7; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, null); }
        gl.enable(gl.DEPTH_TEST);
    }

    /** One fast pass straight to the canvas. */
    preview(frame: Frame, width: number, height: number) {
        if (this.lost) return;
        this.release();
        this.castShadows(this.keyMap, frame.rig.key.dir, frame);
        const scene = this.sceneTarget('view', width, height, 4);
        this.drawScene(frame, scene, frame.viewProj, null);
        this.develop(frame.toon ? 1 : 0, scene.color, null, width, height, 1, frame, scene);
    }

    exposure(width: number, height: number): Exposure {
        const gl = this.gl, framebuffer = gl.createFramebuffer()!;
        const texture = this.preciseSum ? this.image(gl.RGBA32F, gl.RGBA, gl.FLOAT, width, height) : this.image(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { width, height, count: 0, texture, framebuffer, developed: false };
    }

    resetExposure(e: Exposure) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, e.framebuffer); gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        e.count = 0;
    }

    dropExposure(e: Exposure) { this.gl.deleteFramebuffer(e.framebuffer); this.gl.deleteTexture(e.texture); }

    /** Adds one jittered pass. `slot` picks the reusable scene buffers. */
    addPass(e: Exposure, frame: Frame, slot = 'view') {
        if (this.lost) return;
        const gl = this.gl, i = ++e.count, toon = !!frame.toon;
        if (i === 1) this.release();
        const key = frame.rig.key.dir.clone(), sky = new Vec3();
        if (!toon) {
            // A point on the disc of the key light, and a direction over the whole sphere for ambient light.
            const spread = Math.tan(frame.rig.radius) * Math.sqrt(halton(i, 2)), a = halton(i, 3) * Math.PI * 2;
            const x = new Vec3().crossVectors(new Vec3(0, 1, 0), key); if (x.lengthSq() < 1e-6) x.set(1, 0, 0); x.normalize();
            const y = new Vec3().crossVectors(key, x);
            key.addScaled(x, Math.cos(a) * spread).addScaled(y, Math.sin(a) * spread).normalize();
            const up = 1 - 2 * halton(i, 5), ring = Math.sqrt(Math.max(0, 1 - up * up)), b = halton(i, 7) * Math.PI * 2;
            sky.set(Math.cos(b) * ring, up, Math.sin(b) * ring);
            this.castShadows(this.skyMap, sky, frame);
        }
        if (!toon || i === 1 || slot !== 'view') this.castShadows(this.keyMap, key, frame);
        const jitter = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (halton(i, 2) - 0.5) * 2 / e.width, (halton(i, 3) - 0.5) * 2 / e.height, 0, 1]);
        const scene = this.sceneTarget(slot, e.width, e.height, 4);
        this.drawScene(frame, scene, multiply(jitter, frame.viewProj), toon ? null : { sky, key });
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        this.develop(toon ? 1 : 2, scene.color, e.framebuffer, e.width, e.height, 1, frame, scene);
        gl.disable(gl.BLEND);
        e.developed = toon;
    }

    /** Shows the current average on the canvas. */
    show(e: Exposure, frame: Frame) {
        if (!this.lost && e.count) this.develop(e.developed ? 3 : 0, e.texture, null, e.width, e.height, 1 / e.count, frame);
    }

    /** Average as premultiplied RGBA rows, bottom row first, without a border of `margin` pixels. */
    read(e: Exposure, frame: Frame, margin = 0) {
        const gl = this.gl, framebuffer = gl.createFramebuffer()!, renderbuffer = gl.createRenderbuffer()!;
        gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, e.width, e.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, renderbuffer);
        this.develop(e.developed ? 3 : 0, e.texture, framebuffer, e.width, e.height, 1 / Math.max(1, e.count), frame);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const width = e.width - margin * 2, height = e.height - margin * 2, pixels = new Uint8Array(width * height * 4);
        gl.readPixels(margin, margin, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer); gl.deleteRenderbuffer(renderbuffer);
        return pixels;
    }

    /** Frees the buffers of a named slot, e.g. after an export. */
    releaseSlot(slot: string) { const t = this.targets.get(slot); if (t) this.dropTarget(slot, t); }

    private release() {
        for (const [geometry, res] of this.meshes) if (geometry.disposed) this.forget(geometry, res);
        for (const [asset, texture] of this.textures) if (asset.disposed) { this.gl.deleteTexture(texture); this.textures.delete(asset); }
    }

    private onLost = (event: Event) => { event.preventDefault(); this.lost = true; };
    private onRestored = () => {
        this.meshes.clear(); this.textures.clear(); this.targets.clear();
        this.initialize(); this.lost = false;
        this.canvas.dispatchEvent(new CustomEvent('rendererrestored'));
    };

    dispose() {
        this.canvas.removeEventListener('webglcontextlost', this.onLost);
        this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
        for (const [name, t] of [...this.targets]) this.dropTarget(name, t);
        for (const [geometry, res] of [...this.meshes]) this.forget(geometry, res);
        for (const texture of this.textures.values()) this.gl.deleteTexture(texture);
        this.textures.clear();
    }
}
