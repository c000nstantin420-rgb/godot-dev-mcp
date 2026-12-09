import type { RuntimeSession } from '../session.js';
import { Registry, type ToolSpec } from '../registry.js';
import { helpTool, bindHelpRegistry } from './help.js';
import { healthTool } from './health.js';
import { projectTool } from './project.js';
import { runTool } from './run.js';
import { logsTool } from './logs.js';
import { viewTool } from './view.js';
import { sceneTool } from './scene.js';
import { debugTool } from './debug.js';
import { codeTool } from './code.js';
import { testTool } from './test.js';
import { inputTool } from './input.js';
import { physicsTool } from './physics.js';

/**
 * The advertised surface, in the order it appears in `tools/list`.
 *
 * One module per domain. Adding a domain means adding a file and one entry
 * here; nothing else in the server knows about tool names.
 */
export const TOOL_SPECS: ToolSpec[] = [
  helpTool,
  healthTool,
  projectTool,
  runTool,
  logsTool,
  viewTool,
  sceneTool,
  debugTool,
  codeTool,
  testTool,
  inputTool,
  physicsTool,
];

export function createRegistry(session: RuntimeSession): Registry {
  const registry = new Registry(session, TOOL_SPECS);
  bindHelpRegistry(registry);
  return registry;
}
