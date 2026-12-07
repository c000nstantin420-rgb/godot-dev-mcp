# Tools, by question

Compact map. Full argument reference: `docs/TOOLS.md` in the repository.

## Session
| Tool | Use |
| --- | --- |
| `godot_install_bridge` | prepare a project without running it |
| `godot_uninstall_bridge` | strip it before a release |
| `godot_runtime_start` | launch: `{ projectPath, headless, softwareRender, scene, env }` |
| `godot_runtime_status` | is it alive, which backend |
| `godot_runtime_stop` | quit → SIGTERM → SIGKILL |

## Read the game
| Tool | Returns |
| --- | --- |
| `godot_eval` | any GDScript result (`scene`, `tree`, `bridge` in scope) |
| `godot_call` | one method's return value |
| `godot_scene_tree` | names, classes, paths, positions |
| `godot_node_get` | properties (or the property list) |
| `godot_physics_raycast` | first hit: collider, position, normal, shape |
| `godot_physics_overlap` | all colliders at a point/rect |
| `godot_profiler` | fps, frame time, nodes, draw calls, video memory |
| `godot_logs` | stdout/stderr tail, with filter |
| `godot_errors` | grouped SCRIPT/SHADER/ERROR with locations + counts |

## Change the game
| Tool | Use |
| --- | --- |
| `godot_node_set` | poke a property live (numbers, vectors, colours) |
| `godot_input` | key / mouse / touch injection |
| `godot_screenshot` | framebuffer PNG, region + nearest upscale |

## Outside a session
| Tool | Use |
| --- | --- |
| `godot_run_script` | headless test runner, parses `@@JSON@@` results |
| `godot_export_web` | export + artefacts + `.pck` sha256 |
| `godot_docs` | ClassDB: properties, methods, signals, constants, enums |

## Editor tools (inherited)
`launch_editor`, `run_project`, `get_debug_output`, `stop_project`,
`get_godot_version`, `list_projects`, `get_project_info`, `create_scene`,
`add_node`, `load_sprite`, `export_mesh_library`, `save_scene`, `get_uid`,
`update_project_uids`.

Rule of thumb: the editor tools change files, the runtime tools answer
questions about the running result. If a question starts with "why", it belongs
to the runtime tools.
