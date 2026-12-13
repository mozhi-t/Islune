# 桌面发行

[发布页样例](RELEASE.example.md)展示 Beta 版的标题、发布日期，以及简体中文和英语的更新说明与下载表格。[清单样例](v1.5.4-beta.1-example/manifest.json)展示发布附件的完整结构，其中的日期、下载链接、大小、哈希和签名仅用于审阅格式。

## 版本号

由开发者确定下一个正式版的版本号。比如当前正式版是 `v1.5.3`，下一个正式版目标为 `v1.5.4`，就从 `v1.5.4-beta.1` 开始测试。同一目标继续测试时递增 Beta 序号，正式发布时使用 `v1.5.4`。

| Git tag、发布目录、清单 `version`、Release 标题和应用显示 | 清单 `beta` |
| --------------------------------------------------------- | ----------- |
| `v1.5.4-beta.1`                                           | `true`      |
| `v1.5.4-beta.2`                                           | `true`      |
| `v1.5.4`                                                  | `false`     |

更新器按 SemVer 比较版本。Beta 序号按数字排序，`beta.10` 高于 `beta.2`，同一目标的正式版高于所有 Beta。正式版渠道仅接收正式发布，Beta 渠道接收两个渠道中版本最高的可用更新。

## 准备版本

1. 用已验证的桌面源码准备发版分支。正式版建立 `releases/vX.Y.Z/manifest.json`，Beta 建立 `releases/vX.Y.Z-beta.N/manifest.json`。MSI 要求主版本号和次版本号最大为 255，补丁号最大为 65535。
2. 从样例复制清单，填写 `version`、`beta` 和 `releaseDate`。`version` 与 Git tag 完全相同，包含前缀 `v`。日期使用 `YYYY-MM-DD`，填写拟公开发布的日期。将更新说明分别写入 `changes["zh-CN"]` 和 `changes.en`。每种语言均保留 `added`、`fixed`、`other` 三个数组，每条变更占一行。提交前把 `installers` 设为空数组，GitHub Actions 会使用实际安装包信息填充附件版清单。
3. 提交清单，给发版分支当前提交打上同名 Git tag，再推送分支及 tag。正式版 PR 标题使用 `repo(releases): vX.Y.Z`，测试版使用 `repo(releases): vX.Y.Z-beta.N`。为确保 tag 对应本次 PR，分支应先同步到最新的 `main`。
4. `main` 要求通过 `Release PR` 检查、禁止管理员直接绕过保护。合并时，可用 GitHub 的合并、压缩或变基方式，CI 会核对合并结果与 tag 的文件内容完全相同。PR 更新后，旧 tag 无法验证新的提交，请在合并前让 tag 与发版分支最终提交一致。
5. 合并后，GitHub Actions 打包 Windows x64、ARM64 和 x86（32 位）的 EXE 与 MSI，Linux x64 和 ARM64 的 AppImage、DEB 与 RPM，以及 macOS Apple 芯片和 Intel 的 DMG。下载表优先链接到「安装器」，所有包及各自的 `.sig`、`manifest.json` 和 `manifest.json.sig` 一起作为草稿附件上传。
6. 核对草稿显示的日期和下载附件后，手动在 GitHub Release 页面发布。Beta 草稿在 GitHub 标记为预发行，启用 Beta 的客户端同时接收正式版。Islune 启动后只显示与当前软件界面语言对应的更新说明。

## GitHub Actions 配置

- `desktop-release` 环境只开放给 `main`。其中的 `ISLUNE_RELEASE_SIGNING_KEY` 是 Base64 编码的 Ed25519 PKCS#8 私钥。[更新器源码](../apps/desktop/src-tauri/src/desktop_updates/feed.rs)里的公钥常量会编译进桌面程序，CI 也从该常量读取公钥。
- CI 对待上传的实际安装包逐个计算 SHA-256，用私钥签名摘要的 32 字节，并签名完整发布清单。清单中的 `signature` 和安装包的 `.sig` 记录同一个 Base64 编码的签名，可公开验证。上传前，CI 重新计算包体摘要并用公钥核验全部签名。应用下载后执行同样的校验。
- 当前安装包采用独立的 Ed25519 签名。Windows Authenticode、macOS Developer ID 签名及公证需要相应的平台证书与配置。
- 仓库变量 `ISLUNE_OFFICIAL_PLUGIN_TAG` 应指向 `mozhi-t/Islune-plugins` 中已发布的签名插件批次。桌面打包会核验清单签名、官方插件表和五个安装包的大小与 SHA-256。官方表的 `minimumHostVersion` 决定插件支持的最低桌面版本，`0.0.0` 表示兼容所有版本。
- CI 移除清单 `version` 的 `v` 前缀后，将完整 SemVer 注入主程序与自定义安装器的 Tauri 配置。Beta 的 MSI 和 macOS 系统元数据使用目标版的数字版本，DEB 使用 `X.Y.Z~beta.N`，RPM 使用 `X.Y.Z-0.beta.N`。应用内部使用完整版本排序，默认升级入口是各平台的自定义安装器。

本轮的实际草稿发布测试和软件升级联调在发布文案与测试版版本号确认后进行。
