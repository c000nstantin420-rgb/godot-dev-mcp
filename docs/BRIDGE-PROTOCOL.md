# Bridge protocol

The bridge is one GDScript file, autoloaded into the game. Any client that can
open a TCP socket can drive it — the MCP server is just one such client.

## Transport

- TCP, `127.0.0.1` only.
- One request per connection: client writes one UTF-8 JSON line (`\n`), server
  answers with one JSON line and closes.
- Port: `GODOT_DEV_BRIDGE_PORT` (default `9876`). The MCP server always sets it
  and picks a free port.
- Auth: when `GODOT_DEV_BRIDGE_TOKEN` is set, every request must carry
  `"token": "<value>"`; otherwise the reply is `{"ok": false, "error": "unauthorized"}`.
- Disable: `GODOT_DEV_BRIDGE_DISABLE=1` stops the listener entirely (used for
  headless test/export runs so they never hold a port).

## Envelope

Every response contains `ok` and `took_ms`; `error` when `ok` is false.

```json
{ "ok": true, "value": 42, "took_ms": 0.1 }
{ "ok": false, "error": "node not found: Body/Head", "took_ms": 0.1 }
```

Values are converted to JSON-safe shapes:

| Godot | JSON |
| --- | --- |
| `Vector2` / `Vector3` | `[x, y]` / `[x, y, z]` |
| `Color` | `"#rrggbbaa"` |
| `Rect2` | `[x, y, w, h]` |
| `Node` | `{ "class", "name", "path" }` |
| `NodePath` / `StringName` | string |

## Commands

### `ping`
```json
{ "cmd": "ping" }
→ { "ok": true, "engine": "godot", "version": "4.7.2-stable (official)",
    "bridge": 1, "scene": "res://main.tscn", "paused": false,
    "frames": 129, "rendering": "V3D 7.1.10.2", "headless": false }
```

### `eval`
```json
{ "cmd": "eval", "mode": "script", "code": "return scene.hp" }
{ "cmd": "eval", "mode": "expr", "code": "scene.hp" }
```
`script` (default) writes a temporary `res://.godot_dev_bridge_eval_<usec>.gd`,
runs it and deletes it. The generated wrapper provides `scene`, `tree` and
`bridge`. `expr` wraps the expression in the same script, so both modes accept
the same identifiers.

### `call`
```json
{ "cmd": "call", "path": "Body", "method": "take_hit", "args": [2.5] }
```

### `tree` / `node_get` / `node_set`
```json
{ "cmd": "tree", "path": "", "max_depth": 6, "internal": false }
{ "cmd": "node_get", "path": "Body", "props": ["hp"] }
{ "cmd": "node_set", "path": "Body", "props": { "hp": 10 } }
```

### `raycast` / `overlap`
```json
{ "cmd": "raycast", "from": [0, 0], "to": [400, 0], "mask": 2,
  "areas": true, "bodies": true, "hit_from_inside": false }
{ "cmd": "overlap", "mode": "rect", "position": [160, 90], "size": [30, 30],
  "mask": 2, "limit": 32 }
```
2D only (`world_2d`). A 3D project gets `{"ok": false, "error": "no 2D world"}`
until a 3D variant is added.

### `input`
```json
{ "cmd": "input", "type": "key", "keycode": 32, "pressed": true }
{ "cmd": "input", "type": "mouse_button", "button": 1, "position": [10, 10], "pressed": true }
{ "cmd": "input", "type": "mouse_move", "position": [10, 10], "relative": [1, 0] }
{ "cmd": "input", "type": "touch", "index": 0, "position": [10, 10], "pressed": true }
```

### `profiler`
Returns `Performance` monitors and `RenderingServer` counters.

### `pause` / `resume`
```json
{ "cmd": "pause" }
→ { "ok": true, "paused": true, "was_paused": false, "frames": 900 }
{ "cmd": "resume" }
→ { "ok": true, "paused": false, "was_paused": true, "frames": 960 }
```
`pause` sets `get_tree().paused = true` and answers only after the current frame
has finished, so a reply means the game is actually frozen. The bridge node runs
with `PROCESS_MODE_ALWAYS`, so it keeps serving commands while paused.

### `step`
```json
{ "cmd": "step", "frames": 6 }
→ { "ok": true, "requested": 6, "frames": 6, "advanced": 6, "paused": true, "frame": 1002 }
```
Unpauses the tree for exactly N bridge process frames, then pauses it again
(clamped 1..3600). A debugger "step" that does not advance the game is useless,
so this is a real frame step, not a DAP breakpoint step.

### `time_scale`
```json
{ "cmd": "time_scale" }                  // read
{ "cmd": "time_scale", "value": 0.5 }    // write, clamped 0..10
→ { "ok": true, "previous": 1.0, "value": 0.5, "clamped": false }
```

### `stack`
```json
{ "cmd": "stack" }
→ { "ok": true, "frames": [ { "function": "_capture_stack", "source": "res://addons/godot_dev_bridge/bridge.gd", "line": 500 }, … ],
    "performance": { "fps": 60.0, … },
    "note": "bridge call stack via get_stack(); not a DAP breakpoint frame" }
```
`get_stack()` is captured inside a helper method, so the payload always has at
least two frames. This is the bridge's own GDScript stack; there is no DAP
breakpoint support, so it cannot show a game frame stopped at a breakpoint.

### `watch_signal_start` / `watch_signal_read` / `watch_signal_stop`
```json
{ "cmd": "watch_signal_start", "id": "watch_1733_1", "path": "Body", "signal": "renamed" }
→ { "ok": true, "id": "watch_1733_1", "path": "Body", "signal": "renamed", "count": 0 }
{ "cmd": "watch_signal_read", "id": "watch_1733_1" }
→ { "ok": true, "id": "watch_1733_1", "count": 3, "timestamps": [ 1733, 1783, 1833 ],
    "path": "Body", "signal": "renamed", "elapsed_ms": 1200 }
{ "cmd": "watch_signal_stop", "id": "watch_1733_1" }
→ { "ok": true, "id": "watch_1733_1", "stopped": true, "count": 3 }
```
Watches are keyed by a client-supplied id (the MCP server generates one per
call). `timestamps` are `Time.get_ticks_msec()` values in emission order. The
server always stops the watch after reading, so subscriptions do not leak.

### `screenshot`
```json
{ "cmd": "screenshot", "path": "/tmp/frame.png",
  "region": { "x": 0, "y": 0, "width": 320, "height": 180 }, "scale": 2 }
→ { "ok": true, "path": "/tmp/frame.png", "absolute": "/tmp/frame.png",
    "width": 640, "height": 360 }
```
Waits for `RenderingServer.frame_post_draw`, so the PNG is the finished frame.
Headless runs answer
`{"ok": false, "error": "headless run has no framebuffer; start the runtime with render=true"}`.

### `errors`
Returns the bridge's own command log (`{ "cmd", "t", "meta" }`). Script/shader
errors are parsed by the **client** from the process output, because the engine
writes them to stdout/stderr.

### `wait` / `node_exists` / `await_signal`

The waiting primitives behind `godot_test`:

```json
{"cmd":"wait","ms":250}                       -> {"ok":true,"waited_ms":251,"frames":15}
{"cmd":"node_exists","path":"Hurtbox"}        -> {"ok":true,"exists":true,"path":"Hurtbox","name":"Hurtbox","class":"Area2D"}
{"cmd":"await_signal","path":".","signal":"touched","timeoutMs":5000}
   -> {"ok":true,"emitted":true,"timed_out":false,"elapsed_ms":812,"disconnected":false}
```

`await_signal` connects a one-shot probe before it starts waiting, polls process
frames until the signal fires or the deadline passes, and disconnects the probe
itself. A missing node or an unknown signal name is an error, not a timeout.

### `pixel` / `image_diff`

The visual-regression primitives behind `godot_view`. Both need a framebuffer;
`pixel` refuses a headless run instead of returning black.

```json
{"cmd":"pixel","x":4,"y":4}
   -> {"ok":true,"x":4,"y":4,"size":[320,180],"color":[0.09,0.1,0.13,1.0],"hex":"#171a21ff"}

{"cmd":"image_diff","baseline":"/tmp/a.png","current":"/tmp/b.png","tolerance":0.002,"diffPath":"/tmp/a.diff.png"}
   -> {"ok":true,"pass":false,"total":57600,"mismatched":57123,"ratio":0.99,"max_delta":0.9,
       "bbox":[0,0,320,180],"diff_path":"/tmp/a.diff.png"}
```

Sizes must match: a size mismatch is reported as `pass:false, size_mismatch:true`
rather than resampled. The diff image is grey at 35 % brightness with changed
pixels in red.

### `quit`
Answers, then quits the game on the next frame.

## Writing your own client

```js
import net from 'node:net';

function call(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host: '127.0.0.1' });
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      socket.end();
      resolve(JSON.parse(buffer.slice(0, newline)));
    });
    socket.on('error', reject);
  });
}

await call(9876, { cmd: 'eval', code: 'return scene.name' });
```
