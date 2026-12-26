import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { startHarness } from '../m22-worker/harness';
import { madeGame, type Any } from './kit';
import { Player, type Doing } from './player';
it('starts', async () => {
  const game = await madeGame('starter-shooter');
  const out: Any = { notes: [] };
  const note = (p: Player, text: string): void => void out.notes.push(`${(p.frames.length / 120).toFixed(1)} s  ${text}  at ${p.at.map((v) => v.toFixed(2)).join(' ')} ${p.state.stance}  "${p.screen('course.title')}" ${p.screen('course.left')} health ${p.screen('player.health')} rounds ${p.screen('weapon.rounds')} ${p.screen('weapon.spare')} ${p.screen('cover.hint')}`);
  function* course(p: Player): Doing {
    yield* p.wait(1);
    note(p, 'begin');
    for (const n of ['Target 1', 'Target 2', 'Target 3', 'Target 4', 'Target 5, moving']) {
      const id = p.named(n);
      const point = () => { const w = p.where(id); return [w[0], 0.96, w[2]] as const; };
      const before = p.screen('course.left');
      for (let i = 0; i < 12 && p.screen('course.left') === before; i += 1) {
        yield* p.look(point, ['aim'], 0.3);
        yield* p.wait(0.05, ['aim']);
        yield* p.look(point, ['aim'], 0.3);
        yield { held: ['aim', 'fire'] };
        yield* p.wait(0.25, ['aim']);
      }
      note(p, n);
    }
    yield* p.wait(2.5);
    note(p, 'gate open');
    yield* p.walk(-4.4, 3.6); yield* p.walk(-1.2, 3.8);
    note(p, 'through the gate');
    yield* p.walk(0.4, 4.8); note(p, 'before the low opening');
    yield* p.tap('crouch'); yield* p.wait(0.4);
    note(p, 'crouched');
    yield* p.walk(3.4, 4.8); note(p, 'after the low opening');
    yield* p.tap('prone'); yield* p.wait(0.8);
    yield* p.walk(8.6, 4.8, { seconds: 30 }); note(p, 'after the crawl way');
    yield* p.tap('crouch'); yield* p.wait(0.6); note(p, 'crouch pressed'); yield* p.tap('crouch'); yield* p.wait(0.6); note(p, 'standing');
    yield* p.walk(12.9, 4.2); yield* p.walk(12.9, 0.9); yield* p.walk(12.9, -2.12); yield* p.walk(12.35, -2.12);
    note(p, 'behind the frame');
    yield* p.look(() => [0, p.eyes.at[1], -2.12]);
    yield* p.wait(0.3);
    note(p, 'looking at the wall');
    const gun = (n: string) => { const id = p.named(n); return () => { const w = p.where(id); return [w[0], 1.05, w[2]] as const; }; };
    function* put(n: string, point: () => readonly [number, number, number], tries = 20): Doing {
      const before = p.screen('course.left');
      for (let i = 0; i < tries && p.screen('course.left') === before; i += 1) {
        yield* p.look(point, ['aim'], 0.4);
        yield* p.wait(0.08, ['aim']);
        yield* p.look(point, ['aim'], 0.4);
        yield { held: ['aim', 'fire'] };
        yield* p.wait(0.2, ['aim']);
      }
      note(p, n + (p.screen('course.left') === before ? ' STILL UP' : ' down'));
    }
    yield* p.wait(0.4, ['aim']);
    note(p, `leant out: eyes ${p.eyes.at.map((v) => v.toFixed(2)).join(' ')} yaw ${p.eyes.yaw.toFixed(1)}`);
    yield* put('gun 1', gun('Training gun 1'));
    yield* put('gun 2', gun('Training gun 2'));
    yield* p.wait(0.6);
    note(p, 'back in');
    yield* p.walk(12.6, -1.2); yield* p.walk(9, -1.2); yield* p.walk(3.4, -2.2); yield* p.walk(0.62, -3.75);
    yield* p.look(() => [0.62, 1.15, -4.7]);
    note(p, 'before the boards');
    yield* p.tap('weapon3'); yield* p.wait(0.9);
    note(p, `knife: ${p.screen('weapon.title')}`);
    for (let i = 0; i < 2; i += 1) { yield* p.tap('strike'); yield* p.wait(0.5); note(p, `strike ${i + 1} sounds ${h.sounds.length} ${h.sounds.slice(-3).join()} ${JSON.stringify(rt.animators.poseOf(p.named('Knife')))}`); }
    yield* p.walk(0.62, -5.35); note(p, 'through the boards');
    yield* p.look(() => [0.6, 1.2, -6.4]); yield* p.tap('strike'); yield* p.wait(0.6); note(p, 'dummy struck');
    yield* p.tap('weapon1'); yield* p.wait(0.8);
    yield* p.walk(2.4, -6.2); yield* p.walk(4.6, -7.4); note(p, 'ammunition');
    yield* p.walk(3, -9.6); yield* p.walk(3, -12.6); note(p, 'in the yard');
    const pop = (n: string) => { const id = p.named(n); return () => { const w = p.where(id); return [w[0], 0.96, w[2]] as const; }; };
    // Behind the barrier: down, up to fire, down again.
    yield* p.tap('crouch'); yield* p.wait(0.4); yield* p.walk(3, -12.95); note(p, 'crouched at the barrier');
    const upright = (id: string): boolean => { const q = [0, 0, 0, 0]; p.rt.readInterpolated(id, [0, 0, 0], q, [0, 0, 0]); return Math.abs(q[0]!) < 0.1; };
    const enemies = ['Training gun 3', 'Training gun 4', 'Training gun 5', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `Pop-up ${n}`)].map((name) => {
      const id = p.named(name);
      const parts = p.parts(id);
      const part = parts.find((x) => game.objects.find((e) => e.id === x).components.behavior !== undefined)!;
      return { name, parts, part, point: () => { const w = p.where(id); return [w[0], name.startsWith('Pop') ? 0.96 : 1.05, w[2]] as const; }, down: false };
    });
    /** Puts down what it sees from here within `far` metres. */
    function* clear(far: number): Doing {
      for (let again = true; again; ) {
        again = false;
        for (const e of enemies) {
          const at = e.point();
          if (e.down || !upright(e.part) || Math.hypot(at[0] - p.at[0], at[2] - p.at[2]) > far || !p.sees(at, e.parts)) continue;
          const before = p.screen('course.left');
          yield* put(e.name, e.point, 8);
          if (p.screen('course.left') !== before) { e.down = true; again = true; }
        }
      }
    }
    yield* p.wait(0.5, ['aim']); yield* clear(20);
    yield* p.wait(0.5); yield* p.tap('crouch'); yield* p.wait(0.4); note(p, 'up again');
    for (const [x, z] of [[7.4, -11.9], [9, -16.8], [9, -20.6], [8.8, -22.4], [5, -22.4], [1.4, -22.4], [0.2, -24], [1, -25.6], [3.4, -26.4], [5.2, -26.8], [3, -28.8], [-1.6, -26.6], [-5.4, -26.6], [-7.4, -25.7], [-9.3, -26.4], [-10.4, -28.4]] as const) {
      yield* p.walk(x, z); yield* clear(18);
      if (Number(p.screen('player.health')) < 0.6) yield* p.wait(4);
      if (Number(p.screen('weapon.rounds')) < 8) { yield* p.tap('reload'); yield* p.wait(2.5); note(p, 'reloaded'); }
      note(p, `at ${x} ${z}`);
    }
    yield* p.walk(-12.3, -31.4); yield* p.wait(0.5);
    note(p, `finish ${JSON.stringify(p.screen('result'))}`);
    yield* p.wait(1);
    yield* p.tap('again'); yield* p.wait(1.5);
    note(p, `again ${JSON.stringify(p.rt.uiView())} ${JSON.stringify(p.rt.behaviorProperties(p.named('Course')))}`);
    yield* p.look(() => [-11, 0.96, -8], ['aim'], 0.3); yield { held: ['aim', 'fire'] }; yield* p.wait(0.5); note(p, 'fired again');
  }
  const p = new Player(game, course);
  const h = await startHarness('single', { ...game.config, wrapPhysics: (port: Any) => (p.port = port), input: { sample: p.sample, sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }), markConfirmConsumed: () => undefined, dispose: () => undefined } });
  const rt = h.rt as Any;
  let now = 10;
  try {
    await h.tick(now); p.rt = rt;
    for (let i = 0; i < Number(process.env['STEPS'] ?? 180 * 120) && !p.done; i += 1) { now += 1 / 120; await h.tick(now); if (process.env['STEPS'] !== undefined) out.notes.push(JSON.stringify([p.eyes.yaw, p.eyes.pitch, p.frames.at(-1), rt.stepIndex])); }
  } catch (e) { out.failed = String(e); }
  const d = rt.getDiagnostics().diagnostics;
  out.errors = d.errors;
  out.sounds = h.sounds.join(' ');
  out.audio = rt.audioState();
  out.durations = game.config.snapshot.audioDurations;
  writeFileSync('/tmp/try.json', JSON.stringify(out, null, 1));
  await h.dispose(); game.dispose();
}, 200000);
