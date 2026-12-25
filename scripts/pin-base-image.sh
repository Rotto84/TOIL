#!/bin/sh
# Pins the Dockerfile's base image to an exact content digest, so a rebuild cannot silently pick up a changed image.
# Run on a machine with Docker and internet access:   ./scripts/pin-base-image.sh
# Dependabot (docker ecosystem) then opens pull requests when a newer digest is published.
set -eu
cd "$(dirname "$0")/.."
TAG=$(sed -n 's/^FROM \([^@ ]*\).*/\1/p' Dockerfile | head -n1)
[ -n "$TAG" ] || { echo "Could not find a FROM line" >&2; exit 1; }
docker pull -q "$TAG" >/dev/null
DIGEST=$(docker inspect --format '{{index .RepoDigests 0}}' "$TAG" | sed 's/.*@//')
case "$DIGEST" in sha256:*) ;; *) echo "Could not read a digest for $TAG" >&2; exit 1 ;; esac
sed -i "s#^FROM .*#FROM $TAG@$DIGEST#" Dockerfile
echo "Pinned: $TAG@$DIGEST"
