# godot-dev-mcp

An MCP server for **Godot 4** that does what the original `godot-mcp` could not: it
keeps a **live handle on the running game**. Screenshot the real framebuffer, run
GDScript inside the game, raycast the physics space, inject input, read the
profiler, group engine errors — then edit and repeat, without restarting anything.

```text
14 editor/project tools (inherited, MIT, from Coding-Solo/godot-mcp)
+ 20 runtime tools (this project)
= 34 tools behind one MCP server
```

Works with **any** Godot 4 project — nothing here knows about a specific game.

---

## Why this exists

Porting or debugging a game with an editor-only MCP is a blind loop: edit → run →
*guess* what happened. The expensive questions are always the same:

- Why did my bullet miss? → `godot_physics_raycast`
- Why is the effect invisible while the state says it exists? → `godot_screenshot` + `godot_eval`
- Why did the shader silently fall back? → `godot_errors`
- Why does it feel slow? → `godot_profiler`
- Did my input handler actually receive the touch? → `godot_input`
- Is the exported build the one I tested? → `godot_export_web` (hashes the `.pck`)

The runtime bridge answers all of them against the **running** process.

---

## Install

```bash
# from a clone
git clone https://github.com/c000nstantin420-rgb/godot-dev-mcp.git
cd godot-dev-mcp
npm install
npm run build

# or globally
npm install -g godot-dev-mcp
```

Requirements: Node >= 18, Godot 4.x (`godot` on `PATH` or `GODOT_PATH`).

## Configure an MCP client

```json
{
  "mcpServers": {
    "godot-dev-mcp": {
      "command": "npx",
      "args": ["-y", "godot-dev-mcp"],
      "env": {
        "GODOT_PATH": "/path/to/godot",
        "DEBUG": "false"
      }
    }
  }
}
```

For a local clone use `"command": "node"` and `"args": ["/abs/path/godot-dev-mcp/build/src/index.js"]`.

---

## Quick start

```text
1. godot_install_bridge   { projectPath: "/path/to/game" }
2. godot_runtime_start    { projectPath: "/path/to/game", headless: false }
3. godot_screenshot       { path: "/tmp/frame.png", scale: 2 }
4. godot_eval             { code: "return get_tree().current_scene.name" }
5. godot_runtime_stop     {}
```

`godot_runtime_start` installs the bridge itself when it is missing, so step 1 is
optional — it exists so you can prepare a project without launching it.

`headless: true` is fine for logic (eval, tree, physics, input, profiler) but a
headless run has **no framebuffer**: screenshots return a clear error instead of a
black image.

---

## The 20 runtime tools

| Tool | What it gives you |
| --- | --- |
| `godot_install_bridge` | Copies the autoload and adds it to `project.godot` (idempotent) |
| `godot_uninstall_bridge` | Removes the autoload and the addon folder before shipping |
| `godot_runtime_start` | Launches the game with the bridge, returns port/pid/backend |
| `godot_runtime_status` | Session info + live ping |
| `godot_runtime_stop` | Graceful quit, then SIGTERM, then SIGKILL |
| `godot_eval` | GDScript in the live game (`scene`, `tree`, `bridge` in scope) |
| `godot_call` | Call a method on a node by path |
| `godot_scene_tree` | Live tree with classes, paths, positions, rects |
| `godot_node_get` | Read properties (or list them all) |
| `godot_node_set` | Write properties with type coercion |
| `godot_physics_raycast` | First hit in the 2D physics space |
| `godot_physics_overlap` | Point/rect overlap query |
| `godot_input` | Key, mouse button, mouse motion, touch |
| `godot_profiler` | fps, frame times, nodes, objects, draw calls, video memory |
| `godot_screenshot` | Real framebuffer PNG, region + nearest-neighbour upscale |
| `godot_logs` | Tail stdout/stderr with a filter |
| `godot_errors` | Grouped SCRIPT/SHADER/ERROR lines with locations and counts |
| `godot_run_script` | Headless GDScript runner with `@@JSON@@` result parsing |
| `godot_export_web` | Web export + artefact verification and `.pck` hash |
| `godot_docs` | ClassDB lookup: properties, methods, signals, constants, enums |

The inherited editor toolset (`launch_editor`, `run_project`, `get_debug_output`,
`stop_project`, `get_godot_version`, `list_projects`, `get_project_info`,
`create_scene`, `add_node`, `load_sprite`, `export_mesh_library`, `save_scene`,
`get_uid`, `update_project_uids`) stays available unchanged.

Full reference with arguments: [`docs/TOOLS.md`](docs/TOOLS.md).

---

## How the bridge works

`godot_install_bridge` drops one autoload into the project:

```text
addons/godot_dev_bridge/bridge.gd   # ~600 lines, no dependencies
```

On startup it listens on `127.0.0.1:<port>` and speaks **newline-delimited JSON**:

```json
{"cmd": "eval", "mode": "script", "code": "return {\"hp\": scene.hp}"}
{"ok": true, "value": {"hp": 42}, "took_ms": 1.1}
```

Commands: `ping`, `eval`, `tree`, `node_get`, `node_set`, `call`, `raycast`,
`overlap`, `input`, `profiler`, `screenshot`, `errors`, `quit`.

Details and the full message contract: [`docs/BRIDGE-PROTOCOL.md`](docs/BRIDGE-PROTOCOL.md).

### Eval semantics

`mode: "script"` runs real GDScript with these locals already in scope:

```gdscript
scene   # current scene (dynamic)
tree    # SceneTree
bridge  # the bridge node: bridge.node("Body"), bridge.scene_node()
```

```text
godot_eval { code: "var body = bridge.node(\"Body\")\nreturn body.size" }
godot_eval { code: "scene.hp", mode: "expr" }   # same identifiers
```

Exported builds have a read-only `res://`, so script mode needs a project run
from source; expression mode falls back to the native `Expression` engine there.

---

## Rendering and headless boxes

Screenshots need a rendering run. On hosts where the GL context fails (nested
Xwayland, no `/dev/dri` access, CI), start with `softwareRender: "auto"` (the
default): the server detects the driver failure, kills the half-dead attempt and
retries with `LIBGL_ALWAYS_SOFTWARE=1` (Mesa llvmpipe). That is what makes
`godot_screenshot` work on a headless Raspberry Pi with a nested display.

---

## Security

The bridge is **remote code execution by design** — `godot_eval` runs arbitrary
GDScript in your project. It is a development tool:

- binds to `127.0.0.1` only,
- optional shared secret via `GODOT_DEV_BRIDGE_TOKEN`,
- `GODOT_DEV_BRIDGE_DISABLE=1` turns it off for a process (used by `godot_run_script`),
- `godot_uninstall_bridge` (or deleting the autoload line) removes it,
- **never ship it in a release export.** The export tool warns if the autoload is
  still present in the project.

---

## Tests

```bash
npm test                 # 20 unit tests (no Godot needed)
npm run test:integration # real Godot: 18 checks against tests/fixtures/probe_project
GODOT_RENDER_TEST=1 DISPLAY=:0 npm run test:integration   # + framebuffer/pixel proof
```

The integration suite proves, against a real engine:

- the bridge installs and boots,
- eval/tree/node read+write/call/raycast/overlap/input/profiler/logs work,
- a headless screenshot fails **with a reason** instead of a black image,
- `run_script` parses `@@JSON@@` results,
- `docs` reads ClassDB without a game,
- the rendering run captures a 640x360 PNG whose centre pixel is the fixture's red.

`tests/fixtures/probe_project` is a minimal Godot project (a red `ColorRect`, an
`Area2D` hurtbox, a counter) — it exists so the tests never depend on a real game.

---

## Architecture

```text
src/
  index.ts              stdio entry
  server.ts             one MCP Server, two toolsets, one dispatch table
  godot.ts              binary discovery + CLI runner
  legacy/server.ts      vendored editor toolset (MIT, Coding-Solo/godot-mcp)
  runtime/
    client.ts           newline-JSON TCP client
    session.ts          process lifecycle, log ring, GL fallback, error grouping
    installer.ts        addon copy + autoload editing
    tools.ts            20 runtime tools
  scripts/
    godot_operations.gd upstream scene operations
    docs.gd             ClassDB dump
addon/godot_dev_bridge/bridge.gd
tests/{unit,integration,fixtures}
skills/godot-mcp-runtime/   agent skill (shipped with the repo)
```

## Credits

The editor/project toolset and `godot_operations.gd` come from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT). The
runtime bridge, session layer and tool wiring are new in this project. See
[`LICENSE`](LICENSE).

## License

MIT.
