# Pitfalls, with the exact strings

Everything here was hit while building and testing the bridge. The error text is
quoted so it can be grepped.

## Reading the error log

**A repeated error is a per-frame error, and a per-frame error means the thing
never draws.** `count: 75` on one message is one frame's worth of failures, not
75 bugs: `draw_colored_polygon` rejecting a polygon every frame draws *nothing*,
so the symptom is a missing body part, not a crash and not a wrong number in the
state. Check `godot_errors` right after the first rendered frame — before
"fixing" any state — and read the count as duration.

## Rendering

**`headless run has no framebuffer`** — the bridge answers this when
`DisplayServer.get_name() == "headless"`. Start the session with
`headless: false`; there is nothing to capture otherwise.

**`Condition "config_count == 0" is true. Returning: ERR_UNCONFIGURED`** —
EGL refused a context (nested Xwayland, no `/dev/dri`, CI). Godot then tries
OpenGLES, fails again, and pops a **zenity dialog that blocks the process**.
Symptoms: the process stays alive, the bridge never prints
`GODOT_DEV_BRIDGE_READY`, and a naive start hangs until timeout.
Fix: `softwareRender: "auto"` (server-side) or `LIBGL_ALWAYS_SOFTWARE=1` by hand.
Check the backend afterwards with `godot_profiler.adapter` — `llvmpipe` means
software, `V3D`/`Apple`/`NVIDIA` means hardware.

**`get_viewport().get_texture().get_image()` returns a stale frame** — call it
in `_process` and you may get the previous frame. The bridge awaits
`RenderingServer.frame_post_draw` before reading; do the same in custom code.

## Eval

**`Identifier "hp" not declared in the current scope`** — eval scripts do not see
the scene's script variables directly. Use `scene.hp`, or
`var m = bridge.scene_node()`.

**`Cannot infer the type of "m" variable because the value doesn't have a set type`** —
`bridge` is untyped on purpose so `bridge.node(...)` stays dynamic. Write
`var m = bridge.node("Body")`, not `var m := ...`.

**`Invalid call. Nonexistent function 'new' in base 'GDScript'`** — the generated
script failed to parse; `ResourceLoader.load` still returns a broken `GDScript`.
The bridge now checks `can_instantiate()` and answers with the generated source,
so read `error.source` and look for the offending line.

**`script failed to compile: check the identifiers and types in your code`** —
same as above, but the reply carries the wrapper source. Compare it with your
`code`: the wrapper adds `var scene = root` and `var tree = ...`.

**`cannot write res://...`** — exported builds are read-only. Run from source for
script mode, or use `mode: "expr"` which falls back to `Expression`.

**Reusing one temp script path returns stale code.** Godot's script cache can
hand back the previously compiled body. The bridge writes
`res://.godot_dev_bridge_eval_<usec>.gd` per call and deletes it.

## Physics

**Ray hits nothing for a body you just spawned** — collision shapes enter the
space on the next physics step. `await physics_frame` (or one `process_frame` in
a running game) before querying.

**Ray hits the wall first** — the crate you placed at `x + 160` may be inside the
level geometry. Move the probe target into a clear stretch; use
`godot_physics_overlap` to see what occupies the point.

**`no 2D world`** — the bridge implements 2D queries only
(`world_2d.direct_space_state`). A 3D project needs a 3D variant.

## Session

**`a runtime session is already running; stop it first`** — one session per
server process. Stop before starting another project.

**Port already in use** — the server picks a free port per start, so a manual
`GODOT_DEV_BRIDGE_PORT` is only for debugging. A killed game releases its port;
a *paused* one does not.

**Bridge answers from the wrong project** — an old game process is still alive.
`godot_runtime_stop`, and check `godot_runtime_status.pid`.

**`godot_run_script` has no bridge** — it sets `GODOT_DEV_BRIDGE_DISABLE=1` so a
test run cannot hold the port. Use a separate `godot_runtime_start` if you need
both.

**Autoload left in a release** — `godot_uninstall_bridge` before exporting.
The bridge executes arbitrary GDScript; it binds to `127.0.0.1` and can require
`GODOT_DEV_BRIDGE_TOKEN`, but it is still a development backdoor.

## Tooling

**`docs` fails with `Expected variable name after "var"`** — `class_name` is a
reserved word in GDScript; never use it as a local variable name (the helper
script uses `cls_name`).

**`godot_errors` shows the same message N times** — N is the number of materials
or instances hitting it. Group first, fix once.

**Screenshots of a letterboxed viewport** — `godot_profiler.viewport` gives the
render size; window size and screenshot pixels differ. Convert before computing
a region.
