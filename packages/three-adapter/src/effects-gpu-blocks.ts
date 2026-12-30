/**
 * What the blocks of an effect's Update and Initialize chains do to a
 * particle on the graphics card: the TSL twins of the reference evaluator's
 * blocks, for whichever pass runs them.
 *
 * A pass of one system has the block's numbers and what is wired to them
 * written into its program. A pass of many systems (effects-gpu-joint.ts)
 * reads them (`Block.stored`), and does the same with them.
 */
import type * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { CRUISE_GRAVITY, CRUISE_LEAN_MAX, CRUISE_LEAN_RATE, CRUISE_REST, MIN_PARTICLE_LIFETIME, type CompiledNode, type SystemProgram, type WireSource } from '@thirdlight/effects';

import type { GpuFlockView } from './effects-gpu-flock';
import { curveNode, gradientNode, hashFloat, hexLinear, normalize0, toLocalPoint, toLocalVector, toWorldDirection, toWorldPoint, toWorldVector, TslNoise, type N, type OriginNodes, type TslRng } from './effects-tsl';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { If, Loop, float, int, vec2, vec3, vec4, select } = TSL;

/** A block's numbers where a pass reads them, by the names of its fields. */
export interface StoredBlock {
  num(key: string): N;
  vec(key: string): N;
  color(key: string): N;
  /** The three directions of the axis the field names. */
  basis(key: string): [N, N, N];
  curve(key: string, t: N): N;
  gradient(key: string, t: N): N;
  noise: TslNoise;
}

/** A block of a chain: its numbers and wires, or (`stored`) only the fields its program is written by. */
export interface Block {
  readonly type: string;
  readonly fields: CompiledNode['fields'];
  readonly wired: CompiledNode['wired'];
  readonly stored?: StoredBlock;
}

/** The space particles move in: where the effect's own lies in it, and where it lies in the world (null: it is the same one). */
export interface Space {
  readonly effect: OriginNodes | null;
  readonly inWorld: OriginNodes | null;
}

/** What every system of an effect reads of its play: its slot's values (vars in the pass) and the batch's uniforms. */
export interface GpuDepthUniforms {
  viewProj: N;
  view: N;
  near: N;
  far: N;
  texture: THREE.Texture | null;
  size: N;
  enabled: boolean;
}

export interface SharedUniforms {
  dt: N;
  time: N;
  duration: N;
  worldTime: N;
  origin: OriginNodes;
  prevPosition: N;
  wind: { dir: N; strength: N; gust: N; freq: N; turb: N };
  params: Map<string, { node: N; type: string }>;
  /** 1 while the play spawns (its held particles do not age), 0 once it stopped. */
  playing: N;
  /** What moves about the scene near the play (Flee characters): how many, and each one's place in world space with its reach in w. */
  movers: { count: N; at(i: N): N };
  /** Scene depth (collide.depth): the view-projection of the frame it was drawn with, its texture and size. */
  depth: GpuDepthUniforms;
  perm: N;
}

export interface ParticleVars {
  pos: N;
  vel: N;
  age: N;
  life: N;
  color: N;
  baseColor: N;
  size: N;
  baseSize: N;
  rot: N;
  spin: N;
  mass: N;
  random: N;
  /** Initialize only: the direction the position block chose. */
  dir: N | null;
  /** Update only: its velocity as the step began (what its flock counted, and what a turn is measured from). */
  from: N | null;
}

export interface ValueCtx {
  /** What wires come from (null: no block has one). */
  sys: SystemProgram | null;
  shared: SharedUniforms;
  seed: N;
  p: ParticleVars | null;
  space: Space;
  /** What the particle sees of its flock, and how far (null: the system has none). */
  flock: { view(p: ParticleVars): GpuFlockView; readonly radius: number } | null;
}

const WIDTH: Record<string, number> = { float: 1, vec3: 3, color: 4 };

/** A var declared at this point of the shader (TSL declares a var where it is first used, which may be inside a branch). */
export function declare(zero: N, init: N): N {
  const v = zero.toVar();
  v.assign(init);
  return v;
}

function splatConst(d: unknown, type: string): N {
  const w = WIDTH[type] ?? 1;
  if (Array.isArray(d)) {
    if (w === 4) return d.length === 3 ? vec4(d[0], d[1], d[2], 1) : vec4(d[0], d[1], d[2], d[3] ?? 1);
    if (w === 3) return vec3(d[0], d[1], d[2]);
    return float(d[0] ?? 0);
  }
  const n = typeof d === 'number' ? d : 0;
  return w === 1 ? float(n) : w === 3 ? vec3(n) : vec4(n, n, n, 1);
}

/** Convert between port types (float → vec3/colour splat, vec3 ↔ colour) — `convertValue`. */
function convert(v: N, from: string, to: string): N {
  if (from === to) return v;
  if (from === 'float') return to === 'color' ? vec4(v, v, v, 1) : vec3(v);
  if (from === 'vec3' && to === 'color') return vec4(v, 1);
  if (from === 'color' && to === 'vec3') return v.xyz;
  return v;
}

function normalizedAge(p: ParticleVars): N {
  return select(p.life.greaterThan(0), TSL.min(float(1), p.age.div(p.life)), float(1));
}

function cycleNormalized(s: SharedUniforms): N {
  return s.time.div(s.duration);
}

/** A value node's output as TSL (a fresh expression per use: attribute reads see the particle as it is now). */
function valueOf(ctx: ValueCtx, nodeId: string, portId: string): N {
  const n = ctx.sys?.nodes.get(nodeId);
  if (n === undefined) return float(0);
  const out = n.ports.outputs.find((p) => p.id === portId);
  const type = out?.type ?? 'float';
  const f = n.fields;
  const input = (id: string): N => {
    const port = n.ports.inputs.find((p) => p.id === id);
    const w = n.wired[id];
    return w !== undefined ? wireValue(ctx, w) : splatConst(port?.default, port?.type ?? 'float');
  };
  const p = ctx.p;
  switch (n.type) {
    case 'value.float':
      return float(Number(f['value']));
    case 'value.vec3': {
      const v = f['value'] as number[];
      return vec3(v[0]!, v[1]!, v[2]!);
    }
    case 'value.color': {
      const c = hexLinear(String(f['color']), Number(f['alpha']));
      return vec4(c[0], c[1], c[2], c[3]);
    }
    case 'value.parameter': {
      const u = ctx.shared.params.get(String(f['key']));
      return u !== undefined ? u.node : splatConst(0, type);
    }
    case 'value.random':
      return float(Number(f['min'])).add(float(Number(f['max']) - Number(f['min'])).mul(hashFloat(ctx.seed, n.key)));
    case 'value.randomVec3': {
      const lo = f['min'] as number[];
      const hi = f['max'] as number[];
      const c = (a: number): N => float(lo[a]!).add(float(hi[a]! - lo[a]!).mul(hashFloat(ctx.seed, n.key, a + 1)));
      return vec3(c(0), c(1), c(2));
    }
    case 'value.curve':
    case 'value.gradient': {
      const src = f['input'];
      const t = src === 'random' ? hashFloat(ctx.seed, n.key) : src === 'effectTime' || p === null ? cycleNormalized(ctx.shared) : normalizedAge(p);
      return n.type === 'value.curve' ? curveNode(f['curve'] as number[], t) : gradientNode(f['gradient'] as number[], t);
    }
    case 'value.attribute': {
      if (p === null) return splatConst(0, type);
      switch (f['attribute']) {
        case 'position':
          return p.pos;
        case 'velocity':
          return p.vel;
        case 'age':
          return p.age;
        case 'normalizedAge':
          return normalizedAge(p);
        case 'lifetime':
          return p.life;
        case 'size':
          return p.size;
        case 'color':
          return p.color;
        case 'mass':
          return p.mass;
        case 'speed':
          return TSL.length(p.vel);
        default:
          return p.random;
      }
    }
    case 'value.time':
      return portId === 'normalized' ? cycleNormalized(ctx.shared) : ctx.shared.time;
    case 'math.add':
      return input('a').add(input('b'));
    case 'math.subtract':
      return input('a').sub(input('b'));
    case 'math.multiply':
      return input('a').mul(input('b'));
    case 'math.divide': {
      const a = input('a');
      const b = input('b');
      const w = WIDTH[type] ?? 1;
      const one = (x: N, y: N): N => select(y.equal(0), float(0), x.div(y));
      if (w === 1) return one(a, b);
      if (w === 3) return vec3(one(a.x, b.x), one(a.y, b.y), one(a.z, b.z));
      return vec4(one(a.x, b.x), one(a.y, b.y), one(a.z, b.z), one(a.w, b.w));
    }
    case 'math.min':
      return TSL.min(input('a'), input('b'));
    case 'math.max':
      return TSL.max(input('a'), input('b'));
    case 'math.lerp':
      return TSL.mix(input('a'), input('b'), input('t'));
    case 'math.oneMinus':
      return float(1).sub(input('in'));
    case 'math.sine':
      return TSL.sin(input('in'));
    case 'math.length':
      return TSL.length(input('in'));
    case 'math.normalize':
      return normalize0(input('in'));
    case 'math.combine':
      return vec3(input('x'), input('y'), input('z'));
    case 'math.split': {
      const v = input('in');
      return portId === 'x' ? v.x : portId === 'y' ? v.y : v.z;
    }
    default:
      return splatConst(0, type);
  }
}

function wireValue(ctx: ValueCtx, w: WireSource): N {
  return convert(valueOf(ctx, w.nodeId, w.portId), w.fromType, w.toType);
}

/** A block parameter: its wired input or its field. */
function num(ctx: ValueCtx, b: Block, key: string): N {
  if (b.stored !== undefined) return b.stored.num(key);
  const w = b.wired[key];
  if (w !== undefined) {
    const v = wireValue(ctx, w);
    return w.toType === 'float' ? v : v.x;
  }
  return float(Number(b.fields[key]));
}
function vecOf(ctx: ValueCtx, b: Block, key: string): N {
  if (b.stored !== undefined) return b.stored.vec(key);
  const w = b.wired[key];
  if (w !== undefined) {
    const v = wireValue(ctx, w);
    return w.toType === 'color' ? v.xyz : w.toType === 'float' ? vec3(v) : v;
  }
  const v = b.fields[key] as number[];
  return vec3(v[0]!, v[1]!, v[2]!);
}
function colOf(ctx: ValueCtx, b: Block, key: string): N {
  if (b.stored !== undefined) return b.stored.color(key);
  const w = b.wired[key];
  if (w !== undefined) {
    const v = wireValue(ctx, w);
    return w.toType === 'color' ? v : w.toType === 'vec3' ? vec4(v, 1) : vec4(v, v, v, 1);
  }
  const c = hexLinear(String(b.fields[key]), b.fields['alpha'] !== undefined ? Number(b.fields['alpha']) : 1);
  return vec4(c[0], c[1], c[2], c[3]);
}

const curveOf = (b: Block, key: string, t: N): N => b.stored?.curve(key, t) ?? curveNode(b.fields[key] as number[], t);
const gradientOf = (b: Block, key: string, t: N): N => b.stored?.gradient(key, t) ?? gradientNode(b.fields[key] as number[], t);
const basisOf = (b: Block, key: string): [N, N, N] => b.stored?.basis(key) ?? (axisBasis(String(b.fields[key])).map((v) => vec3(...v)) as [N, N, N]);

/** An axis by its name, and the two across it. */
export function axisBasis(axis: string): [Triple, Triple, Triple] {
  if (axis === 'x') return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (axis === 'z') return [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  return [[0, 1, 0], [1, 0, 0], [0, 0, 1]];
}
type Triple = [number, number, number];

/** A point, direction or change of the effect's space where the particles move. */
const simPoint = (s: Space, v: N): N => (s.effect !== null ? toWorldPoint(s.effect, v) : v);
const simDirection = (s: Space, d: N): N => (s.effect !== null ? toWorldDirection(s.effect, d) : normalize0(d));
const simVector = (s: Space, v: N): N => (s.effect !== null ? toWorldVector(s.effect, v) : v);
const effectPoint = (s: Space, p: N): N => (s.effect !== null ? toLocalPoint(s.effect, p) : p);
const fromWorldVector = (s: Space, v: N): N => (s.inWorld !== null ? toLocalVector(s.inWorld, v) : v);
/** A point the particles move through, in the world. */
export const worldPointOf = (s: Space, p: N): N => (s.inWorld !== null ? toWorldPoint(s.inWorld, p) : p);

export function applyUpdate(blk: Block, ctx: ValueCtx, m: N): void {
  const p = ctx.p!;
  const sh = ctx.shared;
  const dt = sh.dt;
  switch (blk.type) {
    case 'update.gravity':
      p.vel.assign(p.vel.add(fromWorldVector(ctx.space, vecOf(ctx, blk, 'acceleration')).mul(dt)));
      return;
    case 'update.drag':
      p.vel.assign(p.vel.mul(TSL.exp(num(ctx, blk, 'coefficient').negate().mul(dt).div(m))));
      return;
    case 'update.wind': {
      const worldPos = worldPointOf(ctx.space, p.pos);
      const w = sh.wind;
      const gust = float(0.5).add(float(0.5).mul(TSL.sin(sh.worldTime.mul(w.freq).mul(6.2831853).sub(worldPos.x.mul(0.08).mul(float(1).add(w.turb.mul(3)))))));
      const windV = fromWorldVector(ctx.space, w.dir.mul(w.strength.add(w.gust.mul(gust))));
      const f = float(1).sub(TSL.exp(num(ctx, blk, 'influence').negate().mul(dt).div(m)));
      p.vel.assign(p.vel.add(windV.sub(p.vel).mul(f)));
      return;
    }
    case 'update.vortex': {
      const c = simPoint(ctx.space, vecOf(ctx, blk, 'center'));
      const axis = simDirection(ctx.space, vecOf(ctx, blk, 'axis')).toVar();
      const r = p.pos.sub(c).toVar();
      const radial = r.sub(axis.mul(TSL.dot(r, axis))).toVar();
      const tangent = normalize0(TSL.cross(axis, radial));
      const inward = normalize0(radial).negate();
      const a = tangent.mul(num(ctx, blk, 'strength')).add(inward.mul(num(ctx, blk, 'pull')));
      p.vel.assign(p.vel.add(a.mul(dt.div(m))));
      return;
    }
    case 'update.turbulence': {
      const freq = num(ctx, blk, 'frequency');
      const scroll = sh.time.mul(num(ctx, blk, 'speed'));
      const q = vec3(p.pos.x.mul(freq), p.pos.y.mul(freq).add(scroll), p.pos.z.mul(freq)).toVar();
      const c = (blk.stored?.noise ?? new TslNoise(sh.perm)).curl(q, blk.stored?.num('octaves') ?? Math.round(Number(blk.fields['octaves'])));
      p.vel.assign(p.vel.add(c.mul(num(ctx, blk, 'strength').mul(dt).div(m))));
      return;
    }
    case 'update.attractor': {
      const target = simPoint(ctx.space, vecOf(ctx, blk, 'position'));
      const d = target.sub(p.pos).toVar();
      const dist = TSL.length(d).toVar();
      const radius = num(ctx, blk, 'radius').toVar();
      If(dist.greaterThanEqual(1e-6).and(radius.lessThanEqual(0).or(dist.lessThanEqual(radius))), () => {
        p.vel.assign(p.vel.add(d.mul(num(ctx, blk, 'strength').mul(dt).div(m.mul(dist)))));
      });
      return;
    }
    case 'update.flock': {
      const f = ctx.flock!.view(p);
      const near = TSL.min(float(1), f.near).toVar();
      const turn = f.velocity.sub(p.vel).mul(float(1).sub(TSL.exp(num(ctx, blk, 'align').negate().mul(near).mul(dt).div(m))));
      const close = f.middle.mul(num(ctx, blk, 'cohere').mul(near).mul(dt).div(m.mul(ctx.flock!.radius)));
      p.vel.assign(p.vel.add(turn).add(close).add(f.push.mul(num(ctx, blk, 'separate').mul(dt).div(m))));
      return;
    }
    case 'update.contain': {
      const local = effectPoint(ctx.space, p.pos);
      const d = local.sub(vecOf(ctx, blk, 'center')).toVar();
      const margin = TSL.max(float(1e-3), num(ctx, blk, 'margin'));
      const depth = TSL.clamp(TSL.abs(d).sub(vecOf(ctx, blk, 'size').mul(0.5)).div(margin).add(1), 0, 2);
      const back = TSL.sign(d).negate().mul(depth).mul(num(ctx, blk, 'strength')).toVar();
      p.vel.assign(p.vel.add(simVector(ctx.space, back).mul(dt.div(m))));
      return;
    }
    case 'update.flee':
      flee(blk, ctx, m);
      return;
    case 'update.cruise':
      cruise(blk, ctx);
      return;
    case 'update.size.curve':
      p.size.assign(p.baseSize.mul(curveOf(blk, 'curve', normalizedAge(p))));
      return;
    case 'update.color.gradient': {
      const g = gradientOf(blk, 'gradient', normalizedAge(p));
      p.color.assign(blk.fields['mode'] === 'set' ? g : p.color.mul(g));
      return;
    }
    case 'update.velocity.curve': {
      const cap = curveOf(blk, 'curve', normalizedAge(p)).toVar();
      const s = TSL.length(p.vel).toVar();
      If(s.greaterThan(cap), () => {
        p.vel.assign(p.vel.mul(cap.div(s)));
      });
      return;
    }
    default:
      return;
  }
}

/** The Flee characters block, mover by mover. */
function flee(blk: Block, ctx: ValueCtx, m: N): void {
  const p = ctx.p!;
  const sh = ctx.shared;
  // In the world, where the characters are: the size of the effect does not change how near one may come.
  const at = worldPointOf(ctx.space, p.pos).toVar();
  const radius = num(ctx, blk, 'radius').toVar();
  const away = vec3(0).toVar();
  Loop({ start: int(0), end: sh.movers.count, type: 'int', condition: '<', name: 'mover' }, ({ mover }: Record<string, N>) => {
    const body = sh.movers.at(mover).toVar();
    const d = at.sub(body.xyz).toVar();
    const dist = TSL.length(d).toVar();
    const reach = radius.add(body.w).toVar();
    If(dist.greaterThanEqual(1e-6).and(dist.lessThan(reach)), () => {
      away.addAssign(d.mul(float(1).sub(dist.div(reach)).div(dist)));
    });
  });
  p.vel.assign(p.vel.add(fromWorldVector(ctx.space, away).mul(num(ctx, blk, 'strength').mul(sh.dt).div(m))));
}

/** The Cruise block: the path flattened to its steepest, the speed brought within its range, the lean the turn needs. */
function cruise(blk: Block, ctx: ValueCtx): void {
  const p = ctx.p!;
  const dt = ctx.shared.dt;
  const up = normalize0(fromWorldVector(ctx.space, vec3(0, 1, 0))).toVar();
  const flat = (a: N): N => a.sub(up.mul(TSL.dot(a, up)));
  const keep = TSL.exp(num(ctx, blk, 'response').negate().mul(dt)).toVar();
  const speed = TSL.length(p.vel).toVar();
  const way = p.vel.toVar();
  If(speed.lessThan(CRUISE_REST), () => {
    const e1 = normalize0(TSL.cross(up, select(TSL.abs(up.x).lessThan(0.9), vec3(1, 0, 0), vec3(0, 0, 1)))).toVar();
    const a = p.random.mul(Math.PI * 2);
    way.assign(e1.mul(TSL.cos(a)).add(TSL.cross(up, e1).mul(TSL.sin(a))));
  }).Else(() => {
    const rise = TSL.dot(p.vel, up).toVar();
    const most = speed.mul(TSL.sin(num(ctx, blk, 'climb').mul(Math.PI / 180))).toVar();
    const level = flat(p.vel).toVar();
    If(TSL.abs(rise).greaterThan(most).and(TSL.length(level).greaterThan(1e-6)), () => {
      const r = TSL.sign(rise).mul(most.add(TSL.abs(rise).sub(most).mul(keep))).toVar();
      way.assign(normalize0(level).mul(TSL.sqrt(TSL.max(float(0), speed.mul(speed).sub(r.mul(r))))).add(up.mul(r)));
    });
  });
  const wanted = TSL.max(num(ctx, blk, 'speedMin'), TSL.min(num(ctx, blk, 'speedMax'), speed)).toVar();
  const now = wanted.add(speed.sub(wanted).mul(keep)).toVar();
  p.vel.assign(normalize0(way).mul(now));
  const lean = num(ctx, blk, 'lean').toVar();
  If(lean.greaterThan(0), () => {
    const before = flat(p.from).toVar();
    const after = flat(p.vel).toVar();
    const l = TSL.length(before).mul(TSL.length(after)).toVar();
    const turn = select(l.greaterThan(1e-8), TSL.dot(TSL.cross(before, after), up).div(l.mul(dt)), float(0));
    const roll = TSL.atan(now.mul(turn).div(CRUISE_GRAVITY)).mul(lean).mul(180 / Math.PI);
    const wantedRoll = TSL.clamp(roll, -CRUISE_LEAN_MAX, CRUISE_LEAN_MAX).negate();
    p.rot.addAssign(wantedRoll.sub(p.rot).mul(float(1).sub(TSL.exp(dt.mul(-CRUISE_LEAN_RATE)))));
  });
}

export function applyPost(blk: Block, ctx: ValueCtx, killed: N): void {
  const p = ctx.p!;
  switch (blk.type) {
    case 'update.collide.plane': {
      const point = simPoint(ctx.space, vecOf(ctx, blk, 'point'));
      const n = simDirection(ctx.space, vecOf(ctx, blk, 'normal')).toVar();
      const d = TSL.dot(p.pos.sub(point), n).toVar();
      If(d.lessThan(0), () => {
        p.pos.assign(p.pos.sub(n.mul(d)));
        const vn = TSL.dot(p.vel, n).toVar();
        If(vn.lessThan(0), () => {
          const tangential = p.vel.sub(n.mul(vn));
          p.vel.assign(tangential.mul(float(1).sub(num(ctx, blk, 'friction'))).add(n.mul(vn.negate().mul(num(ctx, blk, 'bounce')))));
        });
        if (blk.fields['kill'] === true) killed.assign(true);
        const loss = blk.stored?.num('lifetimeLoss') ?? Number(blk.fields['lifetimeLoss']);
        if (blk.stored !== undefined || loss > 0) p.age.assign(p.age.add(p.life.mul(loss)));
      });
      return;
    }
    case 'update.collide.depth':
      depthCollision(blk, ctx, killed);
      return;
    case 'update.kill.plane': {
      const point = simPoint(ctx.space, vecOf(ctx, blk, 'point'));
      const n = simDirection(ctx.space, vecOf(ctx, blk, 'normal'));
      If(TSL.dot(p.pos.sub(point), n).lessThan(0), () => {
        killed.assign(true);
      });
      return;
    }
    case 'update.kill.sphere': {
      const c = simPoint(ctx.space, vecOf(ctx, blk, 'center'));
      const inside = TSL.length(p.pos.sub(c)).lessThan(num(ctx, blk, 'radius'));
      If(blk.fields['mode'] === 'outside' ? inside.not() : inside, () => {
        killed.assign(true);
      });
      return;
    }
    case 'update.kill.box': {
      const local = effectPoint(ctx.space, p.pos);
      const c = vecOf(ctx, blk, 'center');
      const half = vecOf(ctx, blk, 'size').mul(0.5);
      const q = TSL.abs(local.sub(c)).toVar();
      const inside = q.x.lessThanEqual(half.x).and(q.y.lessThanEqual(half.y)).and(q.z.lessThanEqual(half.z));
      If(blk.fields['mode'] === 'inside' ? inside : inside.not(), () => {
        killed.assign(true);
      });
      return;
    }
    case 'update.kill.speed':
      If(TSL.length(p.vel).lessThan(num(ctx, blk, 'speed')), () => {
        killed.assign(true);
      });
      return;
    default:
      return;
  }
}

/**
 * Scene-depth collision: the particle's world position projected with the
 * view-projection of the last depth pre-pass; a particle behind the
 * visible surface by less than `thickness` is pushed back onto it along the
 * view ray and bounces off the surface normal rebuilt from neighbouring
 * depth samples.
 */
function depthCollision(blk: Block, ctx: ValueCtx, killed: N): void {
  const d = ctx.shared.depth;
  if (!d.enabled || d.texture === null) return;
  const p = ctx.p!;
  const world = worldPointOf(ctx.space, p.pos).toVar();
  const clip = d.viewProj.mul(vec4(world, 1)).toVar();
  If(clip.w.greaterThan(0), () => {
    const ndc = clip.xyz.div(clip.w).toVar();
    If(TSL.abs(ndc.x).lessThan(1).and(TSL.abs(ndc.y).lessThan(1)), () => {
      const uv = vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(-0.5).add(0.5)).toVar();
      const px = TSL.ivec2(uv.mul(d.size)).toVar();
      const viewZAt = (q: N): N => TSL.perspectiveDepthToViewZ(float(TSL.textureLoad(d.texture, q).x), d.near, d.far);
      const sceneZ = viewZAt(px).toVar();
      const partZ = d.view.mul(vec4(world, 1)).z.toVar();
      const thickness = Number(blk.fields['thickness']);
      // Behind the surface (further from the camera) by less than the thickness.
      If(partZ.lessThan(sceneZ).and(partZ.greaterThan(sceneZ.sub(thickness))), () => {
        const vx = viewZAt(px.add(TSL.ivec2(1, 0))).sub(sceneZ);
        const vy = viewZAt(px.add(TSL.ivec2(0, 1))).sub(sceneZ);
        // A view-space normal from the depth gradient, then world space (the view matrix's inverse rotation).
        const nView = normalize0(vec3(vx.negate(), vy, float(0.02)));
        const nWorld = normalize0(TSL.transpose(TSL.mat3(d.view)).mul(nView));
        const n = ctx.space.inWorld === null ? nWorld : normalize0(fromWorldVector(ctx.space, nWorld));
        p.pos.assign(p.pos.add(n.mul(sceneZ.sub(partZ))));
        const vn = TSL.dot(p.vel, n).toVar();
        If(vn.lessThan(0), () => {
          const tangential = p.vel.sub(n.mul(vn));
          p.vel.assign(tangential.mul(float(1).sub(num(ctx, blk, 'friction'))).add(n.mul(vn.negate().mul(num(ctx, blk, 'bounce')))));
        });
        if (blk.fields['kill'] === true) killed.assign(true);
      });
    });
  });
}

export function applyInit(blk: Block, ctx: ValueCtx, rng: TslRng): void {
  const p = ctx.p!;
  const offset = (v: N): void => {
    p.pos.assign(p.pos.add(simVector(ctx.space, v)));
  };
  const addVelocity = (v: N): void => {
    p.vel.assign(p.vel.add(simVector(ctx.space, v)));
  };
  const TAU = Math.PI * 2;
  switch (blk.type) {
    case 'init.position.point':
      offset(vecOf(ctx, blk, 'offset'));
      p.dir!.assign(vec3(0, 1, 0));
      return;
    case 'init.position.sphere': {
      const z = rng.next().mul(2).sub(1).toVar();
      const phi = rng.next().mul(TAU).toVar();
      const rr = TSL.sqrt(TSL.max(float(0), float(1).sub(z.mul(z))));
      const d = vec3(rr.mul(TSL.cos(phi)), z, rr.mul(TSL.sin(phi))).toVar();
      const r = blk.fields['surface'] === true ? num(ctx, blk, 'radius') : num(ctx, blk, 'radius').mul(TSL.pow(rng.next(), 1 / 3));
      offset(vecOf(ctx, blk, 'center').add(d.mul(r)));
      p.dir!.assign(d);
      return;
    }
    case 'init.position.box': {
      const c = vecOf(ctx, blk, 'center');
      const s = vecOf(ctx, blk, 'size').toVar();
      const ux = rng.next().sub(0.5).toVar();
      const uy = rng.next().sub(0.5).toVar();
      const uz = rng.next().sub(0.5).toVar();
      if (blk.fields['surface'] === true) {
        // A face picked by its area (the reference's order: −x, +x, −y, +y, −z, +z), then the point on it.
        const areas = [s.y.mul(s.z), s.y.mul(s.z), s.x.mul(s.z), s.x.mul(s.z), s.x.mul(s.y), s.x.mul(s.y)];
        const total = areas.reduce((a: N, x: N) => a.add(x));
        const pick = rng.next().mul(total).toVar();
        const face = int(0).toVar();
        for (let f = 0; f < 5; f++) {
          If(face.equal(f).and(pick.greaterThanEqual(areas[f])), () => {
            pick.assign(pick.sub(areas[f]));
            face.assign(f + 1);
          });
        }
        const side = select(face.bitAnd(1).equal(0), float(-0.5), float(0.5));
        const axis = face.shiftRight(1);
        ux.assign(select(axis.equal(0), side, ux));
        uy.assign(select(axis.equal(1), side, uy));
        uz.assign(select(axis.equal(2), side, uz));
      }
      offset(vec3(c.x.add(ux.mul(s.x)), c.y.add(uy.mul(s.y)), c.z.add(uz.mul(s.z))));
      p.dir!.assign(vec3(0, 1, 0));
      return;
    }
    case 'init.position.circle': {
      const [, e1, e2] = basisOf(blk, 'axis');
      const th = rng.next().mul(TAU).toVar();
      const r = blk.fields['edge'] === true ? num(ctx, blk, 'radius') : num(ctx, blk, 'radius').mul(TSL.sqrt(rng.next()));
      const radial = e1.mul(TSL.cos(th)).add(e2.mul(TSL.sin(th))).toVar();
      offset(vecOf(ctx, blk, 'center').add(radial.mul(r)));
      p.dir!.assign(radial);
      return;
    }
    case 'init.position.cone': {
      const [a, e1, e2] = basisOf(blk, 'axis');
      const th = rng.next().mul(TAU).toVar();
      const r = num(ctx, blk, 'radius').mul(TSL.sqrt(rng.next())).toVar();
      offset(vecOf(ctx, blk, 'center').add(e1.mul(r.mul(TSL.cos(th))).add(e2.mul(r.mul(TSL.sin(th))))));
      const angle = num(ctx, blk, 'angle').mul(Math.PI / 180);
      const cosT = float(1).sub(rng.next().mul(float(1).sub(TSL.cos(angle)))).toVar();
      const sinT = TSL.sqrt(TSL.max(float(0), float(1).sub(cosT.mul(cosT)))).toVar();
      const phi = rng.next().mul(TAU).toVar();
      p.dir!.assign(a.mul(cosT).add(e1.mul(sinT.mul(TSL.cos(phi))).add(e2.mul(sinT.mul(TSL.sin(phi))))));
      return;
    }
    case 'init.position.line': {
      const s = vecOf(ctx, blk, 'start');
      offset(TSL.mix(s, vecOf(ctx, blk, 'end'), rng.next()));
      p.dir!.assign(vec3(0, 1, 0));
      return;
    }
    case 'init.velocity': {
      const lo = vecOf(ctx, blk, 'min').toVar();
      const hi = vecOf(ctx, blk, 'max').toVar();
      const x = rng.range(lo.x, hi.x).toVar();
      const y = rng.range(lo.y, hi.y).toVar();
      const z = rng.range(lo.z, hi.z).toVar();
      addVelocity(vec3(x, y, z));
      return;
    }
    case 'init.velocity.direction':
      addVelocity(normalize0(p.dir!).mul(rng.range(num(ctx, blk, 'speedMin'), num(ctx, blk, 'speedMax'))));
      return;
    case 'init.lifetime':
      p.life.assign(TSL.max(float(MIN_PARTICLE_LIFETIME), rng.range(num(ctx, blk, 'min'), num(ctx, blk, 'max'))));
      return;
    case 'init.size': {
      const s = TSL.max(float(0), rng.range(num(ctx, blk, 'min'), num(ctx, blk, 'max'))).toVar();
      p.baseSize.assign(s);
      p.size.assign(s);
      return;
    }
    case 'init.color': {
      const c = colOf(ctx, blk, 'color').toVar();
      p.baseColor.assign(c);
      p.color.assign(c);
      return;
    }
    case 'init.color.gradient': {
      const c = gradientOf(blk, 'gradient', rng.next()).toVar();
      p.baseColor.assign(c);
      p.color.assign(c);
      return;
    }
    case 'init.rotation': {
      const angle = rng.range(num(ctx, blk, 'angleMin'), num(ctx, blk, 'angleMax')).toVar();
      const spin = rng.range(num(ctx, blk, 'spinMin'), num(ctx, blk, 'spinMax')).toVar();
      p.rot.assign(angle);
      p.spin.assign(spin);
      return;
    }
    case 'init.mass':
      p.mass.assign(TSL.max(float(1e-4), rng.range(num(ctx, blk, 'min'), num(ctx, blk, 'max'))));
      return;
    default:
      return;
  }
}

