import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { send, type ToolSpec } from '../registry.js';

/**
 * Looking at the game. One action per way of looking: the framebuffer today,
 * camera and isolated shots plus baselines in the QA phase.
 */
export const viewTool: ToolSpec = {
  name: 'godot_view',
  description:
    'See the running game: capture the framebuffer to a PNG, optionally a region and optionally nearest-neighbour upscaled (pixel-accurate proof instead of guessing). Needs a rendering session (godot_run action=start with headless=false).',
  actions: {
    screenshot: {
      description:
        'Capture the live framebuffer to a PNG. `region` crops in game pixels, `scale` upscales with nearest-neighbour so a 12 px sprite is readable. Returns the absolute path and byte size.',
      render: true,
      args: {
        path: { type: 'string', description: 'Absolute output path; defaults to a file in the project user dir' },
        region: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
          description: 'Crop rectangle in game pixels',
        },
        scale: { type: 'number', description: 'Nearest-neighbour upscale factor (default 1)' },
      },
      async run(ctx) {
        const path = ctx.args.path ? resolve(String(ctx.args.path)) : '';
        const payload: Record<string, unknown> = { cmd: 'screenshot', scale: ctx.args.scale ?? 1 };
        if (path) payload.path = path;
        if (ctx.args.region) payload.region = ctx.args.region;
        const result = await send(ctx, payload, 30_000);
        if (typeof result.absolute === 'string' && existsSync(result.absolute)) {
          result.bytes = statSync(result.absolute).size;
        }
        return result;
      },
    },
  },
};
