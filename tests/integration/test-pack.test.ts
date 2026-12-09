import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { bootFixture, callTool, hasGodot } from '../helpers.js';

const godotAvailable = await hasGodot();
const renderAvailable = godotAvailable && process.env.GODOT_RENDER_TEST === '1' && process.env.SKIP_RENDER !== '1';

test('godot_test: waits, signal/ node waits and assertions on a live game', { skip: !godotAvailable, timeout: 300_000 }, async (t) => {
  const project = await bootFixture('probe2d', { headless: true });
  try {
    await t.test('wait reports real elapsed milliseconds and frames', async () => {
      const result = await callTool(project.client, 'godot_test', { action: 'wait', ms: 150 });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.waited_ms >= 140, `waited ${result.data.waited_ms} ms`);
      assert.ok(result.data.frames >= 1, 'at least one frame passed');
    });

    await t.test('wait_for_node finds a node that exists and times out on one that never appears', async () => {
      const present = await callTool(project.client, 'godot_test', { action: 'wait_for_node', path: 'Hurtbox' });
      assert.equal(present.ok, true, present.text);
      assert.equal(present.data.pass, true);
      assert.equal(present.data.node.class, 'Area2D');

      const missing = await callTool(project.client, 'godot_test', { action: 'wait_for_node', path: 'Ghost', timeoutMs: 300, pollMs: 50 });
      assert.equal(missing.ok, true, missing.text);
      assert.equal(missing.data.pass, false);
      assert.match(String(missing.data.reason), /never appeared/);
      assert.ok(missing.data.polls >= 2, 'it actually polled');
    });

    await t.test('wait_for_signal blocks until the game emits, and times out honestly', async () => {
      // Arm a timer in the game, then wait for the signal it will cause.
      const armed = await callTool(project.client, 'godot_scene', {
        action: 'eval',
        mode: 'code',
        code: 'var timer := get_tree().create_timer(1.0)\ntimer.timeout.connect(func(): scene.take_hit(1.0))\n"armed"',
      });
      assert.equal(armed.ok, true, armed.text);

      const hit = await callTool(project.client, 'godot_test', { action: 'wait_for_signal', path: '.', signal: 'touched', timeoutMs: 4000 });
      assert.equal(hit.ok, true, hit.text);
      assert.equal(hit.data.emitted, true, hit.text);
      assert.ok(hit.data.elapsed_ms >= 700, `emitted after ${hit.data.elapsed_ms} ms`);

      const quiet = await callTool(project.client, 'godot_test', { action: 'wait_for_signal', path: '.', signal: 'touched', timeoutMs: 250 });
      assert.equal(quiet.ok, true, quiet.text);
      assert.equal(quiet.data.emitted, false);
      assert.equal(quiet.data.timed_out, true);

      const unknown = await callTool(project.client, 'godot_test', { action: 'wait_for_signal', path: '.', signal: 'no_such_signal' });
      assert.equal(unknown.ok, false);
      assert.match(String(unknown.data.error), /has no signal/);
    });

    await t.test('expect compares live properties and reports instead of throwing', async () => {
      const pass = await callTool(project.client, 'godot_test', { action: 'expect', prop: 'hits', op: '>=', value: 1, message: 'one hit landed' });
      assert.equal(pass.ok, true, pass.text);
      assert.equal(pass.data.pass, true, pass.text);
      assert.equal(pass.data.message, 'one hit landed');

      const fail = await callTool(project.client, 'godot_test', { action: 'expect', prop: 'hp', op: '>', value: 9999 });
      assert.equal(fail.ok, true, fail.text);
      assert.equal(fail.data.pass, false);
      assert.ok(typeof fail.data.actual === 'number');

      const stringy = await callTool(project.client, 'godot_test', { action: 'expect', prop: 'name', op: 'contains', value: 'ain' });
      assert.equal(stringy.data.pass, true, stringy.text);

      const badOp = await callTool(project.client, 'godot_test', { action: 'expect', prop: 'hp', op: '~~', value: 1 });
      assert.equal(badOp.ok, false);
      assert.match(String(badOp.data.error), /op must be one of/);
    });

    await t.test('expect_no_errors fails on a fresh engine error and can ignore driver noise', async () => {
      const clean = await callTool(project.client, 'godot_test', { action: 'expect_no_errors', ignore: 'llvmpipe|GLX' });
      assert.equal(clean.ok, true, clean.text);
      assert.equal(clean.data.pass, true, clean.text);

      await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("QA_BOOM")' });
      await callTool(project.client, 'godot_test', { action: 'wait', ms: 120 });

      const dirty = await callTool(project.client, 'godot_test', { action: 'expect_no_errors', ignore: 'llvmpipe|GLX' });
      assert.equal(dirty.ok, true, dirty.text);
      assert.equal(dirty.data.pass, false, dirty.text);
      assert.ok(dirty.data.newErrors >= 1);
      assert.ok(
        (dirty.data.entries as any[]).some((entry) => /QA_BOOM/.test(String(entry.message))),
        dirty.text,
      );
    });
  } finally {
    await project.close();
  }
});

test('godot_view: pixel read and image diff against a real framebuffer', { skip: !renderAvailable, timeout: 300_000 }, async (t) => {
  const project = await bootFixture('probe2d', { headless: false });
  const first = join(project.dir, 'shot-a.png');
  const second = join(project.dir, 'shot-b.png');
  const diffPath = join(project.dir, 'shot.diff.png');
  try {
    await t.test('pixel returns the colour under a coordinate', async () => {
      const result = await callTool(project.client, 'godot_view', { action: 'pixel', x: 4, y: 4 });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.size[0] > 0, true);
      assert.equal((result.data.color as number[]).length, 4);
      assert.match(String(result.data.hex), /^#[0-9a-f]{6,8}$/);
    });

    await t.test('diff passes on identical frames and fails on a real pixel change', async () => {
      const a = await callTool(project.client, 'godot_view', { action: 'screenshot', path: first });
      assert.equal(a.ok, true, a.text);
      assert.ok(existsSync(first) && statSync(first).size > 0);

      const same = await callTool(project.client, 'godot_view', { action: 'diff', baseline: first, current: first, writeDiff: false });
      assert.equal(same.ok, true, same.text);
      assert.equal(same.data.pass, true);
      assert.equal(same.data.mismatched, 0);

      await callTool(project.client, 'godot_scene', {
        action: 'eval',
        code: 'RenderingServer.set_default_clear_color(Color(1, 0, 0))',
      });
      await callTool(project.client, 'godot_test', { action: 'wait', ms: 200 });
      const b = await callTool(project.client, 'godot_view', { action: 'screenshot', path: second });
      assert.equal(b.ok, true, b.text);

      const changed = await callTool(project.client, 'godot_view', { action: 'diff', baseline: first, current: second, tolerance: 0.001, diffPath });
      assert.equal(changed.ok, true, changed.text);
      assert.equal(changed.data.pass, false, changed.text);
      assert.ok(changed.data.ratio > 0.5, `most pixels changed, got ${changed.data.ratio}`);
      assert.ok(changed.data.max_delta > 0.5, `the colour really changed, got ${changed.data.max_delta}`);
      assert.ok(Array.isArray(changed.data.bbox) && changed.data.bbox.length === 4);
      assert.ok(existsSync(diffPath), 'the diff image was written');
      assert.ok(statSync(diffPath).size > 0);
    });

    await t.test('diff refuses images of different sizes instead of guessing', async () => {
      const crop = join(project.dir, 'shot-crop.png');
      const small = await callTool(project.client, 'godot_view', {
        action: 'screenshot',
        path: crop,
        region: { x: 0, y: 0, width: 40, height: 30 },
      });
      assert.equal(small.ok, true, small.text);
      const result = await callTool(project.client, 'godot_view', { action: 'diff', baseline: first, current: crop, writeDiff: false });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.pass, false);
      assert.equal(result.data.size_mismatch, true);
    });
  } finally {
    await callTool(project.client, 'godot_scene', { action: 'eval', code: 'RenderingServer.set_default_clear_color(Color(0.09, 0.1, 0.13))' }).catch(() => undefined);
    await project.close();
  }
});
