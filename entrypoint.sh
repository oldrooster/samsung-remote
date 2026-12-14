#!/bin/sh
# Starts as root only to make sure the mounted /data folder belongs to the app user (Docker creates
# a missing bind-mount folder as root), then drops to that user before running the server.
set -eu
if [ "$(id -u)" = 0 ]; then
  chown -R node:node "${DATA_DIR:-/data}"
  exec su-exec node "$@"
fi
exec "$@"
