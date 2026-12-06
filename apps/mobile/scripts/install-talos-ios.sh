#!/usr/bin/env bash
set -euo pipefail

device="${1:?Pass your iPhone UDID from xcrun xctrace list devices}"
: "${T3CODE_IOS_TEAM_ID:?Set T3CODE_IOS_TEAM_ID to your Personal Team ID}"
if [[ ! "$T3CODE_IOS_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]; then
  printf '%s\n' "T3CODE_IOS_TEAM_ID must be 10 uppercase letters or digits." >&2
  exit 1
fi

export T3CODE_NATIVE_BRAND=talos APP_VARIANT=production T3CODE_IOS_PERSONAL_TEAM=1
export T3CODE_MOBILE_UPDATES_ENABLED=0 EXPO_NO_GIT_STATUS=1

expo prebuild --clean --platform ios --no-install
(cd ios && pod install)
xcodebuild -workspace ios/Talos.xcworkspace -scheme Talos -configuration Release \
  -destination "id=$device" -derivedDataPath ios/build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  CODE_SIGN_STYLE=Automatic "DEVELOPMENT_TEAM=$T3CODE_IOS_TEAM_ID" build
xcrun devicectl device install app --device "$device" ios/build/Build/Products/Release-iphoneos/Talos.app
