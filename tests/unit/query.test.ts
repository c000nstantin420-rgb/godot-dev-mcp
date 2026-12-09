import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateQuery,
  flattenTree,
  parseQuery,
  type QueryAst,
  type QueryContext,
} from '../../src/runtime/query.js';

/**
 * A tree shaped like the bridge's `tree` payload (paths are relative to the
 * autoload, exactly as `get_path_to` returns them). Three nodes carry `hp`.
 */
const TREE = {
  name: 'Main',
  class: 'Node2D',
  path: '../Main',
  children: [
    { name: 'Body', class: 'ColorRect', path: '../Main/Body', children: [] },
    {
      name: 'ZombieA',
      class: 'Node2D',
      path: '../Main/ZombieA',
      children: [
        {
          name: '@CollisionShape2D@1',
          class: 'CollisionShape2D',
          path: '../Main/ZombieA/@CollisionShape2D@1',
          children: [],
        },
      ],
    },
    { name: 'ZombieB', class: 'Node2D', path: '../Main/ZombieB', children: [] },
  ],
};

const PROPS: Record<string, Record<string, unknown>> = {
  '../Main': { hp: 42, name: 'Main', team: 'red' },
  '../Main/Body': { hp: null, team: null },
  '../Main/ZombieA': { hp: 10, team: 'blue' },
  '../Main/ZombieA/@CollisionShape2D@1': { hp: null, team: null },
  '../Main/ZombieB': { hp: 70, team: 'red' },
};

function mustParse(input: string): QueryAst {
  const parsed = parseQuery(input);
  assert.equal(parsed.error, undefined, parsed.error);
  assert.ok(parsed.ast, 'a successful parse carries an ast');
  return parsed.ast;
}

function context() {
  const fetches: Array<{ paths: string[]; props: string[] }> = [];
  const writes: Array<{ path: string; props: Record<string, unknown> }> = [];
  const ctx: QueryContext = {
    async fetchTree() {
      return TREE;
    },
    async fetchProps(paths, props) {
      fetches.push({ paths: [...paths], props: [...props] });
      const out: Record<string, Record<string, unknown>> = {};
      for (const path of paths) {
        out[path] = Object.fromEntries(props.map((prop) => [prop, PROPS[path]?.[prop] ?? null]));
      }
      return out;
    },
    async applySet(path, props) {
      writes.push({ path, props: { ...props } });
      return { ...props };
    },
  };
  return { ctx, fetches, writes };
}

// ------------------------------------------------------------------- parsing

test('parses a full pipeline into ordered steps', () => {
  const ast = mustParse('nodes | where hp < 50 | limit 2 | order by hp desc | set hp = 100');
  assert.equal(ast.source, 'nodes');
  assert.deepEqual(ast.steps, [
    { kind: 'where', prop: 'hp', op: '<', value: 50 },
    { kind: 'limit', value: 2 },
    { kind: 'order', prop: 'hp', direction: 'desc' },
    { kind: 'set', assignments: [{ prop: 'hp', value: 100 }] },
  ]);
});

test('accepts every comparison operator', () => {
  for (const op of ['==', '!=', '>', '>=', '<', '<=', 'startswith', 'contains'] as const) {
    const ast = mustParse(`nodes | where hp ${op} 5`);
    const step = ast.steps[0];
    assert.equal(step.kind, 'where');
    assert.equal((step as any).op, op, `operator ${op}`);
  }
});

test('parses numbers, quoted strings, booleans and null', () => {
  const cases: Array<[string, unknown]> = [
    ['nodes | where hp == -12.5', -12.5],
    ['nodes | where hp == 1e2', 100],
    ['nodes | where name == "Bob"', 'Bob'],
    ['nodes | where name == \'Bob\'', 'Bob'],
    ['nodes | where alive == true', true],
    ['nodes | where alive == false', false],
    ['nodes | where target == null', null],
  ];
  for (const [input, value] of cases) {
    const step = mustParse(input).steps[0] as any;
    assert.deepEqual(step.value, value, input);
  }
});

test('quoted strings keep spaces, commas and escapes', () => {
  const spaced = mustParse('nodes | where name == "Big Zombie"').steps[0] as any;
  assert.equal(spaced.value, 'Big Zombie');
  const escaped = mustParse("nodes | where name == 'O\\'Brien'").steps[0] as any;
  assert.equal(escaped.value, "O'Brien");
  const assignments = mustParse('nodes | set title = "a, b", hp = 3').steps[0] as any;
  assert.deepEqual(assignments.assignments, [
    { prop: 'title', value: 'a, b' },
    { prop: 'hp', value: 3 },
  ]);
});

test('a pipe inside a quoted value is not a pipeline separator', () => {
  const ast = mustParse('nodes | where name == "a|b"');
  assert.equal((ast.steps[0] as any).value, 'a|b');
  assert.equal(ast.steps.length, 1);
});

test('scene is accepted as a source; keywords are case-insensitive', () => {
  assert.equal(mustParse('scene | where hp == 1').source, 'scene');
  assert.equal(mustParse('NODES | LIMIT 3').source, 'nodes');
});

test('order by defaults to ascending and a bare source has no steps', () => {
  const order = mustParse('nodes | order by name').steps[0] as any;
  assert.equal(order.direction, 'asc');
  assert.deepEqual(mustParse('nodes'), { source: 'nodes', steps: [] });
});

test('malformed queries return a readable error instead of throwing', () => {
  const cases: Array<[string, RegExp]> = [
    ['', /query is empty/],
    ['   ', /query is empty/],
    ['actors | where hp < 50', /expected "nodes" or "scene"/],
    ['nodes |', /empty pipeline step/],
    ['nodes || where hp < 5', /empty pipeline step/],
    ['nodes | where hp ~~ 5', /unknown operator "~~"/],
    ['nodes | where hp', /malformed where/],
    ['nodes | where name == "unterminated', /unterminated string/],
    ['nodes | where name == "ok" extra', /unexpected text after string value/],
    ['nodes | where hp == wat', /invalid value "wat"/],
    ['nodes | limit zero', /limit expects a positive integer/],
    ['nodes | limit 0', /limit expects a positive integer/],
    ['nodes | order hp', /malformed order step/],
    ['nodes | order by hp sideways', /malformed order step/],
    ['nodes | frobnicate', /unknown step "frobnicate"/],
    ['nodes | limit 1 | where hp < 5', /where must come before/],
    ['nodes | set hp = 1 | where hp < 5', /where must come before/],
    ['nodes | order by hp | limit 1', /limit must come before/],
    ['nodes | limit 1 | limit 2', /limit may only appear once/],
    ['nodes | order by a | order by b', /order by may only appear once/],
    ['nodes | set hp = 1 | set hp = 2', /set must be the last step/],
    ['nodes | set hp =', /invalid value|malformed set/],
    ['nodes | set hp', /malformed set assignment/],
    ['nodes | set hp = 1,', /empty set assignment/],
    ['nodes | set = 1', /malformed set assignment/],
  ];
  for (const [input, pattern] of cases) {
    const parsed = parseQuery(input);
    assert.equal(parsed.ast, undefined, `should not parse: ${input}`);
    assert.equal(parsed.steps.length, 0, `no steps on error: ${input}`);
    assert.ok(parsed.error, `missing error for: ${input}`);
    assert.match(parsed.error, pattern, `error for: ${input}`);
  }
});

// ----------------------------------------------------------------- evaluating

test('evaluates where filters against node props in one fetch', async () => {
  const { ctx, fetches } = context();
  const result = await evaluateQuery(mustParse('nodes | where hp < 50'), ctx);
  assert.deepEqual(
    result.matched.map((entry) => entry.path),
    ['../Main', '../Main/ZombieA'],
  );
  assert.deepEqual(result.matched.map((entry) => entry.props.hp), [42, 10]);
  assert.equal(result.changed, 0);
  assert.deepEqual(result.errors, []);
  assert.equal(fetches.length, 1, 'one batched property read');
  assert.deepEqual(fetches[0].props, ['hp']);
  assert.equal(fetches[0].paths.length, 5);
});

test('filters on built-in name/class/path without a property fetch', async () => {
  const { ctx, fetches } = context();
  const byClass = await evaluateQuery(mustParse('nodes | where class == "Node2D"'), ctx);
  assert.deepEqual(
    byClass.matched.map((entry) => entry.path),
    ['../Main', '../Main/ZombieA', '../Main/ZombieB'],
  );
  const byName = await evaluateQuery(mustParse('nodes | where name startswith "Zombie"'), ctx);
  assert.equal(byName.matched.length, 2);
  assert.equal(fetches.length, 0, 'class/name/path come from the tree payload');
});

test('equality, inequality and null work for missing properties', async () => {
  const { ctx } = context();
  assert.equal((await evaluateQuery(mustParse('nodes | where team != null'), ctx)).matched.length, 3);
  const nulls = await evaluateQuery(mustParse('nodes | where hp == null'), ctx);
  assert.deepEqual(
    nulls.matched.map((entry) => entry.path),
    ['../Main/Body', '../Main/ZombieA/@CollisionShape2D@1'],
  );
});

test('orders ascending and descending by a property', async () => {
  const { ctx } = context();
  const desc = await evaluateQuery(mustParse('nodes | where hp != null | order by hp desc'), ctx);
  assert.deepEqual(desc.matched.map((entry) => entry.props.hp), [70, 42, 10]);
  const asc = await evaluateQuery(mustParse('nodes | where hp != null | order by hp asc'), ctx);
  assert.deepEqual(asc.matched.map((entry) => entry.props.hp), [10, 42, 70]);
});

test('applies limit before order, exactly as written', async () => {
  const { ctx } = context();
  const result = await evaluateQuery(mustParse('nodes | where hp != null | limit 2 | order by hp desc'), ctx);
  assert.deepEqual(
    result.matched.map((entry) => entry.path),
    ['../Main', '../Main/ZombieA'],
  );
});

test('set writes matched nodes and merges the stored values', async () => {
  const { ctx, writes } = context();
  const result = await evaluateQuery(mustParse("nodes | where hp < 50 | set hp = 100, team = 'won'"), ctx);
  assert.equal(result.changed, 2);
  assert.deepEqual(
    writes.map((entry) => entry.path),
    ['../Main', '../Main/ZombieA'],
  );
  assert.deepEqual(writes[0].props, { hp: 100, team: 'won' });
  assert.deepEqual(
    result.matched.map((entry) => entry.props),
    [
      { hp: 100, team: 'won' },
      { hp: 100, team: 'won' },
    ],
  );
  assert.deepEqual(result.errors, []);
});

test('set without an applySet reports an error instead of pretending to write', async () => {
  const { ctx } = context();
  const readOnly: QueryContext = { fetchTree: ctx.fetchTree, fetchProps: ctx.fetchProps };
  const result = await evaluateQuery(mustParse('nodes | where hp < 50 | set hp = 100'), readOnly);
  assert.equal(result.changed, 0);
  assert.equal(result.matched.length, 2);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /applySet/);
});

test('type mismatches are collected as errors, not thrown', async () => {
  const { ctx } = context();
  const result = await evaluateQuery(mustParse('nodes | where class > 5'), ctx);
  assert.equal(result.matched.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /class/);
  assert.match(result.errors[0], /cannot compare/);
});

test('startswith and contains match strings; contains also matches lists', async () => {
  const { ctx } = context();
  assert.equal((await evaluateQuery(mustParse('nodes | where name startswith "Zombie"'), ctx)).matched.length, 2);
  assert.equal((await evaluateQuery(mustParse('nodes | where team contains "re"'), ctx)).matched.length, 2);
  const listCtx: QueryContext = {
    fetchTree: ctx.fetchTree,
    async fetchProps(paths, props) {
      return Object.fromEntries(paths.map((path) => [path, Object.fromEntries(props.map((prop) => [prop, ['red', 'blue']]))]));
    },
  };
  assert.equal((await evaluateQuery(mustParse('nodes | where team contains "blue"'), listCtx)).matched.length, 5);
});

test('a failed property read is reported and yields no matches', async () => {
  const { ctx } = context();
  const broken: QueryContext = {
    fetchTree: ctx.fetchTree,
    async fetchProps() {
      throw new Error('bridge closed');
    },
  };
  const result = await evaluateQuery(mustParse('nodes | where hp < 50'), broken);
  assert.equal(result.matched.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /bridge closed/);
});

// ----------------------------------------------------------------- flattening

test('flattenTree accepts the raw bridge payload, a wrapper and arrays', () => {
  assert.deepEqual(
    flattenTree(TREE).map((node) => node.path),
    [
      '../Main',
      '../Main/Body',
      '../Main/ZombieA',
      '../Main/ZombieA/@CollisionShape2D@1',
      '../Main/ZombieB',
    ],
  );
  assert.equal(flattenTree({ tree: TREE }).length, 5);
  assert.deepEqual(
    flattenTree([{ path: 'a', class: 'Node', children: [{ path: 'a/b', class: 'Node' }] }]).map((node) => node.path),
    ['a', 'a/b'],
  );
});
