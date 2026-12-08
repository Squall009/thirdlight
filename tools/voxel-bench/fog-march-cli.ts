/**
 * What a fog march would cost on this GPU before one is built (`node tools/voxel-bench/run.mjs fog-march …`): a
 * stand-alone WebGPU page (no engine, nothing shipped) draws a fixed-step march through a 3D texture of density the
 * size of a plausible density window, at a reduced resolution of the render size, over a share of the view, and
 * composites it over the canvas, as a screen fog pass would. Engine-owned test data for measuring, not a product
 * feature: the engine's march, when built, is measured in Play by the headroom bench.
 *
 * Timed as the page's GPU measurement times a pass (game-host gpu-measure.ts): a fixed full-screen ballast loads each
 * frame past the display's cap so the GPU runs at its busy clock, frames are timed by when the GPU finished them
 * (`onSubmittedWorkDone`), and windows with the march drawn sit between windows without it; a reading is the frame
 * time a window with the march drawn adds over the mean of its two neighbours, repeated, its median with its spread
 * (interquartile range); a control reading (nothing drawn in either) gives the routine's own noise.
 *
 * Each case marches every covered pixel the full step count (no early exit once the fog is opaque: the worst case of
 * a thin bank), one trilinear read of the window a step, `--shade` one more texel load a step (a stand-in for the sun
 * field's shade line a lit step would read), between the eye and a fixed scene depth.
 *
 *   --render WxH     the render size the fractions are taken of (default 853x480: low's 1280 × 720 at its 0.667 scale)
 *   --viewport WxH   the canvas (default 1280x720)
 *   --window XxYxZ   the density window's texels (default 128x128x64: 0.5 m cells over 64 × 64 × 32 m, one byte a texel)
 *   --steps LIST     steps a ray (default 32,64)   --scales LIST  fractions of the render size a side (default 0.5,0.25)
 *   --covers LIST    shares of the view the bank covers (default 0.25,1)   --shade  also one shade read a step
 *   --depth-copy     instead of the march: what a copy of the scene's depth in the middle of the scene's pass costs (the
 *                    pass ended, its depth (32-bit, the render size) copied to a texture, the pass begun again loading
 *                    what it held), as three does for a program that reads the viewport's depth
 *   --presence       instead: what interactive fog adds (the presence field of fog-presence.ts on the interaction field's
 *                    256² window, rgba16float): its compute pass over every texel at its worst (every texel cleared, so
 *                    each reads the state upstream filtered, the press's two states and the density window three times,
 *                    and writes, then the copy back), alone and after an interaction-field-like pass of 1 and of 8
 *                    stamps (a capsule a stamp a texel); and the march's one more read a step (the field, filtered),
 *                    32 steps at half the render size over the whole view, with and without it
 *   --lamps LIST     also march with this many point lamps (half of them shadowed: one compare a lamp in a depth
 *                    texture standing in for the shadow atlas), read every --strides LIST-th step (default 1,2,4), over
 *                    the whole view only: a step reads a cell's header, then each listed lamp's record (a range test,
 *                    three's falloff, the compare where shadowed) from one storage buffer, as the engine's fog does;
 *                    every lamp is listed in every cell (an upper bound: the clusters list only the lamps reaching it)
 *   --frame MS       the loaded frame the ballast is tuned to (default 50)  --repeats N (default 5)  --window-s S (default 1.5)
 *   --out FILE       (default ~/.cache/thirdlight-voxel-bench/fog-march/<tag>.json)  --tag NAME
 *
 * Start it in a capped scope as every bench (run.mjs refuses otherwise). Not part of `npm test`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { launchGpuBrowser, parseViewport, serveStatic } from '../perf/frame-run';
import { benchDir } from './bench-dirs';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : fallback;
}
const nums = (v: string): number[] => v.split(',').map(Number);
const dims = (v: string): number[] => v.split('x').map(Number);

const RENDER = dims(arg('render', '853x480')) as [number, number];
const VIEWPORT = parseViewport(arg('viewport', '1280x720'));
const WINDOW = dims(arg('window', '128x128x64')) as [number, number, number];
const STEPS = nums(arg('steps', '32,64'));
const SCALES = nums(arg('scales', '0.5,0.25'));
const COVERS = nums(arg('covers', '0.25,1'));
const SHADE = process.argv.includes('--shade');
const DEPTH_COPY = process.argv.includes('--depth-copy');
const PRESENCE = process.argv.includes('--presence');
const LAMPS = process.argv.includes('--lamps') ? nums(arg('lamps', '4,16')) : [];
const STRIDES = nums(arg('strides', '1,2,4'));
const FRAME_MS = Number(arg('frame', '50'));
const REPEATS = Number(arg('repeats', '5'));
const WINDOW_S = Number(arg('window-s', '1.5'));
const TAG = arg('tag', 'fog-march');
const OUT = arg('out', join(benchDir('fog-march'), `${TAG}.json`));

/** One case drawn: its fog target's size, steps a ray, the share of the view covered, and whether a step reads a shade line. */
interface Case {
  readonly w: number;
  readonly h: number;
  readonly steps: number;
  readonly cover: number;
  readonly shade: boolean;
  /** The depth copy instead of a march. */
  readonly copy?: boolean;
  /** The presence field's pass (no march), after an interaction-like pass of this many stamps (0: none). */
  readonly presence?: { readonly stamps: number };
  /** The march also reads the presence field a step. */
  readonly presenceRead?: boolean;
  /** Point lamps the march reads (half shadowed), every `stride`-th step. */
  readonly lamps?: number;
  readonly stride?: number;
}

const PAGE = `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c" width="${VIEWPORT.width}" height="${VIEWPORT.height}"></canvas><script type="module">
const W = ${JSON.stringify(WINDOW)}, RENDER = ${JSON.stringify(RENDER)};
const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
const device = await adapter.requestDevice();
const info = adapter.info ?? {};
const canvas = document.getElementById('c');
const ctx = canvas.getContext('webgpu');
const format = navigator.gpu.getPreferredCanvasFormat();
ctx.configure({ device, format, alphaMode: 'opaque' });
// The density window: smooth banks of density 0 … 1, one byte a texel.
const win = device.createTexture({ size: W, dimension: '3d', format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
{
  const bpr = Math.ceil(W[0] / 256) * 256;
  const data = new Uint8Array(bpr * W[1] * W[2]);
  for (let z = 0; z < W[2]; z++) for (let y = 0; y < W[1]; y++) for (let x = 0; x < W[0]; x++) {
    const v = 0.5 + 0.25 * Math.sin(x * 0.21) * Math.cos(y * 0.17) + 0.25 * Math.sin(z * 0.29 + x * 0.05);
    data[z * bpr * W[1] + y * bpr + x] = Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  device.queue.writeTexture({ texture: win }, data, { bytesPerRow: bpr, rowsPerImage: W[1] }, W);
}
// The scene's depth (metres along the ray) at the render size, and the sun field's shade lines' stand-in (1024 × 512).
const depth = device.createTexture({ size: RENDER, format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
{
  const bpr = Math.ceil(RENDER[0] * 4 / 256) * 256;
  const d = new Float32Array(bpr / 4 * RENDER[1]);
  for (let y = 0; y < RENDER[1]; y++) for (let x = 0; x < RENDER[0]; x++) d[y * bpr / 4 + x] = 20 + 30 * (y / RENDER[1]);
  device.queue.writeTexture({ texture: depth }, d, { bytesPerRow: bpr }, RENDER);
}
const lines = device.createTexture({ size: [1024, 512], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
device.queue.writeTexture({ texture: lines }, new Float32Array(1024 * 512).map((_, i) => (i % 97) * 0.1), { bytesPerRow: 4096 }, [1024, 512]);
// The lamps' lists as the clusters pack them: a header a cell (16 × 9 tiles × 24 slices: offset << 10 | count), one
// index list holding every lamp (an upper bound), then each lamp's record (position and reach, colour and its shadow).
const CELLS = 16 * 9 * 24, MAX_LAMPS = 64;
const lampWords = new Uint32Array((CELLS + MAX_LAMPS + MAX_LAMPS * 2) * 4);
const lampFloats = new Float32Array(lampWords.buffer);
for (let c = 0; c < CELLS; c++) lampWords[c * 4] = 0; // count filled per case
for (let i = 0; i < MAX_LAMPS; i++) {
  lampWords[(CELLS + i) * 4] = i;
  const r = (CELLS + MAX_LAMPS + i * 2) * 4;
  lampFloats.set([20 + (i % 4) * 8, 3, 8 + Math.floor(i / 4) * 10, 14, 2, 1.6, 1.1, i % 2], r);
}
const lampBuf = device.createBuffer({ size: lampWords.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
const atlasT = device.createTexture({ size: [2048, 2048], format: 'depth16unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
{
  const e = device.createCommandEncoder();
  const p = e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: atlasT.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.6 } });
  p.end();
  device.queue.submit([e.finish()]);
}
const cmpSmp = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
const lin = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' });
const tri = 'struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f }; @vertex fn vs(@builtin(vertex_index) i: u32) -> V { let x = f32((i << 1u) & 2u); let y = f32(i & 2u); var o: V; o.p = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0); o.uv = vec2f(x, y); return o; }';
// The ballast: a fixed full-screen load (a loop of arithmetic a pixel), drawn n times into a target of the canvas's size.
const ballastModule = device.createShaderModule({ code: tri + ' @fragment fn fs(v: V) -> @location(0) vec4f { var a = v.uv.x; for (var i = 0; i < 48; i++) { a = fract(sin(a * 12.9898 + f32(i)) * 43758.5453); } return vec4f(a, a, a, 1.0); }' });
const ballastTarget = device.createTexture({ size: [canvas.width, canvas.height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
const ballastPipe = device.createRenderPipeline({ layout: 'auto', vertex: { module: ballastModule, entryPoint: 'vs' }, fragment: { module: ballastModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } });
// The presence field's state pair, the press's two states (256², rgba16float) and the stamps (12 floats each).
const P = 256;
const pTex = (usage) => device.createTexture({ size: [P, P], format: 'rgba16float', usage });
const pRead = pTex(GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
const pWrite = pTex(GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);
const motionT = pTex(GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.STORAGE_BINDING);
const spanT = pTex(GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING);
const stampBuf = device.createBuffer({ size: 8 * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(stampBuf, 0, new Float32Array(8 * 12).map((_, i) => [10 + (i >> 4) * 4, 20, 10.1 + (i >> 4) * 4, 20, 0, 1.8, 0.5, 1, 1.5, 0, 1, 0][i % 12]));
const pressCode = \`
@group(0) @binding(0) var<storage, read> st: array<vec4f>;
@group(0) @binding(1) var<uniform> n: vec4f;
@group(0) @binding(2) var outA: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var outB: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let x = g.x % 256u; let y = g.x / 256u;
  let p = (vec2f(f32(x), f32(y)) + 0.5) * 0.25;
  var a = vec4f(0.0); var b = vec4f(0.0);
  for (var i = 0; i < i32(n.x); i++) {
    let s0 = st[i * 3]; let s1 = st[i * 3 + 1]; let s2 = st[i * 3 + 2];
    let e = s0.zw - s0.xy; let t = clamp(dot(p - s0.xy, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
    let q = min(length(p - (s0.xy + e * t)) / s1.z, 1.0); let k = 1.0 - q * q; let v = s1.w * k * k;
    if (v > a.z) { a = vec4f(s2.xy, v, s1.x); b = vec4f(s1.y, v * s2.z, s1.z, v); }
  }
  textureStore(outA, vec2u(x, y), a); textureStore(outB, vec2u(x, y), b);
}\`;
const presenceCode = \`
@group(0) @binding(0) var held: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var motion: texture_2d<f32>;
@group(0) @binding(3) var span: texture_2d<f32>;
@group(0) @binding(4) var win: texture_3d<f32>;
@group(0) @binding(5) var out: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let x = g.x % 256u; let y = g.x / 256u;
  let uv = (vec2f(f32(x), f32(y)) + 0.5) / 256.0;
  let m = textureSampleLevel(motion, smp, uv, 0.0);
  let top = textureSampleLevel(span, smp, uv, 0.0).x;
  let src = (vec2f(f32(x), f32(y)) + 0.5 - m.xy * 0.5 * (1.0 / 30.0) / 0.25) / 256.0;
  let h = textureSampleLevel(held, smp, src, 0.0);
  // The worst case: every texel cleared, the window read three times up the band.
  var rate = 0.0;
  for (var k = 0; k < 3; k++) {
    let at = vec3i(i32(x) % ${WINDOW[0]}, (k * 3 + i32(m.w)) % ${WINDOW[1]}, i32(y) % ${WINDOW[2]});
    rate = max(rate, textureLoad(win, at, 0).r);
  }
  let c = h.x; let kk = 1.0 / max(c, 1e-3);
  let left = max(c - h.w * kk * (1.0 / 30.0), 0.0);
  let amount = max(m.z, 0.5);
  let take = rate > 0.0 && amount > left;
  let nc = select(left, amount, take);
  textureStore(out, vec2u(x, y), vec4f(nc, nc * select(h.y * kk, m.w, take), nc * select(h.z * kk, top, take), nc * select(h.w * kk, rate, take)));
}\`;
const pressPipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: pressCode }), entryPoint: 'main' } });
const presencePipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: presenceCode }), entryPoint: 'main' } });
const clampSmp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
const presenceBind = device.createBindGroup({ layout: presencePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: pRead.createView() }, { binding: 1, resource: clampSmp }, { binding: 2, resource: motionT.createView() }, { binding: 3, resource: spanT.createView() }, { binding: 4, resource: win.createView() }, { binding: 5, resource: pWrite.createView() }] });
const pressBinds = {};
function pressBind(count) {
  if (pressBinds[count]) return pressBinds[count];
  const ubuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ubuf, 0, new Float32Array([count, 0, 0, 0]));
  return (pressBinds[count] = device.createBindGroup({ layout: pressPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: stampBuf } }, { binding: 1, resource: { buffer: ubuf } }, { binding: 2, resource: motionT.createView() }, { binding: 3, resource: spanT.createView() }] }));
}
const marchCode = (shade, presenceRead, stride) => tri + \`
@group(0) @binding(0) var win: texture_3d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var depthT: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: vec4f; // steps, cover (share of the view, a centred square of it), target w, h
@group(0) @binding(4) var linesT: texture_2d<f32>;
\${presenceRead ? '@group(0) @binding(5) var presT: texture_2d<f32>;' : ''}
\${stride > 0 ? '@group(0) @binding(6) var<storage, read> lamps: array<vec4u>; @group(0) @binding(7) var atlasT: texture_depth_2d; @group(0) @binding(8) var cmpSmp: sampler_comparison;' : ''}
\${stride > 0 ? \`fn lampsAt(p: vec3f, uv: vec2f, t: f32) -> vec3f {
  let tile = vec2u(min(uv * vec2f(16.0, 9.0), vec2f(15.0, 8.0)));
  let slice = u32(clamp(log2(max(t, 0.25)) * 3.0, 0.0, 23.0));
  let head = lamps[tile.x + 16u * (tile.y + 9u * slice)].x;
  let at = ${16 * 9 * 24}u + (head >> 10u);
  let count = head & 1023u;
  var sum = vec3f(0.0);
  for (var k = 0u; k < count; k++) {
    let idx = lamps[at + k].x;
    let r0 = bitcast<vec4f>(lamps[${16 * 9 * 24 + 64}u + idx * 2u]);
    let to = r0.xyz - p;
    let d = length(to);
    if (d < r0.w) {
      let r1 = bitcast<vec4f>(lamps[${16 * 9 * 24 + 64}u + idx * 2u + 1u]);
      let w = clamp(1.0 - pow(d / r0.w, 4.0), 0.0, 1.0);
      var c = r1.xyz * (w * w / max(d * d, 0.01));
      if (r1.w > 0.5) {
        let q = clamp(fract((p.xz - r0.xz) / 32.0 + 0.5), vec2f(0.01), vec2f(0.99)) * 0.125 + vec2f(f32(idx % 8u), f32(idx / 8u)) * 0.125;
        c *= textureSampleCompareLevel(atlasT, cmpSmp, q, clamp(d / 30.0, 0.0, 1.0));
      }
      sum += c;
    }
  }
  return sum;
}\` : ''}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = textureLoad(depthT, vec2i(v.uv * vec2f(\${RENDER[0]}.0, \${RENDER[1]}.0)), 0).r;
  let hw = sqrt(u.y) * 0.5;
  if (abs(v.uv.x - 0.5) > hw || abs(v.uv.y - 0.5) > hw) { return vec4f(0.0); }
  let rd = normalize(vec3f((v.uv.x - 0.5) * 1.6, (0.5 - v.uv.y) * 0.9, -1.0));
  let ro = vec3f(32.0, 6.0, 60.0);
  let n = i32(u.x);
  let t1 = min(d, 64.0);
  let dt = t1 / f32(n);
  // A step's jitter by pixel, so neighbouring pixels do not read the same texels in lockstep.
  let j = fract(sin(dot(v.p.xy, vec2f(12.9898, 78.233))) * 43758.5453);
  var tr = 1.0;
  var col = vec3f(0.0);
  var sl = vec3f(0.0);
  var wl = 0.0;
  // The steps read are the same for every pixel (the engine moves them by the frame): a pixel's own would diverge in a SIMD group.
  let phase = 0;
  for (var i = 0; i < n; i++) {
    let p = ro + rd * ((f32(i) + j) * dt);
    var dens = textureSampleLevel(win, smp, p / vec3f(64.0, 32.0, 64.0), 0.0).r * 0.5;
    \${presenceRead ? 'let pr = textureSampleLevel(presT, smp, p.xz / 64.0, 0.0); dens *= 1.0 - pr.x * select(0.0, 1.0, p.y * pr.x > pr.y);' : ''}
    var light = 1.0;
    \${shade ? 'light = textureLoad(linesT, vec2i(i32(p.x * 4.0) & 1023, i32(p.z * 4.0) & 511), 0).r;' : ''}
    let a = exp(-dens * dt);
    col += tr * (1.0 - a) * vec3f(0.85, 0.9, 0.92) * light;
    \${stride > 0 ? \`if ((i + phase) % \${stride} == 0) { let sw = tr * (1.0 - a); sl += lampsAt(p, v.uv, (f32(i) + j) * dt) * sw; wl += sw; }\` : ''}
    tr *= a;
  }
  \${stride > 0 ? 'col += sl * ((1.0 - tr) / max(wl, 1e-6)) * 0.318;' : ''}
  return vec4f(col, 1.0 - tr);
}\`;
const compositeModule = device.createShaderModule({ code: tri + ' @group(0) @binding(0) var fogT: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @fragment fn fs(v: V) -> @location(0) vec4f { return textureSampleLevel(fogT, smp, v.uv, 0.0); }' });
const compositePipe = device.createRenderPipeline({ layout: 'auto', vertex: { module: compositeModule, entryPoint: 'vs' }, fragment: { module: compositeModule, entryPoint: 'fs', targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] } });
const marchPipes = {};
function marchPipe(shade, presenceRead, stride) {
  const key = String(shade) + String(presenceRead) + stride;
  if (marchPipes[key]) return marchPipes[key];
  const m = device.createShaderModule({ code: marchCode(shade, presenceRead, stride) });
  return (marchPipes[key] = device.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] } }));
}
let drawn = null; // { pipe, bind, target, compositeBind }
let ballast = 0;
const depthA = device.createTexture({ size: RENDER, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
const depthB = device.createTexture({ size: RENDER, format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
let copying = false;
let presence = null; // { stamps }
function setCase(c) {
  copying = c !== null && c.copy === true;
  presence = c !== null && c.presence ? c.presence : null;
  if (c === null || copying || presence !== null) { drawn = null; return; }
  const stride = c.lamps ? c.stride : 0;
  const pipe = marchPipe(c.shade, c.presenceRead === true, stride);
  if (stride > 0) {
    for (let cell = 0; cell < CELLS; cell++) lampWords[cell * 4] = c.lamps;
    device.queue.writeBuffer(lampBuf, 0, lampWords);
  }
  const target = device.createTexture({ size: [c.w, c.h], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const ubuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ubuf, 0, new Float32Array([c.steps, c.cover, c.w, c.h]));
  const entries = [{ binding: 0, resource: win.createView() }, { binding: 1, resource: lin }, { binding: 2, resource: depth.createView() }, { binding: 3, resource: { buffer: ubuf } }];
  if (c.shade) entries.push({ binding: 4, resource: lines.createView() });
  if (c.presenceRead) entries.push({ binding: 5, resource: pRead.createView() });
  if (stride > 0) entries.push({ binding: 6, resource: { buffer: lampBuf } }, { binding: 7, resource: atlasT.createView() }, { binding: 8, resource: cmpSmp });
  const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
  const compositeBind = device.createBindGroup({ layout: compositePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: target.createView() }, { binding: 1, resource: lin }] });
  drawn = { pipe, bind, target, compositeBind };
}
const done = [];
// At most two frames in flight, as a swap chain holds them: past the cap the queue would otherwise grow without end.
let inFlight = 0;
function frame() {
  requestAnimationFrame(frame);
  if (inFlight >= 2) return;
  inFlight++;
  const enc = device.createCommandEncoder();
  if (ballast > 0) {
    const p = enc.beginRenderPass({ colorAttachments: [{ view: ballastTarget.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    p.setPipeline(ballastPipe);
    for (let i = 0; i < ballast; i++) p.draw(3);
    p.end();
  }
  // The scene's pass at the render size (its depth): one pass, or two with the depth copied between them.
  {
    const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depthA.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 } });
    p.end();
    if (copying) {
      enc.copyTextureToTexture({ texture: depthA }, { texture: depthB }, RENDER);
      const q = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depthA.createView(), depthLoadOp: 'load', depthStoreOp: 'store' } });
      q.end();
    }
  }
  if (presence !== null) {
    const c = enc.beginComputePass();
    if (presence.stamps > 0) { c.setPipeline(pressPipe); c.setBindGroup(0, pressBind(presence.stamps)); c.dispatchWorkgroups(P * P / 64); }
    c.setPipeline(presencePipe); c.setBindGroup(0, presenceBind); c.dispatchWorkgroups(P * P / 64);
    c.end();
    enc.copyTextureToTexture({ texture: pWrite }, { texture: pRead }, [P, P]);
  }
  if (drawn !== null) {
    const p = enc.beginRenderPass({ colorAttachments: [{ view: drawn.target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
    p.setPipeline(drawn.pipe); p.setBindGroup(0, drawn.bind); p.draw(3); p.end();
  }
  const out = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.3, 0.4, 0.5, 1] }] });
  if (drawn !== null) { out.setPipeline(compositePipe); out.setBindGroup(0, drawn.compositeBind); out.draw(3); }
  out.end();
  device.queue.submit([enc.finish()]);
  device.queue.onSubmittedWorkDone().then(() => { inFlight--; done.push(performance.now()); });
}
requestAnimationFrame(frame);
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
async function record(s) {
  const from = done.length;
  await wait(s);
  const t = done.slice(from);
  // Fewer than three frames in the window: slower than any frame measured here.
  return t.length < 3 ? Infinity : (t[t.length - 1] - t[0]) / (t.length - 1);
}
window.__probe = {
  info: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description },
  async tune(targetMs) {
    // Doubling then halving the gap to the ballast whose frame is the target's.
    let lo = 0, hi = 1;
    ballast = hi; await wait(0.4);
    while ((await record(0.8)) < targetMs && hi < 1 << 14) { lo = hi; hi *= 2; ballast = hi; await wait(0.4); }
    while (hi - lo > Math.max(1, hi >> 5)) { const mid = (lo + hi) >> 1; ballast = mid; await wait(0.4); if ((await record(0.8)) < targetMs) lo = mid; else hi = mid; }
    ballast = hi; await wait(0.4);
    return { ballast, frameMs: await record(1.5) };
  },
  async reading(c, windowS, settleS) {
    // off, on, off: the frame time the case adds over the mean of its neighbours.
    setCase(null); await wait(settleS); const a = await record(windowS);
    setCase(c); await wait(settleS); const b = await record(windowS);
    setCase(null); await wait(settleS); const d = await record(windowS);
    return { ms: b - (a + d) / 2, offMs: (a + d) / 2, onMs: b };
  },
};
window.__ready = true;
</script></body></html>`;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 === 1 ? s[s.length >> 1]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
}
function iqr(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const q = (p: number): number => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]!;
  return q(0.75) - q(0.25);
}

const dir = join(dirname(OUT), `${TAG}-page`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'index.html'), PAGE);
const site = await serveStatic(dir);
const browser = await launchGpuBrowser({ vsync: true });
try {
  const page = await browser.newPage({ viewport: VIEWPORT });
  page.on('console', (m) => { if (m.type() === 'error') console.error(`page: ${m.text()}`); });
  page.on('pageerror', (e) => console.error(`page error: ${String(e)}`));
  await page.goto(`${site.url}/index.html`);
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true, null, { timeout: 30_000 });
  const info = await page.evaluate(() => (window as unknown as { __probe: { info: unknown } }).__probe.info);
  const tuned = await page.evaluate((ms) => (window as unknown as { __probe: { tune(ms: number): Promise<{ ballast: number; frameMs: number }> } }).__probe.tune(ms), FRAME_MS);
  console.log(`fog-march: adapter ${JSON.stringify(info)}; ballast ${tuned.ballast} draws, frame ${tuned.frameMs.toFixed(2)} ms past the cap; load ${loadavg().map((x) => x.toFixed(1)).join(' ')}`);
  const cases: Array<{ name: string; c: Case | null }> = [{ name: 'control (nothing drawn)', c: null }];
  if (PRESENCE) {
    const w = Math.round(RENDER[0] * 0.5);
    const h = Math.round(RENDER[1] * 0.5);
    cases.push({ name: 'presence pass (256², every texel cleared) and its copy', c: { w: 0, h: 0, steps: 0, cover: 0, shade: false, presence: { stamps: 0 } } });
    for (const n of [1, 8]) cases.push({ name: `an interaction-like pass of ${n} stamp${n > 1 ? 's' : ''}, then the presence pass and its copy`, c: { w: 0, h: 0, steps: 0, cover: 0, shade: false, presence: { stamps: n } } });
    cases.push({ name: `32 steps, ${w}×${h} (0.5 a side), whole view`, c: { w, h, steps: 32, cover: 1, shade: false } });
    cases.push({ name: `32 steps, ${w}×${h} (0.5 a side), whole view, the presence field read a step`, c: { w, h, steps: 32, cover: 1, shade: false, presenceRead: true } });
  } else if (DEPTH_COPY) cases.push({ name: `the scene's depth copied mid-pass (${RENDER[0]}×${RENDER[1]}, 32-bit)`, c: { w: 0, h: 0, steps: 0, cover: 0, shade: false, copy: true } });
  else for (const steps of STEPS) for (const scale of SCALES) for (const cover of COVERS) {
    const w = Math.round(RENDER[0] * scale);
    const h = Math.round(RENDER[1] * scale);
    cases.push({ name: `${steps} steps, ${w}×${h} (${scale} a side), bank over ${cover * 100}% of the view${SHADE ? ', a shade read a step' : ''}`, c: { w, h, steps, cover, shade: SHADE } });
    if (cover === 1)
      for (const lamps of LAMPS)
        for (const stride of STRIDES) cases.push({ name: `${steps} steps, ${w}×${h} (${scale} a side), whole view, ${lamps} lamps (half shadowed) every ${stride === 1 ? '' : `${stride}th `}step`, c: { w, h, steps, cover, shade: SHADE, lamps, stride } });
  }
  const samples = new Map<string, number[]>(cases.map((k) => [k.name, []]));
  for (let r = 0; r < REPEATS; r++) {
    // The order turned each repeat, so a drift over the run falls on every case alike.
    for (let i = 0; i < cases.length; i++) {
      const k = cases[(i + r) % cases.length]!;
      const got = await page.evaluate(([c, w]) => (window as unknown as { __probe: { reading(c: unknown, w: number, s: number): Promise<{ ms: number }> } }).__probe.reading(c, w as number, 0.4), [k.c, WINDOW_S] as const);
      samples.get(k.name)!.push(got.ms);
    }
    console.log(`fog-march: repeat ${r + 1} of ${REPEATS} done`);
  }
  const noise = iqr(samples.get(cases[0]!.name)!);
  const rows = cases.map((k) => {
    const s = samples.get(k.name)!;
    const m = median(s);
    const spread = iqr(s);
    const below = k.c !== null && !(m > spread && m > noise);
    return { name: k.name, case: k.c, samples: s.map((x) => Math.round(x * 100) / 100), medianMs: Math.round(m * 100) / 100, spreadMs: Math.round(spread * 100) / 100, belowResolution: below };
  });
  for (const r of rows) console.log(`  ${r.name}: ${r.belowResolution ? 'below resolution' : `${r.medianMs} ms`} (median ${r.medianMs}, spread ${r.spreadMs}; ${r.samples.join(' ')})`);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ bench: 'fog-march', adapter: info, render: RENDER, viewport: VIEWPORT, window: WINDOW, windowBytes: WINDOW[0] * WINDOW[1] * WINDOW[2], ballast: tuned, repeats: REPEATS, windowS: WINDOW_S, noiseMs: noise, load: loadavg(), rows }, null, 2));
  console.log(`fog-march: ${OUT}`);
} finally {
  await browser.close();
  await site.close();
}
