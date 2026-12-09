import { send, type ToolSpec } from '../registry.js';

/**
 * Observation that is not about a single node: the engine's own counters. The
 * QA phase adds pause/step/stack and sampling over time here.
 */
export const debugTool: ToolSpec = {
  name: 'godot_debug',
  description:
    'Engine-level state of the running game: `profiler` returns frame time, fps, node/object counts, draw calls, primitives and video memory in one snapshot.',
  actions: {
    profiler: {
      description: 'One snapshot of Engine/Performance monitors: fps, frame times, nodes, objects, draw calls, primitives, video memory.',
      async run(ctx) {
        return send(ctx, { cmd: 'profiler' });
      },
    },
  },
};
