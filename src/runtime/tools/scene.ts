import { OBJ, send, snake, ToolError, type ToolSpec } from '../registry.js';
import { evaluateQuery, parseQuery } from '../query.js';

/**
 * The live scene graph: read it, change it, call into it, evaluate against it.
 * This is the tool an agent uses most, so the descriptions say what the answer
 * looks like, not what the function does.
 */
export const sceneTool: ToolSpec = {
  name: 'godot_scene',
  description:
    'Inspect and drive the running scene: dump the tree, read or write node properties, call a method, evaluate GDScript with `scene`, `tree` and `bridge` in scope, and find nodes by class/group/script. Requires a running session (godot_run action=start).',
  actions: {
    tree: {
      description: 'Dump the live scene tree: name, class, path, position/rect and visibility, to a depth limit.',
      args: {
        path: { type: 'string', description: 'Node path to start from (default: the scene root)' },
        maxDepth: { type: 'number', description: 'Default 6' },
        internal: { type: 'boolean', description: 'Include internal nodes' },
      },
      async run(ctx) {
        return send(ctx, {
          cmd: 'tree',
          path: ctx.args.path ?? '',
          max_depth: ctx.args.maxDepth ?? 6,
          internal: Boolean(ctx.args.internal),
        });
      },
    },
    get: {
      description:
        'Read properties of a live node. Without `props` it lists every editor-visible property name; with `props` it returns their values.',
      args: {
        path: { type: 'string', description: 'Scene-relative node path, e.g. "Player" or "/root/Main/Player"' },
        props: { type: 'array', items: { type: 'string' }, description: 'Property names to read' },
      },
      required: ['path'],
      async run(ctx) {
        if (!ctx.args.path) throw new ToolError('path is required');
        return send(ctx, { cmd: 'node_get', path: ctx.args.path, props: ctx.args.props ?? [] });
      },
    },
    set: {
      description:
        'Write properties on a live node. Values are coerced to the property type (Vector2/Color/Rect2 from arrays or hex strings). Returns the values as stored.',
      args: {
        path: { type: 'string' },
        props: { type: 'object', description: 'Property name -> new value' },
      },
      required: ['path', 'props'],
      async run(ctx) {
        if (!ctx.args.path || !ctx.args.props) throw new ToolError('path and props are required');
        return send(ctx, { cmd: 'node_set', path: ctx.args.path, props: ctx.args.props });
      },
    },
    call: {
      description: 'Call a method on a live node by scene-relative path and return its value.',
      args: {
        path: { type: 'string' },
        method: { type: 'string' },
        args: { type: 'array', description: 'Positional arguments' },
      },
      required: ['path', 'method'],
      async run(ctx) {
        if (!ctx.args.path || !ctx.args.method) throw new ToolError('path and method are required');
        return send(ctx, { cmd: 'call', path: ctx.args.path, method: ctx.args.method, args: ctx.args.args ?? [] });
      },
    },
    eval: {
      description:
        'Run GDScript inside the live game and return the JSON value. mode=script (default) runs statements with `scene` (current scene), `tree` (SceneTree) and `bridge` in scope; mode=expr evaluates one expression. This is the escape hatch when no other action fits.',
      args: {
        code: { type: 'string', description: 'GDScript source; `return` the value you want back' },
        mode: { type: 'string', enum: ['script', 'expr'], description: 'Default script' },
      },
      required: ['code'],
      async run(ctx) {
        if (!ctx.args.code) throw new ToolError('code is required');
        const mode = ctx.args.mode === 'expr' ? 'expr' : 'script';
        return send(ctx, { cmd: 'eval', mode, code: String(ctx.args.code) });
      },
    },
    find: {
      description:
        'Find live nodes by class, group, script or name pattern. Returns paths with class and script, bounded by `limit`.',
      args: {
        by: { type: 'string', enum: ['class', 'group', 'script', 'name'], description: 'Default class' },
        pattern: { type: 'string', description: 'Exact class/group, or a glob for name (case-insensitive, `*` allowed)' },
        limit: { type: 'number', description: 'Default 50' },
      },
      required: ['pattern'],
      async run(ctx) {
        if (!ctx.args.pattern) throw new ToolError('pattern is required');
        const by = String(ctx.args.by ?? 'class');
        const raw = String(ctx.args.pattern);
        const limit = Math.max(1, Number(ctx.args.limit ?? 50));
        // The tree payload is nested and carries no script/group info, so the
        // search runs inside the game: one round trip, full access to groups and
        // scripts, and the pattern stays a JSON string literal (no injection).
        const code = [
          `var mode = ${JSON.stringify(by)}`,
          `var pat = ${JSON.stringify(raw)}`,
          `var limit = ${limit}`,
          'var out = []',
          'var stack = [scene]',
          'while stack.size() > 0:',
          '\tvar n = stack.pop_back()',
          '\tfor c in n.get_children(true):',
          '\t\tstack.append(c)',
          '\tvar hit = false',
          '\tmatch mode:',
          '\t\t"group":',
          '\t\t\thit = n.is_in_group(pat)',
          '\t\t"script":',
          '\t\t\tvar s = n.get_script()',
          '\t\t\thit = s != null and s.resource_path.to_lower().contains(pat.to_lower())',
          '\t\t"name":',
          '\t\t\thit = str(n.name).to_lower().match("*" + pat.to_lower() + "*")',
          '\t\t_:',
          '\t\t\thit = n.get_class() == pat',
          '\tif hit:',
          '\t\tvar script_path = ""',
          '\t\tif n.get_script() != null:',
          '\t\t\tscript_path = n.get_script().resource_path',
          '\t\tout.append({"path": str(get_path_to(n)), "name": str(n.name), "class": n.get_class(), "script": script_path})',
          '\t\tif out.size() >= limit:',
          '\t\t\tbreak',
          'return out',
        ].join('\n');
        const result = await send(ctx, { cmd: 'eval', mode: 'script', code });
        const nodes = Array.isArray(result.value) ? result.value : [];
        return {
          ok: true,
          by,
          pattern: raw,
          total: nodes.length,
          truncated: nodes.length >= limit,
          nodes,
        };
      },
    },
    query: {
      description:
        'Run a pipeline query over the live scene: `nodes | where hp < 50 | order by hp desc | set hp = 100`. Filters on any property (or the tree built-ins path/class/name), limits, sorts and optionally writes in one call. A malformed query returns a parse error with the reason, not a crash.',
      args: {
        query: {
          type: 'string',
          description:
            'Pipeline: `<nodes|scene> (| where <prop> <op> <value>)* (| limit N)? (| order by <prop> [asc|desc])? (| set <prop> = <value>)?`; ops are == != > >= < <= startswith contains',
        },
        limit: {
          type: 'number',
          description: 'Cap on returned matches (default 100). Use `| limit N` inside the query to cap the pipeline itself.',
        },
      },
      required: ['query'],
      async run(ctx) {
        const raw = typeof ctx.args.query === 'string' ? ctx.args.query : '';
        if (raw.trim() === '') throw new ToolError('query is required');
        const parsed = parseQuery(raw);
        if (parsed.error || !parsed.ast) {
          throw new ToolError(`query parse error: ${parsed.error ?? 'unknown parse error'}`);
        }

        const tree = await send(ctx, { cmd: 'tree', path: '', max_depth: 64 });
        const result = await evaluateQuery(parsed.ast, {
          fetchTree: async () => tree.tree,
          // One eval round-trip for every node x property pair: the tree can be
          // large and one TCP connection per node would dominate the query.
          fetchProps: async (paths, props) => {
            const asGdJson = (value: unknown) => JSON.stringify(JSON.stringify(value));
            const code = [
              `var paths = JSON.parse_string(${asGdJson(paths)})`,
              `var props = JSON.parse_string(${asGdJson(props)})`,
              'var out = {}',
              'for p in paths:',
              '\tvar n = scene.get_node_or_null(p)',
              '\tif n == null:',
              '\t\tcontinue',
              '\tvar values = {}',
              '\tfor key in props:',
              '\t\tvalues[key] = n.get(key)',
              '\tout[p] = values',
              'return out',
            ].join('\n');
            const values = await send(ctx, { cmd: 'eval', mode: 'script', code });
            return values.value && typeof values.value === 'object' ? values.value : {};
          },
          applySet: async (path, props) => {
            const written = await send(ctx, { cmd: 'node_set', path, props });
            return written.changed ?? {};
          },
        });

        const hardLimit = Number(ctx.args.limit);
        const cap = Number.isFinite(hardLimit) && hardLimit >= 1 ? Math.floor(hardLimit) : 100;
        const matched = result.matched.slice(0, cap);
        return {
          ok: true,
          query: raw,
          source: parsed.ast.source,
          matched,
          count: matched.length,
          total: result.matched.length,
          truncated: matched.length < result.matched.length,
          changed: result.changed,
          errors: result.errors,
        };
      },
    },
  },
};
