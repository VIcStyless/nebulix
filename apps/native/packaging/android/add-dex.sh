#!/usr/bin/env bash
# Adds the app's small Java part (app/android/java: the in-app website, WebPanel) to the APK that cargo-apk built,
# then aligns and signs it again with the same key.
#   add-dex.sh <apk> <keystore> <keystore password>     needs JDK 17+, ANDROID_HOME with platforms;android-35 and
#                                                       build-tools;35.0.0
set -euo pipefail
APK="$1"; KS="$2"; PASS="$3"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../../app/android/java"
BT="$ANDROID_HOME/build-tools/35.0.0"
JAR="$ANDROID_HOME/platforms/android-35/android.jar"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/classes" "$W/dex"
javac --release 11 -classpath "$JAR" -d "$W/classes" $(find "$SRC" -name '*.java')
"$BT/d8" --release --min-api 26 --lib "$JAR" --output "$W/dex" $(find "$W/classes" -name '*.class')
cp "$APK" "$W/in.apk"
(cd "$W/dex" && zip -q "$W/in.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$W/in.apk" "$W/aligned.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass "pass:$PASS" --out "$APK" "$W/aligned.apk"
"$BT/apksigner" verify "$APK"
unzip -l "$APK" | grep -q classes.dex && echo "classes.dex added to $APK"
