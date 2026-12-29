#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=7adc29e5c5cb80d64ab99ef28e682cecfa71b4ef
source_dir=$(mktemp -d)
trap 'rm -rf "$source_dir"' EXIT
curl --fail --silent --show-error --location "https://codeload.github.com/pieper/SlicerLive/tar.gz/$revision" |
  tar -xz --strip-components=1 -C "$source_dir"
cp radiology/viewer.ts "$source_dir/render/demos/tcia-public-volume-viewer.ts"
cp file-types.js "$source_dir/render/demos/tcia-public-file-types.js"
cp radiology/metaimage.js "$source_dir/render/demos/tcia-public-metaimage.js"
cp "$source_dir/render/demos/theme.css" radiology/viewer.css
cp "$source_dir/LICENSE" radiology/LICENSE
npx --yes esbuild@0.25.11 "$source_dir/render/demos/tcia-public-volume-viewer.ts" \
  --bundle --format=esm --platform=browser --outfile=radiology/viewer.js
