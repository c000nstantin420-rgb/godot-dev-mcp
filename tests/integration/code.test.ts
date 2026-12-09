import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { callTool, connect, copyFixture, hasGodot } from '../helpers.js';

const godotAvailable = await hasGodot();
const SKIP = !godotAvailable || process.env.SKIP_LSP === '1';

const BROKEN = `extends Node2D

func _ready() -> void:
	var hp: int = 5
	var nope = never_declared_anywhere
	print(hp)
`;

test('godot_code: the language server answers diagnostics, symbols, references and rename', { skip: SKIP, timeout: 600_000 }, async (t) => {
  const project = copyFixture('probe2d');
  const brokenPath = join(project.dir, 'probe_broken.gd');
  writeFileSync(brokenPath, BROKEN);
  const originalProbe = readFileSync(join(project.dir, 'probe.gd'), 'utf8');
  const { client, close } = await connect();

  try {
    await t.test('diagnostics find the unresolved identifier with a 1-based position', async () => {
      const result = await callTool(client, 'godot_code', {
        action: 'diagnostics',
        projectPath: project.dir,
        includeWarnings: false,
      });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.scanned >= 3, `scanned the project scripts, got ${result.data.scanned}`);
      assert.ok(result.data.errors >= 1, result.text);
      const entry = (result.data.entries as any[]).find((item) => item.file === 'probe_broken.gd');
      assert.ok(entry, 'the broken script must be reported');
      assert.match(entry.message, /never_declared_anywhere/);
      assert.equal(entry.line, 5, 'unresolved identifier sits on line 5');
      assert.equal(entry.severity, 'error');
      assert.equal(result.data.perFile['probe_broken.gd'], 1);
      assert.equal(result.data.perFile['probe.gd'], 0, 'the clean fixture script stays clean');
    });

    await t.test('symbols list the members of a script with 1-based lines', async () => {
      const result = await callTool(client, 'godot_code', { action: 'symbols', projectPath: project.dir, file: 'probe.gd' });
      assert.equal(result.ok, true, result.text);
      const names = (result.data.symbols as any[]).map((symbol) => symbol.name);
      for (const expected of ['hp', 'hits', 'take_hit', '_ready', '_input']) {
        assert.ok(names.includes(expected), `${expected} must be in ${names.join(', ')}`);
      }
      // Lines are computed from the fixture, so the assertion cannot drift.
      const takeHit = (result.data.symbols as any[]).find((symbol) => symbol.name === 'take_hit');
      const expectedLine = originalProbe.split('\n').findIndex((line) => line.includes('func take_hit')) + 1;
      assert.equal(takeHit.line, expectedLine, 'take_hit reports its declaration line');
      assert.equal(takeHit.kind, 'method');
      const hpSymbol = (result.data.symbols as any[]).find((symbol) => symbol.name === 'hp');
      assert.equal(hpSymbol.kind, 'variable');
      assert.equal(hpSymbol.line, originalProbe.split('\n').findIndex((line) => line.includes('var hp :=')) + 1);
    });

    await t.test('references find every use of a variable', async () => {
      const result = await callTool(client, 'godot_code', {
        action: 'references',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'hp',
      });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.count >= 3, `hp is declared and used in take_hit, got ${result.data.count}`);
      const lines = (result.data.locations as any[]).map((location) => location.line);
      const declarationLine = originalProbe.split('\n').findIndex((line) => line.includes('var hp :=')) + 1;
      assert.ok(lines.includes(declarationLine), `the declaration on line ${declarationLine} is included, got ${lines.join(',')}`);
      assert.ok(lines.some((line: number) => line > declarationLine), 'uses inside take_hit are included');
      for (const location of result.data.locations as any[]) {
        assert.equal(location.file, 'probe.gd');
      }
    });

    await t.test('definition resolves a function to its declaration', async () => {
      const result = await callTool(client, 'godot_code', {
        action: 'definition',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'take_hit',
      });
      assert.equal(result.ok, true, result.text);
      assert.ok(result.data.count >= 1, result.text);
      assert.equal(result.data.locations[0].file, 'probe.gd');
      const takeHitLine = originalProbe.split('\n').findIndex((line) => line.includes('func take_hit')) + 1;
      assert.equal(result.data.locations[0].line, takeHitLine);
    });

    await t.test('hover returns the signature', async () => {
      const result = await callTool(client, 'godot_code', {
        action: 'hover',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'take_hit',
      });
      assert.equal(result.ok, true, result.text);
      assert.match(String(result.data.text), /take_hit/);
    });

    await t.test('rename is a dry run by default and only writes with apply', async () => {
      const dry = await callTool(client, 'godot_code', {
        action: 'rename',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'hp',
        newName: 'health',
      });
      assert.equal(dry.ok, true, dry.text);
      assert.equal(dry.data.applied, false);
      assert.ok(dry.data.editCount >= 3, `hp occurs at least three times, got ${dry.data.editCount}`);
      assert.equal(readFileSync(join(project.dir, 'probe.gd'), 'utf8'), originalProbe, 'a dry run must not touch the file');

      const applied = await callTool(client, 'godot_code', {
        action: 'rename',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'hp',
        newName: 'health',
        apply: true,
      });
      assert.equal(applied.ok, true, applied.text);
      assert.equal(applied.data.applied, true);
      const after = readFileSync(join(project.dir, 'probe.gd'), 'utf8');
      assert.match(after, /var health := 42\.0/);
      assert.match(after, /return health/);
      assert.doesNotMatch(after, /\bhp\b/);

      writeFileSync(join(project.dir, 'probe.gd'), originalProbe);
    });

    await t.test('a bad new name is refused before the server is asked', async () => {
      const result = await callTool(client, 'godot_code', {
        action: 'rename',
        projectPath: project.dir,
        file: 'probe.gd',
        symbol: 'hp',
        newName: 'not a name',
      });
      assert.equal(result.ok, false);
      assert.match(String(result.data.error), /valid GDScript identifier/);
    });

    await t.test('status reports the warm server, stop ends it', async () => {
      const status = await callTool(client, 'godot_code', { action: 'status' });
      assert.equal(status.ok, true, status.text);
      assert.equal(status.data.running, true);
      assert.ok(status.data.port > 0);
      assert.equal(status.data.projectPath, project.dir);

      const stopped = await callTool(client, 'godot_code', { action: 'stop' });
      assert.equal(stopped.ok, true, stopped.text);
      assert.equal(stopped.data.stopped, true);

      const after = await callTool(client, 'godot_code', { action: 'status' });
      assert.equal(after.data.running, false);
    });
  } finally {
    await callTool(client, 'godot_code', { action: 'stop' }).catch(() => undefined);
    await close();
    project.cleanup();
  }
});
