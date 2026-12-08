# 跑有引力 · iOS IPA 构建仓

这是一个**只用来出 IPA** 的最小仓库：`app-rn/` 是 React Native 源码与 iOS 工程，
`.github/workflows/ios-build.yml` 在 GitHub 的 macOS runner 上编译，产出**未签名 IPA**。

## 三步出包

1. 在 GitHub 新建一个 **public** 仓库（private 的 macOS runner 按 10 倍分钟计费）。
2. 把本目录的全部文件传上去（GitHub Desktop：Add existing repository → 选这个文件夹 → Publish repository）。
3. 打开仓库的 **Actions** → 左侧 **ios-build** → **Run workflow**。

跑完后：

- **Artifacts** 里下载 `PyylApp-unsigned-ipa`；
- 打 `v1.0.0` 这种 tag 会自动发 Release，直链可以直接喂给签名工具。

## 侧载

未签名 IPA 不能直接装。用 **Sideloadly / AltStore / TrollStore**：

1. 把 `PyylApp-unsigned.ipa` 拖进 Sideloadly；
2. 登录你的 Apple ID，开始签名；
3. 安装到 iPhone；免费账号 7 天过期，到期重签。

## 注意

- Bundle ID：`club.pyyl.watchface`；iOS 15.1+。
- 新架构关闭（`RCT_NEW_ARCH_ENABLED=0`），与 Android 一致。
- iOS 上的 BLE 装表、WKWebView 引擎舱、文件目录仍是 `UNKNOWN`，第一次真机要逐项验证。
- 如果编译失败，把 Actions 里红色那一步的日志发我，我按报错改 Podfile / 工程。
