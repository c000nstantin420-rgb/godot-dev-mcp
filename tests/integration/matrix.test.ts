import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootFixture, callTool, hasGodot, ROOT } from '../helpers.js';
import { collectTargets, missingEntryHelp, staleEntries, substituteArgs, type ActionCalls } from '../matrix-map.js';

const godotAvailable = await hasGodot();
const CALLS_FILE = join(ROOT, 'tests', 'fixtures', 'action-calls.json');

test('tool matrix: every advertised tool/action has a recorded call', { skip: !godotAvailable, timeout: 300_000 }, async (t) => {
  const project = await bootFixture('probe2d', { headless: true });
  try {
    const listed = await project.client.listTools();
    const calls = JSON.parse(readFileSync(CALLS_FILE, 'utf8')) as ActionCalls;
    const targets = collectTargets(listed.tools, calls);

    const missing = targets.filter((target) => !target.entry);
    assert.equal(
      missing.length,
      0,
      [
        `${missing.length} advertised tool/action(s) have no entry in tests/fixtures/action-calls.json:`,
        ...missingEntryHelp(targets),
        'tested = covered: a new action without a recorded call fails this matrix.',
      ].join('\n'),
    );

    const stale = staleEntries(targets, calls);
    assert.equal(
      stale.length,
      0,
      `tests/fixtures/action-calls.json has entries no live tool/action maps to: ${stale.join(', ')}. Remove them or point an alias at them.`,
    );

    const vars = { PROJECT: project.dir };
    const ordered = [...targets].sort((a, b) => (a.entry?.order ?? 100) - (b.entry?.order ?? 100));
    let attempted = 0;
    let skipped = 0;
    for (const target of ordered) {
      const entry = target.entry!;
      if (entry.when === 'render' && project.headless) {
        skipped += 1;
        t.diagnostic(`skipped (render-only): ${target.key}`);
        continue;
      }
      await t.test(target.key, { timeout: 120_000 }, async () => {
        attempted += 1;
        // The map is keyed `<tool>.<action>`; the action itself is injected here
        // so an entry only has to record the arguments.
        const args = substituteArgs(entry.args ?? {}, vars) as Record<string, unknown>;
        if (target.action) args.action = target.action;
        const result = await callTool(project.client, target.tool, args);
        const expectation = entry.expect ?? 'ok';
        if (expectation === 'ok') {
          assert.equal(result.isError, false, `${target.key} failed: ${result.text.slice(0, 3000)}`);
        } else {
          const errorText = typeof result.data === 'object' ? String(result.data?.error ?? result.text) : result.text;
          assert.equal(result.isError, true, `${target.key} was expected to fail with /${expectation.error}/ but returned: ${result.text.slice(0, 3000)}`);
          assert.match(errorText, new RegExp(expectation.error, 'i'), `${target.key} documented error did not match`);
        }
        if (typeof entry.payloadOk === 'boolean' && result.data && typeof result.data === 'object') {
          assert.equal(result.data.ok, entry.payloadOk, `${target.key} payload.ok: ${result.text.slice(0, 3000)}`);
        }
      });
    }

    t.diagnostic(`matrix: ${attempted} tool call(s) attempted, ${skipped} render-only skipped, ${targets.length} advertised target(s)`);
    assert.equal(attempted + skipped, targets.length, 'every advertised target was either called or documented as render-only');
    assert.ok(attempted > 0, 'the matrix must call at least one tool');
  } finally {
    await project.close();
  }
});
