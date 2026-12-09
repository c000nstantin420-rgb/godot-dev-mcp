import test from 'node:test';
import assert from 'node:assert/strict';
import { bootFixture, callTool, hasGodot } from '../helpers.js';

const godotAvailable = await hasGodot();

test('probe3d: the 3D fixture boots through the bridge and spins its walker', { skip: !godotAvailable, timeout: 120_000 }, async () => {
  const project = await bootFixture('probe3d');
  try {
    const tree = await callTool(project.client, 'godot_scene', { action: 'tree', maxDepth: 3 });
    assert.equal(tree.ok, true, tree.text);
    const names = JSON.stringify(tree.data.tree);
    assert.match(names, /Walker/);
    assert.match(names, /Hurtbox/);
    assert.match(names, /GreenBox/);

    const ready = await callTool(project.client, 'godot_logs', { action: 'tail', tail: 200, filter: 'PROBE3D_READY' });
    assert.equal(ready.ok, true, ready.text);
    assert.equal(ready.data.lines.length, 1, 'PROBE3D_READY is printed exactly once');

    const first = await callTool(project.client, 'godot_scene', { action: 'eval', mode: 'expr', code: 'scene.get_node("Walker").rotation.y' });
    assert.equal(first.ok, true, first.text);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const second = await callTool(project.client, 'godot_scene', { action: 'eval', mode: 'expr', code: 'scene.get_node("Walker").rotation.y' });
    assert.equal(second.ok, true, second.text);
    assert.notEqual(first.data.value, second.data.value, '_physics_process spins Walker');
  } finally {
    await project.close();
  }
});
