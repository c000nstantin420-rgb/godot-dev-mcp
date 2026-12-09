import { ToolError, send, type ToolSpec } from '../registry.js';
import { compareValues, type QueryOperator } from '../query.js';

/**
 * Waiting and asserting: the part of an agent loop that has to be honest about
 * time. Everything here either waits for a real condition with a deadline or
 * compares a real value, and it returns `pass` instead of throwing so a test
 * runner can collect several results.
 */

const OPERATORS: QueryOperator[] = ['==', '!=', '>', '>=', '<', '<=', 'startswith', 'contains'];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const testTool: ToolSpec = {
  name: 'godot_test',
  description:
    'Wait for conditions and assert on the live game: `wait` (real time), `wait_for_node` (poll until a node exists or disappears), `wait_for_signal` (block until a node emits a signal), `expect` (compare a property against a value), `expect_no_errors` (fail when the game printed a new error).',
  actions: {
    wait: {
      description: 'Wait real milliseconds inside the running game and report how many frames passed. Use it when a tween, animation or timer has to finish before the next assertion.',
      args: {
        ms: { type: 'number', description: 'Milliseconds to wait (clamped 0..600000)' },
      },
      required: ['ms'],
      async run(ctx) {
        const ms = Number(ctx.args.ms);
        if (!Number.isFinite(ms) || ms < 0) throw new ToolError('ms must be a non-negative number');
        return send(ctx, { cmd: 'wait', ms }, Math.max(30_000, ms + 15_000));
      },
    },

    wait_for_node: {
      description:
        'Poll the live scene tree until a node path exists (or, with absent:true, until it is gone). Returns elapsed time and the polls it took; fails with the last observed tree state instead of hanging forever.',
      args: {
        path: { type: 'string', description: 'Node path relative to the current scene, e.g. "Enemies/Zombie0"' },
        timeoutMs: { type: 'number', description: 'Deadline in milliseconds (default 5000)' },
        pollMs: { type: 'number', description: 'Poll interval in milliseconds (default 100)' },
        absent: { type: 'boolean', description: 'Wait until the node disappears instead of appearing' },
      },
      required: ['path'],
      async run(ctx) {
        const path = String(ctx.args.path);
        const timeoutMs = Math.max(1, Math.min(600_000, Number(ctx.args.timeoutMs ?? 5000)));
        const pollMs = Math.max(10, Math.min(5000, Number(ctx.args.pollMs ?? 100)));
        const absent = ctx.args.absent === true;
        const started = Date.now();
        let polls = 0;
        let last: any = null;
        while (Date.now() - started <= timeoutMs) {
          polls++;
          last = await send(ctx, { cmd: 'node_exists', path });
          const exists = last.exists === true;
          if (absent ? !exists : exists) {
            return {
              pass: true,
              path,
              absent,
              elapsedMs: Date.now() - started,
              polls,
              node: exists ? { name: last.name, class: last.class, path: last.path } : null,
            };
          }
          await sleep(pollMs);
        }
        return {
          pass: false,
          path,
          absent,
          elapsedMs: Date.now() - started,
          polls,
          reason: absent ? 'the node was still present at the deadline' : 'the node never appeared before the deadline',
          last,
        };
      },
    },

    wait_for_signal: {
      description:
        'Block inside the game until a node emits a signal, with a deadline: returns emitted, elapsedMs and timedOut. Cheaper and more precise than polling a property a signal would have changed.',
      args: {
        path: { type: 'string', description: 'Node path, e.g. "." for the current scene root' },
        signal: { type: 'string', description: 'Signal name, e.g. "tree_exited" or a custom signal' },
        timeoutMs: { type: 'number', description: 'Deadline in milliseconds (default 5000)' },
      },
      required: ['signal'],
      async run(ctx) {
        const timeoutMs = Math.max(1, Math.min(600_000, Number(ctx.args.timeoutMs ?? 5000)));
        return send(
          ctx,
          { cmd: 'await_signal', path: ctx.args.path ? String(ctx.args.path) : '.', signal: String(ctx.args.signal), timeoutMs },
          timeoutMs + 20_000,
        );
      },
    },

    expect: {
      description:
        'Compare one live property against an expected value with the query operators (== != > >= < <= startswith contains). Returns pass/actual/expected and never throws on a failed expectation, so a caller can report several checks.',
      args: {
        path: { type: 'string', description: 'Node path, defaults to the current scene root' },
        prop: { type: 'string', description: 'Property name' },
        op: { type: 'string', description: 'Comparison operator, default ==' },
        value: { description: 'Expected value (string, number, boolean or null)' },
        message: { type: 'string', description: 'Optional label echoed back in the result' },
      },
      required: ['prop'],
      async run(ctx) {
        const op = String(ctx.args.op ?? '==') as QueryOperator;
        if (!OPERATORS.includes(op)) {
          throw new ToolError(`op must be one of ${OPERATORS.join(', ')}`);
        }
        const path = ctx.args.path ? String(ctx.args.path) : '.';
        const prop = String(ctx.args.prop);
        const read = await send(ctx, { cmd: 'node_get', path, props: [prop] });
        const actual = read?.node?.props?.[prop];
        const comparison = compareValues(actual, op, ctx.args.value ?? null);
        return {
          pass: comparison.ok,
          message: ctx.args.message ?? undefined,
          path,
          prop,
          op,
          expected: ctx.args.value ?? null,
          actual,
          error: comparison.error ?? undefined,
        };
      },
    },

    expect_no_errors: {
      description:
        'Fail when the game printed an engine/script error. Without `since` it checks everything currently buffered (a smoke test after one action); with `since` (the cursor returned by this action or by godot_logs diff) it checks only what appeared afterwards. `ignore` drops known driver noise.',
      args: {
        since: { type: 'number', description: 'Cursor from a previous call; omit to check the whole current buffer' },
        durationMs: { type: 'number', description: 'Watch this long before deciding (default 0)' },
        ignore: { type: 'string', description: 'Regex: matching messages are ignored (e.g. "llvmpipe|GLX")' },
      },
      async run(ctx) {
        const durationMs = Math.max(0, Math.min(600_000, Number(ctx.args.durationMs ?? 0)));
        const rawSince = ctx.args.since;
        const since = rawSince === undefined || rawSince === null ? 0 : Number(rawSince);
        if (!Number.isFinite(since) || since < 0) {
          throw new ToolError('since must be a non-negative number (the cursor from a previous call)');
        }
        if (durationMs > 0) await sleep(durationMs);
        const lines = ctx.session.logs(Number.MAX_SAFE_INTEGER);
        const cursor = lines.length > 0 ? lines[lines.length - 1].seq : 0;
        // A cursor from before a reset (or from another session) is older than
        // everything buffered now, so treat it as zero instead of matching none.
        const effectiveSince = since > cursor ? 0 : since;
        const freshCount = lines.filter((line) => line.seq > effectiveSince).length;
        const grouped = freshCount > 0 ? ctx.session.errors(freshCount) : [];
        const ignore = ctx.args.ignore ? new RegExp(String(ctx.args.ignore), 'i') : null;
        const fresh = grouped.filter((entry) => !ignore || !ignore.test(entry.message));
        const newErrors = fresh.reduce((sum, entry) => sum + entry.count, 0);
        return {
          pass: newErrors === 0,
          cursor,
          since: effectiveSince,
          durationMs,
          newErrors,
          entries: fresh.map((entry) => ({ kind: entry.kind, message: entry.message, count: entry.count, location: entry.location })),
        };
      },
    },
  },
};
