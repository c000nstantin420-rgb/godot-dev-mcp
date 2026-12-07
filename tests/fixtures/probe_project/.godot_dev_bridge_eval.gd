extends Node

func run(bridge: Node) -> Variant:
	var m := bridge.scene_node()
	m.take_hit(1.5)
	return m.hp
	return null
