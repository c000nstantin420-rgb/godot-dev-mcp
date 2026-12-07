import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addAutoload, installBridge, isBridgeInstalled, packagedBridgeDir } from '../../src/runtime/installer.js';

function tempProject(projectText: string): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-installer-'));
  writeFileSync(join(dir, 'project.godot'), projectText);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const BASE = 'config_version=5\n\n[application]\n\nconfig/name="Demo"\n';

test('addAutoload creates the section when missing', () => {
  const out = addAutoload(BASE);
  assert.match(out, /\[autoload\]/);
  assert.match(out, /GodotDevBridge="\*res:\/\/addons\/godot_dev_bridge\/bridge\.gd"/);
  assert.ok(out.indexOf('[autoload]') > out.indexOf('[application]'));
});

test('addAutoload inserts into an existing section', () => {
  const text = `${BASE}\n[autoload]\n\nExisting="*res://existing.gd"\n\n[display]\n\nwindow/size/viewport_width=640\n`;
  const out = addAutoload(text);
  assert.match(out, /Existing="\*res:\/\/existing\.gd"/);
  assert.match(out, /GodotDevBridge=/);
  // stays inside [autoload], before the next section
  assert.ok(out.indexOf('GodotDevBridge=') < out.indexOf('[display]'));
  assert.equal(out.match(/\[autoload\]/g)?.length, 1);
});

test('installBridge copies the addon and is idempotent', () => {
  const project = tempProject(BASE);
  try {
    const first = installBridge(project.dir);
    assert.equal(first.copied, true);
    assert.equal(first.autoloadAdded, true);
    assert.equal(first.alreadyInstalled, false);
    assert.ok(existsSync(join(project.dir, 'addons', 'godot_dev_bridge', 'bridge.gd')));
    assert.ok(isBridgeInstalled(project.dir));

    const second = installBridge(project.dir);
    assert.equal(second.copied, false);
    assert.equal(second.autoloadAdded, false);
    assert.equal(second.alreadyInstalled, true);
    const text = readFileSync(join(project.dir, 'project.godot'), 'utf8');
    assert.equal(text.match(/GodotDevBridge=/g)?.length, 1);
  } finally {
    project.cleanup();
  }
});

test('installBridge refuses a directory without project.godot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-installer-'));
  try {
    assert.throws(() => installBridge(dir), /not a Godot project/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the packaged addon ships next to the compiled server', () => {
  const addon = packagedBridgeDir();
  assert.ok(existsSync(join(addon, 'bridge.gd')));
  const source = readFileSync(join(addon, 'bridge.gd'), 'utf8');
  assert.match(source, /GODOT_DEV_BRIDGE_READY/);
  assert.match(source, /GODOT_DEV_BRIDGE_DISABLE/);
});
