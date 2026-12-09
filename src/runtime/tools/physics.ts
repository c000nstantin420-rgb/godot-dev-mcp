import { send, ToolError, type ToolSpec } from '../registry.js';

/**
 * Physics questions an agent cannot answer from the tree: where would a shot go,
 * what is inside this area, which layer is this body on.
 */
export const physicsTool: ToolSpec = {
  name: 'godot_physics',
  description:
    'Query the live 2D physics space: `raycast` returns the first collider along a segment (the fastest way to debug "why did my bullet miss"), `overlap` lists every collider at a point or in a rectangle.',
  actions: {
    raycast: {
      description:
        'Cast a ray through the physics space. Returns the first collider with position, normal, shape index and limb metadata.',
      args: {
        from: { type: 'array', items: { type: 'number' }, description: '[x, y] start point' },
        to: { type: 'array', items: { type: 'number' }, description: '[x, y] end point' },
        mask: { type: 'number', description: 'Collision mask; default all layers' },
        areas: { type: 'boolean', description: 'Include Area2D (default true)' },
        bodies: { type: 'boolean', description: 'Include physics bodies (default true)' },
        hitFromInside: { type: 'boolean', description: 'Also report bodies the ray starts inside' },
      },
      required: ['from', 'to'],
      async run(ctx) {
        if (!Array.isArray(ctx.args.from) || !Array.isArray(ctx.args.to)) throw new ToolError('from and to are required');
        return send(ctx, {
          cmd: 'raycast',
          from: ctx.args.from,
          to: ctx.args.to,
          mask: ctx.args.mask ?? 0xffffffff,
          areas: ctx.args.areas ?? true,
          bodies: ctx.args.bodies ?? true,
          hit_from_inside: Boolean(ctx.args.hitFromInside),
        });
      },
    },
    overlap: {
      description: 'List every collider at a point or inside a rectangle.',
      args: {
        mode: { type: 'string', enum: ['point', 'rect'], description: 'Default: rect when size is given, else point' },
        point: { type: 'array', items: { type: 'number' }, description: '[x, y] for mode=point' },
        position: { type: 'array', items: { type: 'number' }, description: '[x, y] top-left for mode=rect' },
        size: { type: 'array', items: { type: 'number' }, description: '[w, h] for mode=rect' },
        mask: { type: 'number' },
        limit: { type: 'number', description: 'Default 32' },
        areas: { type: 'boolean' },
        bodies: { type: 'boolean' },
      },
      async run(ctx) {
        const payload: Record<string, unknown> = {
          cmd: 'overlap',
          mode: ctx.args.mode ?? (ctx.args.size ? 'rect' : 'point'),
          mask: ctx.args.mask ?? 0xffffffff,
          limit: ctx.args.limit ?? 32,
          areas: ctx.args.areas ?? true,
          bodies: ctx.args.bodies ?? true,
        };
        if (Array.isArray(ctx.args.point)) payload.point = ctx.args.point;
        if (Array.isArray(ctx.args.position)) payload.position = ctx.args.position;
        if (Array.isArray(ctx.args.size)) payload.size = ctx.args.size;
        return send(ctx, payload);
      },
    },
  },
};
