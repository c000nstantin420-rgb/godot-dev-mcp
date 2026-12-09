import test from 'node:test';
import assert from 'node:assert/strict';
import { Registry, ToolError, type ToolSpec } from '../../src/runtime/registry.js';

/** A spec with two actions, one of which needs a project. */
function spec(): ToolSpec {
  return {
    name: 'demo_tool',
    description: 'Demo tool for registry tests.',
    project: true,
    actions: {
      ping: {
        description: 'Returns pong.',
        run(ctx) {
          return { pong: true, projectPath: ctx.projectPath };
        },
      },
      echo: {
        description: 'Echoes a value.',
        args: { value: { type: 'string', description: 'Value to echo' } },
        required: ['value'],
        run(ctx) {
          if (!ctx.args.value) throw new ToolError('value is required');
          return { value: ctx.args.value };
        },
      },
    },
  };
}

function registry(): Registry {
  return new Registry({} as any, [spec()]);
}

test('the advertised schema carries every action and the project argument', () => {
  const [tool] = registry().listTools();
  assert.equal(tool.name, 'demo_tool');
  const schema = tool.inputSchema as any;
  assert.deepEqual(schema.properties.action.enum, ['ping', 'echo']);
  assert.equal(schema.required[0], 'action');
  assert.equal(schema.properties.projectPath.type, 'string');
  assert.equal(schema.properties.value.type, 'string');
});

test('a tool without a project does not advertise one', () => {
  const bare: ToolSpec = { name: 'bare', description: 'x', actions: { ping: { description: 'p', run: () => ({ ok: true }) } } };
  const [tool] = new Registry({} as any, [bare]).listTools();
  assert.equal((tool.inputSchema as any).properties.projectPath, undefined);
});

test('calling an unknown tool fails with the tool name', async () => {
  await assert.rejects(() => registry().call('nope', { action: 'ping' }), /unknown tool: nope/);
});

test('calling an unknown action lists the valid ones', async () => {
  await assert.rejects(
    () => registry().call('demo_tool', { action: 'nope', projectPath: '/tmp' }),
    /unknown action "nope" for demo_tool; valid actions: ping, echo/,
  );
});

test('a project tool refuses to run without a project path', async () => {
  const previous = process.env.GODOT_PROJECT_PATH;
  delete process.env.GODOT_PROJECT_PATH;
  try {
    await assert.rejects(() => registry().call('demo_tool', { action: 'ping' }), /projectPath is required/);
  } finally {
    if (previous !== undefined) process.env.GODOT_PROJECT_PATH = previous;
  }
});

test('GODOT_PROJECT_PATH supplies the project when the argument is missing', async () => {
  process.env.GODOT_PROJECT_PATH = '/from/env';
  try {
    const result = await registry().call('demo_tool', { action: 'ping' });
    assert.match(result.content[0].text, /"projectPath": "\/from\/env"/);
  } finally {
    delete process.env.GODOT_PROJECT_PATH;
  }
});

test('a throwing action becomes a tool error, not a crash', async () => {
  await assert.rejects(() => registry().call('demo_tool', { action: 'echo', projectPath: '/tmp' }), ToolError);
});

test('help describes every action and reports an example', () => {
  const help = registry().help('demo_tool', 'echo') as any;
  assert.equal(help.action, 'echo');
  assert.equal(help.arguments.value.type, 'string');
  assert.deepEqual(help.required, ['value']);
  assert.equal(help.example.arguments.action, 'echo');
  assert.equal(help.example.arguments.value, '<value>');
});

test('help without a tool lists the whole surface', () => {
  const help = registry().help() as any;
  assert.equal(help.toolCount, 1);
  assert.equal(help.actionCount, 2);
  assert.deepEqual(help.tools[0].actions, ['ping', 'echo']);
});

test('every shipped action is described (no silent additions)', async () => {
  const { TOOL_SPECS } = await import('../../src/runtime/tools/index.js');
  for (const tool of TOOL_SPECS) {
    assert.ok(tool.name.startsWith('godot_'), `${tool.name} must be namespaced`);
    assert.ok(tool.description.length > 40, `${tool.name} needs a real description`);
    for (const [name, action] of Object.entries(tool.actions)) {
      assert.ok(action.description.length > 20, `${tool.name}.${name} needs a description`);
      assert.equal(typeof action.run, 'function', `${tool.name}.${name} needs a run function`);
    }
  }
});
