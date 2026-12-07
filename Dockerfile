# syntax=docker/dockerfile:1

# Container image for godot-dev-mcp.
#
# Glama builds this image and starts the server to inspect it (and so can you):
#   docker build -t godot-dev-mcp .
#   docker run -i --rm godot-dev-mcp          # speaks MCP over stdio
#
# No Godot binary is needed to start the server, to answer `initialize`, or to
# list the 34 tools: the engine is only spawned by tools that drive the editor
# or a running game, and those report a missing engine at call time. Mount your
# project and pass GODOT_PATH when you do want them to work.

FROM node:20-bookworm-slim AS build
WORKDIR /app

# Dependencies first: keeps the dependency layer cached across source edits.
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts

# Sources. `npm run build` compiles TypeScript and copies the bridge addon plus
# the GDScript helpers next to the compiled JS (scripts/build.js).
COPY src ./src
COPY scripts ./scripts
COPY addon ./addon
COPY tests ./tests
RUN npm run build

FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=build /app/build ./build

# The bridge binds to 127.0.0.1 inside the container; nothing listens publicly.
USER node
ENTRYPOINT ["node", "build/src/index.js"]
