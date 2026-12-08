# iOS IPA：怎么出包、怎么侧载

> 结论先说：**这台 Windows 机器不能编译 IPA**。iOS 的 `xcodebuild` 只在 macOS 上跑；
> `app-rn/scripts/ios-prepare.mjs` 也明确写了这一点。下面两条路都能出 IPA，选一条。

## 路线 A：GitHub Actions（不需要 Mac）

仓库已带 `.github/workflows/ios-ipa.yml`：

1. 把整个仓库推到 GitHub（public 最省 macOS runner 分钟数）；
2. Actions → `ios-ipa` → Run workflow；
3. 跑完在 Artifacts 下载 **`PyylApp-unsigned-ipa`**；
4. 用 Sideloadly / AltStore / TrollStore 签名安装。

打 `v*` tag 会自动发 Release，直链可直接喂给签名工具。

## 路线 B：本机 macOS

```bash
cd app-rn
npm install
cd ios && pod install
cd ..
bash scripts/build-ios-ipa.sh
```

产物：`app-rn/ios/build/PyylApp-unsigned.ipa`。

## 侧载注意

- **未签名 IPA 不能直接装**；必须用 Sideloadly / AltStore / TrollStore 写入你自己的证书与 provisioning profile。
- 免费 Apple ID 签名 **7 天过期**，到期重签；付费开发者账号可一年。
- iOS 最低 15.1（`IPHONEOS_DEPLOYMENT_TARGET = 15.1`）。
- Bundle ID 已改成 `club.pyyl.watchface`；和已装的其它 App 冲突时先卸载旧的。
- iOS 上的 **BLE 装表、WKWebView 引擎舱、文件目录** 仍是 `UNKNOWN`，第一次真机必须逐项验证。

## 和 ALink 的关系

ALink Apps+ 是 iOS 上的 Android 解释器，不是真 Android；本项目的 React Native 原生库、隐藏 WebView 引擎、BLE 在它上面大概率不可用。
如果只是想让 iPhone 用户「浏览市场 / 精选 / 排行榜 / 合集 / 作者 / 收藏」，优先做 PWA 或原生 iOS 壳；
「发送到手表」这条链路在 ALink 上基本不可能工作。
