import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeSession } from '../../src/runtime/session.js';

test('the log ring keeps the newest lines and honours the filter', () => {
  const session = new RuntimeSession(5);
  for (let i = 1; i <= 8; i++) session.ingest('stdout', `line ${i}`);
  const tail = session.logs(3);
  assert.deepEqual(tail.map((line) => line.text), ['line 6', 'line 7', 'line 8']);
  const filtered = session.logs(10, 'line 7');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].seq, 7);
});

test('script and shader errors are grouped with their locations', () => {
  const session = new RuntimeSession(50);
  session.ingest('stderr', 'SCRIPT ERROR: Invalid call. Nonexistent function \'new\' in base \'GDScript\'.');
  session.ingest('stderr', '          at: _eval_script (res://addons/godot_dev_bridge/bridge.gd:201)');
  session.ingest('stderr', 'SCRIPT ERROR: Invalid call. Nonexistent function \'new\' in base \'GDScript\'.');
  session.ingest('stderr', '          at: _eval_script (res://addons/godot_dev_bridge/bridge.gd:201)');
  session.ingest('stderr', 'SHADER ERROR: CanvasMaterial: Fragment shader compilation failed.');
  session.ingest('stdout', 'GODOT_DEV_BRIDGE_READY port=1234');

  const errors = session.errors();
  const script = errors.find((entry) => entry.kind === 'script');
  const shader = errors.find((entry) => entry.kind === 'shader');
  assert.ok(script, 'script error parsed');
  assert.equal(script?.count, 2);
  assert.match(script?.location ?? '', /bridge\.gd:201/);
  assert.ok(shader, 'shader error parsed');
  assert.equal(shader?.count, 1);
});

test('a session without a start reports not running and refuses requests', async () => {
  const session = new RuntimeSession();
  assert.equal(session.running, false);
  assert.equal(session.info, null);
  await assert.rejects(() => session.request({ cmd: 'ping' }), /no runtime session/);
  await session.stop(); // must not throw when idle
});

test('stopping an idle session is a no-op', async () => {
  const session = new RuntimeSession();
  await session.stop();
  assert.equal(session.running, false);
});

test('a restarted session starts with an empty log', () => {
  const session = new RuntimeSession();
  session.ingest('stderr', 'SCRIPT ERROR: Cannot call method on a null instance.');
  session.ingest('stdout', '   at: _ready (res://main.gd:12)');
  assert.ok(session.errors().length > 0, 'the error is seen before the reset');

  session.resetLog();
  assert.deepEqual(session.errors(), [], 'no stale error survives the restart');
  assert.deepEqual(session.logs(10), []);
});
