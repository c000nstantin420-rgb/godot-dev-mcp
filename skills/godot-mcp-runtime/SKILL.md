---
name: godot-mcp-runtime
description: Use when debugging Godot. Live probe, screenshot, fix.
version: 1.0.0
author: Constantin Dallmann
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [godot, mcp, debugging, gamedev, testing, profiling]
    related_skills: [godot-web-port-spike]
---

# Debugging Godot through a live runtime bridge

`godot-dev-mcp` keeps the game running and exposes it as a set of tools. Use it
instead of guessing: every claim about the game should come from a probe, a
screenshot or the profiler, not from reading source and hoping.

## When to Use

Use when working on any Godot 4 project through MCP: porting a game, fixing
visuals that "should be there" but are not, hunting why a shot or a tap missed,
testing input or touch, measuring performance regressions, or proving that a web
export is the build you tested. Skip it for pure refactors with no running game.

## Setup

1. Build the server once: `npm install && npm run build` or `npm i -g godot-dev-mcp`.
2. Point the MCP client at it (`npx -y godot-dev-mcp`, `GODOT_PATH` optional).
3. `godot_install_bridge { projectPath }` — writes `addons/godot_dev_bridge/` and
   one autoload line. `godot_runtime_start` also does this on first run.

## The loop that replaces guessing

```text
godot_runtime_start { projectPath, headless: false, softwareRender: "auto" }
  ↓
godot_screenshot   { path: "/tmp/a.png", scale: 2 }      # look at the frame
godot_eval         { code: "return scene.hp" }           # read the state
godot_physics_raycast / godot_profiler / godot_errors    # narrow the cause
  ↓ edit the project
hot-reload or godot_runtime_stop + godot_runtime_start
```

`headless: true` is faster and enough for logic, physics, input and profiler.
Switch to a rendering run the moment the question is about pixels.

## Pick the tool by question

- "Does it look right?" → `godot_screenshot` (region + `scale: 2..4` for detail),
  then a vision check of the PNG. A 200 on the file is not proof; look at it.
- "Is the state what I think?" → `godot_eval`; prefer a returned dictionary over
  several single-value calls.
- "Where is this node?" → `godot_scene_tree`, then `godot_node_get` for
  `position` / `global_position` / `rect` / `size`.
- "Why did the bullet/click miss?" → `godot_physics_raycast` along the same line,
  then `godot_physics_overlap` at the target. Check `mask`, `areas` and whether
  the collider is the node you expect.
- "Why is the effect invisible?" → `godot_errors` first (shader compile), then
  `godot_eval` on the effect node (`texture`, `modulate`, `visible`, `z_index`).
  Read it after the **first rendered frame**: a count in the hundreds is a
  per-frame failure, i.e. that element has never been drawn at all.
- "Why is it slow?" → `godot_profiler` before and after a change; compare
  `draw_calls` and `process_ms`, not vibes.
- "Did the input reach the game?" → `godot_input`, then eval a counter the game
  increments.
- "Is this API 4.x?" → `godot_docs { className, member }`.
- "Is the export the build I tested?" → `godot_export_web` with `verify: true`
  and compare the `.pck` sha256 with the deployed file.

## Non-obvious rules

- **A headless run has no framebuffer.** `godot_screenshot` refuses with a reason.
  Start with `headless: false` for anything visual.
- **GL context failures look like hangs.** On nested Xwayland/CI the driver
  refuses the context and Godot blocks on an error dialog. Always pass
  `softwareRender: "auto"`; it fast-fails on the GL error strings and retries
  with `LIBGL_ALWAYS_SOFTWARE=1` (llvmpipe).
- **New collision shapes are invisible to raycasts until a physics step runs.**
  After spawning bodies, advance one frame (`await physics_frame` in a test,
  a `godot_eval` with `await tree.process_frame`) before trusting a raycast.
- **Eval code is dynamic.** Use `var node = bridge.node("Body")` (no `:=`) —
  the wrapper's `bridge` is untyped on purpose, and `:=` fails inference.
- **Script eval writes to `res://`.** That works in a project run from source and
  fails in exported builds; `mode: "expr"` falls back to the native expression
  engine there.
- **`godot_run_script` disables the bridge** (`GODOT_DEV_BRIDGE_DISABLE=1`) so a
  test run never holds the port. Do not expect `godot_eval` during it.
- **Never ship the autoload.** Run `godot_uninstall_bridge` before a release
  export; the bridge is remote code execution by design and listens on loopback.
- **Group errors before fixing.** `godot_errors` counts repeats; one broken shader
  reports once per material, which once looked like ten separate bugs.
- **Restart after structural changes.** New autoloads, project settings and
  `class_name` registrations need a fresh process; scene edits usually do not.

## Verify before reporting

1. The tool output you quote is real (no paraphrased "should work").
2. Screenshots were looked at, ideally with a crop of the relevant region.
3. `godot_errors` is clean, or the remaining entries are explained.
4. `godot_runtime_stop` at the end — a stray game process keeps the port busy and
   silently answers the next session.

## References

- `references/tools.md` — every tool with its arguments.
- `references/recipes.md` — five worked debug sessions.
- `references/pitfalls.md` — engine quirks with the exact error strings.
