import { ToolError, type ToolSpec } from '../registry.js';

/**
 * What the process printed. The distinction that matters: `tail` is raw
 * stdout/stderr, `errors` is the same stream cut into SCRIPT/SHADER/ERROR
 * entries with locations and repeat counts — one noisy per-frame error must not
 * look like 75 separate bugs.
 *
 * `diff` is the agent-loop primitive: it hands back a cursor, so the next poll
 * only reports what appeared since the last one. `clear` is the reset switch
 * for a long-running session whose buffer is full of noise from an earlier bug.
 */
export const logsTool: ToolSpec = {
  name: 'godot_logs',
  description:
    'Read what the game printed: `tail` for raw stdout/stderr lines, `errors` for grouped SCRIPT/SHADER/ERROR entries with source locations and repeat counts, `diff` for only the errors newer than a cursor, and `clear` to empty the buffer.',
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
    diff: {
      description:
        'Errors that appeared after a cursor: pass `since` (the `cursor` from a previous call) and get only the grouped entries newer than it, plus the next cursor. An immediate repeated call returns `new: []`, so an agent loop can poll without re-reading old errors.',
      args: {
        since: {
          type: 'number',
          description: 'Cursor from a previous diff call; omit (or 0) for everything currently buffered',
        },
      },
      run(ctx) {
        const raw = ctx.args.since;
        const since = raw === undefined || raw === null ? 0 : Number(raw);
        if (!Number.isFinite(since) || since < 0) {
          throw new ToolError('since must be a non-negative number (use the cursor returned by the previous diff)');
        }
        // The log ring is the source of truth: every line carries a monotonic
        // seq, and errors() parses a suffix of it. Taking the whole ring and
        // asking errors() for exactly the fresh suffix attributes new groups to
        // new lines only — an old repeated error does not reappear as "new".
        const lines = ctx.session.logs(Number.MAX_SAFE_INTEGER);
        const latest = lines.length > 0 ? lines[lines.length - 1].seq : 0;
        // A cursor above the newest line was issued before `clear` (or a session
        // restart) reset the sequence; everything buffered now is newer than it.
        const effectiveSince = since > latest ? 0 : since;
        const fresh = lines.filter((line) => line.seq > effectiveSince);
        const grouped = fresh.length > 0 ? ctx.session.errors(fresh.length) : [];
        const totals = grouped.reduce(
          (acc, entry) => {
            acc[entry.kind] = (acc[entry.kind] ?? 0) + entry.count;
            return acc;
          },
          {} as Record<string, number>,
        );
        const cursor = latest;
        return { ok: true, since, cursor, count: grouped.length, new: grouped, totals };
      },
    },
    clear: {
      description:
        'Empty the session log ring (the stdout/stderr buffer behind `tail` and `errors`) and report how many lines were dropped. A following `tail` returns zero lines; a diff cursor from before the clear restarts from the beginning of the fresh buffer.',
      run(ctx) {
        const cleared = ctx.session.logs(Number.MAX_SAFE_INTEGER).length;
        ctx.session.resetLog();
        return { ok: true, cleared };
      },
    },
  },
};
