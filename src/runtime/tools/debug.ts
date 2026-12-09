import { ToolError, send, type ToolSpec } from '../registry.js';
import { clampInt, sampleOver, sleep, summarize } from '../debug-sample.js';

/**
 * Game control and state over time. Everything here is about the running game
 * as a process: pause it, step it, slow it down, look at the bridge's stack,
 * and sample properties/signals/monitors across many frames.
 *
 * `profiler` is the oldest action and stays byte-compatible: the QA samplers
 * build on the same bridge command.
 */

let watchSequence = 0;

export const debugTool: ToolSpec = {
  name: 'godot_debug',
  description:
    'Engine-level state and control of the running game: `profiler` snapshots Performance monitors, `pause`/`resume`/`step`/`time_scale` drive the SceneTree clock, `stack` dumps the bridge call stack, and `watch_property`/`watch_signal`/`monitors` sample state over time.',
  actions: {
    profiler: {
      description: 'One snapshot of Engine/Performance monitors: fps, frame times, nodes, objects, draw calls, primitives, video memory.',
      async run(ctx) {
        return send(ctx, { cmd: 'profiler' });
      },
    },

    pause: {
      description: 'Pause the SceneTree (get_tree().paused = true). The bridge keeps answering because it runs with PROCESS_MODE_ALWAYS; the game nodes and tweens stop.',
      async run(ctx) {
        return send(ctx, { cmd: 'pause' });
      },
    },

    resume: {
      description: 'Unpause the SceneTree so node processing, physics and tweens run again.',
      async run(ctx) {
        return send(ctx, { cmd: 'resume' });
      },
    },

    step: {
      description:
        'Advance a paused game by N process frames: the bridge unpauses for exactly N frames, then pauses again. Returns how many frames actually advanced. This is frame stepping, not a DAP breakpoint step.',
      args: {
        frames: { type: 'number', description: 'Process frames to advance, default 1 (clamped 1..3600)' },
      },
      async run(ctx) {
        const frames = clampInt(ctx.args.frames, 1, 1, 3600);
        const timeoutMs = Math.min(120_000, Math.max(15_000, frames * 40));
        return send(ctx, { cmd: 'step', frames }, timeoutMs);
      },
    },

    time_scale: {
      description: 'Set or read Engine.time_scale, clamped to 0..10. Returns the previous value, the applied value and whether the request was clamped. Omit `value` to read it.',
      args: {
        value: { type: 'number', description: 'New Engine.time_scale (0..10); omit to read the current value' },
      },
      async run(ctx) {
        if (ctx.args.value === undefined || ctx.args.value === null) {
          return send(ctx, { cmd: 'time_scale' });
        }
        const value = Number(ctx.args.value);
        if (!Number.isFinite(value)) throw new ToolError('value must be a number between 0 and 10');
        return send(ctx, { cmd: 'time_scale', value });
      },
    },

    stack: {
      description:
        'GDScript call stack captured inside the bridge with get_stack(), plus a Performance snapshot. Honest caveat: these are the bridge\'s own frames, not a DAP breakpoint frame — there is no breakpoint support.',
      async run(ctx) {
        return send(ctx, { cmd: 'stack' });
      },
    },

    watch_property: {
      description:
        'Poll one node property over time (server-side node_get sampling) and return {series:[{t_ms,value}], distinct, changed}. `distinct` is the number of unique JSON values; `changed` is distinct > 1.',
      args: {
        path: { type: 'string', description: 'Scene-relative node path' },
        prop: { type: 'string', description: 'Property name to poll (e.g. position, hp)' },
        samples: { type: 'number', description: 'Number of samples, default 10 (clamped 1..200)' },
        durationMs: { type: 'number', description: 'Window to spread samples over, default 500 ms' },
      },
      required: ['path', 'prop'],
      async run(ctx) {
        const path = String(ctx.args.path ?? '');
        const prop = String(ctx.args.prop ?? '');
        if (!path || !prop) throw new ToolError('path and prop are required');
        const samples = clampInt(ctx.args.samples, 10, 1, 200);
        const durationMs = clampInt(ctx.args.durationMs, 500, 0, 60_000);
        const started = Date.now();
        const series = await sampleOver(samples, durationMs, async () => {
          const result = await send(ctx, { cmd: 'node_get', path, props: [prop] });
          return result.node?.props?.[prop] ?? null;
        });
        const distinct = new Set(series.map((entry) => JSON.stringify(entry.value))).size;
        return {
          ok: true,
          path,
          prop,
          samples: series.length,
          duration_ms: Date.now() - started,
          series,
          distinct,
          changed: distinct > 1,
        };
      },
    },

    watch_signal: {
      description:
        'Subscribe to a node signal inside the bridge, wait durationMs, then report {count, timestamps}. The bridge keeps the subscription keyed by a session-local id and the server removes it after reading, so nothing leaks.',
      args: {
        path: { type: 'string', description: 'Scene-relative node path that owns the signal' },
        signal: { type: 'string', description: 'Signal name (e.g. renamed, timeout, tree_exited)' },
        durationMs: { type: 'number', description: 'How long to count emissions, default 1000 ms' },
      },
      required: ['path', 'signal'],
      async run(ctx) {
        const path = String(ctx.args.path ?? '');
        const signalName = String(ctx.args.signal ?? '');
        if (!path || !signalName) throw new ToolError('path and signal are required');
        const durationMs = clampInt(ctx.args.durationMs, 1000, 0, 60_000);
        const id = `watch_${Date.now()}_${++watchSequence}`;
        try {
          await send(ctx, { cmd: 'watch_signal_start', id, path, signal: signalName });
          const started = Date.now();
          await sleep(durationMs);
          const read = await send(ctx, { cmd: 'watch_signal_read', id });
          return {
            ok: true,
            id,
            path,
            signal: signalName,
            duration_ms: Date.now() - started,
            count: Number(read.count ?? 0),
            timestamps: Array.isArray(read.timestamps) ? read.timestamps : [],
          };
        } finally {
          await send(ctx, { cmd: 'watch_signal_stop', id }).catch(() => undefined);
        }
      },
    },

    monitors: {
      description:
        'Sample the engine profiler over time: fps, memory (MB), object count and draw calls, each with values plus min/p50/max. Default 5 samples over 250 ms.',
      args: {
        samples: { type: 'number', description: 'Number of profiler samples, default 5 (clamped 1..500)' },
        durationMs: { type: 'number', description: 'Window to spread samples over, default 250 ms' },
      },
      async run(ctx) {
        const samples = clampInt(ctx.args.samples, 5, 1, 500);
        const durationMs = clampInt(ctx.args.durationMs, 250, 0, 60_000);
        const started = Date.now();
        const rows = await sampleOver(samples, durationMs, async () => {
          const result = await send(ctx, { cmd: 'profiler' });
          const monitors = result.monitors ?? {};
          const render = result.render ?? {};
          return {
            fps: Number(monitors.fps ?? 0),
            mem_mb: Number(monitors.static_memory_mb ?? 0),
            objects: Number(monitors.objects ?? 0),
            draw_calls: Number(render.draw_calls ?? 0),
          };
        });
        const keys = ['fps', 'mem_mb', 'objects', 'draw_calls'] as const;
        const series: Record<string, { values: number[] } & ReturnType<typeof summarize>> = {};
        for (const key of keys) {
          const values = rows.map((row) => row.value[key]);
          series[key] = { values, ...summarize(values) };
        }
        return {
          ok: true,
          samples: rows.length,
          duration_ms: Date.now() - started,
          timestamps: rows.map((row) => row.t_ms),
          series,
        };
      },
    },
  },
};
