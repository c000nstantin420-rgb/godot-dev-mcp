import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTargets, missingEntryHelp, resolveCall, staleEntries, substituteArgs, type ActionCalls } from '../matrix-map.js';

const calls: ActionCalls = {
  aliases: {
    'godot_run.start': 'legacy_run_start',
    legacy_run_start: 'godot_runtime_start',
  },
  calls: {
    godot_runtime_start: { args: { projectPath: '$PROJECT' } },
    godot_eval: { args: { code: '1' } },
    godot_gone: { args: {} },
  },
};

test('flat tools resolve by their tool name', () => {
  const targets = collectTargets([{ name: 'godot_eval', inputSchema: { properties: {} } }], calls);
  assert.equal(targets.length, 1);
  assert.deepEqual(targets[0], {
    tool: 'godot_eval',
    action: null,
    key: 'godot_eval',
    entryKey: 'godot_eval',
    entry: calls.calls.godot_eval,
  });
});

test('composite tools expand every advertised action', () => {
  const schema = { properties: { action: { type: 'string', enum: ['start', 'stop'] } } };
  const targets = collectTargets([{ name: 'godot_run', inputSchema: schema }], calls);
  assert.deepEqual(
    targets.map((target) => target.key),
    ['godot_run.start', 'godot_run.stop'],
  );
  assert.equal(targets[0].entryKey, 'godot_runtime_start', 'alias daisy-chain reaches the flat entry');
  assert.equal(targets[1].entry, null, 'an unmapped action is a missing entry');
});

test('aliases follow more than one hop and survive Phase 1 renames', () => {
  const { entryKey, entry } = resolveCall('godot_run.start', calls);
  assert.equal(entryKey, 'godot_runtime_start');
  assert.deepEqual(entry?.args, { projectPath: '$PROJECT' });
});

test('alias cycles fail loudly instead of hanging', () => {
  const cycle: ActionCalls = { aliases: { a: 'b', b: 'a' }, calls: {} };
  assert.throws(() => resolveCall('a', cycle), /alias cycle: a -> b -> a/);
});

test('missing entries produce a what-to-add hint for flat and composite keys', () => {
  const targets = collectTargets(
    [
      { name: 'godot_new_flat', inputSchema: { properties: {} } },
      { name: 'godot_run', inputSchema: { properties: { action: { enum: ['teleport'] } } } },
    ],
    calls,
  );
  const help = missingEntryHelp(targets).join('\n');
  assert.match(help, /godot_new_flat/);
  assert.match(help, /godot_run\.teleport/);
  assert.match(help, /aliases/);
});

test('dead call entries are reported so a rename cannot leave lies behind', () => {
  const targets = collectTargets([{ name: 'godot_eval' }, { name: 'godot_run', inputSchema: { properties: { action: { enum: ['start'] } } } }], calls);
  assert.deepEqual(staleEntries(targets, calls), ['godot_gone']);
});

test('$TOKEN substitution is deep and leaves unknown tokens alone', () => {
  const args = substituteArgs(
    { projectPath: '$PROJECT', scriptPath: '$PROJECT/run_test.gd', list: ['$PROJECT', '$NOPE'], nested: { keep: 1 } },
    { PROJECT: '/tmp/probe2d' },
  );
  assert.deepEqual(args, {
    projectPath: '/tmp/probe2d',
    scriptPath: '/tmp/probe2d/run_test.gd',
    list: ['/tmp/probe2d', '$NOPE'],
    nested: { keep: 1 },
  });
});
