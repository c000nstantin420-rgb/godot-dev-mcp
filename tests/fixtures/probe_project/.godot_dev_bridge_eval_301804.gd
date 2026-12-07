extends Node

func run(bridge: Node) -> Variant:
	var m := bridge.scene_node()
	return {"hp": m.hp, "node": bridge.node("Body") != null}
	return null
