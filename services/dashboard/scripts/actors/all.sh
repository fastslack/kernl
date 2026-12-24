#!/bin/bash
# Sculpts the whole cast, a few at a time.
cd "$(dirname "$0")/../.." && grep -oE 'look\("[a-z0-9-]+"' scripts/actors/looks.ts | cut -d'"' -f2 | xargs -P 6 -n 2 bun scripts/actors/build.ts
