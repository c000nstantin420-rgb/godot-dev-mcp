import { send, snake, ToolError, type ToolSpec } from '../registry.js';

/**
 * Touch the game the way a player would. `key` and `touch` are what the mobile
 * build actually receives; `mouse` covers desktop UI. The QA phase adds InputMap
 * actions, sequences and record/replay on top of the same bridge command.
 */
export const inputTool: ToolSpec = {
  name: 'godot_input',
  description:
    'Inject input into the running game: `key` (physical key down/up), `mouse` (button or motion), `touch` (press/release at a position). Lets you test controls without a device.',
  actions: {
    key: {
      description: 'Press or release a key. Use the Godot keycode (e.g. 87 for W, 4194321 for Space).',
      args: {
        keycode: { type: 'number', description: 'Logical keycode' },
        physicalKeycode: { type: 'number', description: 'Physical keycode, for layout-independent keys' },
        pressed: { type: 'boolean', description: 'true = down, false = up (default true)' },
      },
      required: ['keycode'],
      async run(ctx) {
        const payload = snake({
          cmd: 'input',
          type: 'key',
          keycode: ctx.args.keycode,
          physicalKeycode: ctx.args.physicalKeycode,
          pressed: ctx.args.pressed ?? true,
        });
        return send(ctx, payload);
      },
    },
    mouse: {
      description: 'Move the mouse or press/release a button.',
      args: {
        mode: { type: 'string', enum: ['button', 'move'], description: 'Default button' },
        button: { type: 'number', description: '1 = left, 2 = right' },
        pressed: { type: 'boolean' },
        position: { type: 'array', items: { type: 'number' }, description: 'Absolute position in game pixels' },
        relative: { type: 'array', items: { type: 'number' }, description: 'Relative motion for mode=move' },
      },
      async run(ctx) {
        const mode = ctx.args.mode === 'move' ? 'mouse_move' : 'mouse_button';
        const payload = snake({
          cmd: 'input',
          type: mode,
          button: ctx.args.button,
          pressed: ctx.args.pressed ?? true,
          position: ctx.args.position,
          relative: ctx.args.relative,
        });
        return send(ctx, payload);
      },
    },
    touch: {
      description: 'Press or release a touch point — the event a mobile build actually receives.',
      args: {
        position: { type: 'array', items: { type: 'number' }, description: '[x, y] in game pixels' },
        index: { type: 'number', description: 'Touch index, default 0' },
        pressed: { type: 'boolean', description: 'true = down, false = up' },
      },
      required: ['position'],
      async run(ctx) {
        if (!Array.isArray(ctx.args.position)) throw new ToolError('position is required');
        const payload = snake({
          cmd: 'input',
          type: 'touch',
          position: ctx.args.position,
          index: ctx.args.index ?? 0,
          pressed: ctx.args.pressed ?? true,
        });
        return send(ctx, payload);
      },
    },
  },
};
