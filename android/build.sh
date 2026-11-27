#!/usr/bin/env bash
# Build and sign DuoCall.apk without Gradle.
#
# Requirements:
#   - JDK 17 (set JAVA_HOME, or javac on PATH)
#   - Android SDK with build-tools (aapt2, zipalign, apksigner) and platform 34
#     (set ANDROID_HOME or ANDROID_SDK_ROOT)
#   - zip
#
# This machine fallback: /opt/jdk17 and /opt/apk-tools (used automatically
# when JAVA_HOME / ANDROID_HOME are not set).
set -euo pipefail

# ---- project ----
PROJ="$(cd "$(dirname "$0")" && pwd)"
OUT="$PROJ/build"
KS="$PROJ/duocall.keystore"
KS_PASS="${DUOCALL_KS_PASS:-}"
if [ -z "$KS_PASS" ]; then
  echo "ERROR: set DUOCALL_KS_PASS (keystore password is not stored in this repo)." >&2
  exit 1
fi

# ---- JDK ----
JDK=""
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
  JDK="$JAVA_HOME/bin"
elif [ -x /opt/jdk17/bin/javac ]; then
  JDK=/opt/jdk17/bin
elif command -v javac >/dev/null 2>&1; then
  JDK="$(dirname "$(command -v javac)")"
else
  echo "ERROR: javac not found. Install JDK 17 and set JAVA_HOME." >&2
  exit 1
fi
export PATH="$JDK:$PATH"

# ---- Android SDK ----
SDK=""
for d in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" \
         /opt/apk-tools/extract/usr/lib/android-sdk \
         "$HOME/Android/Sdk" /usr/lib/android-sdk /opt/android-sdk; do
  if [ -n "$d" ] && [ -d "$d/build-tools" ]; then
    SDK="$d"
    break
  fi
done
if [ -z "$SDK" ]; then
  echo "ERROR: Android SDK not found. Install Android SDK and set ANDROID_HOME." >&2
  echo "       Needs build-tools (aapt2, zipalign, apksigner) and platforms/android-34." >&2
  exit 1
fi

# ---- build-tools (highest major version with aapt2) ----
BT=""
best=-1
for d in "$SDK"/build-tools/*; do
  [ -d "$d" ] || continue
  [ -x "$d/aapt2" ] || continue
  v="$(basename "$d")"
  major="${v%%.*}"
  case "$major" in
    ''|*[!0-9]*) major=0 ;;
  esac
  if [ "$major" -gt "$best" ]; then
    best="$major"
    BT="$d"
  fi
done
if [ -z "$BT" ] && [ -x /opt/apk-tools/extract/usr/lib/android-sdk/build-tools/debian/aapt2 ]; then
  BT=/opt/apk-tools/extract/usr/lib/android-sdk/build-tools/debian
fi
if [ -z "$BT" ] || [ ! -x "$BT/aapt2" ] || [ ! -x "$BT/zipalign" ]; then
  echo "ERROR: aapt2/zipalign not found. Install Android SDK build-tools." >&2
  exit 1
fi

# ---- android.jar (prefer API 34, then highest installed) ----
AJAR=""
for p in "$SDK/platforms/android-34/android.jar" "$SDK/platforms/android-35/android.jar"; do
  if [ -f "$p" ]; then
    AJAR="$p"
    break
  fi
done
if [ -z "$AJAR" ] && [ -d "$SDK/platforms" ]; then
  best=-1
  for p in "$SDK"/platforms/android-*/android.jar; do
    [ -f "$p" ] || continue
    v="$(basename "$(dirname "$p")")"
    v="${v#android-}"
    v="${v%%-*}"
    case "$v" in
      ''|*[!0-9]*) v=0 ;;
    esac
    if [ "$v" -gt "$best" ]; then
      best="$v"
      AJAR="$p"
    fi
  done
fi
if [ -z "$AJAR" ] && [ -f /opt/apk-tools/platform34/android-34-ext12/android.jar ]; then
  AJAR=/opt/apk-tools/platform34/android-34-ext12/android.jar
fi
if [ -z "$AJAR" ] || [ ! -f "$AJAR" ]; then
  echo "ERROR: android.jar not found. Install platform 34 (platforms/android-34)." >&2
  exit 1
fi

# ---- d8 ----
D8_CMD=()
if [ -x "$BT/d8" ]; then
  D8_CMD=("$BT/d8")
elif [ -f /opt/apk-tools/r8.jar ]; then
  D8_CMD=("$JDK/java" -cp /opt/apk-tools/r8.jar com.android.tools.r8.D8)
elif [ -f "$BT/lib/d8.jar" ]; then
  D8_CMD=("$JDK/java" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8)
elif command -v d8 >/dev/null 2>&1; then
  D8_CMD=("$(command -v d8)")
else
  echo "ERROR: d8 not found. Install Android SDK build-tools 34+ or provide r8.jar." >&2
  exit 1
fi

# ---- apksigner ----
SIGN_CMD=()
if [ -f /opt/apk-tools/extract/usr/share/java/apksigner-31.0.2.jar ]; then
  SIGN_CMD=("$JDK/java" -jar /opt/apk-tools/extract/usr/share/java/apksigner-31.0.2.jar)
elif [ -x "$BT/apksigner" ]; then
  SIGN_CMD=("$BT/apksigner")
elif [ -f "$BT/lib/apksigner.jar" ]; then
  SIGN_CMD=("$JDK/java" -jar "$BT/lib/apksigner.jar")
elif command -v apksigner >/dev/null 2>&1; then
  SIGN_CMD=("$(command -v apksigner)")
else
  echo "ERROR: apksigner not found. Install Android SDK build-tools." >&2
  exit 1
fi

command -v zip >/dev/null 2>&1 || { echo "ERROR: zip not found." >&2; exit 1; }

echo "JDK        : $JDK"
echo "SDK        : $SDK"
echo "Build-tools: $BT"
echo "android.jar: $AJAR"

rm -rf "$OUT"
mkdir -p "$OUT/classes"

echo "==> aapt2 compile resources"
"$BT/aapt2" compile --dir "$PROJ/res" -o "$OUT/res.zip"

echo "==> aapt2 link"
# -A bundles the offline web assets (www/ + vendor/) into the APK so the app
# is self-contained (Phase 1 native-first). Absent dir is harmless on older builds.
AAPT_ASSETS=()
if [ -d "$PROJ/assets" ]; then
  AAPT_ASSETS=(-A "$PROJ/assets")
fi
"$BT/aapt2" link \
  -o "$OUT/base.apk" \
  -I "$AJAR" \
  --manifest "$PROJ/AndroidManifest.xml" \
  -R "$OUT/res.zip" \
  "${AAPT_ASSETS[@]}" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --auto-add-overlay

echo "==> sources / telegram config"
rm -rf "$OUT/src"
cp -R "$PROJ/java" "$OUT/src"
TOKEN=""
CHAT=""
if [ -f "$PROJ/telegram.properties" ]; then
  TOKEN="$(grep -E '^TELEGRAM_BOT_TOKEN=' "$PROJ/telegram.properties" | head -1 | cut -d= -f2- | tr -d '\r')"
  CHAT="$(grep -E '^TELEGRAM_CHAT_ID=' "$PROJ/telegram.properties" | head -1 | cut -d= -f2- | tr -d '\r')"
fi
if [ -n "$TOKEN" ]; then
  sed -i "s|__TELEGRAM_BOT_TOKEN__|$TOKEN|g" "$OUT/src/com/duocall/app/TelegramConfig.java"
else
  echo "    Telegram: no token in android/telegram.properties (notifier disabled)"
fi
if [ -n "$CHAT" ]; then
  sed -i "s|__TELEGRAM_CHAT_ID__|$CHAT|g" "$OUT/src/com/duocall/app/TelegramConfig.java"
fi

# ---- Media3 / ExoPlayer dependencies (self-contained, no Gradle) ----
# AAR classes.jar + support jars are staged under /tmp/opencode by the build
# environment. They are bundled into the APK so playback works fully offline.
DEPS_CP="$(cat /tmp/opencode/media3-cp.txt 2>/dev/null || true)"
DEPS_LIST=()
if [ -n "$DEPS_CP" ]; then
  IFS=':' read -r -a _deps <<< "${DEPS_CP%:}"
  for d in "${_deps[@]}"; do
    [ -f "$d" ] && DEPS_LIST+=("$d")
  done
fi

echo "==> javac"
find "$OUT/src" -name "*.java" > "$OUT/sources.txt"
"$JDK/javac" -source 11 -target 11 -encoding UTF-8 -Xlint:-options \
  -classpath "$AJAR${DEPS_CP:+:$DEPS_CP}" -d "$OUT/classes" @"$OUT/sources.txt"

echo "==> d8 (multidex for Media3)"
find "$OUT/classes" -name "*.class" > "$OUT/classfiles.txt"
"${D8_CMD[@]}" --min-api 24 --lib "$AJAR" --output "$OUT" \
  @"$OUT/classfiles.txt" "${DEPS_LIST[@]}"

echo "==> pack classes.dex (all dex files)"
cd "$OUT"
for d in classes*.dex; do
  [ -f "$d" ] && zip -q -j base.apk "$d"
done

echo "==> zipalign"
"$BT/zipalign" -f -p 4 base.apk aligned.apk

echo "==> keystore"
if [ ! -f "$KS" ]; then
  "$JDK/keytool" -genkeypair \
    -keystore "$KS" -alias duocall -keyalg RSA -keysize 2048 -validity 10950 \
    -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -dname "CN=DuoCall, OU=Personal, O=DuoCall, L=India, C=IN" >/dev/null 2>&1
fi

echo "==> sign"
"${SIGN_CMD[@]}" sign \
  --ks "$KS" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --out "$PROJ/DuoCall.apk" aligned.apk

echo "==> verify"
"${SIGN_CMD[@]}" verify --print-certs "$PROJ/DuoCall.apk" | head -6

echo "APK ready: $PROJ/DuoCall.apk"
ls -la "$PROJ/DuoCall.apk"
