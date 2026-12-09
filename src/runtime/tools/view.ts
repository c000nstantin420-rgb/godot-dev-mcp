import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { ToolError, send, type ToolSpec } from '../registry.js';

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
    pixel: {
      description:
        'Read one framebuffer pixel as RGBA plus a hex string, optionally at a coordinate in game pixels. Cheaper and more precise than a screenshot when a test only cares about one colour.',
      render: true,
      args: {
        x: { type: 'number', description: 'X in game pixels (default 0)' },
        y: { type: 'number', description: 'Y in game pixels (default 0)' },
      },
      async run(ctx) {
        const result = await send(ctx, {
          cmd: 'pixel',
          x: ctx.args.x ?? 0,
          y: ctx.args.y ?? 0,
        });
        return result;
      },
    },

    diff: {
      description:
        'Compare two PNGs pixel by pixel: returns pass, mismatch ratio, maximum channel delta, the bounding box of the changes, and writes a red-on-grey diff image. Use it for visual regression: baseline from a previous run, current from godot_view action=screenshot.',
      args: {
        baseline: { type: 'string', description: 'Absolute path to the reference PNG' },
        current: { type: 'string', description: 'Absolute path to the PNG to compare' },
        tolerance: { type: 'number', description: 'Mismatch ratio still counted as pass (default 0.002 = 0.2 %)' },
        diffPath: { type: 'string', description: 'Where to write the diff image (default <baseline>.diff.png)' },
        writeDiff: { type: 'boolean', description: 'Write the diff image (default true)' },
      },
      required: ['baseline', 'current'],
      async run(ctx) {
        const baseline = resolve(String(ctx.args.baseline));
        const current = resolve(String(ctx.args.current));
        for (const file of [baseline, current]) {
          if (!existsSync(file)) throw new ToolError(`no such image: ${file}`);
        }
        return send(ctx, {
          cmd: 'image_diff',
          baseline,
          current,
          tolerance: ctx.args.tolerance ?? 0.002,
          diffPath: ctx.args.diffPath ? resolve(String(ctx.args.diffPath)) : undefined,
          writeDiff: ctx.args.writeDiff !== false,
        });
      },
    },
  },
};
