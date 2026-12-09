/**
 * A tiny pipeline language for the live scene.
 *
 *   nodes | where hp < 50 | limit 20 | order by hp desc | set hp = 100
 *   scene | where class == "Zombie" | where hp != null
 *
 * It exists because an agent that wants "every enemy below 50 hp, heal them"
 * should not have to write GDScript, paginate through a tree dump and build one
 * `node_set` per node by hand. The parser is pure and dependency-free so the
 * grammar is testable without Godot; the evaluator only talks to the world
 * through three injected functions (tree, properties, writes).
 *
 * Grammar (literal, steps must appear in this order):
 *
 *   <nodes|scene> (| where <prop> <op> <value>)* (| limit N)?
 *                 (| order by <prop> [asc|desc])? (| set <prop> = <value> [, ...])?
 *
 *   ops:    == != > >= < <= startswith contains
 *   values: numbers, quoted strings, true, false, null
 *   props:  any property Godot exposes, plus the tree built-ins `path`,
 *           `class` and `name`
 *
 * `nodes` and `scene` are the same source today: the current scene subtree.
 * The two names leave room for `scene` to mean "the root node only" later
 * without breaking saved queries.
 */

export type QuerySource = 'nodes' | 'scene';
export type QueryOperator = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'startswith' | 'contains';
export type QueryValue = number | string | boolean | null;

export interface WhereStep {
  kind: 'where';
  prop: string;
  op: QueryOperator;
  value: QueryValue;
}

export interface LimitStep {
  kind: 'limit';
  value: number;
}

export interface OrderStep {
  kind: 'order';
  prop: string;
  direction: 'asc' | 'desc';
}

export interface SetStep {
  kind: 'set';
  assignments: Array<{ prop: string; value: QueryValue }>;
}

export type QueryStep = WhereStep | LimitStep | OrderStep | SetStep;

export interface QueryAst {
  source: QuerySource;
  steps: QueryStep[];
}

export interface ParseResult {
  /** Steps in pipeline order; empty when the input did not parse. */
  steps: QueryStep[];
  /** Present only when the whole input parsed. */
  ast?: QueryAst;
  /** Human-readable reason the input did not parse. */
  error?: string;
}

/** One node as the bridge's `tree` command reports it. */
export interface SceneNode {
  path: string;
  class: string;
  name: string;
}

export interface QueryMatch {
  path: string;
  class: string;
  props: Record<string, unknown>;
}

export interface QueryEvalResult {
  matched: QueryMatch[];
  /** Number of nodes whose `set` write succeeded (not the number of properties). */
  changed: number;
  errors: string[];
}

/**
 * Everything the evaluator is allowed to touch. The tool wires this to the
 * bridge; unit tests pass a plain object. `applySet` is optional so a read-only
 * caller cannot accidentally write, and a `set` query without it reports an
 * error instead of silently reporting success.
 */
export interface QueryContext {
  fetchTree(): Promise<unknown>;
  fetchProps(paths: string[], props: string[]): Promise<Record<string, Record<string, unknown>>>;
  applySet?(path: string, props: Record<string, QueryValue>): Promise<Record<string, unknown> | void>;
}

const OPERATORS: QueryOperator[] = ['==', '!=', '>', '>=', '<', '<=', 'startswith', 'contains'];
const OPERATOR_LIST = '==, !=, >, >=, <, <=, startswith or contains';
const BUILTINS = new Set(['path', 'class', 'name']);
const IDENTIFIER = '[A-Za-z_][A-Za-z0-9_./]*';

// --------------------------------------------------------------------- parser

export function parseQuery(input: string): ParseResult {
  const text = typeof input === 'string' ? input : String(input ?? '');
  if (text.trim() === '') {
    return failure('query is empty; expected "nodes" or "scene"');
  }

  const split = splitPipeline(text);
  if (split.error) return failure(split.error);
  const parts = split.parts;

  const sourceToken = (parts[0] ?? '').trim().toLowerCase();
  if (sourceToken !== 'nodes' && sourceToken !== 'scene') {
    return failure(`expected "nodes" or "scene" as the first step, got ${JSON.stringify(parts[0]?.trim() ?? '')}`);
  }

  const steps: QueryStep[] = [];
  let limitSeen = false;
  let orderSeen = false;
  let setSeen = false;

  for (const raw of parts.slice(1)) {
    const stepText = raw.trim();
    if (stepText === '') {
      return failure('empty pipeline step (check for "||" or a leading/trailing "|")');
    }
    const keyword = (stepText.match(/^([A-Za-z]+)/)?.[1] ?? '').toLowerCase();

    if (keyword === 'where') {
      if (limitSeen || orderSeen || setSeen) return failure('where must come before limit, order by and set');
      const parsed = parseWhere(stepText);
      if (parsed.error) return failure(parsed.error);
      steps.push(parsed.step as WhereStep);
      continue;
    }

    if (keyword === 'limit') {
      if (limitSeen) return failure('limit may only appear once');
      if (orderSeen || setSeen) return failure('limit must come before order by and set');
      const parsed = parseLimit(stepText);
      if (parsed.error) return failure(parsed.error);
      steps.push(parsed.step as LimitStep);
      limitSeen = true;
      continue;
    }

    if (keyword === 'order') {
      if (orderSeen) return failure('order by may only appear once');
      if (setSeen) return failure('order by must come before set');
      const parsed = parseOrder(stepText);
      if (parsed.error) return failure(parsed.error);
      steps.push(parsed.step as OrderStep);
      orderSeen = true;
      continue;
    }

    if (keyword === 'set') {
      if (setSeen) return failure('set must be the last step');
      const parsed = parseSet(stepText);
      if (parsed.error) return failure(parsed.error);
      steps.push(parsed.step as SetStep);
      setSeen = true;
      continue;
    }

    return failure(`unknown step ${JSON.stringify(stepText.split(/\s+/)[0])}; expected where, limit, order by or set`);
  }

  const ast: QueryAst = { source: sourceToken as QuerySource, steps };
  return { ast, steps };
}

function failure(error: string): ParseResult {
  return { steps: [], error };
}

/**
 * Split on `|` while respecting quoted strings (a property value may contain a
 * pipe). Tracks the opening quote position so an unterminated string reports a
 * location instead of a generic parse failure.
 */
function splitPipeline(text: string): { parts: string[]; error?: string } {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let quoteAt = -1;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\') {
        if (i + 1 < text.length) current += text[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoteAt = i;
      current += ch;
      continue;
    }
    if (ch === '|') {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  if (quote) return { parts: [], error: `unterminated string starting at position ${quoteAt}` };
  parts.push(current);
  return { parts };
}

function parseWhere(stepText: string): { step?: WhereStep; error?: string } {
  const rest = stepText.slice('where'.length).trim();
  const match = rest.match(new RegExp(`^(${IDENTIFIER})\\s*(==|!=|>=|<=|>|<|startswith|contains)\\s*(.+)$`));
  if (match) {
    const value = parseValue(match[3]);
    if (value.error) return { error: `${value.error} in where step` };
    return { step: { kind: 'where', prop: match[1], op: match[2] as QueryOperator, value: value.value as QueryValue } };
  }

  // A wrong-but-present operator deserves a better answer than "malformed".
  const parts = rest.match(new RegExp(`^(${IDENTIFIER})\\s+(\\S+)\\s*(.*)$`));
  if (parts && parts[3].trim() !== '' && !OPERATORS.includes(parts[2] as QueryOperator)) {
    return { error: `unknown operator ${JSON.stringify(parts[2])}; expected ${OPERATOR_LIST}` };
  }
  return { error: `malformed where step ${JSON.stringify(stepText)}; expected <prop> <op> <value>` };
}

function parseLimit(stepText: string): { step?: LimitStep; error?: string } {
  const rest = stepText.slice('limit'.length).trim();
  if (!/^\d+$/.test(rest) || Number(rest) < 1) {
    return { error: `limit expects a positive integer, got ${JSON.stringify(rest)}` };
  }
  return { step: { kind: 'limit', value: Number(rest) } };
}

function parseOrder(stepText: string): { step?: OrderStep; error?: string } {
  const rest = stepText.slice('order'.length).trim();
  const match = rest.match(new RegExp(`^by\\s+(${IDENTIFIER})(?:\\s+(asc|desc))?$`, 'i'));
  if (!match) {
    return { error: `malformed order step ${JSON.stringify(stepText)}; expected "order by <prop> [asc|desc]"` };
  }
  return {
    step: { kind: 'order', prop: match[1], direction: (match[2]?.toLowerCase() as 'asc' | 'desc') ?? 'asc' },
  };
}

function parseSet(stepText: string): { step?: SetStep; error?: string } {
  const rest = stepText.slice('set'.length).trim();
  if (rest === '') {
    return { error: `malformed set step ${JSON.stringify(stepText)}; expected <prop> = <value>` };
  }
  const assignments: Array<{ prop: string; value: QueryValue }> = [];
  for (const segment of splitTopLevel(rest, ',')) {
    const text = segment.trim();
    if (text === '') return { error: 'empty set assignment (check for a trailing comma)' };
    const match = text.match(new RegExp(`^(${IDENTIFIER})\\s*=\\s*(.*)$`));
    if (!match || match[2].trim() === '') {
      return { error: `malformed set assignment ${JSON.stringify(text)}; expected <prop> = <value>` };
    }
    const value = parseValue(match[2]);
    if (value.error) return { error: `${value.error} in set assignment ${JSON.stringify(text)}` };
    assignments.push({ prop: match[1], value: value.value as QueryValue });
  }
  return { step: { kind: 'set', assignments } };
}

function parseValue(raw: string): { value?: QueryValue; error?: string } {
  const text = raw.trim();
  if (text === '') return { error: 'missing value' };

  if (text.startsWith('"') || text.startsWith("'")) {
    const quoted = readQuoted(text);
    if (quoted.error) return { error: quoted.error };
    const rest = quoted.rest.trim();
    if (rest !== '') return { error: `unexpected text after string value: ${JSON.stringify(rest)}` };
    return { value: quoted.value };
  }

  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    return { value: Number(text) };
  }

  const lower = text.toLowerCase();
  if (lower === 'true') return { value: true };
  if (lower === 'false') return { value: false };
  if (lower === 'null') return { value: null };

  return { error: `invalid value ${JSON.stringify(text)}; use a number, a quoted string, true, false or null` };
}

function readQuoted(text: string): { value: string; rest: string; error?: string } {
  const quote = text[0];
  let value = '';
  for (let i = 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) return { value: '', rest: '', error: 'unterminated string value' };
      value += unescape(next);
      i += 1;
      continue;
    }
    if (ch === quote) return { value, rest: text.slice(i + 1) };
    value += ch;
  }
  return { value: '', rest: '', error: 'unterminated string value' };
}

function unescape(ch: string): string {
  switch (ch) {
    case 'n':
      return '\n';
    case 't':
      return '\t';
    case 'r':
      return '\r';
    default:
      return ch;
  }
}

/** Split on a delimiter while respecting single/double quotes. */
function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\') {
        if (i + 1 < text.length) current += text[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === delimiter) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

// ----------------------------------------------------------------- evaluator

/** Flatten the bridge's nested `tree` payload (or a wrapper/array) into nodes. */
export function flattenTree(tree: unknown): SceneNode[] {
  const out: SceneNode[] = [];

  const walk = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    // Accept the raw bridge payload (`{ok, tree}`) without requiring unwrapping.
    if (node.path === undefined && node.tree !== undefined) {
      walk(node.tree);
      return;
    }
    out.push({
      path: typeof node.path === 'string' ? node.path : '.',
      class: String(node.class ?? ''),
      name: String(node.name ?? ''),
    });
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };

  walk(tree);
  return out;
}

export async function evaluateQuery(ast: QueryAst, context: QueryContext): Promise<QueryEvalResult> {
  const errors: string[] = [];
  const remember = (message: string): void => {
    if (!errors.includes(message)) errors.push(message);
  };

  const nodes = flattenTree(await context.fetchTree());
  const whereSteps = ast.steps.filter((step): step is WhereStep => step.kind === 'where');
  const orderStep = ast.steps.find((step): step is OrderStep => step.kind === 'order');
  const setStep = ast.steps.find((step): step is SetStep => step.kind === 'set');

  const propsToFetch: string[] = [];
  for (const step of whereSteps) {
    if (!BUILTINS.has(step.prop) && !propsToFetch.includes(step.prop)) propsToFetch.push(step.prop);
  }
  if (orderStep && !BUILTINS.has(orderStep.prop) && !propsToFetch.includes(orderStep.prop)) {
    propsToFetch.push(orderStep.prop);
  }

  const values: Record<string, Record<string, unknown>> = {};
  if (propsToFetch.length > 0 && nodes.length > 0) {
    try {
      const fetched = await context.fetchProps(
        nodes.map((node) => node.path),
        propsToFetch,
      );
      Object.assign(values, fetched ?? {});
    } catch (error) {
      remember(`could not read node properties: ${messageOf(error)}`);
    }
  }

  let candidates = nodes;
  for (const step of ast.steps) {
    if (step.kind === 'where') {
      candidates = candidates.filter((node) => {
        const actual = valueOf(node, step.prop, values);
        const outcome = compareValues(actual, step.op, step.value);
        if (outcome.error) remember(`property "${step.prop}": ${outcome.error}`);
        return outcome.ok;
      });
      continue;
    }
    if (step.kind === 'limit') {
      candidates = candidates.slice(0, step.value);
      continue;
    }
    if (step.kind === 'order') {
      const direction = step.direction === 'desc' ? -1 : 1;
      candidates = [...candidates].sort(
        (left, right) => direction * orderValues(valueOf(left, step.prop, values), valueOf(right, step.prop, values)),
      );
    }
  }

  const matched: QueryMatch[] = candidates.map((node) => ({
    path: node.path,
    class: node.class,
    props: { ...(values[node.path] ?? {}) },
  }));

  let changed = 0;
  if (setStep) {
    if (!context.applySet) {
      remember('the set step needs an applySet function; this evaluation is read-only');
    } else {
      const applySet = context.applySet;
      for (const entry of matched) {
        const write: Record<string, QueryValue> = {};
        for (const assignment of setStep.assignments) write[assignment.prop] = assignment.value;
        const before = { ...values[entry.path] };
        try {
          const stored = await applySet(entry.path, write);
          changed += 1;
          // node_set reports what the engine actually stored (e.g. 100.0 for a
          // float property, a coerced colour, a clamped enum); prefer that.
          for (const assignment of setStep.assignments) {
            const hasStored = stored !== undefined && stored !== null && Object.prototype.hasOwnProperty.call(stored, assignment.prop);
            entry.props[assignment.prop] = hasStored ? (stored as Record<string, unknown>)[assignment.prop] : assignment.value;
          }
        } catch (error) {
          remember(`${entry.path}: ${messageOf(error)}`);
          Object.assign(entry.props, before);
        }
      }
    }
  }

  return { matched, changed, errors };
}

function valueOf(node: SceneNode, prop: string, values: Record<string, Record<string, unknown>>): unknown {
  if (prop === 'path') return node.path;
  if (prop === 'class') return node.class;
  if (prop === 'name') return node.name !== '' ? node.name : values[node.path]?.name ?? null;
  const value = values[node.path]?.[prop];
  return value === undefined ? null : value;
}

export function compareValues(actual: unknown, op: QueryOperator, expected: QueryValue): { ok: boolean; error?: string } {
  const value = actual === undefined ? null : actual;
  switch (op) {
    case '==':
      return { ok: equalValues(value, expected) };
    case '!=':
      return { ok: !equalValues(value, expected) };
    case '>':
    case '>=':
    case '<':
    case '<=': {
      if (value === null) return { ok: false };
      const comparable =
        (typeof value === 'number' && typeof expected === 'number') ||
        (typeof value === 'string' && typeof expected === 'string');
      if (!comparable) return { ok: false, error: `cannot compare ${describe(value)} to ${describe(expected)} with "${op}"` };
      const left = value as number | string;
      const right = expected as number | string;
      const relation = left < right ? -1 : left > right ? 1 : 0;
      const ok = op === '>' ? relation > 0 : op === '>=' ? relation >= 0 : op === '<' ? relation < 0 : relation <= 0;
      return { ok };
    }
    case 'startswith':
      if (value === null) return { ok: false };
      if (typeof value === 'string' && typeof expected === 'string') return { ok: value.startsWith(expected) };
      return { ok: false, error: `startswith needs a string, got ${describe(value)}` };
    case 'contains':
      if (value === null) return { ok: false };
      if (typeof value === 'string' && typeof expected === 'string') return { ok: value.includes(expected) };
      if (Array.isArray(value)) return { ok: value.some((item) => equalValues(item, expected)) };
      return { ok: false, error: `contains needs a string or a list, got ${describe(value)}` };
    default:
      return { ok: false, error: `unknown operator "${op}"` };
  }
}

function equalValues(actual: unknown, expected: QueryValue): boolean {
  if (actual === null || actual === undefined) return expected === null;
  if (expected === null) return false;
  if (typeof actual === 'number' && typeof expected === 'number') return actual === expected;
  if (typeof actual === 'string' && typeof expected === 'string') return actual === expected;
  if (typeof actual === 'boolean' && typeof expected === 'boolean') return actual === expected;
  return false;
}

/** Ascending comparison with null/undefined last; strings compare byte-wise. */
function orderValues(left: unknown, right: unknown): number {
  const leftNull = left === null || left === undefined;
  const rightNull = right === null || right === undefined;
  if (leftNull && rightNull) return 0;
  if (leftNull) return 1;
  if (rightNull) return -1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'string' && typeof right === 'string') return left < right ? -1 : left > right ? 1 : 0;
  if (typeof left === 'boolean' && typeof right === 'boolean') return Number(left) - Number(right);
  const leftText = JSON.stringify(left) ?? String(left);
  const rightText = JSON.stringify(right) ?? String(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

function describe(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'boolean') return 'a boolean';
  return typeof value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
