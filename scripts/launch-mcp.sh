#!/bin/sh
set -eu
JLC_EDA_PLUGIN_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
exec "${JLC_EDA_NODE_PATH:-${CODEX_MCP_NODE_PATH:-node}}" "$JLC_EDA_PLUGIN_DIR/dist/server.mjs"
