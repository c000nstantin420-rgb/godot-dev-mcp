import test from 'node:test';
import assert from 'node:assert/strict';
import { bootFixture, callTool, hasGodot, type BootedFixture, type FixtureName } from '../helpers.js';

/**
 * Phase 3 acceptance: pause/resume/step/time_scale, stack, property + signal
 * watching and monitor sampling. Everything runs on both fixtures, because the
 * bridge must stay project-agnostic (2D Node2D and 3D CharacterBody3D).
 */

const godotAvailable = await hasGodot();

interface Target {
  /** Scene-relative path of the node whose position is tweened. */
  path: string;
  dim: 2 | 3;
  /** Existing child used for the rename signal test. */
  body: string;
}

const TARGETS: Record<FixtureName, Target> = {
  probe2d: { path: '.', dim: 2, body: 'Body' },
  probe3d: { path: 'Walker', dim: 3, body: 'Walker' },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function nodeExpr(path: string): string {
  return path === '.' ? 'scene' : `scene.get_node(${JSON.stringify(path)})`;
}

function vector(dim: number, x: number, y: number): string {
  return dim === 2 ? `Vector2(${x}, ${y})` : `Vector3(${x}, ${y}, 0)`;
}

function distance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

async function evalGame(fx: BootedFixture, code: string): Promise<any> {
  const result = await callTool(fx.client, 'godot_scene', { action: 'eval', code });
  assert.equal(result.ok, true, result.text);
  return result.data;
}

/** Move `target.position` along +X at a constant speed (units/second). */
async function startMotion(fx: BootedFixture, target: Target, speed = 100): Promise<void> {
  const code = [
    `var target = ${nodeExpr(target.path)}`,
    `target.position = ${vector(target.dim, 0, 0)}`,
    'var t = scene.create_tween()',
    `t.tween_property(target, "position", ${vector(target.dim, speed * 30, 0)}, 30.0)`,
    'bridge.set_meta("qa_motion", t)',
    'return {"ok": true}',
  ].join('\n');
  const value = await evalGame(fx, code);
  assert.equal(value.value.ok, true, JSON.stringify(value));
}

async function stopMotion(fx: BootedFixture, target: Target): Promise<void> {
  const code = [
    `var target = ${nodeExpr(target.path)}`,
    'var t = bridge.get_meta("qa_motion", null)',
    'if t != null and t.is_valid():',
    '\tt.kill()',
    'bridge.remove_meta("qa_motion")',
    `target.position = ${vector(target.dim, 0, 0)}`,
    'return {"ok": true}',
  ].join('\n');
  await evalGame(fx, code);
}

async function readPosition(fx: BootedFixture, target: Target): Promise<number[]> {
  const result = await callTool(fx.client, 'godot_scene', { action: 'get', path: target.path, props: ['position'] });
  assert.equal(result.ok, true, result.text);
  const position = result.data?.node?.props?.position;
  assert.ok(Array.isArray(position), `position should be a numeric array, got: ${result.text}`);
  return position.map(Number);
}

/** Three renames spaced 250 ms apart; `renamed` fires each time. */
async function startRenames(fx: BootedFixture, target: Target): Promise<void> {
  const body = JSON.stringify(target.body);
  const code = [
    `var target = scene.get_node(${body})`,
    'var t = scene.create_tween()',
    't.tween_interval(0.25)',
    `t.tween_callback(Callable(target, "set_name").bind(${JSON.stringify(target.body + '2')}))`,
    't.tween_interval(0.25)',
    `t.tween_callback(Callable(target, "set_name").bind(${JSON.stringify(target.body + '3')}))`,
    't.tween_interval(0.25)',
    `t.tween_callback(Callable(target, "set_name").bind(${body}))`,
    'bridge.set_meta("qa_renames", t)',
    'return {"ok": true}',
  ].join('\n');
  const value = await evalGame(fx, code);
  assert.equal(value.value.ok, true, JSON.stringify(value));
}

async function stopRenames(fx: BootedFixture): Promise<void> {
  const code = [
    'var t = bridge.get_meta("qa_renames", null)',
    'if t != null and t.is_valid():',
    '\tt.kill()',
    'bridge.remove_meta("qa_renames")',
    'return {"ok": true}',
  ].join('\n');
  await evalGame(fx, code);
}

for (const name of ['probe2d', 'probe3d'] as FixtureName[]) {
  const target = TARGETS[name];

  test(`godot_debug: pause/step/time_scale/stack/watch on ${name}`, { skip: !godotAvailable, timeout: 300_000 }, async (t) => {
    const fx = await bootFixture(name, { headless: true });
    try {
      await t.test('stack returns the bridge frames with function, source and line', async () => {
        const result = await callTool(fx.client, 'godot_debug', { action: 'stack' });
        assert.equal(result.ok, true, result.text);
        const frames = result.data.frames;
        assert.ok(Array.isArray(frames), 'frames array');
        assert.ok(frames.length >= 2, `expected >= 2 frames, got ${frames.length}: ${result.text.slice(0, 800)}`);
        for (const frame of frames) {
          assert.equal(typeof frame.function, 'string');
          assert.ok(frame.function.length > 0, 'frame function is named');
          assert.equal(typeof frame.line, 'number');
          assert.ok(frame.line >= 0, 'frame line is a number');
        }
        assert.ok(
          frames.some((frame: any) => String(frame.source).includes('bridge.gd')),
          `at least one frame points at bridge.gd: ${JSON.stringify(frames)}`,
        );
      });

      await t.test('monitors samples fps/mem/objects/draw calls with min/p50/max', async () => {
        const result = await callTool(fx.client, 'godot_debug', { action: 'monitors', samples: 5, durationMs: 250 });
        assert.equal(result.ok, true, result.text);
        assert.equal(result.data.samples, 5);
        const series = result.data.series;
        for (const key of ['fps', 'mem_mb', 'objects', 'draw_calls']) {
          const entry = series?.[key];
          assert.ok(entry, `series.${key} missing: ${result.text.slice(0, 600)}`);
          assert.equal(entry.values.length, 5, `series.${key} has 5 values`);
          for (const key2 of ['min', 'p50', 'max']) {
            assert.equal(typeof entry[key2], 'number', `series.${key}.${key2} is a number`);
          }
          assert.ok(entry.min <= entry.p50 && entry.p50 <= entry.max, `series.${key} ordered`);
        }
        assert.ok(series.objects.p50 >= 4, 'the fixture tree is visible to the sampler');
      });

      await t.test('watch_property polls node_get and reports a changing series', async () => {
        await startMotion(fx, target, 100);
        try {
          await sleep(100);
          const result = await callTool(fx.client, 'godot_debug', {
            action: 'watch_property',
            path: target.path,
            prop: 'position',
            samples: 10,
            durationMs: 500,
          });
          assert.equal(result.ok, true, result.text);
          assert.equal(result.data.series.length, 10, 'ten samples');
          assert.ok(result.data.distinct >= 2, `at least two distinct values, got ${result.data.distinct}`);
          assert.equal(result.data.changed, true);
          const first = result.data.series[0];
          const last = result.data.series[result.data.series.length - 1];
          assert.ok(last.t_ms > first.t_ms, 'timestamps advance');
          assert.ok(distance(last.value, first.value) > 1, 'the sampled position changed');
        } finally {
          await stopMotion(fx, target);
        }
      });

      await t.test('pause freezes the body and resume moves it again', async () => {
        await startMotion(fx, target, 100);
        try {
          await sleep(150);

          const paused = await callTool(fx.client, 'godot_debug', { action: 'pause' });
          assert.equal(paused.ok, true, paused.text);
          assert.equal(paused.data.paused, true);

          // Measure only after `pause` returned: the reply means the freeze has
          // settled, so a 1 s wall-clock delta must be exactly zero.
          const before = await readPosition(fx, target);
          await sleep(1000);
          const during = await readPosition(fx, target);
          assert.deepEqual(during, before, `position must not move while paused (${before} -> ${during})`);

          const status = await callTool(fx.client, 'godot_run', { action: 'status' });
          assert.equal(status.data.ping.ok, true, 'the bridge still answers while the tree is paused');
          assert.equal(status.data.ping.paused, true);

          const resumed = await callTool(fx.client, 'godot_debug', { action: 'resume' });
          assert.equal(resumed.ok, true, resumed.text);
          assert.equal(resumed.data.paused, false);

          await sleep(700);
          const after = await readPosition(fx, target);
          assert.ok(distance(after, during) > 1, `position must advance after resume (${during} -> ${after})`);
        } finally {
          await callTool(fx.client, 'godot_debug', { action: 'resume' }).catch(() => undefined);
          await stopMotion(fx, target);
        }
      });

      await t.test('step advances N frames and leaves the tree paused', async () => {
        const paused = await callTool(fx.client, 'godot_debug', { action: 'pause' });
        assert.equal(paused.data.paused, true);
        await startMotion(fx, target, 100);
        try {
          const before = await readPosition(fx, target);
          const stepped = await callTool(fx.client, 'godot_debug', { action: 'step', frames: 6 });
          assert.equal(stepped.ok, true, stepped.text);
          assert.equal(stepped.data.paused, true, 'step re-pauses the tree');
          assert.ok(stepped.data.advanced >= 6, `advanced ${stepped.data.advanced} frames, wanted >= 6`);

          const after = await readPosition(fx, target);
          assert.ok(distance(after, before) > 0, `stepping must advance the game (${before} -> ${after})`);
        } finally {
          await callTool(fx.client, 'godot_debug', { action: 'resume' }).catch(() => undefined);
          await stopMotion(fx, target);
        }
      });

      await t.test('time_scale 0.5 halves travel over the same wall time', async () => {
        const initial = await callTool(fx.client, 'godot_debug', { action: 'time_scale' });
        assert.equal(initial.ok, true, initial.text);
        assert.equal(initial.data.value, 1);

        let fullSpeed = 0;
        await startMotion(fx, target, 100);
        try {
          const startPoint = await readPosition(fx, target);
          const started = Date.now();
          await sleep(1000);
          const endPoint = await readPosition(fx, target);
          const elapsed = (Date.now() - started) / 1000;
          fullSpeed = distance(endPoint, startPoint) / elapsed;
          assert.ok(fullSpeed > 50, `time_scale=1 speed looked sane (${fullSpeed} u/s)`);
        } finally {
          await stopMotion(fx, target);
        }

        const half = await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: 0.5 });
        assert.equal(half.ok, true, half.text);
        assert.equal(half.data.previous, 1);
        assert.equal(half.data.value, 0.5);

        await startMotion(fx, target, 100);
        let halfSpeed = 0;
        try {
          const startPoint = await readPosition(fx, target);
          const started = Date.now();
          await sleep(1000);
          const endPoint = await readPosition(fx, target);
          const elapsed = (Date.now() - started) / 1000;
          halfSpeed = distance(endPoint, startPoint) / elapsed;
        } finally {
          await stopMotion(fx, target);
          await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: 1 });
        }
        assert.ok(halfSpeed > 0, `half speed moved (${halfSpeed} u/s)`);

        // Compare speed, not distance: wall-clock sleeps carry scheduling jitter.
        const ratio = halfSpeed / fullSpeed;
        assert.ok(
          Math.abs(ratio - 0.5) <= 0.05,
          `time_scale 0.5 should halve travel per wall second (ratio ${ratio.toFixed(3)}, full ${fullSpeed.toFixed(1)} u/s, half ${halfSpeed.toFixed(1)} u/s)`,
        );
      });

      await t.test('time_scale clamps to 0..10', async () => {
        const high = await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: 99 });
        assert.equal(high.ok, true, high.text);
        assert.equal(high.data.value, 10, 'clamped to 10');
        const low = await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: -4 });
        assert.equal(low.ok, true, low.text);
        assert.equal(low.data.value, 0, 'clamped to 0');
        const restored = await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: 1 });
        assert.equal(restored.data.value, 1);
      });

      await t.test('watch_signal counts exactly the emitted renamed signals', async () => {
        await startRenames(fx, target);
        try {
          const result = await callTool(fx.client, 'godot_debug', {
            action: 'watch_signal',
            path: target.body,
            signal: 'renamed',
            durationMs: 1200,
          });
          assert.equal(result.ok, true, result.text);
          assert.equal(result.data.count, 3, `counted ${result.data.count} of 3 renames: ${result.text.slice(0, 600)}`);
          assert.equal(result.data.timestamps.length, 3);
          const timestamps: number[] = result.data.timestamps;
          assert.ok(timestamps[0] <= timestamps[1] && timestamps[1] <= timestamps[2], 'timestamps ascend');
        } finally {
          await stopRenames(fx);
        }
      });

      await t.test('watch_property refuses a missing path', async () => {
        const result = await callTool(fx.client, 'godot_debug', { action: 'watch_property', prop: 'position' });
        assert.equal(result.isError, true);
        assert.match(String(result.data.error), /path/i);
      });
    } finally {
      await callTool(fx.client, 'godot_debug', { action: 'time_scale', value: 1 }).catch(() => undefined);
      await callTool(fx.client, 'godot_debug', { action: 'resume' }).catch(() => undefined);
      await fx.close();
    }
  });
}
