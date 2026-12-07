extends SceneTree
## Dumps ClassDB facts for one class so the agent can check the 4.x API without
## leaving the session. Usage:
##   godot --headless --script docs.gd -- <ClassName> [member]
## Prints one line prefixed with @@JSON@@ that the MCP server parses.

const PREFIX := "@@JSON@@"


func _initialize() -> void:
	var user_args := OS.get_cmdline_user_args()
	var cls_name := str(user_args[0]) if user_args.size() > 0 else ""
	var member := str(user_args[1]) if user_args.size() > 1 else ""
	if cls_name == "":
		_emit({"ok": false, "error": "className is required"})
		return
	if not ClassDB.class_exists(cls_name):
		_emit({"ok": false, "error": "class not found", "className": cls_name, "similar": _similar(cls_name)})
		return

	var out := {
		"ok": true,
		"className": cls_name,
		"inherits": ClassDB.get_parent_class(cls_name),
		"apiType": _api_type(ClassDB.class_get_api_type(cls_name)),
	}
	var properties: Array = []
	for entry in ClassDB.class_get_property_list(cls_name, true):
		var name := str(entry.get("name", ""))
		if not member.is_empty() and not name.to_lower().contains(member.to_lower()):
			continue
		properties.append({
			"name": name,
			"type": type_string(int(entry.get("type", TYPE_NIL))),
			"hint": str(entry.get("hint_string", "")),
		})
	var methods: Array = []
	for entry in ClassDB.class_get_method_list(cls_name, true):
		var name := str(entry.get("name", ""))
		if not member.is_empty() and not name.to_lower().contains(member.to_lower()):
			continue
		var args: Array = []
		for arg in entry.get("args", []):
			var arg_info := {
				"name": str(arg.get("name", "")),
				"type": type_string(int(arg.get("type", TYPE_NIL))),
			}
			if arg.has("default_value"):
				arg_info["default"] = str(arg.get("default_value"))
			args.append(arg_info)
		methods.append({
			"name": name,
			"returns": type_string(int(entry.get("return", {}).get("type", TYPE_NIL))),
			"args": args,
			"flags": int(entry.get("flags", 0)),
		})
	var signals_out: Array = []
	for entry in ClassDB.class_get_signal_list(cls_name, true):
		var name := str(entry.get("name", ""))
		if not member.is_empty() and not name.to_lower().contains(member.to_lower()):
			continue
		signals_out.append({"name": name, "args": entry.get("args", [])})
	var constants: Array = []
	for name in ClassDB.class_get_integer_constant_list(cls_name, true):
		if not member.is_empty() and not str(name).to_lower().contains(member.to_lower()):
			continue
		constants.append({"name": str(name), "value": ClassDB.class_get_integer_constant(cls_name, str(name))})
	var enums: Array = []
	for name in ClassDB.class_get_enum_list(cls_name, true):
		if not member.is_empty() and not str(name).to_lower().contains(member.to_lower()):
			continue
		enums.append({"name": str(name), "values": ClassDB.class_get_enum_constants(cls_name, str(name), true)})

	out["properties"] = properties
	out["methods"] = methods
	out["signals"] = signals_out
	out["constants"] = constants
	out["enums"] = enums
	out["counts"] = {
		"properties": properties.size(),
		"methods": methods.size(),
		"signals": signals_out.size(),
		"constants": constants.size(),
		"enums": enums.size(),
	}
	if member != "" and properties.is_empty() and methods.is_empty() and signals_out.is_empty():
		out["ok"] = false
		out["error"] = "member not found on %s" % cls_name
		out["similar"] = _similar_members(cls_name, member)
	_emit(out)


func _api_type(value: int) -> String:
	match value:
		ClassDB.API_CORE:
			return "core"
		ClassDB.API_EDITOR:
			return "editor"
		ClassDB.API_EXTENSION:
			return "extension"
		_:
			return "unknown"


func _similar(needle: String) -> Array:
	var lower := needle.to_lower()
	var hits: Array = []
	for name in ClassDB.get_class_list():
		if str(name).to_lower().contains(lower):
			hits.append(str(name))
			if hits.size() >= 12:
				break
	return hits


func _similar_members(target: String, needle: String) -> Array:
	var lower := needle.to_lower()
	var hits: Array = []
	for entry in ClassDB.class_get_method_list(target, true):
		var name := str(entry.get("name", ""))
		if name.to_lower().contains(lower):
			hits.append(name)
			if hits.size() >= 12:
				break
	return hits


func _emit(payload: Dictionary) -> void:
	print(PREFIX + JSON.stringify(payload))
	quit(0)
