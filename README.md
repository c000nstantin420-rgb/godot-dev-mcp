# godot-dev-mcp

[![GitHub stars](https://img.shields.io/github/stars/c000nstantin420-rgb/godot-dev-mcp?style=flat-square)](https://github.com/c000nstantin420-rgb/godot-dev-mcp/stargazers)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18-3c873a?style=flat-square)](https://nodejs.org)
[![godot](https://img.shields.io/badge/godot-4.x-478cbf?style=flat-square)](https://godotengine.org)
[![tests](https://img.shields.io/badge/tests-41%20passing-brightgreen?style=flat-square)](tests)
[![godot-dev-mcp MCP server](https://glama.ai/mcp/servers/c000nstantin420-rgb/godot-dev-mcp/badges/score.svg)](https://glama.ai/mcp/servers/c000nstantin420-rgb/godot-dev-mcp)

![what an agent does with a running game](docs/demo.png)

**A Godot 4 MCP server that keeps a live handle on the running game.** Not just
the editor: screenshot the real framebuffer, run GDScript inside the game,
raycast the physics space, inject input, read the profiler, group engine errors —
then edit and repeat without restarting anything.

Works with any Godot 4 project and any MCP client: **Claude Code**, **Claude
Desktop**, **Cursor**, **Cline**, **Zed**, or your own agent. 34 tools, one
server, zero project-specific code.

```text
14 editor/project tools (inherited, MIT, from Coding-Solo/godot-mcp)
+ 20 runtime tools (this project)
= 34 tools behind one MCP server
```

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

### What a session actually looks like

```text
agent: godot_runtime_start  { projectPath: "~/Documents/my-game", headless: false }
       → { port: 34655, pid: 175923, rendering: "llvmpipe" }

agent: godot_errors         {}
       → 75x ERROR: Invalid polygon data, triangulation failed.
         [0] _draw (res://scripts/player.gd:171)

agent: godot_screenshot     { path: "/tmp/frame.png", region: {x: 275, y: 200, w: 110, h: 130}, scale: 4 }
       → real pixels, 440x520

agent: godot_eval           { code: "return scene.player.hair_cap().size()" }
       → 15

agent: godot_runtime_stop   {}
```

No restart between steps, no `print()` archaeology, no guessing whether the fix
landed — the frame and the state come from the same process.

---

## Install

**Global install from GitHub** (builds itself, gives you a `godot-dev-mcp` command):

```bash
npm install -g --allow-git=all github:c000nstantin420-rgb/godot-dev-mcp
```

**Or run it without installing:**

```bash
npx -y --allow-git=all github:c000nstantin420-rgb/godot-dev-mcp
```

**Or from a clone:**

```bash
git clone https://github.com/c000nstantin420-rgb/godot-dev-mcp.git
cd godot-dev-mcp
npm install          # runs the build via `prepare`
node build/src/index.js
```

> `--allow-git=all` is needed on npm 12+, which disables git sources by default
> (`EALLOWGIT`). npm 11 and older accept the same command without the flag.

Requirements: Node >= 18, Godot 4.x (`godot` on `PATH`, or set `GODOT_PATH`).

Listed on Glama — you can inspect the tool surface and try it in the browser
before installing: [glama.ai/mcp/servers/c000nstantin420-rgb/godot-dev-mcp](https://glama.ai/mcp/servers/c000nstantin420-rgb/godot-dev-mcp).

> The package is not on the npm registry yet, so the snippets below install from
> GitHub. Once it is published, `npm i -g godot-dev-mcp` replaces the first line
> and the rest stays the same.

---

## Configure your MCP client

**Claude Code (CLI):**

```bash
# after the global install above
claude mcp add godot-dev-mcp -- godot-dev-mcp

# or straight from GitHub
claude mcp add godot-dev-mcp -- npx -y --allow-git=all github:c000nstantin420-rgb/godot-dev-mcp
```

**Claude Desktop** — `claude_desktop_config.json`
(`~/.config/Claude/` on Linux, `~/Library/Application Support/Claude/` on macOS,
`%APPDATA%\Claude\` on Windows):

```json
{
  "mcpServers": {
    "godot-dev-mcp": {
      "command": "godot-dev-mcp",
      "env": { "GODOT_PATH": "/path/to/godot" }
    }
  }
}
```

**Cursor** — `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (per project):
same `mcpServers` block as above.

**Cline (VS Code)** — `cline_mcp_settings.json`:

```json
{
  "mcpServers": {
    "godot-dev-mcp": {
      "command": "godot-dev-mcp",
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

**Zed** — `settings.json`:

```json
{
  "context_servers": {
    "godot-dev-mcp": {
      "command": { "path": "godot-dev-mcp", "args": [] }
    }
  }
}
```

`"command": "godot-dev-mcp"` assumes the global install. Without it use
`"command": "npx"` with `"args": ["-y", "--allow-git=all", "github:c000nstantin420-rgb/godot-dev-mcp"]`,
or for a local clone `"command": "node"` and `"args": ["/abs/path/godot-dev-mcp/build/src/index.js"]`.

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
| `godot_uninstall_bridge` | Removes the autoload **and** the addon folder before shipping |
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

## Docker

There is a `Dockerfile` in the repo root. It builds the TypeScript server and runs it on stdio:

```bash
docker build -t godot-dev-mcp .
docker run -i --rm godot-dev-mcp
```

The image starts, answers `initialize` and lists all 34 tools **without a Godot
install** — the engine is only spawned by the tools that drive the editor or a
running game, and those report a missing engine when called. To use them inside
the container, mount the project and point at an engine binary:

```bash
docker run -i --rm -v ~/my-game:/project -e GODOT_PATH=/usr/local/bin/godot godot-dev-mcp
```

This is also the image the Glama listing builds and starts.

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
- the bridge is silent in web builds (`OS.has_feature("web")`: browsers have no TCP sockets),
- `godot_uninstall_bridge` (or deleting the autoload line) removes it,
- **never ship it in a release export.** Godot packs every `res://` resource, so a
  leftover addon folder ends up inside the `.pck` — `godot_uninstall_bridge`
  removes the folder, and the export tool warns if the autoload is still present.

---

## Tests

```bash
npm test                 # 22 unit tests (no Godot needed)
npm run test:integration # real Godot: 19 checks against tests/fixtures/probe_project
GODOT_RENDER_TEST=1 DISPLAY=:0 npm run test:integration   # + framebuffer/pixel proof
```

The integration suite proves, against a real engine:

- the bridge installs and boots,
- eval/tree/node read+write/call/raycast/overlap/input/profiler/logs work,
- a headless screenshot fails **with a reason** instead of a black image,
- `run_script` parses `@@JSON@@` results,
- `docs` reads ClassDB without a game,
- the rendering run captures a 640x360 PNG whose centre pixel is the fixture's red,
- uninstalling removes the autoload, the addon folder and an empty `[autoload]` section.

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

---

## FAQ

**Does it work while the Godot editor is open?**
Yes. The bridge lives in the *game* process; the editor tools shell out to the
`godot` binary. Nothing locks the project.

**Which Godot versions?**
Godot 4.0 and newer. Everything here was written and tested against 4.7.2 on
Linux (aarch64), the same code runs on macOS and Windows.

**The screenshot is black / the tool says there is no framebuffer.**
That run is headless (`headless: true` or `--headless`). Headless has no
framebuffer by design, so the tool reports it instead of returning a black PNG.
Start a rendering session, or let `softwareRender: "auto"` fall back to Mesa.

**Why does `godot_errors` keep showing old errors?**
It should not: the log ring is reset on every `godot_runtime_start`. Read it after
the first rendered frame — a count of `75x` over one run means the error happens
per frame, not 75 separate bugs.

**Is this a fork of `godot-mcp`?**
The 14 editor tools are vendored from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT, see
credits). The runtime bridge, session layer, installer and the 20 runtime tools
are new here.

**Can I use it in CI?**
Yes: `headless: true` covers eval, tree, physics, input, profiler and
`godot_run_script`; `godot_export_web` verifies the export and hashes the `.pck`.

**Does it work on projects that are not 2D?**
The physics tools are 2D raycast/overlap. Everything else (eval, tree, nodes,
screenshot, profiler, errors, input) is dimension-agnostic.

---

## Credits

The editor/project toolset and `godot_operations.gd` come from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT). The
runtime bridge, session layer and tool wiring are new in this project. See
[`LICENSE`](LICENSE).

## License

MIT.
