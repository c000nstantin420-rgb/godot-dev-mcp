# Recipes

Five sessions that took minutes instead of hours once the bridge existed.

---

## 1. "My bullets never hit"

Symptoms: projectiles spawn, the body never reacts, no error.

```text
godot_physics_raycast {
  from: <muzzle world pos>,
  to:   <muzzle + direction * weapon range>,
  mask: <the layer your hitboxes use>
}
```

Outcomes and what they mean:

- `hit: null` → nothing on that layer in the path. Check the mask, then
  `godot_physics_overlap { mode: "point", point: <target centre> }` to see
  whether the body is even in the physics space.
- `hit.class: "Area2D"` with the wrong node → your hitbox is elsewhere; use
  `godot_scene_tree` + `godot_node_get { props: ["global_position", "size"] }`.
- `hit` at the very start → the muzzle is inside a wall; read the level from
  `godot_scene_tree`.
- A hit only after `await physics_frame` → the shapes were created this frame.
  In a test: advance one frame after spawning.

Then confirm damage end-to-end:

```text
godot_eval { code: "var m = bridge.scene_node()\nreturn m.bodies[0].hp" }
godot_input { type: "mouse_button", button: 1, pressed: true }
godot_eval { code: "var m = bridge.scene_node()\nreturn m.bodies[0].hp" }
```

---

## 2. "The effect exists but I cannot see it"

State says `char = 1`, `hole_count = 3`, but the screen is empty.

```text
godot_errors                    # SHADER ERROR is the usual culprit
godot_screenshot { scale: 3 }
godot_eval { code: "var n = bridge.node(\"Player\")\nreturn {\"visible\": n.visible, \"z\": n.z_index, \"mod\": n.modulate.to_html()}" }
```

Real cases this caught:

- a shader that failed to compile → the sprite renders with the default
  material and every uniform is silently ignored;
- `modulate` at `#00000000` (alpha 0) after a tween;
- `z_index` below the background;
- a texture that was declared but never assigned — eval it and look for
  `"texture": null`; a null texture draws nothing while the particle count in
  the state still climbs.

---

## 3. "Input does nothing"

```text
godot_input  { type: "key", keycode: 32, pressed: true }
godot_eval   { code: "return {\"keys\": scene.key_events, \"last\": scene.last_key}" }
```

- Counter unchanged → the game's `_input` never ran: check `set_process_input`,
  a `Control` swallowing events (`mouse_filter`), or a paused tree.
- Counter grows but the action does not → the input map/action name is wrong;
  `godot_docs { className: "Input", member: "is_action_pressed" }`.
- Touch specifically: `godot_input { type: "touch", index: 0, position: [x, y] }`
  and remember the viewport may be letterboxed — read `godot_profiler.viewport`
  and convert from your screenshot's pixels.

---

## 4. "It got slow after I added X"

```text
godot_profiler   # before
<change>
godot_profiler   # after
```

Compare, in this order: `process_ms`, `draw_calls`, `objects_in_frame`, `nodes`.
A doubling of `draw_calls` with a stable node count means sprites/materials are
no longer batching; a jump in `nodes` means something leaks per frame (check
`tree.get_node_count()` over two seconds with eval).

For a quick allocation check:

```text
godot_eval { code: "return tree.get_node_count()" }   # twice, 2s apart
```

---

## 5. "Ship it, but prove the artefact"

```text
godot_uninstall_bridge { projectPath }
godot_export_web       { projectPath, outDir: "/tmp/web", verify: true }
```

The result carries each artefact's size and the `.pck` sha256. Compare that hash
with whatever the host serves:

```bash
sha256sum build/index.pck
curl -s https://<host>/index.pck | sha256sum
```

Equal hashes prove the CDN is serving the build you tested. A 200 on
`index.html` proves nothing — the wasm/pck can still be the previous deploy.

---

## Test-runner pattern

`godot_run_script` + `@@JSON@@` turns any GDScript into a CI check:

```gdscript
extends SceneTree

func _initialize() -> void:
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    scene.start_game()
    await physics_frame
    var checks := {"spawned": scene.bodies.size() > 0}
    print("@@JSON@@", JSON.stringify({"checks": checks}))
    quit(0 if checks.values().all(func(v): return v) else 1)
```

The tool returns `{ exitCode, durationMs, result, stdout, stderr }`; `ok` is
`exitCode === 0`.
