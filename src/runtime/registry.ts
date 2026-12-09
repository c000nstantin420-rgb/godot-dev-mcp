/**
 * The composite tool surface.
 *
 * One MCP tool per domain, each carrying an `action` enum. The alternative —
 * one MCP tool per operation — pushes the advertised surface past 50 entries and
 * buries the useful ones; a composite surface keeps `tools/list` small and puts
 * the detail where an agent actually reads it: `godot_help`.
 *
 * Everything is declarative: a domain module exports a ToolSpec, the registry
 * turns it into an MCP tool schema, `godot_help` renders the same spec, and
 * `tests/integration/matrix.test.ts` walks the same actions so no action can
 * ship without a recorded call.
 */
import type { RuntimeSession } from './session.js';

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
  /** Index signature so a ToolResult is assignable to the SDK's result union. */
  [key: string]: unknown;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Thrown by an action; the registry turns it into a tool error, never a crash. */
export class ToolError extends Error {
  constructor(message: string, public readonly payload?: unknown) {
    super(message);
    this.name = 'ToolError';
  }
}

export function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

export function fail(message: string, extra?: unknown): ToolResult {
  return {
    content: [
      { type: 'text', text: JSON.stringify({ ok: false, error: message, ...((extra as object) ?? {}) }, null, 2) },
    ],
    isError: true,
  };
}

export interface ActionContext {
  session: RuntimeSession;
  /** Resolved project directory (argument, then GODOT_PROJECT_PATH), or null. */
  projectPath: string | null;
  args: Record<string, any>;
}

export interface ActionSpec {
  description: string;
  /** JSON-schema properties for this action only. */
  args?: Record<string, unknown>;
  required?: string[];
  /** The integration matrix skips this action on a headless run. */
  render?: boolean;
  /** Default true on a project tool; false for actions that only touch the session. */
  needsProject?: boolean;
  run(ctx: ActionContext): Promise<unknown> | unknown;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** Advertise a `projectPath` argument and resolve it (argument > GODOT_PROJECT_PATH). */
  project?: boolean;
  actions: Record<string, ActionSpec>;
}

/** Shorthand for a JSON-schema object. */
export const OBJ = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});

/** camelCase -> snake_case, for bridge payloads. */
export function snake(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    out[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = entry;
  }
  return out;
}

/** A bridge call that fails loudly: no session and `ok:false` both become ToolErrors. */
export async function send(ctx: ActionContext, payload: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, any>> {
  if (!ctx.session.info) {
    throw new ToolError('no runtime session; call godot_run action=start first');
  }
  const result = (await ctx.session.request(payload, timeoutMs)) as Record<string, any>;
  if (!result || result.ok !== true) {
    throw new ToolError(String(result?.error ?? 'bridge error'), result);
  }
  return result;
}

export class Registry {
  private readonly tools: ToolSpec[];

  constructor(private readonly session: RuntimeSession, specs: ToolSpec[]) {
    this.tools = specs;
  }

  get specs(): ToolSpec[] {
    return this.tools;
  }

  listTools(): ToolDef[] {
    return this.tools.map((tool) => {
      const properties: Record<string, unknown> = {
        action: {
          type: 'string',
          enum: Object.keys(tool.actions),
          description: tool.actions[Object.keys(tool.actions)[0]]?.description
            ? `${tool.name} action. One of: ${Object.keys(tool.actions).join(', ')}. Use godot_help action=action for arguments.`
            : undefined,
        },
      };
      if (tool.project) {
        properties.projectPath = {
          type: 'string',
          description: 'Godot project directory. Defaults to the GODOT_PROJECT_PATH environment variable.',
        };
      }
      for (const spec of Object.values(tool.actions)) {
        Object.assign(properties, spec.args ?? {});
      }
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: { type: 'object', properties, required: ['action'] },
      };
    });
  }

  async call(name: string, args: Record<string, any>): Promise<ToolResult> {
    const tool = this.tools.find((entry) => entry.name === name);
    if (!tool) {
      throw new ToolError(`unknown tool: ${name}`);
    }
    const action = typeof args?.action === 'string' ? args.action : '';
    const spec = tool.actions[action];
    if (!spec) {
      throw new ToolError(
        `unknown action "${action || '(missing)'}" for ${name}; valid actions: ${Object.keys(tool.actions).join(', ')}`,
      );
    }
    const projectPath = tool.project
      ? (typeof args.projectPath === 'string' && args.projectPath ? args.projectPath : process.env.GODOT_PROJECT_PATH ?? null)
      : null;
    if (tool.project && spec.needsProject !== false && !projectPath) {
      throw new ToolError('projectPath is required (set the argument or GODOT_PROJECT_PATH)');
    }
    return ok(await spec.run({ session: this.session, projectPath, args }));
  }

  /** `godot_help` data source: no description is written twice. */
  help(tool?: string, action?: string): unknown {
    if (!tool) {
      return {
        ok: true,
        toolCount: this.tools.length,
        actionCount: this.tools.reduce((sum, entry) => sum + Object.keys(entry.actions).length, 0),
        tools: this.tools.map((entry) => ({
          name: entry.name,
          description: entry.description,
          actions: Object.keys(entry.actions),
        })),
        usage: 'godot_help action=actions tool=<name>  |  godot_help action=action tool=<name> action_name=<action>',
      };
    }
    const spec = this.tools.find((entry) => entry.name === tool);
    if (!spec) throw new ToolError(`unknown tool: ${tool}`);
    if (!action) {
      return {
        ok: true,
        tool: spec.name,
        description: spec.description,
        actions: Object.entries(spec.actions).map(([name, entry]) => ({
          action: name,
          description: entry.description,
          required: entry.required ?? [],
        })),
      };
    }
    const actionSpec = spec.actions[action];
    if (!actionSpec) {
      throw new ToolError(`unknown action "${action}" for ${tool}; valid: ${Object.keys(spec.actions).join(', ')}`);
    }
    return {
      ok: true,
      tool: spec.name,
      action,
      description: actionSpec.description,
      arguments: actionSpec.args ?? {},
      required: actionSpec.required ?? [],
      example: {
        tool: spec.name,
        arguments: {
          action,
          ...(spec.project ? { projectPath: '<project dir>' } : {}),
          ...Object.fromEntries((actionSpec.required ?? []).map((key) => [key, '<value>'])),
        },
      },
    };
  }
}
