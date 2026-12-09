extends SceneTree
## Fixture test script for godot_run_script.

func _initialize() -> void:
	var checks := {"math": 2 + 2 == 4, "engine": Engine.get_version_info().has("major")}
	print("@@JSON@@", JSON.stringify({"ok": true, "checks": checks}))
	quit(0)
