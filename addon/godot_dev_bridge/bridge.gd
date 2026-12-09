extends Node
## Godot Dev Bridge - lives inside the running game and executes dev commands.
##
## Autoload this script (see godot_install_bridge). It listens on 127.0.0.1 for
## newline-delimited JSON requests and answers with one JSON line per request:
##
##   {"cmd":"ping"}
##   {"cmd":"eval","mode":"expr","code":"get_tree().current_scene.name"}
##   {"cmd":"screenshot","path":"/tmp/shot.png","width":640,"scale":2}
##
## Everything runs in the game's own context, so tools can read the live scene
## tree, fire physics queries, inject input and capture the actual framebuffer.
## Rendering commands need a windowed/GPU run: --headless has no framebuffer.

const DEFAULT_PORT := 9876
const MAX_REQUEST_BYTES := 8 * 1024 * 1024
const READ_TIMEOUT := 10.0

var _server: TCPServer
var _port := DEFAULT_PORT
var _token := ""
var _frames := 0
var _log: Array = []
var _log_cap := 400
## Signal watches keyed by a client-supplied id: {node, signal, callable, timestamps, started_ms}.
var _watches := {}


func _ready() -> void:
	# PROCESS_MODE_ALWAYS keeps the socket answering after `pause` sets
	# get_tree().paused = true; without it the debugger cannot un-pause itself.
	process_mode = Node.PROCESS_MODE_ALWAYS
	if OS.has_feature("web"):
		# browsers have no TCP sockets; a shipped web build must stay silent
		set_process(false)
		return
	if OS.get_environment("GODOT_DEV_BRIDGE_DISABLE") != "":
		# headless tool runs (test scripts, exports) must not hold a port
		set_process(false)
		return
	var env_port := OS.get_environment("GODOT_DEV_BRIDGE_PORT")
	if env_port != "" and env_port.is_valid_int():
		_port = int(env_port)
	_token = OS.get_environment("GODOT_DEV_BRIDGE_TOKEN")
	_server = TCPServer.new()
	var err := _server.listen(_port, "127.0.0.1")
	if err != OK:
		# a second instance or a taken port: keep the game running, say so loudly
		push_warning("GodotDevBridge: cannot listen on %d (%s)" % [_port, error_string(err)])
		print("GODOT_DEV_BRIDGE_FAILED port=%d error=%s" % [_port, error_string(err)])
		return
	print("GODOT_DEV_BRIDGE_READY port=%d pid=%d" % [_port, OS.get_process_id()])
	_log_event("ready", {"port": _port})


func _process(_delta: float) -> void:
	_frames += 1
	if _server == null:
		return
	while _server.is_connection_available():
		var peer: StreamPeerTCP = _server.take_connection()
		_serve(peer)


func _exit_tree() -> void:
	if _server != null:
		_server.stop()


# ---------------------------------------------------------------- serving

func _serve(peer: StreamPeerTCP) -> void:
	var buf := PackedByteArray()
	var waited := 0.0
	while waited < READ_TIMEOUT:
		peer.poll()
		if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			break
		var n := peer.get_available_bytes()
		if n > 0:
			var chunk: Array = peer.get_partial_data(n)
			if int(chunk[0]) != OK:
				break
			buf.append_array(chunk[1])
			if buf.size() > MAX_REQUEST_BYTES:
				_reply(peer, {"ok": false, "error": "request too large"})
				return
			var idx := buf.find(10)
			if idx >= 0:
				var line := buf.slice(0, idx).get_string_from_utf8()
				var resp: Dictionary = await _dispatch(line)
				_reply(peer, resp)
				return
		await get_tree().process_frame
		waited += 0.016
	_reply(peer, {"ok": false, "error": "timeout waiting for request"})


func _reply(peer: StreamPeerTCP, payload: Dictionary) -> void:
	var text: String = JSON.stringify(payload) + "\n"
	peer.put_data(text.to_utf8_buffer())
	peer.disconnect_from_host()


func _dispatch(line: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(line)
	if typeof(parsed) != TYPE_DICTIONARY:
		return {"ok": false, "error": "request is not a JSON object"}
	var req: Dictionary = parsed
	if _token != "" and str(req.get("token", "")) != _token:
		return {"ok": false, "error": "unauthorized"}
	var cmd := str(req.get("cmd", ""))
	_log_event(cmd, {})
	var started := Time.get_ticks_usec()
	var result: Variant
	match cmd:
		"ping":
			result = _cmd_ping()
		"eval":
			result = await _cmd_eval(req)
		"tree":
			result = _cmd_tree(req)
		"node_get":
			result = _cmd_node_get(req)
		"node_set":
			result = _cmd_node_set(req)
		"call":
			result = _cmd_call(req)
		"raycast":
			result = _cmd_raycast(req)
		"overlap":
			result = _cmd_overlap(req)
		"input":
			result = _cmd_input(req)
		"profiler":
			result = _cmd_profiler()
		"pause":
			result = await _cmd_pause()
		"resume":
			result = _cmd_resume()
		"step":
			result = await _cmd_step(req)
		"time_scale":
			result = _cmd_time_scale(req)
		"stack":
			result = _cmd_stack()
		"watch_signal_start":
			result = _cmd_watch_signal_start(req)
		"watch_signal_read":
			result = _cmd_watch_signal_read(req)
		"watch_signal_stop":
			result = _cmd_watch_signal_stop(req)
		"wait":
			result = await _cmd_wait(req)
		"node_exists":
			result = _cmd_node_exists(req)
		"await_signal":
			result = await _cmd_await_signal(req)
		"pixel":
			result = _cmd_pixel(req)
		"image_diff":
			result = _cmd_image_diff(req)
		"errors":
			result = {"ok": true, "log": _log}
		"screenshot":
			result = await _cmd_screenshot(req)
		"quit":
			result = {"ok": true, "quitting": true}
			_reply_after_quit()
		_:
			result = {"ok": false, "error": "unknown command: %s" % cmd}
	if result == null:
		result = {"ok": false, "error": "command %s produced no result (runtime error, see stdout)" % cmd}
	result["took_ms"] = round(float(Time.get_ticks_usec() - started) / 100.0) / 10.0
	return result


func _reply_after_quit() -> void:
	await get_tree().process_frame
	get_tree().quit(0)


# ---------------------------------------------------------------- commands

func _cmd_ping() -> Dictionary:
	return {
		"ok": true,
		"engine": "godot",
		"version": Engine.get_version_info().get("string", ""),
		"bridge": 1,
		"scene": _scene_path(),
		"paused": get_tree().paused,
		"frames": _frames,
		"rendering": RenderingServer.get_video_adapter_name(),
		"headless": DisplayServer.get_name() == "headless",
	}


func _cmd_eval(req: Dictionary) -> Variant:
	var code := str(req.get("code", ""))
	if code.strip_edges() == "":
		return {"ok": false, "error": "code is empty"}
	var mode := str(req.get("mode", "expr"))
	if mode == "expr":
		# Same identifiers as script mode (`scene`, `tree`, `bridge`): the expression
		# runs inside the wrapper. Exported builds have a read-only res://, so they
		# fall back to the native Expression engine with the scene as base.
		var wrapped: Variant = _eval_script("return (%s)" % code, "")
		if wrapped is Dictionary and not bool(wrapped.get("ok", true)) and str(wrapped.get("error", "")).contains("cannot write"):
			var e := Expression.new()
			var err := e.parse(code, [])
			if err != OK:
				return {"ok": false, "error": "parse error: " + e.get_error_text()}
			var base: Object = get_tree().current_scene
			var value: Variant = e.execute([], base, true)
			if e.has_execute_failed():
				return {"ok": false, "error": "execute error: " + e.get_error_text()}
			return {"ok": true, "value": _jsonable(value)}
		return wrapped
	if mode == "call":
		return _cmd_call(req)
	# statements: run a temporary Node script so real GDScript (loops, locals) works
	return _eval_script(code, str(req.get("path", "")))


func _eval_script(code: String, requested_path: String) -> Variant:
	var script_path := requested_path
	if script_path == "":
		script_path = "res://.godot_dev_bridge_eval_%d.gd" % Time.get_ticks_usec()
	var body := code
	if not body.contains("func run("):
		# Untyped `bridge` and Variant `scene`/`tree` keep the generated script free of
		# static-type errors: eval code is dynamic by nature, and a class_name type
		# would need the editor's global class cache, which a headless run may not have.
		body = "extends Node\n\nfunc run(bridge, root: Variant) -> Variant:\n"
		body += "\tvar scene = root\n"
		body += "\tvar tree = Engine.get_main_loop() as SceneTree\n"
		for line in code.split("\n"):
			body += "\t" + line + "\n"
		body += "\treturn null\n"
	var f := FileAccess.open(script_path, FileAccess.WRITE)
	if f == null:
		return {"ok": false, "error": "cannot write %s (exported builds are read-only; run from source)" % script_path}
	f.store_string(body)
	f.close()
	var script: Script = ResourceLoader.load(script_path, "", ResourceLoader.CACHE_MODE_REPLACE)
	if script == null:
		DirAccess.remove_absolute(ProjectSettings.globalize_path(script_path))
		return {"ok": false, "error": "script did not compile (see engine log)", "source": body}
	if not script.can_instantiate():
		DirAccess.remove_absolute(ProjectSettings.globalize_path(script_path))
		return {"ok": false, "error": "script failed to compile: check the identifiers and types in your code", "source": body}
	var inst: Object = script.new()
	if inst == null:
		DirAccess.remove_absolute(ProjectSettings.globalize_path(script_path))
		return {"ok": false, "error": "script compiled but could not instantiate", "source": body}
	var out: Variant = null
	if inst is Node:
		add_child(inst)
		out = inst.call("run", self, get_tree().current_scene)
		inst.queue_free()
	else:
		out = inst.call("run", self, get_tree().current_scene)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(script_path))
	return {"ok": true, "value": _jsonable(out)}


func _cmd_call(req: Dictionary) -> Dictionary:
	var node := _node_at(str(req.get("path", "")))
	if node == null:
		return {"ok": false, "error": "node not found: %s" % req.get("path", "")}
	var method := str(req.get("method", ""))
	if method == "" or not node.has_method(method):
		return {"ok": false, "error": "no method %s on %s" % [method, node.get_class()]}
	var args: Array = req.get("args", [])
	var value: Variant = node.callv(method, _variant_args(args))
	return {"ok": true, "value": _jsonable(value)}


func _cmd_tree(req: Dictionary) -> Dictionary:
	var depth := int(req.get("max_depth", 6))
	var root := get_tree().current_scene
	if root == null:
		root = get_tree().root
	var path := str(req.get("path", ""))
	if path != "":
		var start := _node_at(path)
		if start == null:
			return {"ok": false, "error": "node not found: " + path}
		root = start
	var include_internal := bool(req.get("internal", false))
	return {"ok": true, "tree": _tree_node(root, depth, include_internal)}


func _tree_node(node: Node, depth: int, include_internal: bool) -> Dictionary:
	var kids: Array = []
	if depth > 0:
		for child in node.get_children(include_internal):
			kids.append(_tree_node(child, depth - 1, include_internal))
	var entry := {
		"name": node.name,
		"class": node.get_class(),
		"path": str(get_path_to(node)),
		"children": kids,
	}
	if node is Node2D:
		entry["position"] = [node.global_position.x, node.global_position.y]
		entry["visible"] = node.visible
		entry["z"] = node.z_index
	if node is Control:
		entry["visible"] = node.visible
		entry["rect"] = [node.global_position.x, node.global_position.y, node.size.x, node.size.y]
	return entry


func _cmd_node_get(req: Dictionary) -> Dictionary:
	var node := _node_at(str(req.get("path", "")))
	if node == null:
		return {"ok": false, "error": "node not found: %s" % req.get("path", "")}
	var props: Array = req.get("props", [])
	var out := {"name": node.name, "class": node.get_class(), "path": str(get_path_to(node))}
	if props.is_empty():
		var names: Array = []
		for p in node.get_property_list():
			if int(p.get("usage", 0)) & PROPERTY_USAGE_EDITOR:
				names.append(p.get("name"))
		out["props"] = names
		return {"ok": true, "node": out}
	var values := {}
	for p in props:
		var key := str(p)
		if node.get(key) == null and not _has_prop(node, key):
			values[key] = null
			continue
		values[key] = _jsonable(node.get(key))
	out["props"] = values
	return {"ok": true, "node": out}


func _cmd_node_set(req: Dictionary) -> Dictionary:
	var node := _node_at(str(req.get("path", "")))
	if node == null:
		return {"ok": false, "error": "node not found: %s" % req.get("path", "")}
	var props: Dictionary = req.get("props", {})
	var changed := {}
	for key in props.keys():
		var current: Variant = node.get(str(key))
		if current == null and not _has_prop(node, str(key)):
			continue
		var converted: Variant = _coerce(current, props[key])
		node.set(str(key), converted)
		changed[str(key)] = _jsonable(node.get(str(key)))
	return {"ok": true, "changed": changed}


func _cmd_raycast(req: Dictionary) -> Dictionary:
	var space := get_tree().root.world_2d.direct_space_state
	if space == null:
		return {"ok": false, "error": "no 2D world"}
	var from := _vec2(req.get("from", [0, 0]))
	var to := _vec2(req.get("to", [0, 0]))
	var q := PhysicsRayQueryParameters2D.create(from, to, int(req.get("mask", 0xFFFFFFFF)))
	q.collide_with_areas = bool(req.get("areas", true))
	q.collide_with_bodies = bool(req.get("bodies", true))
	q.hit_from_inside = bool(req.get("hit_from_inside", false))
	var hit := space.intersect_ray(q)
	if hit.is_empty():
		return {"ok": true, "hit": null}
	return {"ok": true, "hit": _hit_info(hit)}


func _cmd_overlap(req: Dictionary) -> Dictionary:
	var space := get_tree().root.world_2d.direct_space_state
	if space == null:
		return {"ok": false, "error": "no 2D world"}
	var mask := int(req.get("mask", 0xFFFFFFFF))
	var areas := bool(req.get("areas", true))
	var bodies := bool(req.get("bodies", true))
	var mode := str(req.get("mode", "point"))
	if mode == "point":
		var p := _vec2(req.get("point", [0, 0]))
		var params := PhysicsPointQueryParameters2D.new()
		params.position = p
		params.collision_mask = mask
		params.collide_with_areas = areas
		params.collide_with_bodies = bodies
		var found: Array = []
		for entry in space.intersect_point(params, int(req.get("limit", 32))):
			found.append(_collider_info(entry))
		return {"ok": true, "colliders": found}
	var center := _vec2(req.get("position", [0, 0]))
	var size := _vec2(req.get("size", [8, 8]))
	var shape := RectangleShape2D.new()
	shape.size = size
	var params := PhysicsShapeQueryParameters2D.new()
	params.shape = shape
	params.transform = Transform2D(0.0, center)
	params.collision_mask = mask
	params.collide_with_areas = areas
	params.collide_with_bodies = bodies
	var hits: Array = []
	for entry in space.intersect_shape(params, int(req.get("limit", 32))):
		hits.append(_collider_info(entry))
	return {"ok": true, "colliders": hits}


func _cmd_input(req: Dictionary) -> Dictionary:
	var kind := str(req.get("type", "key"))
	if kind == "key":
		var ev := InputEventKey.new()
		ev.keycode = int(req.get("keycode", 0))
		ev.physical_keycode = int(req.get("physical_keycode", ev.keycode))
		ev.pressed = bool(req.get("pressed", true))
		ev.echo = false
		Input.parse_input_event(ev)
		return {"ok": true, "sent": "key", "keycode": ev.keycode, "pressed": ev.pressed}
	if kind == "mouse_button":
		var mb := InputEventMouseButton.new()
		mb.button_index = int(req.get("button", MOUSE_BUTTON_LEFT))
		mb.pressed = bool(req.get("pressed", true))
		mb.position = _vec2(req.get("position", [0, 0]))
		mb.global_position = mb.position
		Input.parse_input_event(mb)
		return {"ok": true, "sent": "mouse_button", "button": mb.button_index}
	if kind == "mouse_move":
		var mm := InputEventMouseMotion.new()
		mm.position = _vec2(req.get("position", [0, 0]))
		mm.global_position = mm.position
		mm.relative = _vec2(req.get("relative", [0, 0]))
		Input.parse_input_event(mm)
		return {"ok": true, "sent": "mouse_move"}
	if kind == "touch":
		var evt := InputEventScreenTouch.new()
		evt.index = int(req.get("index", 0))
		evt.pressed = bool(req.get("pressed", true))
		evt.position = _vec2(req.get("position", [0, 0]))
		Input.parse_input_event(evt)
		return {"ok": true, "sent": "touch", "index": evt.index}
	push_error("GodotDevBridge: unknown input type %s" % kind)
	return {"ok": false, "error": "unknown input type: " + kind}


func _cmd_profiler() -> Dictionary:
	var monitors := {
		"fps": Performance.get_monitor(Performance.TIME_FPS),
		"process_ms": Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0,
		"physics_ms": Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0,
		"nodes": Performance.get_monitor(Performance.OBJECT_NODE_COUNT),
		"objects": Performance.get_monitor(Performance.OBJECT_COUNT),
		"resources": Performance.get_monitor(Performance.OBJECT_RESOURCE_COUNT),
		"static_memory_mb": Performance.get_monitor(Performance.MEMORY_STATIC) / 1048576.0,
	}
	var render := {
		"draw_calls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"objects_in_frame": Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME),
		"primitives": Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME),
		"video_mem_mb": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0,
	}
	return {"ok": true, "monitors": monitors, "render": render,
		"adapter": RenderingServer.get_video_adapter_name(),
		"viewport": [get_viewport().get_visible_rect().size.x, get_viewport().get_visible_rect().size.y]}


func _cmd_pause() -> Dictionary:
	var was_paused := get_tree().paused
	get_tree().paused = true
	# The frame that handled this request may still step a tween after the bridge
	# node processed it; wait for that frame to end so a reply means "frozen".
	await get_tree().process_frame
	return {"ok": true, "paused": get_tree().paused, "was_paused": was_paused, "frames": _frames}


func _cmd_resume() -> Dictionary:
	var was_paused := get_tree().paused
	get_tree().paused = false
	return {"ok": true, "paused": get_tree().paused, "was_paused": was_paused, "frames": _frames}


func _cmd_step(req: Dictionary) -> Dictionary:
	# A debugger step must actually advance the game once, so unpause for exactly
	# N bridge process frames (bridge is PROCESS_MODE_ALWAYS and counts even while
	# paused) and pause again before the next frame's node processing starts.
	var requested := clampi(int(req.get("frames", 1)), 1, 3600)
	var start := _frames
	var deadline := Time.get_ticks_msec() + 120000
	get_tree().paused = false
	while _frames < start + requested and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	get_tree().paused = true
	return {"ok": true, "requested": requested, "frames": _frames - start,
		"advanced": _frames - start, "paused": get_tree().paused, "frame": _frames}


func _cmd_time_scale(req: Dictionary) -> Dictionary:
	var previous := Engine.time_scale
	if not req.has("value") or req["value"] == null:
		return {"ok": true, "previous": previous, "value": previous, "clamped": false}
	var asked := float(req["value"])
	var applied := clampf(asked, 0.0, 10.0)
	Engine.time_scale = applied
	return {"ok": true, "previous": previous, "value": Engine.time_scale, "clamped": applied != asked}


func _cmd_stack() -> Dictionary:
	# `get_stack()` describes the bridge's own GDScript frames. There is no DAP
	# breakpoint here, so this is a live call stack, not the game's break frame.
	var report := _cmd_profiler()
	return {"ok": true, "frames": _capture_stack(),
		"performance": report.get("monitors", {}),
		"note": "bridge call stack via get_stack(); not a DAP breakpoint frame"}


func _capture_stack() -> Array:
	var out: Array = []
	for frame in get_stack():
		out.append({
			"function": str(frame.get("function", "")),
			"source": str(frame.get("source", "")),
			"line": int(frame.get("line", -1)),
		})
	return out


func _cmd_watch_signal_start(req: Dictionary) -> Dictionary:
	var id := str(req.get("id", ""))
	if id == "":
		return {"ok": false, "error": "id is required"}
	var target := _node_at(str(req.get("path", "")))
	if target == null:
		return {"ok": false, "error": "node not found: %s" % req.get("path", "")}
	var sig := str(req.get("signal", ""))
	if sig == "":
		return {"ok": false, "error": "signal is required"}
	if not target.has_signal(sig):
		return {"ok": false, "error": "no signal %s on %s" % [sig, target.get_class()]}
	_stop_watch(id)
	var cb := Callable(self, "_on_watched_signal").bind(id)
	var err := target.connect(sig, cb)
	if err != OK:
		return {"ok": false, "error": "connect failed: %s" % error_string(err)}
	_watches[id] = {
		"node": target,
		"signal": sig,
		"callable": cb,
		"timestamps": [],
		"started_ms": Time.get_ticks_msec(),
	}
	return {"ok": true, "id": id, "path": str(get_path_to(target)), "signal": sig, "count": 0}


func _cmd_watch_signal_read(req: Dictionary) -> Dictionary:
	var id := str(req.get("id", ""))
	if not _watches.has(id):
		return {"ok": false, "error": "unknown watch: %s" % id}
	var watch: Dictionary = _watches[id]
	var stamps: Array = watch["timestamps"]
	var target: Node = watch["node"]
	var target_path := ""
	if is_instance_valid(target):
		target_path = str(get_path_to(target))
	return {"ok": true, "id": id, "count": stamps.size(), "timestamps": stamps.duplicate(),
		"path": target_path, "signal": watch["signal"],
		"elapsed_ms": Time.get_ticks_msec() - int(watch["started_ms"])}


func _cmd_watch_signal_stop(req: Dictionary) -> Dictionary:
	var id := str(req.get("id", ""))
	var existed := _watches.has(id)
	var count := 0
	if existed:
		count = (_watches[id]["timestamps"] as Array).size()
		_stop_watch(id)
	return {"ok": true, "id": id, "stopped": existed, "count": count}


func _on_watched_signal(id: String) -> void:
	if not _watches.has(id):
		return
	var stamps: Array = _watches[id]["timestamps"]
	stamps.append(Time.get_ticks_msec())


func _stop_watch(id: String) -> void:
	if not _watches.has(id):
		return
	var watch: Dictionary = _watches[id]
	var target: Node = watch["node"]
	if is_instance_valid(target) and target.is_connected(watch["signal"], watch["callable"]):
		target.disconnect(watch["signal"], watch["callable"])
	_watches.erase(id)


func _cmd_screenshot(req: Dictionary) -> Dictionary:
	if DisplayServer.get_name() == "headless":
		return {"ok": false, "error": "headless run has no framebuffer; start the runtime with render=true"}
	await RenderingServer.frame_post_draw
	var img: Image = get_viewport().get_texture().get_image()
	if img == null:
		return {"ok": false, "error": "viewport has no image"}
	var region: Dictionary = req.get("region", {})
	if not region.is_empty():
		var x := int(region.get("x", 0))
		var y := int(region.get("y", 0))
		var w := int(region.get("width", img.get_width()))
		var h := int(region.get("height", img.get_height()))
		x = clampi(x, 0, img.get_width() - 1)
		y = clampi(y, 0, img.get_height() - 1)
		w = clampi(w, 1, img.get_width() - x)
		h = clampi(h, 1, img.get_height() - y)
		img = img.get_region(Rect2i(x, y, w, h))
	var scale := float(req.get("scale", 1.0))
	if scale > 1.01:
		img.resize(int(img.get_width() * scale), int(img.get_height() * scale), Image.INTERPOLATE_NEAREST)
	var path := str(req.get("path", ""))
	if path == "":
		path = "user://godot_dev_shot_%d.png" % Time.get_ticks_msec()
	var err := img.save_png(path)
	if err != OK:
		return {"ok": false, "error": "save failed: %s" % error_string(err)}
	return {"ok": true, "path": path, "absolute": ProjectSettings.globalize_path(path),
		"width": img.get_width(), "height": img.get_height()}


# ---------------------------------------------------------------- helpers

func scene_node() -> Node:
	## Eval scripts can reach the live scene as `bridge.scene_node()`.
	return get_tree().current_scene


func node(path: String) -> Node:
	## `bridge.node("Body")` relative to the current scene.
	var scene := get_tree().current_scene
	if scene == null:
		return null
	return scene.get_node_or_null(path)


func _scene_path() -> String:
	var scene := get_tree().current_scene
	if scene == null:
		return ""
	return str(scene.scene_file_path)


func _node_at(path: String) -> Node:
	if path == "" or path == "/root" or path == ".":
		return get_tree().current_scene
	if path.begins_with("/root"):
		return get_node_or_null(path)
	var scene := get_tree().current_scene
	if scene == null:
		return null
	if path == str(get_path_to(scene)) or path == str(scene.name):
		return scene
	return scene.get_node_or_null(path)


func _has_prop(node: Object, key: String) -> bool:
	for p in node.get_property_list():
		if str(p.get("name", "")) == key:
			return true
	return false


func _vec2(value: Variant) -> Vector2:
	if value is Array and value.size() >= 2:
		return Vector2(float(value[0]), float(value[1]))
	if value is Dictionary:
		return Vector2(float(value.get("x", 0)), float(value.get("y", 0)))
	return Vector2.ZERO


func _variant_args(args: Array) -> Array:
	var out: Array = []
	for a in args:
		out.append(a)
	return out


func _coerce(current: Variant, value: Variant) -> Variant:
	match typeof(current):
		TYPE_VECTOR2:
			return _vec2(value)
		TYPE_VECTOR2I:
			var v := _vec2(value)
			return Vector2i(int(v.x), int(v.y))
		TYPE_COLOR:
			if value is String:
				return Color(str(value))
			if value is Array and value.size() >= 3:
				var alpha := float(value[3]) if value.size() > 3 else 1.0
				return Color(float(value[0]), float(value[1]), float(value[2]), alpha)
			return current
		TYPE_FLOAT:
			return float(value)
		TYPE_INT:
			return int(value)
		TYPE_BOOL:
			return bool(value)
		TYPE_STRING, TYPE_STRING_NAME:
			return str(value)
		TYPE_NODE_PATH:
			return NodePath(str(value))
	return value


func _collider_info(entry: Dictionary) -> Dictionary:
	var collider: Object = entry.get("collider", null)
	var info := {
		"collider": _jsonable(collider),
		"rid": str(entry.get("rid", "")),
	}
	if collider is Node:
		info["class"] = collider.get_class()
		info["name"] = str(collider.name)
		info["path"] = str(get_path_to(collider))
		if collider.has_meta("limb"):
			info["limb"] = str(collider.get_meta("limb"))
	return info


func _hit_info(hit: Dictionary) -> Dictionary:
	var info := _collider_info(hit)
	info["position"] = _jsonable(hit.get("position", Vector2.ZERO))
	info["normal"] = _jsonable(hit.get("normal", Vector2.ZERO))
	info["shape"] = int(hit.get("shape", -1))
	return info


func _jsonable(value: Variant) -> Variant:
	match typeof(value):
		TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING:
			return value
		TYPE_STRING_NAME, TYPE_NODE_PATH:
			return str(value)
		TYPE_VECTOR2:
			return [value.x, value.y]
		TYPE_VECTOR2I:
			return [value.x, value.y]
		TYPE_VECTOR3:
			return [value.x, value.y, value.z]
		TYPE_RECT2:
			return [value.position.x, value.position.y, value.size.x, value.size.y]
		TYPE_COLOR:
			return "#" + value.to_html(true)
		TYPE_ARRAY:
			var arr: Array = []
			for item in value:
				arr.append(_jsonable(item))
			return arr
		TYPE_DICTIONARY:
			var dict := {}
			for key in value.keys():
				dict[str(key)] = _jsonable(value[key])
			return dict
		TYPE_OBJECT:
			if value == null:
				return null
			if value is Node:
				return {"class": value.get_class(), "name": str(value.name), "path": str(get_path_to(value))}
			return {"class": value.get_class()}
	return str(value)


func _log_event(cmd: String, meta: Dictionary) -> void:
	_log.append({"t": Time.get_ticks_msec(), "cmd": cmd, "meta": meta})
	if _log.size() > _log_cap:
		_log.pop_front()

# --- test pack: waiting, existence, pixels, image diff -----------------------

var _probe := {"emitted": false, "at": 0}


## Signals pass their arguments to the callable, so the probe declares four
## optional ones: enough for every signal Godot ships, and a signal with more
## than four arguments still connects because the extras go into `_rest`.
func _signal_probe(_a = null, _b = null, _c = null, _d = null) -> void:
	_probe["emitted"] = true
	_probe["at"] = Time.get_ticks_msec()


func _cmd_wait(req: Dictionary) -> Dictionary:
	var ms := clampi(int(req.get("ms", 0)), 0, 600000)
	var start := Time.get_ticks_msec()
	var frames := _frames
	var deadline := start + ms
	while Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	return {"ok": true, "waited_ms": Time.get_ticks_msec() - start, "frames": _frames - frames}


func _cmd_node_exists(req: Dictionary) -> Dictionary:
	var path := str(req.get("path", ""))
	var node := _node_at(path)
	if node == null:
		return {"ok": true, "exists": false, "path": path}
	return {"ok": true, "exists": true, "path": str(get_path_to(node)), "name": node.name, "class": node.get_class()}


func _cmd_await_signal(req: Dictionary) -> Dictionary:
	var path := str(req.get("path", ""))
	var signal_name := str(req.get("signal", ""))
	var node := _node_at(path)
	if node == null:
		return {"ok": false, "error": "node not found: %s" % path}
	if not node.has_signal(signal_name):
		return {"ok": false, "error": "node %s has no signal %s" % [path, signal_name]}
	var timeout_ms := clampi(int(req.get("timeoutMs", 5000)), 1, 600000)
	var start := Time.get_ticks_msec()
	var deadline := start + timeout_ms
	_probe = {"emitted": false, "at": 0}
	node.connect(signal_name, _signal_probe, CONNECT_ONE_SHOT)
	var disconnected := false
	while not _probe["emitted"] and Time.get_ticks_msec() < deadline:
		await get_tree().process_frame
	if node.is_connected(signal_name, _signal_probe):
		node.disconnect(signal_name, _signal_probe)
		disconnected = true
	var emitted: bool = _probe["emitted"]
	return {
		"ok": true,
		"emitted": emitted,
		"timed_out": not emitted,
		"elapsed_ms": (int(_probe["at"]) - start) if emitted else (Time.get_ticks_msec() - start),
		"disconnected": disconnected,
	}


func _cmd_pixel(req: Dictionary) -> Dictionary:
	if DisplayServer.get_name() == "headless":
		return {"ok": false, "error": "headless run has no framebuffer: start without headless to read pixels"}
	var image := get_viewport().get_texture().get_image()
	var x := clampi(int(req.get("x", 0)), 0, image.get_width() - 1)
	var y := clampi(int(req.get("y", 0)), 0, image.get_height() - 1)
	var colour := image.get_pixel(x, y)
	return {
		"ok": true,
		"x": x, "y": y,
		"size": [image.get_width(), image.get_height()],
		"color": [colour.r, colour.g, colour.b, colour.a],
		"hex": "#%s" % colour.to_html(false),
	}


func _cmd_image_diff(req: Dictionary) -> Dictionary:
	var baseline_path := str(req.get("baseline", ""))
	var current_path := str(req.get("current", ""))
	if baseline_path == "" or current_path == "":
		return {"ok": false, "error": "baseline and current paths are required"}
	var a := Image.load_from_file(baseline_path)
	var b := Image.load_from_file(current_path)
	if a == null:
		return {"ok": false, "error": "cannot read baseline image: %s" % baseline_path}
	if b == null:
		return {"ok": false, "error": "cannot read current image: %s" % current_path}
	if a.get_width() != b.get_width() or a.get_height() != b.get_height():
		return {
			"ok": true, "pass": false, "size_mismatch": true,
			"baseline_size": [a.get_width(), a.get_height()],
			"current_size": [b.get_width(), b.get_height()],
			"tolerance": float(req.get("tolerance", 0.002)),
		}
	var tolerance := clampf(float(req.get("tolerance", 0.002)), 0.0, 1.0)
	var width := a.get_width()
	var height := a.get_height()
	var diff := Image.create(width, height, false, Image.FORMAT_RGBA8) if bool(req.get("writeDiff", true)) else null
	var mismatched := 0
	var max_delta := 0.0
	var min_x := width
	var min_y := height
	var max_x := -1
	var max_y := -1
	for y in height:
		for x in width:
			var pa := a.get_pixel(x, y)
			var pb := b.get_pixel(x, y)
			var delta: float = max(absf(pa.r - pb.r), max(absf(pa.g - pb.g), max(absf(pa.b - pb.b), absf(pa.a - pb.a))))
			max_delta = maxf(max_delta, delta)
			if delta > tolerance:
				mismatched += 1
				min_x = mini(min_x, x)
				min_y = mini(min_y, y)
				max_x = maxi(max_x, x)
				max_y = maxi(max_y, y)
				if diff != null:
					diff.set_pixel(x, y, Color(1.0, 0.1, 0.1, 1.0))
			elif diff != null:
				var grey := (pa.r + pa.g + pa.b) / 3.0
				diff.set_pixel(x, y, Color(grey * 0.35, grey * 0.35, grey * 0.35, 1.0))
	var total := width * height
	var diff_path := ""
	if diff != null:
		diff_path = str(req.get("diffPath", baseline_path + ".diff.png"))
		var saved := diff.save_png(diff_path)
		if saved != OK:
			return {"ok": false, "error": "cannot write diff image: %s (error %d)" % [diff_path, saved]}
	return {
		"ok": true,
		"pass": float(mismatched) / float(total) <= tolerance,
		"total": total,
		"mismatched": mismatched,
		"ratio": float(mismatched) / float(total),
		"max_delta": max_delta,
		"tolerance": tolerance,
		"bbox": [] if max_x < 0 else [min_x, min_y, max_x - min_x + 1, max_y - min_y + 1],
		"diff_path": diff_path,
	}
