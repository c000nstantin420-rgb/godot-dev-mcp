import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeSession } from '../../src/runtime/session.js';
import { RuntimeTools } from '../../src/runtime/tools.js';
import { LegacyGodotServer } from '../../src/legacy/server.js';

const runtime = new RuntimeTools(new RuntimeSession());
const legacy = new LegacyGodotServer({} as any);

test('the runtime toolset is namespaced and complete', () => {
  const tools = runtime.listTools();
  assert.equal(tools.length, 20);
  for (const tool of tools) {
    assert.match(tool.name, /^godot_/, `${tool.name} carries the godot_ prefix`);
    assert.ok(tool.description.length > 20, `${tool.name} has a usable description`);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} takes an object`);
    assert.ok(Array.isArray(tool.inputSchema.required), `${tool.name} declares required[]`);
  }
  const names = tools.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length, 'no duplicate tool names');
  for (const expected of [
    'godot_runtime_start',
    'godot_eval',
    'godot_screenshot',
    'godot_physics_raycast',
    'godot_input',
    'godot_docs',
    'godot_export_web',
  ]) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }
});

test('required arguments are declared where the handler needs them', () => {
  const byName = new Map(runtime.listTools().map((tool) => [tool.name, tool.inputSchema as any]));
  assert.deepEqual(byName.get('godot_eval')?.required, ['code']);
  assert.deepEqual(byName.get('godot_node_set')?.required, ['path', 'props']);
  assert.deepEqual(byName.get('godot_input')?.required, ['type']);
  assert.deepEqual(byName.get('godot_runtime_start')?.required, ['projectPath']);
});

test('the editor toolset keeps the upstream 14 tools', () => {
  const names = legacy.listTools().map((tool) => tool.name);
  assert.equal(names.length, 14);
  for (const expected of ['launch_editor', 'run_project', 'get_debug_output', 'create_scene', 'add_node', 'save_scene', 'get_uid']) {
    assert.ok(names.includes(expected), `missing upstream tool ${expected}`);
  }
});

test('runtime names never collide with editor names', () => {
  const runtimeNames = new Set(runtime.listTools().map((tool) => tool.name));
  for (const tool of legacy.listTools()) {
    assert.equal(runtimeNames.has(tool.name), false, `collision on ${tool.name}`);
  }
});

test('unknown tools fall through both toolsets', async () => {
  assert.equal(await runtime.callTool('launch_editor', {}), null);
  assert.equal(await legacy.callTool('godot_eval', {}), null);
});

test('missing arguments produce a tool error, not a crash', async () => {
  const result = await runtime.callTool('godot_eval', {});
  assert.ok(result);
  assert.equal(result?.isError, true);
  const payload = JSON.parse(result!.content[0].text);
  assert.match(payload.error, /required/);
});
