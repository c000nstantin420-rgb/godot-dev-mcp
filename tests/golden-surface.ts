/**
 * The advertised MCP surface, reduced to the parts that are a contract:
 * tool name, composite action enum (when present) and required arguments.
 *
 * Descriptions are documentation, not contract: they may change without a
 * golden failure. Names/actions/required args may not.
 */

export interface ToolLike {
  name: string;
  inputSchema?: unknown;
}

export interface GoldenTool {
  name: string;
  actions?: string[];
  required: string[];
}

export function snapshotSurface(tools: ToolLike[]): GoldenTool[] {
  return tools
    .map((tool) => {
      const schema = (tool.inputSchema ?? {}) as {
        properties?: { action?: { enum?: unknown } };
        required?: unknown;
      };
      const enumValues = schema.properties?.action?.enum;
      const actions = Array.isArray(enumValues) && enumValues.length > 0 ? enumValues.map(String) : [];
      const required = Array.isArray(schema.required) ? schema.required.map(String).sort() : [];
      const entry: GoldenTool = { name: tool.name, required };
      if (actions.length > 0) entry.actions = actions;
      return entry;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Readable per-tool diff; empty means identical. */
export function diffSurface(expected: GoldenTool[], actual: GoldenTool[]): string[] {
  const lines: string[] = [];
  const before = new Map(expected.map((tool) => [tool.name, tool]));
  const now = new Map(actual.map((tool) => [tool.name, tool]));
  for (const name of before.keys()) {
    if (!now.has(name)) lines.push(`- ${name}: in tests/golden/tools.json but no longer advertised`);
  }
  for (const name of now.keys()) {
    if (!before.has(name)) lines.push(`+ ${name}: advertised but missing from tests/golden/tools.json`);
  }
  for (const [name, oldTool] of before) {
    const newTool = now.get(name);
    if (!newTool) continue;
    const oldActions = JSON.stringify(oldTool.actions ?? null);
    const newActions = JSON.stringify(newTool.actions ?? null);
    if (oldActions !== newActions) lines.push(`~ ${name}.actions: ${oldActions} -> ${newActions}`);
    const oldRequired = JSON.stringify(oldTool.required);
    const newRequired = JSON.stringify(newTool.required);
    if (oldRequired !== newRequired) lines.push(`~ ${name}.required: ${oldRequired} -> ${newRequired}`);
  }
  return lines;
}
