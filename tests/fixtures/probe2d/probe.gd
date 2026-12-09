extends Node2D
## Fixture body: known position, a hurtbox area and a counter the tests can read.

signal touched(amount: float)

var hp := 42.0
var hits := 0
var key_events := 0
var last_key := 0

func _ready() -> void:
	var area := Area2D.new()
	area.name = "Hurtbox"
	area.collision_layer = 2
	area.collision_mask = 0
	area.monitoring = false
	area.monitorable = true
	area.position = Vector2(160, 90)
	var shape := CollisionShape2D.new()
	var rect := RectangleShape2D.new()
	rect.size = Vector2(40, 60)
	shape.shape = rect
	area.add_child(shape)
	add_child(area)

func _input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed:
		key_events += 1
		last_key = event.keycode


func take_hit(amount: float) -> float:
	hits += 1
	hp -= amount
	touched.emit(amount)
	return hp
