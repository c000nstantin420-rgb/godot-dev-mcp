import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** A GDScript helper that ships next to the compiled server (scripts/build.js copies it). */
export function scriptPath(name: string): string {
  const candidates = [
    join(HERE, '..', '..', 'scripts', name),
    join(HERE, '..', '..', '..', 'src', 'scripts', name),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`helper script ${name} not found next to the server`);
}

/** Read one key out of a `[section]` block of project.godot. */
export function projectSetting(text: string, section: string, key: string): string | null {
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1);
      continue;
    }
    if (current !== section) continue;
    const match = line.match(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(.+)$`));
    if (match) return match[1].trim();
  }
  return null;
}

/** Unquote a project.godot value: `"x"` -> x, `PackedStringArray("a", "b")` -> a, b. */
export function unquote(value: string): string {
  const trimmed = value.trim();
  const packed = trimmed.match(/^PackedStringArray\((.*)\)$/);
  if (packed) {
    return packed[1]
      .split(',')
      .map((entry) => entry.trim().replace(/^"|"$/g, ''))
      .filter(Boolean)
      .join(', ');
  }
  return trimmed.replace(/^"|"$/g, '');
}
