extends Node3D
## Fixture body: a walking 3D box with a hurtbox and a ready marker for the harness.
## Kept deliberately tiny so llvmpipe can render it at 320x180.

var hp := 42.0

func _ready() -> void:
	hp = 42.0
	print("PROBE3D_READY")

func _physics_process(delta: float) -> void:
	var walker := get_node_or_null("Walker")
	if walker:
		walker.rotate_y(delta * 2.0)
