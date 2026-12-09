/**
 * Resolution helpers for the integration tool matrix.
 *
 * The matrix must keep working when the flat 34-tool surface becomes the
 * composite 12-tool surface: an action is addressed as `<tool>.<action>`, and
 * `aliases` daisy-chains that key onto an existing flat entry until the args
 * need changing. Kept out of the test file so the chaining rules are unit-tested.
 */

export interface CallEntry {
  /** Arguments handed to the tool; $PROJECT is replaced with the booted fixture. */
  args?: Record<string, unknown>;
  /** "ok" (default) or a documented error the tool must return instead. */
  expect?: 'ok' | { error: string };
  /** Lower runs first. The matrix needs a booted session before the session tools. */
  order?: number;
  /** Render-only calls are documented but skipped on a headless run. */
  when?: 'always' | 'render';
  /** Optional check of the JSON payload's own `ok` field. */
  payloadOk?: boolean;
  note?: string;
}

export interface ActionCalls {
  $comment?: string;
  aliases?: Record<string, string>;
  calls: Record<string, CallEntry>;
}

export interface ToolLike {
  name: string;
  inputSchema?: unknown;
}

export interface Target {
  tool: string;
  action: string | null;
  key: string;
  entryKey: string | null;
  entry: CallEntry | null;
}

/** Follow `<tool>.<action>` -> alias -> ... until a call entry is found. */
export function resolveCall(key: string, calls: ActionCalls): { entryKey: string | null; entry: CallEntry | null } {
  const seen = new Set<string>();
  let current = key;
  for (;;) {
    if (calls.calls[current]) return { entryKey: current, entry: calls.calls[current] };
    const next = calls.aliases?.[current];
    if (!next) return { entryKey: null, entry: null };
    if (seen.has(current) || seen.has(next)) {
      throw new Error(`action-calls.json alias cycle: ${[...seen, current, next].join(' -> ')}`);
    }
    seen.add(current);
    current = next;
  }
}

/** Every advertised action: the action enum when present, otherwise the flat tool itself. */
export function collectTargets(tools: ToolLike[], calls: ActionCalls): Target[] {
  const targets: Target[] = [];
  for (const tool of tools) {
    const schema = (tool.inputSchema ?? {}) as { properties?: { action?: { enum?: unknown } } };
    const enumValues = schema.properties?.action?.enum;
    const actions: Array<string | null> = Array.isArray(enumValues) && enumValues.length > 0 ? enumValues.map(String) : [null];
    for (const action of actions) {
      const key = action ? `${tool.name}.${action}` : tool.name;
      const { entryKey, entry } = resolveCall(key, calls);
      targets.push({ tool: tool.name, action, key, entryKey, entry });
    }
  }
  return targets;
}

/** Deep-replace $TOKEN placeholders in the recorded args. */
export function substituteArgs(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$([A-Z][A-Z0-9_]*)/g, (token, name: string) => vars[name] ?? token);
  }
  if (Array.isArray(value)) return value.map((entry) => substituteArgs(entry, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteArgs(v, vars)]));
  }
  return value;
}

/** Human-readable "what to add" lines for advertised targets with no entry. */
export function missingEntryHelp(targets: Target[]): string[] {
  return targets
    .filter((target) => !target.entry)
    .map((target) =>
      target.action
        ? `  ${target.key}  ->  add "${target.key}": { "args": { ... } } or alias it, e.g. "aliases": { "${target.key}": "<flat tool>" }`
        : `  ${target.key}  ->  add "${target.key}": { "args": { ... } }`,
    );
}

/** Call entries that no advertised target resolves to (renamed/removed tools). */
export function staleEntries(targets: Target[], calls: ActionCalls): string[] {
  const used = new Set(targets.map((target) => target.entryKey));
  return Object.keys(calls.calls).filter((key) => !used.has(key));
}
