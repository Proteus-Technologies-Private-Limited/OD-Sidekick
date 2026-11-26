#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# Build the OpenDraft apps with the Sidekick compiled in.
#
#   scripts/build-app.sh desktop            # macOS/Windows/Linux app, unsigned
#   scripts/build-app.sh android [--install] # debug APK (aarch64); --install puts it on the running emulator
#   scripts/build-app.sh ios-sim [device]   # debug build on an iOS simulator
#
# Nothing here copies core's build tooling. Each target runs core's own Tauri
# build with OPENDRAFT_PLUGINS pointing at src/register.ts, which core's Vite
# config compiles in (core: frontend/vite.plugins.ts). Core is the ./core link
# (npm run link-core), or OPENDRAFT_CORE.
#
# desktop builds a separate app — "OpenDraft Sidekick", identifier
# com.proteus.opendraft.sidekick — so it keeps its own library and never
# touches an installed OpenDraft.
#
# android and ios-sim keep core's identifier (com.proteus.opendraft): the
# generated mobile projects, Kotlin sources and provisioning are all tied to
# it. Installing replaces the OpenDraft debug build on that emulator or
# simulator; its scripts are kept. Reinstall core's own build to go back.
#
# Rust output goes to CARGO_TARGET_DIR (default: build/cargo-target here).
# A first build compiles everything and needs several GB of disk.
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
TARGET="${1:-}"
shift || true

fail() { echo "build-app: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

if [[ -n "${OPENDRAFT_CORE:-}" ]]; then
  CORE="$(cd "$ROOT" && cd "$OPENDRAFT_CORE" && pwd -P)"
elif [[ -e "$ROOT/core" ]]; then
  CORE="$(cd "$ROOT/core" && pwd -P)"
else
  CORE="$(cd "$ROOT/../OpenDraft" 2>/dev/null && pwd -P)" || fail "no OpenDraft core: run npm run link-core [path]"
fi
TAURI="$CORE/frontend/node_modules/.bin/tauri"
[[ -x "$TAURI" ]] || fail "core's Tauri CLI is missing at $TAURI (run npm install in $CORE/frontend)"
[[ -f "$CORE/frontend/vite.plugins.ts" ]] || fail "this OpenDraft core cannot build plugins in (no frontend/vite.plugins.ts); update core"

export OPENDRAFT_PLUGINS="$ROOT/src/register.ts"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/build/cargo-target}"
mkdir -p "$CARGO_TARGET_DIR"

echo "Core:     $CORE"
echo "Plugin:   $OPENDRAFT_PLUGINS"
echo "Rust out: $CARGO_TARGET_DIR"

case "$TARGET" in
  desktop)
    step "Building the web app with the Sidekick"
    npm --prefix "$ROOT" run build
    # The Sidekick's own dist, so core's frontend/dist is left alone.
    CONFIG=$(printf '{"identifier":"com.proteus.opendraft.sidekick","productName":"OpenDraft Sidekick","build":{"beforeBuildCommand":"","frontendDist":"%s"}}' "$ROOT/dist")
    step "Building the desktop app"
    BUNDLES=()
    [[ "$(uname)" == "Darwin" ]] && BUNDLES=(--bundles app)
    (cd "$CORE" && APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}" "$TAURI" build "${BUNDLES[@]}" --config "$CONFIG")
    step "Done"
    find "$CARGO_TARGET_DIR/release/bundle" -maxdepth 2 -name "OpenDraft Sidekick*" -print 2>/dev/null || true
    ;;

  android)
    INSTALL=false
    [[ "${1:-}" == "--install" ]] && INSTALL=true
    [[ -d "$CORE/src-tauri/gen/android" ]] || fail "core has no generated Android project. Prepare it as core's release workflow does (tauri android init, then copy src-tauri/android-src), see core's CLAUDE.md → Android Build."
    export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
    [[ -d "$ANDROID_HOME/ndk" ]] || fail "no Android NDK under $ANDROID_HOME/ndk"
    export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/$(ls "$ANDROID_HOME/ndk" | sort -V | tail -1)}"
    export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
    # Gradle runs `node tauri` from src-tauri/ and resolves modules from the root.
    [[ -e "$CORE/node_modules" ]] || ln -s frontend/node_modules "$CORE/node_modules"
    [[ -e "$CORE/src-tauri/tauri.js" ]] || ln -s ../frontend/node_modules/@tauri-apps/cli/tauri.js "$CORE/src-tauri/tauri.js"
    step "Building the Android debug APK (core's beforeBuildCommand builds the web app with the Sidekick)"
    (cd "$CORE" && "$TAURI" android build --apk --target aarch64 --debug)
    APK="$CORE/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk"
    [[ -f "$APK" ]] || fail "the build finished but $APK is missing"
    echo "APK: $APK"
    if $INSTALL; then
      ADB="$ANDROID_HOME/platform-tools/adb"
      step "Installing on the running emulator"
      "$ADB" install -r "$APK"
      "$ADB" shell am start -n com.proteus.opendraft/.MainActivity
    fi
    ;;

  ios-sim)
    [[ -x "$CORE/build-ios-device.sh" ]] || fail "core's build-ios-device.sh is missing"
    # Xcode 27's SwiftPM builds Tauri's Swift package for macOS unless told to
    # use its native build system — the same shim core's release workflow uses.
    XCODE_MAJOR="$(xcodebuild -version 2>/dev/null | awk 'NR==1 {split($2, v, "."); print v[1]}')"
    if [[ "${XCODE_MAJOR:-0}" -ge 27 ]]; then
      SHIM="$ROOT/build/swift-native"
      mkdir -p "$SHIM"
      printf '#!/bin/bash\nif [ "${1:-}" = "build" ]; then shift; exec /usr/bin/swift build --build-system native "$@"; fi\nexec /usr/bin/swift "$@"\n' > "$SHIM/swift"
      chmod +x "$SHIM/swift"
      export PATH="$SHIM:$PATH"
      echo "Xcode $XCODE_MAJOR: using SwiftPM's native build system"
    fi
    step "Building for the iOS simulator with core's script (it builds the web app with the Sidekick)"
    (cd "$CORE" && ./build-ios-device.sh --sim ${1:+"$1"})
    ;;

  *)
    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
