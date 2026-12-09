import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, ROOT } from '../helpers.js';
import { diffSurface, snapshotSurface, type GoldenTool } from '../golden-surface.js';

const GOLDEN_FILE = join(ROOT, 'tests', 'golden', 'tools.json');

test('the advertised tool surface matches tests/golden/tools.json', { timeout: 120_000 }, async () => {
  const golden = JSON.parse(readFileSync(GOLDEN_FILE, 'utf8')) as { tools: GoldenTool[] };
  const { client, close } = await connect();
  try {
    const listed = await client.listTools();
    const actual = snapshotSurface(listed.tools);
    const changes = diffSurface(golden.tools, actual);
    assert.equal(
      changes.length,
      0,
      ['the MCP tool surface changed:', ...changes.map((line) => `  ${line}`), '', 'If the change is intended, update tests/golden/tools.json in the same commit.'].join('\n'),
    );
    assert.ok(actual.length > 0, 'the server advertised no tools at all');
  } finally {
    await close();
  }
});
