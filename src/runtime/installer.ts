/**
 * Installs the runtime bridge into any Godot 4 project.
 *
 * The bridge is a single autoload script; installing it means copying the file
 * and adding one `[autoload]` line, which is idempotent and safe to run twice.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export const BRIDGE_DIR = 'addons/godot_dev_bridge';
export const BRIDGE_SCRIPT = `${BRIDGE_DIR}/bridge.gd`;
export const AUTOLOAD_LINE = 'GodotDevBridge="*res://addons/godot_dev_bridge/bridge.gd"';

/** The addon ships next to the compiled server (build/addon/...). */
export function packagedBridgeDir(): string {
  const candidates = [
    join(HERE, '..', 'addon', 'godot_dev_bridge'),
    join(HERE, '..', '..', 'addon', 'godot_dev_bridge'),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'bridge.gd'))) return candidate;
  }
  throw new Error(`bridge addon not found next to the server (looked in ${candidates.join(', ')})`);
}

export interface InstallResult {
  projectPath: string;
  copied: boolean;
  autoloadAdded: boolean;
  alreadyInstalled: boolean;
}

export function isBridgeInstalled(projectPath: string): boolean {
  const script = join(projectPath, BRIDGE_SCRIPT);
  const projectFile = join(projectPath, 'project.godot');
  if (!existsSync(script) || !existsSync(projectFile)) return false;
  return readFileSync(projectFile, 'utf8').includes('GodotDevBridge=');
}

export function installBridge(projectPath: string, options: { force?: boolean } = {}): InstallResult {
  const projectFile = join(projectPath, 'project.godot');
  if (!existsSync(projectFile)) {
    throw new Error(`not a Godot project (no project.godot): ${projectPath}`);
  }
  const targetDir = join(projectPath, BRIDGE_DIR);
  const sourceDir = packagedBridgeDir();
  const copied = !existsSync(join(targetDir, 'bridge.gd')) || Boolean(options.force);
  if (copied) {
    mkdirSync(targetDir, { recursive: true });
    cpSync(sourceDir, targetDir, { recursive: true });
  }

  let projectText = readFileSync(projectFile, 'utf8');
  const alreadyInstalled = projectText.includes('GodotDevBridge=');
  let autoloadAdded = false;
  if (!alreadyInstalled) {
    projectText = addAutoload(projectText);
    writeFileSync(projectFile, projectText);
    autoloadAdded = true;
  }
  return { projectPath, copied, autoloadAdded, alreadyInstalled };
}

/** Adds the autoload to the `[autoload]` section, creating it when missing. */
export function addAutoload(projectText: string): string {
  const lines = projectText.split(/\r?\n/);
  const sectionIndex = lines.findIndex((line) => line.trim() === '[autoload]');
  if (sectionIndex === -1) {
    const trimmed = projectText.replace(/\s*$/, '');
    return `${trimmed}\n\n[autoload]\n\n${AUTOLOAD_LINE}\n`;
  }
  let insertAt = sectionIndex + 1;
  for (let i = sectionIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('[')) break;
    if (line === '') {
      insertAt = i + 1;
      continue;
    }
    insertAt = i + 1;
  }
  lines.splice(insertAt, 0, AUTOLOAD_LINE);
  return lines.join('\n');
}

export interface UninstallResult {
  removedAutoload: boolean;
  removedAddon: boolean;
}

/**
 * Remove every trace of the bridge: the autoload line, the addon folder and an
 * `[autoload]` section that is left empty. The folder matters as much as the
 * line — an export packs every resource under res://, so a leftover
 * addons/godot_dev_bridge ends up inside the shipped .pck.
 */
export function uninstallBridge(projectPath: string): UninstallResult {
  const projectFile = join(projectPath, 'project.godot');
  let removedAutoload = false;

  if (existsSync(projectFile)) {
    const text = readFileSync(projectFile, 'utf8');
    const kept: string[] = [];
    let inAutoload = false;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^\[[^\]]+\]$/.test(trimmed)) {
        inAutoload = trimmed === '[autoload]';
        kept.push(line);
        continue;
      }
      if (inAutoload && trimmed.startsWith('GodotDevBridge=')) {
        removedAutoload = true;
        continue;
      }
      kept.push(line);
    }
    // an [autoload] header with nothing under it is noise; drop it with its blank lines
    const cleaned = kept.join('\n').replace(/\[autoload\]\n(\s*\n)*(?=\[|$)/, '');
    if (cleaned !== text) writeFileSync(projectFile, cleaned);
  }

  const addonDir = join(projectPath, 'addons', 'godot_dev_bridge');
  const removedAddon = existsSync(addonDir);
  if (removedAddon) rmSync(addonDir, { recursive: true, force: true });

  return { removedAutoload, removedAddon };
}
