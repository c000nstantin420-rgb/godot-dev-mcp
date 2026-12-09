import test from 'node:test';
import assert from 'node:assert/strict';
import { bootFixture, callTool, hasGodot } from '../helpers.js';

/**
 * Phase 5, end-to-end: the pipeline query against a live 2D scene (including a
 * bulk write) and the cursor-based error diff / log clear on the real log ring.
 * probe3d runs the same query shapes so the language is not silently 2D-only.
 */

const godotAvailable = await hasGodot();

const SPAWN_ZOMBIES = [
  'var hp_values = [10.0, 30.0, 70.0]',
  'for i in range(hp_values.size()):',
  '\tvar z = Node2D.new()',
  '\tz.name = "Zombie%d" % i',
  '\tz.set_script(load("res://probe.gd"))',
  '\tz.hp = hp_values[i]',
  '\tscene.add_child(z)',
  'return hp_values.size()',
].join('\n');

const leaf = (path: string): string => path.split('/').pop() ?? path;

async function spawnZombies(client: any): Promise<void> {
  const result = await callTool(client, 'godot_scene', { action: 'eval', code: SPAWN_ZOMBIES });
  assert.equal(result.ok, true, result.text);
  assert.equal(result.data.value, 3);
}

async function waitForDiff(
  client: any,
  since: number,
  predicate: (data: any) => boolean,
  timeoutMs = 8000,
): Promise<{ ok: boolean; data: any; text: string }> {
  const started = Date.now();
  let last: any = null;
  while (Date.now() - started < timeoutMs) {
    last = await callTool(client, 'godot_logs', { action: 'diff', since });
    if (!last.isError && predicate(last.data)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return last;
}

async function tailWithFilter(client: any, filter: string, timeoutMs = 8000): Promise<any> {
  const started = Date.now();
  let last: any = null;
  while (Date.now() - started < timeoutMs) {
    last = await callTool(client, 'godot_logs', { action: 'tail', tail: 200, filter });
    if (!last.isError && last.data.count >= 1) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return last;
}

test('query pipeline on probe2d: filter, order, bulk set and parse errors', { skip: !godotAvailable, timeout: 300_000 }, async (t) => {
  const project = await bootFixture('probe2d');
  try {
    await spawnZombies(project.client);

    await t.test('orders by a live property', async () => {
      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp != null | order by hp desc',
      });
      assert.equal(result.ok, true, result.text);
      assert.deepEqual(result.data.matched.map((entry: any) => leaf(entry.path)), ['Zombie2', 'Main', 'Zombie1', 'Zombie0']);
      assert.deepEqual(result.data.matched.map((entry: any) => entry.props.hp), [70, 42, 30, 10]);
      assert.equal(result.data.changed, 0);
      assert.deepEqual(result.data.errors, []);
    });

    await t.test('filters on the built-in class without a property read', async () => {
      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where class == "ColorRect"',
      });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.total, 1);
      assert.equal(leaf(result.data.matched[0].path), 'Body');
      assert.equal(result.data.matched[0].class, 'ColorRect');
    });

    await t.test('limit is applied in pipeline order, before order by', async () => {
      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp != null | limit 2 | order by hp asc',
      });
      assert.equal(result.ok, true, result.text);
      assert.deepEqual(result.data.matched.map((entry: any) => leaf(entry.path)), ['Zombie0', 'Main']);
      assert.deepEqual(result.data.matched.map((entry: any) => entry.props.hp), [10, 42]);
    });

    await t.test('set touches exactly the nodes that matched and stores the values', async () => {
      const before = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp < 50',
      });
      assert.equal(before.ok, true, before.text);
      assert.equal(before.data.total, 3, 'Main 42, Zombie0 10, Zombie1 30');

      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp < 50 | set hp = 100',
      });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.changed, 3, result.text);
      assert.equal(result.data.total, 3);
      assert.deepEqual(result.data.matched.map((entry: any) => entry.props.hp), [100, 100, 100]);
      assert.deepEqual(result.data.errors, []);

      for (const path of ['../Main', '../Main/Zombie0', '../Main/Zombie1']) {
        const got = await callTool(project.client, 'godot_scene', { action: 'get', path, props: ['hp'] });
        assert.equal(got.ok, true, got.text);
        assert.equal(got.data.node.props.hp, 100, `${path} was healed`);
      }
      const untouched = await callTool(project.client, 'godot_scene', { action: 'get', path: '../Main/Zombie2', props: ['hp'] });
      assert.equal(untouched.data.node.props.hp, 70, 'Zombie2 never matched and keeps its hp');
    });

    await t.test('the response cap reports total and truncation without capping the write', async () => {
      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp == 100',
        limit: 2,
      });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.count, 2);
      assert.equal(result.data.total, 3);
      assert.equal(result.data.truncated, true);
    });

    await t.test('a malformed query is a readable error, not a crash', async () => {
      const result = await callTool(project.client, 'godot_scene', {
        action: 'query',
        query: 'nodes | where hp ~~ 5',
      });
      assert.equal(result.isError, true);
      assert.match(String(result.data.error), /query parse error/i);
      assert.match(String(result.data.error), /unknown operator "~~"/i);
      assert.match(String(result.data.error), /expected ==, !=, >/);
    });
  } finally {
    await project.close();
  }
});

test('logs diff and clear on probe2d: cursor-based new errors, then an empty ring', { skip: !godotAvailable, timeout: 300_000 }, async (t) => {
  const project = await bootFixture('probe2d');
  try {
    const first = await callTool(project.client, 'godot_logs', { action: 'diff' });
    assert.equal(first.ok, true, first.text);
    assert.equal(typeof first.data.cursor, 'number');
    assert.ok(first.data.cursor > 0, 'boot lines gave the cursor a real position');
    // A rendering boot prints driver warnings (llvmpipe/GLX) that the error
    // parser counts as engine errors, so "clean" means "nothing we injected".
    const injected = (first.data.new as any[]).filter((entry) => /QUERY_BOOM/.test(String(entry.message)));
    assert.deepEqual(injected, [], 'no injected errors yet');
    assert.equal(typeof first.data.totals, 'object');

    await t.test('first diff returns every new error, an immediate repeat returns 0, a later error returns 1', async () => {
      const cleanCursor = Number(first.data.cursor);
      await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("QUERY_BOOM_A")' });
      await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("QUERY_BOOM_B")' });

      const collected = await waitForDiff(project.client, cleanCursor, (data) => data.new.length >= 2);
      assert.equal(collected.ok, true, collected.text);
      assert.equal(collected.data.new.length, 2, collected.text);
      assert.deepEqual(
        collected.data.new.map((entry: any) => String(entry.message)).sort(),
        ['QUERY_BOOM_A', 'QUERY_BOOM_B'],
      );
      assert.ok(collected.data.totals.engine >= 2, 'engine errors are counted');
      const cursor = Number(collected.data.cursor);
      assert.ok(cursor > cleanCursor, 'the cursor advanced past the new lines');

      const repeated = await callTool(project.client, 'godot_logs', { action: 'diff', since: cursor });
      assert.equal(repeated.ok, true, repeated.text);
      assert.deepEqual(repeated.data.new, [], 'an immediate second call returns 0 new');
      assert.deepEqual(repeated.data.totals, {});

      const later = await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("QUERY_BOOM_C")' });
      assert.equal(later.ok, true, later.text);
      const third = await waitForDiff(project.client, cursor, (data) => data.new.length >= 1);
      assert.equal(third.ok, true, third.text);
      assert.equal(third.data.new.length, 1, third.text);
      assert.match(String(third.data.new[0].message), /QUERY_BOOM_C/);
    });

    await t.test('tail filters on a substring', async () => {
      const marker = `LOG_MARKER_${Date.now()}`;
      const printed = await callTool(project.client, 'godot_scene', { action: 'eval', code: `print(${JSON.stringify(marker)})` });
      assert.equal(printed.ok, true, printed.text);
      const filtered = await tailWithFilter(project.client, marker);
      assert.equal(filtered.ok, true, filtered.text);
      assert.equal(filtered.data.count, 1, filtered.text);
      assert.match(filtered.data.lines[0].text, new RegExp(marker));
    });

    await t.test('clear empties the ring and a following tail is empty', async () => {
      const cleared = await callTool(project.client, 'godot_logs', { action: 'clear' });
      assert.equal(cleared.ok, true, cleared.text);
      assert.ok(cleared.data.cleared >= 1, 'there were lines to clear');

      const tail = await callTool(project.client, 'godot_logs', { action: 'tail', tail: 10 });
      assert.equal(tail.ok, true, tail.text);
      assert.equal(tail.data.count, 0, tail.text);
      assert.deepEqual(tail.data.lines, []);
    });

    await t.test('a cursor from a previous log epoch still sees errors after the clear', async () => {
      // Simulate a cursor issued long before the clear: the ring's seq restarted,
      // so the old cursor is above the newest line and must be treated as 0.
      const pushed = await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("EPOCH_BOOM")' });
      assert.equal(pushed.ok, true, pushed.text);
      const after = await waitForDiff(project.client, 10_000, (data) => data.new.length >= 1);
      assert.equal(after.ok, true, after.text);
      assert.equal(after.data.new.length, 1, after.text);
      assert.match(String(after.data.new[0].message), /EPOCH_BOOM/);
      assert.ok(after.data.cursor < 10_000, 'the cursor belongs to the new epoch');
    });
  } finally {
    await project.close();
  }
});

test('query and log control on probe3d: 3D nodes, a bulk set, a cursor and a clear', { skip: !godotAvailable, timeout: 300_000 }, async () => {
  const project = await bootFixture('probe3d');
  try {
    const meshes = await callTool(project.client, 'godot_scene', {
      action: 'query',
      query: 'nodes | where class == "MeshInstance3D"',
    });
    assert.equal(meshes.ok, true, meshes.text);
    assert.equal(meshes.data.total, 1, meshes.text);
    assert.equal(leaf(meshes.data.matched[0].path), 'GreenBox');

    const walker = await callTool(project.client, 'godot_scene', {
      action: 'query',
      query: 'nodes | where class == "CharacterBody3D"',
    });
    assert.equal(walker.data.total, 1);
    assert.equal(leaf(walker.data.matched[0].path), 'Walker');

    const healed = await callTool(project.client, 'godot_scene', {
      action: 'query',
      query: 'nodes | where hp < 50 | set hp = 100',
    });
    assert.equal(healed.ok, true, healed.text);
    assert.equal(healed.data.changed, 1, healed.text);
    const rootPath = healed.data.matched[0].path;
    const got = await callTool(project.client, 'godot_scene', { action: 'get', path: rootPath, props: ['hp'] });
    assert.equal(got.data.node.props.hp, 100);

    const first = await callTool(project.client, 'godot_logs', { action: 'diff' });
    assert.equal(first.ok, true, first.text);
    assert.ok(first.data.cursor > 0);
    const pushed = await callTool(project.client, 'godot_scene', { action: 'eval', code: 'push_error("PROBE3D_BOOM")' });
    assert.equal(pushed.ok, true, pushed.text);
    const after = await waitForDiff(project.client, Number(first.data.cursor), (data) => data.new.length >= 1);
    assert.equal(after.data.new.length, 1, after.text);
    assert.match(String(after.data.new[0].message), /PROBE3D_BOOM/);

    const cleared = await callTool(project.client, 'godot_logs', { action: 'clear' });
    assert.equal(cleared.ok, true, cleared.text);
    assert.ok(cleared.data.cleared >= 1);
    const tail = await callTool(project.client, 'godot_logs', { action: 'tail', tail: 10 });
    assert.equal(tail.data.count, 0, tail.text);
  } finally {
    await project.close();
  }
});
