#!/bin/sh
# Builds the remote's Docker image and pushes it to your registry as "latest".
#
#   ./deploy.sh
#
# Then on the homelab (next to compose.yaml):
#   docker compose pull && docker compose up -d

set -eu  # stop at the first error

# Run from the project folder, wherever the script is started from.
cd "$(dirname "$0")"

# Your registry comes from REGISTRY, or from a .env file (not committed), e.g.
#   REGISTRY=registry.example.com
[ -f .env ] && . ./.env
: "${REGISTRY:?Set REGISTRY (e.g. in .env) to your Docker registry, like registry.example.com}"
IMAGE="$REGISTRY/samsung-remote:latest"

echo "Building $IMAGE ..."
docker build -t "$IMAGE" .

echo "Pushing $IMAGE ..."
docker push "$IMAGE"

echo "Done! Now pull and restart it on the homelab (see the top of this script)."
