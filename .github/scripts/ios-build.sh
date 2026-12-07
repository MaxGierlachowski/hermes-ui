#!/usr/bin/env bash
# Builds the iPhone app from app/ios (run `npx expo prebuild --platform ios` first).
#
#   ios-build.sh check    unsigned Release build, only checks that the app compiles
#   ios-build.sh upload   signed archive, uploaded to App Store Connect for TestFlight
#
# upload needs APPLE_TEAM_ID, ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 (content of the .p8 file of an
# App Store Connect team key with the Admin role, so Xcode may create certificates and profiles itself).
# BUILD_NUMBER becomes CFBundleVersion and has to grow with every upload.
set -euo pipefail
cd "$(dirname "$0")/../../app/ios"

workspace=$(ls -d *.xcworkspace | head -1)
scheme=${workspace%.xcworkspace}
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${BUILD_NUMBER:-1}" "$scheme/Info.plist"
build=(-workspace "$workspace" -scheme "$scheme" -configuration Release -destination generic/platform=iOS -quiet)

if [ "${1:-check}" = check ]; then
  xcodebuild "${build[@]}" CODE_SIGNING_ALLOWED=NO build
  exit
fi

key="$RUNNER_TEMP/AuthKey_$ASC_KEY_ID.p8"
printf '%s\n' "$ASC_KEY_P8" > "$key"
auth=(-allowProvisioningUpdates -authenticationKeyPath "$key" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
archive="$RUNNER_TEMP/$scheme.xcarchive"

xcodebuild "${build[@]}" "${auth[@]}" -archivePath "$archive" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic archive

cat > "$RUNNER_TEMP/export.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
EOF

xcodebuild -exportArchive "${auth[@]}" -archivePath "$archive" -exportOptionsPlist "$RUNNER_TEMP/export.plist" -exportPath "$RUNNER_TEMP/export"
echo "Build $BUILD_NUMBER uploaded. It shows up in TestFlight once App Store Connect has processed it."
