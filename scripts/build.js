/** Copies runtime assets (bridge addon, GDScript helpers) next to the compiled JS. */
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const build = join(root, 'build');

mkdirSync(join(build, 'addon'), { recursive: true });
cpSync(join(root, 'addon', 'godot_dev_bridge'), join(build, 'addon', 'godot_dev_bridge'), { recursive: true });

const scriptsIn = join(root, 'src', 'scripts');
const scriptsOut = join(build, 'src', 'scripts');
if (existsSync(scriptsIn)) {
  mkdirSync(scriptsOut, { recursive: true });
  cpSync(scriptsIn, scriptsOut, { recursive: true });
}
console.log('assets copied into build/');
