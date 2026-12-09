# godot-dev-mcp

[![GitHub stars](https://img.shields.io/github/stars/c000nstantin420-rgb/godot-dev-mcp?style=flat-square)](https://github.com/c000nstantin420-rgb/godot-dev-mcp/stargazers)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18-3c873a?style=flat-square)](https://nodejs.org)
[![godot](https://img.shields.io/badge/godot-4.x-478cbf?style=flat-square)](https://godotengine.org)
[![tests](https://img.shields.io/badge/tests-178%20passing-brightgreen?style=flat-square)](tests)

![what an agent does with a running game](docs/demo.png)

**A Godot 4 MCP server that keeps a live handle on the running game.** Not just
the editor: screenshot the real framebuffer, run GDScript inside the game,
raycast the physics space, inject input, read the profiler, group engine errors —
then edit and repeat without restarting anything.

Works with any Godot 4 project and any MCP client: **Claude Code**, **Claude
Desktop**, **Cursor**, **Cline**, **Zed**, or your own agent. Twelve composite
tools, 57 actions, one server, zero project-specific code.

```text
12 tools, one per domain, each with an `action` enum
57 actions, documented in-tool by godot_help
0 editor-authoring tools: scenes and assets belong in the editor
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
1. godot_run      { action: "start", projectPath: "/path/to/game", headless: false }
2. godot_view     { action: "screenshot", path: "/tmp/frame.png", scale: 2 }
3. godot_scene    { action: "eval", code: "return get_tree().current_scene.name" }
4. godot_logs     { action: "errors" }
5. godot_run      { action: "stop" }
```

`godot_run action=start` installs the bridge itself when it is missing, so there
is no separate install step — `godot_health action=install_bridge` exists for
preparing a project without launching it.

`headless: true` is fine for logic (eval, tree, physics, input, profiler) but a
headless run has **no framebuffer**: screenshots return a clear error instead of a
black image.

---

## The ten tools

Composite tools: one entry per domain, each with an `action` enum. Call
`godot_help action=tools` for the live list and `godot_help action=describe` for
the exact arguments of one action — nothing below can drift from the code,
because both are generated from the same registry.

| Tool | Actions |
| --- | --- |
| `godot_help` | `tools`, `describe`, `api` (ClassDB lookup) |
| `godot_health` | `check`, `install_bridge`, `uninstall_bridge` |
| `godot_project` | `info`, `settings`, `autoloads`, `uid`, `search`, `export_web` |
| `godot_run` | `start`, `stop`, `status`, `script` (headless GDScript with `@@JSON@@`) |
| `godot_logs` | `tail`, `errors` (grouped, with locations and repeat counts) |
| `godot_view` | `screenshot`, `pixel`, `diff` (visual regression) |
| `godot_scene` | `tree`, `get`, `set`, `call`, `eval`, `find` |
| `godot_debug` | `profiler` |
| `godot_input` | `key`, `mouse`, `touch` |
| `godot_physics` | `raycast`, `overlap` |
| `godot_code` | `diagnostics`, `symbols`, `definition`, `references`, `hover`, `rename`, `status`, `stop` |
| `godot_test` | `wait`, `wait_for_node`, `wait_for_signal`, `expect`, `expect_no_errors` |

57 actions, no editor-authoring surface. `godot_code` is the one tool that does not
talk to the running game: it starts Godot's own GDScript language server and
answers with the editor's diagnostics, symbols and rename edits. The 14 inherited editor tools
(`launch_editor`, `create_scene`, `add_node`, `load_sprite`, `export_mesh_library`,
`save_scene`, `get_uid`, `update_project_uids`, …) were removed in 0.8.0: they
duplicated the runtime tools and turned the server into a worse scene builder than
the editor itself.

Full reference with arguments: [`docs/TOOLS.md`](docs/TOOLS.md), or
`godot_help action=describe tool=godot_scene action_name=find`.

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
  runtime/
    client.ts           newline-JSON TCP client
    session.ts          process lifecycle, log ring, GL fallback, error grouping
    installer.ts        addon copy + autoload editing
    registry.ts         tool/action registry: schema, dispatch, help
  lsp/client.ts         GDScript language server client (spawn, framing, diagnostics)
  runtime/tools/        one module per domain (run, scene, view, logs, code, …)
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
The editor toolset of 0.0.x was vendored from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT, see
credits) and was removed in 0.8.0. The runtime bridge, session layer, installer,
registry and every tool in this server are new here.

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
