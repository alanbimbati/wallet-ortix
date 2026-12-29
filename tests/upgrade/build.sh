#!/bin/sh -e
# Test APK of the current tree with hook.ts inside: build.sh OUT.apk. index.js is put back at the end.
cd "$(dirname "$0")/../.."
trap 'git checkout -q index.js' EXIT
git diff --quiet index.js
echo "import './tests/upgrade/hook';" >> index.js
(cd android && ./gradlew $GRADLE_ARGS :app:assembleRelease -x lint --max-workers=4 -PreactNativeArchitectures=x86_64)
cp android/app/build/outputs/apk/release/app-release.apk "$1"
