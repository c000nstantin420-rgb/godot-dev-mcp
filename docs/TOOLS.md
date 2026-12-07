# Tool reference

34 tools: 14 editor/project tools (inherited from `Coding-Solo/godot-mcp`) and 20
runtime tools. Every tool returns a single JSON text block; failures set
`isError` and carry `{ "ok": false, "error": "..." }`.

---

## Runtime session

### `godot_install_bridge`
Copies `addons/godot_dev_bridge/bridge.gd` into the project and adds
`GodotDevBridge="*res://addons/godot_dev_bridge/bridge.gd"` to `[autoload]`.
Idempotent.

```json
{ "projectPath": "/path/to/game", "force": false }
→ { "ok": true, "copied": true, "autoloadAdded": true, "alreadyInstalled": false }
```

### `godot_uninstall_bridge`
Removes the autoload line and the addon folder. Run this before exporting a
release.

### `godot_runtime_start`
Launches the game with the bridge and keeps the handle.

```json
{
  "projectPath": "/path/to/game",
  "scene": "res://scenes/Level1.tscn",   // optional
  "headless": false,                      // required for screenshots
  "softwareRender": "auto",               // auto | always | never
  "timeoutSec": 35,
  "env": { "DISPLAY": ":0" },
  "extraArgs": []
}
→ { "ok": true, "port": 41273, "pid": 9182, "headless": false,
    "softwareRender": true, "version": "4.7.2-stable (official)",
    "rendering": "llvmpipe (LLVM 19.1.7, 128 bits)" }
```

`softwareRender: "auto"` retries with `LIBGL_ALWAYS_SOFTWARE=1` when the driver
refuses the GL context, which is what makes screenshots work on nested displays
and CI boxes.

### `godot_runtime_status`
Session metadata plus a live `ping`. `{ "running": true, "ping": { "ok": true } }`

### `godot_runtime_stop`
`quit` over the bridge → `SIGTERM` → `SIGKILL`. Always safe to call.

---

## Inspection and control

### `godot_eval`
Runs GDScript in the live game.

```json
{ "code": "return {\"hp\": scene.hp, \"nodes\": tree.get_node_count()}" }
{ "code": "scene.hp", "mode": "expr" }
→ { "ok": true, "value": { "hp": 42, "nodes": 17 }, "took_ms": 1.2 }
```

Available identifiers: `scene` (current scene, dynamic), `tree` (SceneTree),
`bridge` (`bridge.node("Body")`, `bridge.scene_node()`).

### `godot_call`
`{ "path": "Body", "method": "take_hit", "args": [2.5] }` → `{ "value": 39.5 }`

### `godot_scene_tree`
`{ "path": "", "maxDepth": 6, "internal": false }` → nested
`{ name, class, path, position|rect, visible }`.

### `godot_node_get`
`{ "path": "Body", "props": ["hp", "position"] }`; omit `props` to list every
editor-visible property name.

### `godot_node_set`
```json
{ "path": "Body", "props": {
    "hp": 10,
    "position": [120, 40],
    "modulate": "#ff0000",
    "visible": false
} }
→ { "changed": { "hp": 10, "position": [120, 40], ... } }
```
Values are coerced to the current property type (`Vector2`, `Color`, `Rect2`,
`NodePath`, numbers, bools, strings).

### `godot_physics_raycast`
```json
{ "from": [0, 0], "to": [400, 0], "mask": 2,
  "areas": true, "bodies": true, "hitFromInside": false }
→ { "hit": { "class": "Area2D", "name": "Hurtbox", "path": "../Main/Hurtbox",
             "position": [140, 90], "normal": [-1, 0], "shape": 0,
             "limb": "torso" } }   // limb only when the node carries that meta
```

### `godot_physics_overlap`
`{ "mode": "point", "point": [x, y] }` or
`{ "mode": "rect", "position": [x, y], "size": [w, h], "limit": 32 }` →
`{ "colliders": [ ... ] }`.

### `godot_input`
```json
{ "type": "key", "keycode": 32, "pressed": true }
{ "type": "mouse_button", "button": 1, "position": [400, 300], "pressed": true }
{ "type": "mouse_move", "position": [420, 310], "relative": [20, 10] }
{ "type": "touch", "index": 0, "position": [200, 400], "pressed": true }
```

Keycodes are Godot's `KEY_*` values (`32` = space, `65` = A, `4194309` = left).

### `godot_profiler`
```json
{ "monitors": { "fps": 61, "process_ms": 4.2, "physics_ms": 0.9,
                "nodes": 412, "objects": 1890, "resources": 233,
                "static_memory_mb": 84.1 },
  "render": { "draw_calls": 37, "objects_in_frame": 210,
              "primitives": 640, "video_mem_mb": 12.5 },
  "adapter": "V3D 7.1.10.2", "viewport": [820, 493] }
```

### `godot_screenshot`
```json
{ "path": "/tmp/frame.png", "scale": 2,
  "region": { "x": 300, "y": 200, "width": 200, "height": 120 } }
→ { "ok": true, "absolute": "/tmp/frame.png", "width": 400, "height": 240,
    "bytes": 18342 }
```
Requires a rendering session. Without a `path` the file lands in the project's
`user://` directory. Regions are in viewport pixels, before scaling.

### `godot_logs`
`{ "tail": 100, "filter": "error" }` → `{ "lines": [{ "seq", "at", "stream", "text" }] }`

### `godot_errors`
Groups `SCRIPT ERROR` / `SHADER ERROR` / `ERROR` lines with locations and counts:

```json
{ "totals": { "script": 2, "shader": 1 },
  "errors": [ { "kind": "shader",
                "message": "CanvasMaterial: Fragment shader compilation failed.",
                "location": "shaders/limb_holes.gdshader:41",
                "count": 1, "raw": ["..."] } ] }
```

---

## CLI tools (no session needed)

### `godot_run_script`
```json
{ "projectPath": "/path/to/game", "scriptPath": "/abs/test.gd",
  "args": ["--fast"], "timeoutSec": 120 }
→ { "ok": true, "exitCode": 0, "durationMs": 812,
    "result": { "passed": 12, "failed": 0 },
    "stdout": "...", "stderr": "" }
```
The script must extend `SceneTree` or `MainLoop`. Print
`@@JSON@@{"passed":12}` on one line to get `result` parsed. The bridge is
disabled for this run (`GODOT_DEV_BRIDGE_DISABLE=1`).

### `godot_export_web`
```json
{ "projectPath": "/path/to/game", "preset": "Web", "outDir": "/tmp/web",
  "verify": true }
→ { "ok": true,
    "artifacts": [ { "file": "index.html", "bytes": 1320 },
                   { "file": "index.pck", "bytes": 91234,
                     "sha256": "9205b245..." } ] }
```

### `godot_docs`
```json
{ "className": "Node2D", "member": "position" }
→ { "className": "Node2D", "inherits": "CanvasItem",
    "properties": [ { "name": "position", "type": "Vector2" } ],
    "methods": [ { "name": "set_position", "returns": "Nil",
                   "args": [ { "name": "position", "type": "Vector2" } ] } ],
    "signals": [], "constants": [], "enums": [] }
```

---

## Editor tools (inherited)

`launch_editor`, `run_project`, `get_debug_output`, `stop_project`,
`get_godot_version`, `list_projects`, `get_project_info`, `create_scene`,
`add_node`, `load_sprite`, `export_mesh_library`, `save_scene`, `get_uid`,
`update_project_uids` — unchanged behaviour from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp).
