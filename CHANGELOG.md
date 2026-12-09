# Changelog

## 0.1.0 — lean surface

- New `godot_test`: `wait`, `wait_for_node`, `wait_for_signal`, `expect`,
  `expect_no_errors` — waiting with deadlines and assertions that return `pass`
  instead of throwing.
- `godot_view` gains `pixel` (one framebuffer pixel) and `diff` (visual
  regression with ratio, max delta, bounding box and a red-on-grey diff image).

- New `godot_code`: diagnostics, symbols, definition, references, hover and
  rename from Godot's own GDScript language server (started headless on demand,
  kept warm, stopped explicitly). Real semantic errors, not regex guesses.
- `godot_debug` grows to nine actions: `pause`, `resume`, `step`, `time_scale`,
  `stack`, `watch_property`, `watch_signal`, `monitors` next to `profiler`.
- `godot_scene query`: `nodes | where hp < 50 | order by hp desc | set hp = 100`.
- `godot_logs diff` (cursor) and `godot_logs clear`.


- **Breaking:** the 14 inherited editor tools are gone. `launch_editor`,
  `run_project`, `stop_project`, `get_debug_output`, `get_godot_version`,
  `get_project_info`, `list_projects`, `create_scene`, `add_node`, `load_sprite`,
  `export_mesh_library`, `save_scene`, `get_uid` and `update_project_uids` were
  either duplicated by runtime tools or were scene authoring.
- **Breaking:** 34 flat tools became 10 composite tools with an `action` enum:
  `godot_help`, `godot_health`, `godot_project`, `godot_run`, `godot_logs`,
  `godot_view`, `godot_scene`, `godot_debug`, `godot_input`, `godot_physics`.
- New `godot_help` (`tools`/`describe`/`api`) and `godot_health`
  (`check`/`install_bridge`/`uninstall_bridge`).
- New read-only project actions: `info`, `settings`, `autoloads`, `uid`, `search`.
- New `godot_scene find` (by class/group/script/name).
- `godot_input` speaks in actions (`key`/`mouse`/`touch`) instead of a `type` field.
- Tests: a 2D **and** a 3D fixture, a matrix that fails when any advertised action
  has no recorded call, a golden surface snapshot, and a CI job that runs the
  integration suite against a real headless Godot.

## 0.0.4 — discoverable

- `godot_export_web` warns when the dev bridge is still installed in the project:
  Godot packs every `res://` resource, so the bridge script ends up inside the
  exported `.pck`. The warning names the fix.
- README rebuilt around how people actually search: exact install snippets for
  Claude Code, Claude Desktop, Cursor, Cline and Zed, a real session transcript,
  and an FAQ (headless screenshots, Godot versions, CI).
- Repo topics, description and npm keywords filled in.

## 0.0.3 — uninstall actually uninstalls

- `godot_uninstall_bridge` also deletes `addons/godot_dev_bridge` and an
  `[autoload]` section it leaves empty. It used to strip only the autoload line;
  because Godot packs every resource under `res://`, the folder then shipped
  inside the exported `.pck` — found by grepping a real web export.
- Test for the uninstall path (folder, line, empty section, idempotence).

## 0.0.2 — web-safe bridge

- The bridge stays silent in web exports (`OS.has_feature("web")`): browsers have
  no TCP sockets, so a shipped HTML5 build no longer boots an autoload that can
  only fail. Development sessions are unaffected.

## 0.0.1 — first public build

### Runtime bridge (new)
- Godot autoload `godot_dev_bridge` that listens on loopback and speaks
  newline-delimited JSON: `ping`, `eval`, `tree`, `node_get`, `node_set`, `call`,
  `raycast`, `overlap`, `input`, `profiler`, `screenshot`, `errors`, `quit`.
- `eval` runs real GDScript with `scene`, `tree` and `bridge` in scope; `expr`
  uses the same identifiers and falls back to `Expression` in exported builds.
- Screenshots wait for `RenderingServer.frame_post_draw`, support regions and
  nearest-neighbour scaling, and refuse headless runs with a reason.

### MCP tools (20 new, 34 total)
- Session: `godot_install_bridge`, `godot_uninstall_bridge`,
  `godot_runtime_start`, `godot_runtime_status`, `godot_runtime_stop`.
- Inspect/control: `godot_eval`, `godot_call`, `godot_scene_tree`,
  `godot_node_get`, `godot_node_set`, `godot_physics_raycast`,
  `godot_physics_overlap`, `godot_input`, `godot_profiler`, `godot_screenshot`,
  `godot_logs`, `godot_errors`.
- CLI: `godot_run_script` (structured test runner), `godot_export_web`
  (artefact + `.pck` hash), `godot_docs` (ClassDB lookup).

### Session layer
- Keeps one game process alive across calls; log ring buffer with sequence
  numbers; grouped SCRIPT/SHADER/ERROR parsing with source locations.
- `softwareRender: "auto"` fast-fails on GL context errors and retries with
  Mesa llvmpipe, which makes screenshots work on nested displays and CI boxes.
- Free-port selection per start; graceful quit → SIGTERM → SIGKILL.
- `GODOT_DEV_BRIDGE_DISABLE=1` keeps headless tool runs from holding a port.
- Optional `GODOT_DEV_BRIDGE_TOKEN` shared secret.

### Tests
- 20 unit tests (installer, bridge client, session log/error parsing, tool
  registry) with no Godot required.
- 19 integration checks against a real Godot project, plus a rendering run that
  proves the captured PNG's centre pixel (`e63326ff`) is the fixture's red.

### Inherited
- The 14 editor/project tools and `godot_operations.gd` come from
  [Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT),
  vendored unchanged behind the composite dispatcher.
