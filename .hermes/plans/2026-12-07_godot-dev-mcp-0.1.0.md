# godot-dev-mcp 0.1.0 — Lean Runtime/QA Surface

> **For Hermes:** implement with subagents (`delegate_task`), one phase per subagent,
> contract-first. Every task ends with a green test command, not with a description.

**Goal:** Turn godot-dev-mcp from "34 flat tools, half of them inherited editor
authoring" into a 12-tool composite server that owns the runtime/QA niche, and close
the 12 real feature gaps found in the Glama survey (debug, LSP, await, visual
regression, assertions, monitoring, query, screenshot variants, error diff, log
control, health/help, script editing) — with every action proven by tests in **both**
a 2D and a 3D fixture project.

**Architecture:** one MCP tool per *domain*, each with an `action` enum (composite
pattern, the thing that makes the AAA-rated servers AAA): fewer tools in the list,
one schema each, actions documented in-tool via `godot_help`. The GDScript bridge
stays a dumb, project-agnostic command server; all policy lives in TypeScript.

**Tech stack:** TypeScript (ESM, `tsc`), `@modelcontextprotocol/sdk`, Node 20+,
GDScript 4.7 bridge, `node --test`, Godot 4.7.2 at `~/godot/Godot_v4.7.2-stable_linux.arm64`.

---

## 1. Current context (measured, do not re-derive)

| Thing | Value |
|---|---|
| Tools | 34 = 14 legacy editor + 20 runtime |
| `src/legacy/server.ts` | 2138 lines, vendored MIT editor toolset |
| `src/runtime/tools.ts` | 550 lines, flat `ToolDef {name, description, inputSchema}` |
| `src/server.ts` | 70 lines, dispatch: runtime first, then legacy |
| Bridge | `addon/godot_dev_bridge/bridge.gd`, `match cmd:` at line 112, 13 commands |
| Tests | 22 unit, 19 integration (20 with `GODOT_RENDER_TEST=1`), 1 fixture (`probe_project`, 2D, 320×180) |
| Skill | `skills/godot-mcp-runtime/` — 109-line SKILL.md + 3 references |
| CI | unit only; integration skipped (`SKIP_GODOT_TESTS=1`), no Godot in the runner |
| Glama grades | L:A Q:B M:C, critique: "34 tools is heavy, legacy run/debug tools duplicate the runtime ones" |

## 2. Target surface — 12 tools

Names are final. Every action below is a **required acceptance test**.

| Tool | Actions |
|---|---|
| `godot_help` | `tools`, `actions`, `action <tool> <action>` — generated from the registry, never hand-written |
| `godot_health` | `check` (binary, version, project parse, bridge state, LSP, GL backend), `install_bridge`, `uninstall_bridge` |
| `godot_run` | `start`, `stop`, `status`, `reload`, `pause`, `resume`, `step`, `time_scale` |
| `godot_logs` | `tail`, `errors`, `diff` (new since cursor), `clear` |
| `godot_view` | `screenshot` (viewport/camera/isolated, region, scale), `frames`, `baseline`, `diff`, `assert` |
| `godot_scene` | `tree`, `get`, `set`, `call`, `find`, `query`, `mutate`, `await`, `wait_for_node`, `await_signal` |
| `godot_debug` | `stack`, `watch_property`, `watch_signal`, `monitors` (fps/mem/objects over time) |
| `godot_code` | `read`, `write`, `patch`, `validate`, `diagnostics`, `symbols`, `definition`, `references`, `rename`, `hover` |
| `godot_input` | `key`, `mouse`, `touch`, `action`, `sequence`, `record_start`, `record_stop`, `replay` |
| `godot_project` | `info`, `settings`, `set_setting`, `autoloads`, `add_autoload`, `remove_autoload`, `search`, `uid`, `fix_uids` |
| `godot_test` | `assert_node`, `assert_screen_text`, `assert_color`, `scenario`, `stress`, `report` |
| `godot_physics` | `raycast`, `overlap`, `layers` |

Total: **12 tools, ~62 actions**. Rule: no tool may create/edit scene structure,
3D assets, animations, particles, tilemaps, themes or shaders (see §3).

## 3. Ballast decision (the user's explicit ask)

**Delete** `src/legacy/server.ts` (all 14 tools) and `src/scripts/godot_operations.gd`.
Keep `src/scripts/docs.gd` (ClassDB dump) behind `godot_help action godot_code api`
or fold into `godot_health`; decide in Task 1.2 by usage.

Fold survivors instead of keeping them:

| Legacy tool | Fate |
|---|---|
| `launch_editor`, `run_project`, `stop_project` | `godot_run start/stop` |
| `get_debug_output` | `godot_logs tail` |
| `get_godot_version` | `godot_health check` |
| `get_project_info`, `list_projects` | `godot_project info` |
| `create_scene`, `add_node`, `save_scene`, `load_sprite`, `export_mesh_library` | **dropped** (authoring) |
| `get_uid`, `update_project_uids` | `godot_project uid/fix_uids` |

Out of scope on purpose — these are the "ballast" gaps 14 and 16 from the survey
(node structure edits, 3D/animation/particles/tilemap/navigation/theme authoring).
Closing them is what makes other servers ship 100–300 tools. **Open question for C:
if 14/16 should ship after all, they become a separate optional add-on pack, never
part of the default surface.**

## 4. Requirements ledger (survey gaps → tasks)

| # | Gap | Task | Test proof |
|---|---|---|---|
| — | Ballast removal, 34→12 tools | 1.1–1.3 | `tools/list` length 12, zero legacy names |
| 1 | Debugger: pause/step/stack | 3.1–3.4 | paused body position unchanged over 1 s; resume moves |
| 2 | GDScript LSP | 2.1–2.5 | broken script → ≥1 diagnostic with line; symbol/definition/references/rename on fixture |
| 3 | Error diff | 5.3 | second call returns `new: []` after first consumed |
| 4 | Await | 4.1 | `await` on late-created node returns within timeout, `timeout` path errors |
| 5 | Visual regression | 4.3 | baseline → identical frame passes, 1-px change fails |
| 6 | Recording/replay + stress | 4.5–4.6 | recorded 60 frames replay deterministically; stress report has fps+errors |
| 7 | Assertions/report | 4.7 | `assert_node` pass/fail, `assert_screen_text` on Label, report JSON |
| 8 | Monitoring over time | 3.5 | `watch_property` returns N samples with changing values |
| 9 | Game control | 1.4, 4.2 | `time_scale 0.5` halves travel; camera screenshot differs from viewport |
| 10 | Query/bulk | 5.1–5.2 | `nodes \| where hp < 50 \| set hp = 100` touches exactly the expected nodes |
| 11 | Screenshot variants | 4.2 | isolated shot of one node has its pixel colour, scene absent |
| 12 | Log control | 5.4 | `clear` empties ring, `tail` returns 0 |
| 13 | Scripts first-class | 2.6 | write→validate→read roundtrip; attach? (no — code only) |
| 15 | Project read/settings/search/uid | 1.5 | settings read, search finds a token, uid fix repairs a broken uid |
| 17 | Export (partial) | 1.6 | preset list + web export hash unchanged from 0.0.4 |
| 18 | Health + help | 1.4, 1.3 | health reports binary/version/LSP; help covers 100 % of actions |

## 4a. Execution status

| Phase | State | Evidence |
|---|---|---|
| 0 fixtures/harness/golden/CI | **done** (`0d2b3f8`…`62b2843`) | probe2d + probe3d boot, matrix gate, golden, CI job |
| 1 delete legacy + registry | **done** (`dd6d0ed`) | 10 tools / 31 actions, unit 34/34, integration 52/52, render 53/53 |
| 3 debug/pause/watch | **done** (`0ab6f78`) | 20 subtests on 2D+3D, pause delta 0, half-speed ratio ±5 % |
| 5 query/error-diff/logs | **done** (`0ab6f78`) | parser 19 unit tests, `nodes \| where hp < 50 \| set hp = 100` → changed 3 |
| 2 LSP (`godot_code`) | **done** (`64b26af`) | real diagnostics on the exact line, rename dry/apply, 9 subtests |
| 4 QA pack (`godot_view`/`godot_test`) | **done** (`4c45959`) | pixel, diff ratio > 0.5 on a real colour change, waits with deadlines |
| 6 skill/docs/release | **done locally** | skill v1.1.0 + references/tools.md, `npm run docs`, CHANGELOG, 0.1.0 |

**Final state:** 12 tools, 57 actions, unit 53/53, integration 126/126, render 131/131, matrix 57/57.
**Open:** `git push` + tag `v0.1.0` (blocked in the unattended turn — needs the user), then Glama rescore / Docker rebuild in the Glama admin.

## 5. Phases and tasks

### Phase 0 — Fixtures and harness (blocks everything; subagent A)

#### Task 0.1 — Split fixtures into `probe2d` and `probe3d`
**Files:** `tests/fixtures/probe2d/` (move of `probe_project`), `tests/fixtures/probe3d/{project.godot,main.tscn,probe3d.gd}`
**Steps**
1. `git mv tests/fixtures/probe_project tests/fixtures/probe2d`; update `tests/helpers.ts` `FIXTURE` const to a `fixtures(name)` helper returning `probe2d` by default.
2. Create `probe3d`: `project.godot` with `PackedStringArray("4.7","GL Compatibility")`, 320×180, `run/main_scene="res://main.tscn"`.
3. `main.tscn`: `Node3D` root + `MeshInstance3D` (BoxMesh, albedo `Color(0.1,0.8,0.2)`) at origin + `Camera3D` at `(0,1.5,3)` looking at origin + `DirectionalLight3D` + `CharacterBody3D` named `Walker` with `CollisionShape3D` + `Area3D` named `Hurtbox`.
4. `probe3d.gd`: spins `Walker` on `_physics_process`, prints `PROBE3D_READY` once.
**Verify:** `DISPLAY=:0 ~/godot/Godot.../Godot --path tests/fixtures/probe3d --quit-after 30` exits 0 and prints `PROBE3D_READY`.
**Acceptance:** both fixtures boot headless (`--headless --quit-after 10`) with exit 0.

#### Task 0.2 — Parameterised integration harness
**Files:** `tests/helpers.ts`, `tests/integration/matrix.test.ts`
**Steps**
1. `bootFixture(name: 'probe2d'|'probe3d')` → copies fixture to tmp, installs bridge via the server tool, starts a rendering or headless session by env.
2. `matrix.test.ts` iterates `registry.all()` and, for every action, calls it with a minimal valid argument set recorded in `tests/fixtures/action-calls.json`; asserts `ok === true` or a *documented* error code.
3. Fail the matrix if any action is missing from `action-calls.json` → "tested = covered".
**Verify:** `npm run test:integration` → matrix runs, currently passes for the 20 runtime tools mapped into the new surface (after Task 1.5).
**Acceptance:** adding an action without a test entry fails the suite.

#### Task 0.3 — Golden surface snapshot
**Files:** `tests/golden/tools.json`, `tests/unit/golden.test.ts`
**Steps:** dump `name + action enum + required args` for all tools; test compares live `listTools()` against the file with a readable diff.
**Acceptance:** `npm test` passes; intentionally renaming an action fails with a diff.

#### Task 0.4 — Run the integration suite in CI with a real Godot
**Files:** `.github/workflows/ci.yml`
**Steps:** add a job that downloads `Godot_v4.7.2-stable_linux.x86_64.zip` (cached), sets `GODOT_PATH`, runs 2D headless matrix (`SKIP_RENDER=1`). Keep render tests local-only.
**Acceptance:** workflow green on push; log shows matrix count > 0.

### Phase 1 — Ballast out, registry in (subagent B, after 0)

#### Task 1.1 — Delete the legacy toolset
**Files:** delete `src/legacy/server.ts`, `src/scripts/godot_operations.gd`; modify `src/server.ts`, `package.json` (`files`), `docs/TOOLS.md`, `README.md`.
**Steps:** `git rm -r src/legacy`; drop `LegacyGodotServer` import/branch from `src/server.ts`; `npm run build`; fix type errors; update docs and the README tool table.
**Acceptance:** `node build/src/index.js` + `tools/list` returns only the new surface; `git grep -i "launch_editor\|export_mesh_library"` is empty.

#### Task 1.2 — Tool registry (single source of truth)
**Files:** `src/runtime/registry.ts`, `src/runtime/tools/index.ts`
**Steps**
1. Types:
```ts
export interface ActionSpec { description: string; args: Record<string, unknown>; required?: string[]; run(ctx: Ctx, args: any): Promise<unknown>; }
export interface ToolSpec { name: string; description: string; actions: Record<string, ActionSpec>; }
export class Registry { add(tool: ToolSpec): void; listTools(): ToolDef[]; call(name: string, args: any): Promise<ToolResult>; help(tool?: string, action?: string): unknown; }
```
2. `listTools()` emits one MCP tool per `ToolSpec` with `{ action: { enum: [...] }, ...unionOfArgs }`; unknown action → `fail('unknown action … valid: …')`.
3. `src/runtime/tools/index.ts` imports one module per domain (one file per subagent → no merge conflicts).
**Acceptance:** unit test constructs a fake tool, asserts schema shape, unknown action error text, and that `help` returns every action.

#### Task 1.3 — `godot_help`
**Files:** `src/runtime/tools/help.ts`
**Steps:** `tools` → names + one-liners; `actions <tool>` → action list; `action <tool> <action>` → description + JSON schema example. Content is derived from the registry, zero strings duplicated.
**Acceptance:** unit test asserts `help` covers 100 % of registry actions (fails when a new action is undocumented).

#### Task 1.4 — `godot_health`
**Files:** `src/runtime/tools/health.ts`, `src/godot.ts`
**Steps:** `check` returns `{godot:{path, version, ok}, project:{path, mainScene, parsed}, bridge:{installed, port, reachable}, lsp:{port, reachable}, gl:{backend}}`; `install_bridge` / `uninstall_bridge` wrap the existing installer.
**Acceptance:** works with no project, with a project, and with a broken `project.godot` (returns a targeted error, not a stack trace).

#### Task 1.5 — Migrate the 20 runtime tools into composite actions
**Files:** `src/runtime/tools/{run,logs,view,scene,input,physics,project}.ts` (created), `src/runtime/tools.ts` (deleted after migration)
**Steps:** one commit per domain; keep bridge commands unchanged; keep behaviour identical (same JSON payloads) so ported integration tests pass unmodified except for the tool name.
**Acceptance:** all existing integration assertions pass through the new names; matrix covers every migrated action.

#### Task 1.6 — `godot_project` read actions
**Steps:** `info`, `settings` (read from `project.godot`), `set_setting` (write + backup), `autoloads`, `add_autoload`, `remove_autoload` (reuse installer helpers), `search` (regex over `*.gd|*.tscn|*.tres|project.godot`), `uid`, `fix_uids` (wrap `--headless --xr-mode off` uid regeneration, best-effort).
**Acceptance:** search finds a token in the 2D fixture; uid tool repairs a deliberately broken `uid://` reference in a copy.

### Phase 2 — GDScript LSP (subagent C, after 1)

#### Task 2.1 — LSP client
**Files:** `src/lsp/client.ts`, `tests/unit/lspclient.test.ts`
**Steps:** newline/`Content-Length` framed JSON-RPC over TCP; `initialize` with `rootUri` = project; capability cache; `request(method, params, timeoutMs=5000)`; `notify`; `close`; request-id map with rejection on timeout.
**Acceptance:** unit test drives it against a fake in-process TCP server (no Godot), covering framing, timeout, and server-error passthrough.

#### Task 2.2 — LSP session lifecycle
**Files:** `src/lsp/session.ts`
**Steps:** start `godot --editor --headless --path <proj> --lsp-port <free>`, wait for `initialize` to answer, keep the process handle in `RuntimeSession`, restart on death, never leave orphans (`SIGTERM` → `SIGKILL`).
**Acceptance:** integration test starts a session on the 2D fixture, gets diagnostics, kills the editor, restarts.

#### Task 2.3 — `godot_code` read/symbol actions
**Steps:** `symbols` (`textDocument/documentSymbol`), `definition`, `references` (`includeDeclaration`), `hover`, `diagnostics` (cache `textDocument/publishDiagnostics` + `pull`).
**Acceptance (2D + 3D):** a fixture script with `func wave():` yields a symbol; references of `wave` ≥ 1; a script with `var x = ` (syntax error) yields ≥ 1 diagnostic with a line number.

#### Task 2.4 — `rename` and `validate`
**Steps:** `rename` = workspace/edit → apply to disk with a diff returned; `validate` = diagnostics + `godot --headless --check-only --script <file>` fallback when LSP is down.
**Acceptance:** rename `wave` → `wave2` updates every referencing file (count asserted); validate on a broken file returns `ok:false` with line; validate works with LSP off.

#### Task 2.5 — `read` / `write` / `patch`
**Steps:** path-guarded (`res://` only, no `..`), size cap, atomic write (tmp + rename), `patch` applies `old→new` with a single-match rule.
**Acceptance:** write→read roundtrip; `patch` with 2 matches refuses; paths outside the project rejected.

### Phase 3 — Debug and state (subagent D, after 1)

#### Task 3.1 — pause / resume / step
**Files:** `addon/godot_dev_bridge/bridge.gd` (`pause`, `resume`, `step`), `src/runtime/tools/run.ts`
**Steps:** bridge sets `get_tree().paused = true` and `process_mode = PROCESS_MODE_ALWAYS` on itself so the socket keeps answering; `step` = pause, `process_frame` × N, pause again.
**Acceptance (2D + 3D):** body position delta over 1 s paused = 0; resume → delta > 0; step 1 frame → delta equals one physics step ±1e-3.

#### Task 3.2 — `stack`
**Steps:** bridge returns `get_stack()` from a captured callable plus `Performance.get_monitor` snapshot; document that it is the bridge's frame, not the broken frame (no DAP).
**Acceptance:** returns ≥ 2 frames with `function`, `source`, `line`.

#### Task 3.3 — `time_scale`
**Steps:** `Engine.time_scale = x`, return previous; clamp 0–10.
**Acceptance:** at 0.5 the same 1 s of wall time moves half the distance of 1.0 (±5 %).

#### Task 3.4 — DAP spike (time-boxed, feature-flagged, optional)
**Files:** `docs/notes/dap-spike.md`
**Steps:** 2 h max: probe `EngineDebugger`/`--dap-port` for breakpoints + eval-in-frame. Deliver a yes/no note with evidence. If no → close gap 1 as "pause + stack only" and say so in the README. **Do not** ship a half-working breakpoint API.

#### Task 3.5 — `watch_property` / `watch_signal` / `monitors`
**Steps:** server-side sampler: N samples over `durationMs` calling the bridge; `watch_signal` connects a counter in the bridge and returns count + timestamps; `monitors` returns fps/mem/objects/draw-calls series.
**Acceptance:** 10 samples over 500 ms, at least two distinct values; signal watch counts exactly the emitted signals (fixture emits 3).

### Phase 4 — QA pack (subagent E, after 1)

#### Task 4.1 — await actions in `godot_scene`
**Steps:** `await {expr, timeoutMs}` polls `eval` every 50 ms until truthy (returning `{ok, waitedMs, samples}`), `wait_for_node {path, timeoutMs}`, `await_signal {node, signal, timeoutMs}` (bridge subscribes then returns on emit).
**Acceptance:** late spawn (3 s) resolves; timeout path returns `ok:false` with elapsed; signal await resolves on the fixture's 3-shot timer.

#### Task 4.2 — screenshot variants
**Files:** `src/runtime/tools/view.ts`, bridge `viewport_texture`, `camera_shot`, `isolated_shot`
**Steps:** `isolated` hides siblings (`visible=false`), renders one frame, restores; `camera` reads the active `Camera2D/3D` viewport texture.
**Acceptance (2D + 3D):** isolated shot of the green box has that green at centre and no background colour of the scene; camera shot differs byte-wise from viewport shot.

#### Task 4.3 — visual baseline / diff / assert
**Files:** `src/runtime/png.ts`, `src/runtime/tools/view.ts`
**Steps:** decode PNG (pure-JS, add `pngjs`), diff per pixel with tolerance, store baselines under `.godot-dev-mcp/visual/<name>.png` (gitignored), `assert {name, maxDiffRatio}`.
**Acceptance:** identical → ratio 0; move one node 2 px → ratio > 0 and > threshold; missing baseline → actionable error naming the `baseline` action.

#### Task 4.4 — frames
**Steps:** capture `count` frames every `everyMs`, write `frame-000.png…` plus `index.json` (fps per frame).
**Acceptance:** 5 frames on disk, index length 5, non-identical when the scene animates.

#### Task 4.5 — input record / replay
**Files:** bridge `record_start/stop`, `src/runtime/tools/input.ts`, `src/runtime/recorder.ts`
**Steps:** bridge records `_input` events with `Engine.get_frames_drawn()`; stop returns the JSON; replay feeds them via `Input.parse_input_event` at the recorded frame deltas.
**Acceptance:** replay of 60 recorded frames moves the walker within ±2 px of the original end position.

#### Task 4.6 — stress
**Steps:** run `durationMs` with a repeating action sequence, sample fps/errors, return `{fps:{p50,p95,min}, errors, frames}`.
**Acceptance:** report has 4 numbers + error list; 2D fixture survives 5 s.

#### Task 4.7 — assertions and report in `godot_test`
**Steps:** `assert_node {path, prop, op, value}`, `assert_screen_text {text, exact}`, `assert_color {x,y,color,tolerance}`, `report` (accumulate results in the session), `scenario` (ordered steps: input → await → assert).
**Acceptance:** each assert passes and fails correctly; `report` returns the full list with pass/fail.

### Phase 5 — Query, error diff, log control (subagent F, after 1)

#### Task 5.1 — pipeline query
**Files:** `src/runtime/query.ts`, `tests/unit/query.test.ts`
**Steps:** grammar
```
<nodes|scene> (| where <prop> <op> <value>)* (| limit N)? (| order by <prop> [asc|desc])?
ops: == != > >= < <= startswith contains
mutate: | set <prop> = <value> [, ...] | call <method>(<args>)
```
Parse to an AST, evaluate server-side (one `tree` call, then filtered `node_get`s batched over one socket round-trip).
**Acceptance:** unit tests for parser errors and operator precedence; integration: 10 zombies, `where hp < 50 | set hp = 100` touches exactly 4.

#### Task 5.2 — `find`
**Steps:** `find {by: name|class|script|group, pattern, limit}` → paths + classes.
**Acceptance:** finds by class and group in both fixtures.

#### Task 5.3 — error diff
**Files:** bridge `errors_since`, `src/runtime/tools/logs.ts`
**Steps:** bridge keeps a monotonic cursor per entry; `errors {since}` returns entries with `cursor > since` plus `cursor`.
**Acceptance:** first call returns N, immediate second returns 0 new, new error after → 1.

#### Task 5.4 — log clear + tail filters
**Steps:** `clear` empties the ring; `tail {filter, level, limit}`.
**Acceptance:** clear→tail empty; filter returns only matching lines.

### Phase 6 — Skill, docs, release (subagent G, after 2–5)

#### Task 6.1 — Rewrite the skill
**Files:** `skills/godot-mcp-runtime/SKILL.md`, `references/{recipes,2d,3d,pitfalls}.md`
**Rules:** ≤ 140 lines in SKILL.md; frontmatter `description: "Use when debugging Godot. Live probe, screenshot, fix."`; sections: When to use / 12 tools in one table / Action cookbook (5 real chains) / 2D vs 3D / Pitfalls (headless has no framebuffer, GL fallback, bridge before export, LSP needs a headless editor, pck packs every res:// file) / Verification recipe.
**Acceptance:** every action in the registry appears in the skill's tool table (test `tests/unit/skill-coverage.test.ts` parses SKILL.md and asserts parity).

#### Task 6.2 — Generated docs
**Steps:** `npm run docs` writes `docs/TOOLS.md` from the registry; CI fails if the file is stale.
**Acceptance:** running it twice is a no-op (`git diff --exit-code`).

#### Task 6.3 — README + landing page
**Steps:** 12-tool table, drop legacy mentions, keep hero image, update the Pages snippet list; regenerate `docs/index.html` text where it names tools.
**Acceptance:** `git grep -c "34 tools"` = 0.

#### Task 6.4 — Release 0.1.0
**Steps:** CHANGELOG (removed/added/renamed), tag, `gh release create`, Pages deploy, sha verification of shipped `index.html`.
**Acceptance:** release page live, `serverInfo.version = 0.1.0` from an installed tarball.

## 6. Test policy (non-negotiable)

- Every action: **unit** (mock bridge) **+ integration in probe2d + integration in probe3d**.
- `tests/integration/matrix.test.ts` is the coverage gate: no action without an entry in `tests/fixtures/action-calls.json`.
- Rendering assertions run only with `GODOT_RENDER_TEST=1 DISPLAY=:0`; headless runs must still pass the non-render matrix.
- Negative cases are mandatory: unknown action, missing Godot, bad path, timeout, web build (bridge silent), export with bridge installed (warning).
- Every phase ends with: `npm run build && npm test && npm run test:integration` (+ render pass on the Pi) and one commit.

## 7. Subagent orchestration

| Agent | Phase | Depends on | Deliverable |
|---|---|---|---|
| A | 0 — fixtures, harness, golden, CI | — | 3D fixture + matrix gate |
| B | 1 — delete legacy, registry, help, health, migrate | A | 12-tool surface |
| C | 2 — LSP | B | `godot_code` |
| D | 3 — pause/step/time_scale/watch | B | `godot_debug` |
| E | 4 — await/view/test/record | B, A | `godot_view`, `godot_test` |
| F | 5 — query/error-diff/logs | B | `godot_scene query`, `godot_logs diff` |
| G | 6 — skill/docs/release | C–F | 0.1.0 |

Rules for every subagent:
1. One domain file each (`src/runtime/tools/<domain>.ts`) — never edit another agent's file; register through the one import line in `tools/index.ts` (B creates it).
2. Contract-first: if a bridge command is needed, add it in `bridge.gd` inside your own `match` branch and document it in `docs/BRIDGE-PROTOCOL.md` in the same commit.
3. Tests before code (TDD), and the action entry in `action-calls.json`.
4. Stop and report if a task needs a decision (e.g. DAP spike outcome) instead of inventing scope.
5. No new dependency without a note in the phase report (`pngjs` is pre-approved).

## 8. Risks

| Risk | Mitigation |
|---|---|
| LSP needs a running editor; flaky on the Pi | headless `--editor --lsp-port`, health check, `--check-only` fallback for `validate` |
| Breakpoints need engine-level DAP | time-boxed spike, feature flag, documented "not supported" instead of a broken API |
| 3D on llvmpipe is slow | tiny 3D fixture (320×180, one box), render tests gated |
| Refactor breaks 20 working assertions | golden snapshot + behaviour-identical migration, one domain per commit |
| Tool surface churn breaks the skill/README | skill coverage test + generated docs in CI |
| 12 composite tools hide discoverability | `godot_help` + action enums in every schema; README shows the action table |

## 9. Definition of done

- `tools/list` = 12 tools, ~62 actions, no legacy names anywhere.
- `npm test` ≥ 40 unit tests, integration matrix green in 2D **and** 3D (with render pass on the Pi).
- Every survey gap 1–13, 15, 17, 18 has a passing test named after it.
- Skill ≤ 140 lines, coverage test green; `docs/TOOLS.md` generated and fresh.
- Release `0.1.0` published, Pages verified by sha, `serverInfo.version` matches.
- A short `docs/notes/dap-spike.md` states plainly whether breakpoints are possible.

## 10. Command cheatsheet

```bash
cd ~/Documents/godot-dev-mcp
npm run build
npm test                                  # unit
npm run test:integration                  # 2D + 3D, headless
GODOT_RENDER_TEST=1 DISPLAY=:0 npm run test:integration   # + pixels
node build/src/index.js < /tmp/mcp_probe.jsonl            # handshake smoke
npm run docs && git diff --exit-code docs/TOOLS.md        # generated docs fresh
```
