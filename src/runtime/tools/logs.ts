import { type ToolSpec } from '../registry.js';

/**
 * What the process printed. The distinction that matters: `tail` is raw
 * stdout/stderr, `errors` is the same stream cut into SCRIPT/SHADER/ERROR
 * entries with locations and repeat counts — one noisy per-frame error must not
 * look like 75 separate bugs.
 */
export const logsTool: ToolSpec = {
  name: 'godot_logs',
  description:
    'Read what the game printed: `tail` for raw stdout/stderr lines, `errors` for grouped SCRIPT/SHADER/ERROR entries with source locations and repeat counts.',
  actions: {
    tail: {
      description: 'Tail the session stdout/stderr, newest last, with an optional substring filter.',
      args: {
        tail: { type: 'number', description: 'How many lines to return (default 100)' },
        filter: { type: 'string', description: 'Only lines containing this substring' },
      },
      run(ctx) {
        const lines = ctx.session.logs(ctx.args.tail ?? 100, ctx.args.filter);
        return { ok: true, count: lines.length, lines };
      },
    },
    errors: {
      description:
        'Grouped SCRIPT/SHADER/ERROR lines with locations and repeat counts. A count of 75 means one error repeated 75 times, not 75 bugs.',
      args: {
        tail: { type: 'number', description: 'How far back to scan log lines (default 300)' },
      },
      run(ctx) {
        const grouped = ctx.session.errors(ctx.args.tail ?? 300);
        const totals = grouped.reduce(
          (acc, entry) => {
            acc[entry.kind] = (acc[entry.kind] ?? 0) + entry.count;
            return acc;
          },
          {} as Record<string, number>,
        );
        return { ok: true, totals, errors: grouped };
      },
    },
  },
};
