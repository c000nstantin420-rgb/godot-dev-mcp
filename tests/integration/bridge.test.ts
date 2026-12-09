import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { callTool, connect, copyFixture, hasGodot } from '../helpers.js';

const godotAvailable = await hasGodot();
const renderAvailable = godotAvailable && process.env.GODOT_RENDER_TEST === '1' && process.env.SKIP_RENDER !== '1';

test('runtime bridge: full flow against a real Godot project', { skip: !godotAvailable, timeout: 180_000 }, async (t) => {
  const project = copyFixture();
  const { client, close } = await connect();

  try {
    const listed = await client.listTools();
    // 0.1.0 surface: composite tools, each carrying an action enum.
    // The exact surface is pinned by tests/golden/tools.json; here we only care
    // that every entry is a namespaced composite tool with actions.
    assert.ok(listed.tools.length >= 10, `expected the composite surface, got ${listed.tools.length} tools`);
    for (const tool of listed.tools) {
      assert.match(tool.name, /^godot_/, `${tool.name} must be namespaced`);
      const actions = (tool.inputSchema as any)?.properties?.action?.enum;
      assert.ok(Array.isArray(actions) && actions.length > 0, `${tool.name} needs actions`);
    }

    const install = await callTool(client, 'godot_health', { action: 'install_bridge', projectPath: project.dir });
    assert.equal(install.ok, true);
    assert.equal(install.data.copied, true);
    assert.equal(install.data.autoloadAdded, true);

    const start = await callTool(client, 'godot_run', { action: 'start', projectPath: project.dir, headless: true });
    assert.equal(start.ok, true, start.text);
    assert.equal(start.data.headless, true);
    assert.match(String(start.data.version), /^4\./);
    assert.ok(Number(start.data.port) > 0);

    await t.test('eval runs GDScript with the scene in scope', async () => {
      const result = await callTool(client, 'godot_scene', { action: 'eval', code: 'return {"hp": scene.hp, "name": scene.name}' });
      assert.equal(result.ok, true, result.text);
      assert.deepEqual(result.data.value, { hp: 42, name: 'Main' });
    });

    await t.test('expression mode returns a bare value', async () => {
      const result = await callTool(client, 'godot_scene', { action: 'eval', mode: 'expr', code: 'scene.hp' });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.value, 42);
    });

    await t.test('scene tree exposes the live nodes', async () => {
      const result = await callTool(client, 'godot_scene', { action: 'tree', maxDepth: 2 });
      assert.equal(result.ok, true, result.text);
      const names = JSON.stringify(result.data.tree);
      assert.match(names, /"Body"/);
      assert.match(names, /"Hurtbox"/);
    });

    await t.test('node properties read and write', async () => {
      const set = await callTool(client, 'godot_scene', { action: 'set', path: '.', props: { hp: 12.5 } });
      assert.equal(set.ok, true, set.text);
      const got = await callTool(client, 'godot_scene', { action: 'get', path: '.', props: ['hp'] });
      assert.equal(got.data.node.props.hp, 12.5);
    });

    await t.test('call invokes a method on a live node', async () => {
      const result = await callTool(client, 'godot_scene', { action: 'call', path: '.', method: 'take_hit', args: [2.5] });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.value, 10);
    });

    await t.test('a raycast hits the hurtbox and reports limb-less colliders', async () => {
      const result = await callTool(client, 'godot_physics', { action: 'raycast', from: [60, 90], to: [240, 90], mask: 2 });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.hit.name, 'Hurtbox');
      assert.equal(result.data.hit.class, 'Area2D');
      assert.ok(Array.isArray(result.data.hit.position));
    });

    await t.test('a raycast that misses returns null', async () => {
      const result = await callTool(client, 'godot_physics', { action: 'raycast', from: [60, 20], to: [240, 20], mask: 2 });
      assert.equal(result.data.hit, null);
    });

    await t.test('rect overlap lists colliders', async () => {
      const result = await callTool(client, 'godot_physics', { action: 'overlap',
        mode: 'rect',
        position: [160, 90],
        size: [30, 30],
        mask: 2,
      });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.colliders.length, 1);
      assert.equal(result.data.colliders[0].name, 'Hurtbox');
    });

    await t.test('injected input reaches the game', async () => {
      const sent = await callTool(client, 'godot_input', { action: 'key', keycode: 32, pressed: true });
      assert.equal(sent.ok, true, sent.text);
      const state = await callTool(client, 'godot_scene', { action: 'eval', code: 'return {"keys": scene.key_events, "last": scene.last_key}' });
      assert.equal(state.data.value.keys, 1);
      assert.equal(state.data.value.last, 32);
    });

    await t.test('the profiler reports engine counters', async () => {
      const result = await callTool(client, 'godot_debug', { action: 'profiler' });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.monitors.nodes >= 4);
      assert.ok(result.data.viewport[0] > 0);
    });

    await t.test('a headless session refuses screenshots with a clear reason', async () => {
      const result = await callTool(client, 'godot_view', { action: 'screenshot',});
      assert.equal(result.isError, true);
      assert.match(String(result.data.error), /headless/i);
    });

    await t.test('logs are tailed', async () => {
      const result = await callTool(client, 'godot_logs', { action: 'tail', tail: 5 });
      assert.equal(result.ok, true);
      assert.ok(result.data.lines.length > 0);
      assert.ok(result.data.lines.every((line: any) => typeof line.text === 'string'));
    });

    await t.test('a clean run reports no script or shader errors', async () => {
      const result = await callTool(client, 'godot_logs', { action: 'errors',});
      assert.equal(result.ok, true);
      assert.deepEqual(result.data.totals, {});
    });

    await t.test('run_script executes a headless test script and parses its JSON', async () => {
      const result = await callTool(client, 'godot_run', { action: 'script',
        projectPath: project.dir,
        scriptPath: join(project.dir, 'run_test.gd'),
      });
      assert.equal(result.ok, true, result.text);
      assert.equal(result.data.result.checks.math, true);
      assert.equal(result.data.result.checks.engine, true);
    });

    await t.test('docs reads ClassDB without a running game', async () => {
      const result = await callTool(client, 'godot_help', { action: 'api', className: 'Node2D', member: 'position' });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.properties.some((entry: any) => entry.name === 'position'));
      assert.ok(result.data.methods.some((entry: any) => entry.name === 'set_position'));
    });

    await t.test('runtime status reports the live session', async () => {
      const result = await callTool(client, 'godot_run', { action: 'status' });
      assert.equal(result.data.running, true);
      assert.equal(result.data.ping.ok, true);
    });

    await t.test('the runtime stops without leaving a process behind', async () => {
      const result = await callTool(client, 'godot_run', { action: 'stop' });
      assert.equal(result.ok, true);
      const status = await callTool(client, 'godot_run', { action: 'status' });
      assert.equal(status.data.running, false);
    });

    await t.test('calls after stop fail with a clear message', async () => {
      const result = await callTool(client, 'godot_scene', { action: 'eval', code: 'return 1' });
      assert.equal(result.isError, true);
      assert.match(String(result.data.error), /no runtime session/i);
    });

    if (renderAvailable) {
      await t.test('a rendering run screenshots the real framebuffer', async () => {
        const started = await callTool(client, 'godot_run', { action: 'start',
          projectPath: project.dir,
          headless: false,
          softwareRender: 'auto',
          timeoutSec: 60,
          env: { DISPLAY: process.env.DISPLAY ?? ':0', XDG_RUNTIME_DIR: '/run/user/1000' },
        });
        assert.equal(started.ok, true, started.text);
        const shotPath = join(project.dir, 'shot.png');
        const shot = await callTool(client, 'godot_view', { action: 'screenshot', path: shotPath, scale: 2 });
        assert.equal(shot.ok, true, shot.text);
        assert.equal(shot.data.width, 640);
        assert.equal(shot.data.height, 360);
        assert.ok(shot.data.bytes > 1000);
        const pixel = await callTool(client, 'godot_scene', { action: 'eval',
          mode: 'expr',
          code: 'get_viewport().get_texture().get_image().get_pixel(160, 90).to_html()',
        });
        assert.equal(pixel.data.value, 'e63326ff', 'centre pixel is the fixture red');
        await callTool(client, 'godot_run', { action: 'stop' });
      });
    }
  } finally {
    await callTool(client, 'godot_run', { action: 'stop' }).catch(() => undefined);
    await close();
    project.cleanup();
  }
});
