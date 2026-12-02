#!/usr/bin/env bash
set -euo pipefail

directory=$1
code=$2
name=$3
app_id=$4
build_tools="$ANDROID_HOME/build-tools/36.0.0"
# Public signing certificate from the existing Chengdu release.
signer='099af9b7770219d2f0a5cf392b58b8709da92d27b429298d313e67451b741d22'

for mode in leanback mobile; do
  package=$app_id
  version_name=$name
  if [[ "$mode" == mobile ]]; then
    package="$package.mobile"
    version_name="$version_name-mobile"
  fi
  for abi in arm64_v8a armeabi_v7a; do
    apk="$directory/$mode-$abi.apk"
    signing=$("$build_tools/apksigner" verify --print-certs "$apk")
    grep -Fxq "Signer #1 certificate SHA-256 digest: $signer" <<< "$signing"
    badging=$("$build_tools/aapt" dump badging "$apk")
    grep -Fq "package: name='$package' versionCode='$code' versionName='$version_name'" <<< "$badging"
    grep -Fxq "native-code: '${abi//_/-}'" <<< "$badging"
    printf 'Verified %s (%s)\n' "$apk" "$code"
  done
done
