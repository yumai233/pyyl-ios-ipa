#!/usr/bin/env bash
# 在 macOS 上出「未签名 IPA」。Windows 不能跑 xcodebuild；用 GitHub Actions 也可以（.github/workflows/ios-ipa.yml）。
set -euo pipefail
cd "$(dirname "$0")/../ios"

pod install

echo "export NODE_BINARY=$(command -v node)" > .xcode.env.local
export NODE_OPTIONS="--max-old-space-size=4096"

xcodebuild \
  -workspace PyylApp.xcworkspace \
  -scheme PyylApp \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGN_ENTITLEMENTS="" \
  build

rm -rf build/Payload build/PyylApp-unsigned.ipa
mkdir -p build/Payload
cp -R build/Build/Products/Release-iphoneos/PyylApp.app build/Payload/
cd build
zip -qry PyylApp-unsigned.ipa Payload
echo "IPA: $(pwd)/PyylApp-unsigned.ipa"
echo "用 Sideloadly / AltStore / TrollStore 签名后再装。"
