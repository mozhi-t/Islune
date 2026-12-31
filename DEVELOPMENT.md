# 开发与验证

本文介绍桌面端的开发环境、调试方法和测试命令。首次贡献请从[贡献指南](CONTRIBUTING.md)开始。

## 环境

安装 Node.js 24 或更高版本、pnpm 12.6.0 和 Rust stable，并通过 rustup 安装 rustfmt 和 Clippy。Windows 还需 Visual Studio 的“使用 C++ 的桌面开发”工作负载、Windows SDK 和 WebView2。

Windows 构建 SQLCipher 需要 MSVC、Windows 原生 Perl 和 NASM。项目的 Cargo 和 Tauri 入口会自动加载 MSVC，并把子进程的 `TEMP` 和 `TMP` 指向 `.tools/windows-build/temp`。构建会静态编译 OpenSSL，并使用 NASM 生成支持硬件加速的汇编例程。安装与便携工具路径见 [Windows 构建与打包说明](docs/build-and-package.md)。

根目录 `.cargo/config.toml` 限制两个构建任务，debug/test 关闭调试符号，release 使用16个代码生成单元并关闭 LTO，避免 Wasmtime/AWS SDK 在16 GB机器上过量使用内存。锁文件必须提交，依赖安装使用 `--frozen-lockfile` / `--locked`。

提交 PR 前按改动范围运行本地检查。桌面端发布流程见[桌面发行](releases/README.md)。

## UI 组件开发

主程序、官方插件和共享基础组件统一使用 HeroUI v3（`@heroui/react`、`@heroui/styles`），版本以 `packages/ui/package.json` 为准。宿主从 `@islune/ui` 使用共享封装或官方组件导出，插件通过 `@islune/plugin-sdk/ui` 复用同一实现。Tiptap、Excalidraw、Recharts 和 React Grid Layout 继续承担专业内容交互。

新增或修改 UI 组件前，必须使用 HeroUI React MCP 查阅对应版本的官方文档和示例，核对组件结构、API、变体、状态及键盘和焦点行为，再进行实现。优先使用功能对应的官方组件；布局、颜色和尺寸遵循 [DESIGN.md](DESIGN.md)，具体选型及共享 API 见 [HeroUI 组件系统](docs/design-system/heroui.md)。

每个新插件页面上线前都要满足 [插件基础动效规范](docs/plugin-development/motion.md)。

## 安装与运行

```powershell
pnpm install --frozen-lockfile
pnpm run doctor
pnpm dev
```

`pnpm dev:web` 只提供 `http://127.0.0.1:1590` 界面预览；没有 Tauri 宿主的页面明确报告原生能力不可用，不提供模拟数据库。

日常开发可以保持 `pnpm dev` 运行。前端改动由 Vite 热更新，Rust 改动由 Tauri 重新构建。Windows 下，`pnpm dev`、`pnpm test:rust` 和 `pnpm build:desktop --debug --no-bundle` 共用 `target/debug` 和静态链接的 SQLCipher、OpenSSL。首次切换到这套配置时需要重新编译一次。制作安装包时仍使用独立 DLL，建议使用默认的 release 构建，避免调试安装包切换同一目录里的链接方式。

首次打开时创建数据目录。开发版使用仓库根目录的 `data/`，安装版使用 `islune.exe` 旁边的 `data/`。Windows 全新安装默认使用 `%USERPROFILE%\Islune`，也可以选择其他当前用户可写的位置，例如 `D:\Apps\Islune`。在首次启动页面显式创建数据库后，数据会直接写入 SQLCipher 加密库。

外层 `data/` 下的 `user_data/` 存放本地数据库和加密安全快照。桌面端可在「隐私与数据安全」切换工作库格式。

开发验证时可以指定隔离目录：

```powershell
$env:ISLUNE_DATA_DIR = Join-Path (Get-Location) '.test-runtime/manual'
pnpm dev
```

目录覆盖只对 debug 生效，且必须是绝对路径。数据库、附件、WebView2 用户数据、日志和 `.window-state.json` 共用该目录，隔离启动使用独立数据。测试后执行 `Remove-Item Env:ISLUNE_DATA_DIR`。

主窗口默认在主显示器工作区居中，恢复上次尺寸和最大化状态。通用设置可分别控制位置、大小的恢复和窗口置顶。上次位置所在的显示器不可用时，窗口在主显示器居中。程序仍在托盘运行时，重新显示同一个窗口会保留当前位置。

Windows 的 GPU 硬件加速偏好存在程序控制目录的 `rendering.json` 中。WebView2 在进程启动时读取此设置，更改后需退出并重新启动 Islune。

## 检查

| 命令                                               | 范围                                                |
| -------------------------------------------------- | --------------------------------------------------- |
| `pnpm check`                                       | TypeScript、Vitest、前端生产构建                    |
| `pnpm format:check`                                | Prettier                                            |
| `pnpm format:rust`                                 | Rust 格式                                           |
| `node scripts/rust.mjs check --workspace --locked` | Rust 编译检查                                       |
| `pnpm lint:rust`                                   | 全目标 Clippy，warning 视为错误                     |
| `pnpm test:rust`                                   | Core 数据库、迁移、权限、加密、备份、资源与调度测试 |
| `pnpm test:e2e`                                    | Chromium 界面预览                                   |
| `pnpm test:desktop`                                | 真实桌面 IPC/SQLite/WebView2/系统 keyring           |
| `pnpm test:desktop:windows`                        | Windows 自动切换到普通完整性级别执行同一原生测试    |
| `pnpm bundle:desktop`                              | 为已构建的发行程序生成安装包                        |
| `pnpm build:desktop --debug --no-bundle`           | 包含生产前端的普通 debug 桌面程序                   |
| `pnpm build:desktop`                               | Windows NSIS 发行包                                 |

`scripts/rust.mjs` 和 `scripts/native.mjs` 自动把当前用户 Cargo 目录加入子进程 PATH。直接运行 cargo 时使用已配置好原生工具的 Visual Studio Developer PowerShell。`pnpm run doctor` 会检查原生工具，须显式加 run 以调用项目脚本。

Rust 默认跳过标有 `#[ignore]` 的测试。插件、同步和性能测试的运行方式见下文和[性能基线](docs/performance.md)。

## 验证数据库升级

参见[核心迁移规范](docs/database/migrations.md)和[插件数据迁移](docs/plugin-development/migrations.md)。运行 `node scripts/check-migration-history.mjs <目标分支提交>` 核对已发布历史，再运行 `pnpm test:rust`。在完整 Git 检出中运行 `pnpm test:database:beta`，可在临时目录编译 `v0.1.1-beta.2`，使用当时的客户端写入数据，验证直接升级和旧库恢复。验证官方插件时，请完整检出含新版 SDK 的插件仓库。测试会读取各次提交的历史结构，验证保留数据后重装及跨设备回放。先在插件仓库执行 `pnpm build`，回到主仓库执行以下命令。将路径改为本机检出的目录。

```powershell
pnpm test:database:plugins ../IsluneOther/Islune-plugins
$env:ISLUNE_TEST_PLUGINS = (Resolve-Path '../IsluneOther/Islune-plugins/plugins/official').Path
pnpm test:database:beta
```

### Android 原生数据库回归

按[移动端开发说明](apps/mobile/README.md)设置 Android SDK、NDK、Rust 目标和编译环境，启动独立测试模拟器。用 `adb devices` 确认序列号后执行 `pnpm test:database:android emulator-5554`，替换为测试模拟器的序列号。脚本选择 x86_64 或 arm64 目标，编译共享 Rust 测试，在独立临时目录中运行数据库和备份用例。它不安装客户端，也不读取应用数据。桌面端的云端存储源切换和开发者模式仍在桌面测试中验证。

需要在同一模拟器加载五个已构建的官方 WASM、验证 Windows 版 beta.2 归档或运行一万条笔记基准时，可分别运行以下命令。生成旧版样本需要本机桌面构建环境。不要连接个人设备。

```powershell
pnpm test:database:plugins ../IsluneOther/Islune-plugins emulator-5554
$env:ISLUNE_TEST_PLUGINS = (Resolve-Path '../IsluneOther/Islune-plugins/plugins/official').Path
pnpm test:database:beta emulator-5554
pnpm test:database:android emulator-5554 performance
```

## 构建和测试示例插件

```powershell
./docs/plugin-development/install-tools.ps1
pnpm plugin build plugins/examples/focus-timer
pnpm plugin validate plugins/examples/focus-timer
pnpm plugin pack plugins/examples/focus-timer
node scripts/rust.mjs test -p islune compiled_focus_timer_ --locked -- --ignored --test-threads=1
```

工具脚本下载到 `.tools/`，校验官方发布 SHA-256，不更改系统 PATH。这些测试覆盖示例插件的安装、执行、后台任务、重启和撤权。`src/plugin.d.ts` 必须声明全部导出；CLI 会拒绝声明与源码/Manifest 不一致的包。

## 桌面首次设置与新手教程

在「设置 → 关于 → 开发者选项」开启开发者模式，进入「界面测试」。点击「预演引导」可从欢迎页开始，在添加存储源时选择空存储桶或已有数据，也可以直接预演从原设备快速配置。预演使用演示凭据和模拟的插件下载。点击「预演教程」可以直接开始实操。退出预演后会回到原页面。

1. 点击侧栏的主页图标，再按提示点铅笔、展开编辑工具并点加号。组件库优先展示可用的插件组件，没有插件时可以用系统组件练习。
2. 选中一张卡片，拖动或缩放后右键点击它，选择「替换小组件」并换一张卡片。如果选了「自定义文本」，则按提示修改文字。最后右键删除或拖到窗口底部的垃圾桶。键盘用户可用 Shift + F10 打开菜单，用 Delete 删除。
3. 收起编辑工具后，打开搜索并输入「设置」。关闭搜索，打开通知中心，点击「未读」。确认弹窗内的提示和高亮框跟随操作，消息状态保持不变。按 Esc 关闭当前弹窗或菜单，继续练习。没有弹窗或菜单时，按 Esc 退出教程。
4. 在设置里搜索「备份」，从候选项或全部结果中选一项，确认教程框住了对应设置。进入「插件管理」后点击「浏览」，在独立窗口切换插件来源、试用搜索。关闭插件市场窗口，回到设置继续。
5. 练习只操作临时布局，不写入主页和撤销历史。可以返回上一步或中途跳过，再检查原布局。最后的完成卡片应居中，背景不再有高亮框。隐藏主页时从搜索开始，在设置页面结束。

只有新建数据库或在新设备上配对时才写入未完成标记和当前步骤。旧数据库没有标记时按已使用处理。真实建库、窗口切换和重启可用下方调试版及独立测试目录验证，切勿删除日常使用的数据库或根秘钥来触发引导。

```powershell
pnpm test:e2e onboarding.spec.ts root-key-unlock.spec.ts
pnpm build:desktop --debug --no-bundle
pnpm test:desktop:windows -Spec tests/e2e/native/onboarding.e2e.mjs
pnpm test:desktop:windows -Spec tests/e2e/native/window-chrome.e2e.mjs --mochaOpts.grep=onboarding
./scripts/test-sync.ps1 -Action Onboarding
```

窗口用例会在预演欢迎页拖动窗口，对比前后坐标和尺寸，再点击「下一步」并退出预演。测试优先使用 PowerShell 7 在进程内编译窗口探针，未安装时使用 Windows PowerShell。

Windows 引导用例默认不勾选插件。若需验证真实下载，可在运行 `onboarding.e2e.mjs` 前将当前终端的 `ISLUNE_TEST_ONBOARDING_INSTALL` 设为 `1`，测试会在独立空库中安装官方目录里的第一个可用插件并重启检查。存储源用例使用 `test-sync.ps1` 生成的独立 MinIO 空桶。

真实预装使用插件市场的签名校验和兼容性检查。发布清单、官方目录和插件包内的清单需要声明一致的 `systemVersion`。若没有兼容的官方插件，用户可以先完成设置，已同步的数据会保留。来自第三方插件的数据需要另行安装对应插件后才能使用。

## Windows 原生自动化

```powershell
./scripts/setup-native-driver.ps1
pnpm build:desktop --debug --no-bundle
pnpm test:desktop:windows
```

脚本固定 tauri-driver 2.1.0，读取本机 WebView2 版本，下载匹配的 Microsoft Edge Driver 并验证 Microsoft Authenticode 签名。工具只保存在 `.tools/`，不改系统浏览器或全局 PATH。也可通过 `TAURI_DRIVER`、`TAURI_NATIVE_DRIVER`、`ISLUNE_E2E_BINARY` 使用自己的工具。

每轮创建 `.test-runtime/native-*` 私有数据目录。测试运行普通 debug 应用，不增加测试 IPC 或权限，使用真实存储。截图及不含根秘钥的诊断保存在 `test-results/native/`。根秘钥只在应用内处理，自动化只取得校验结果或 SHA-256 指纹。

单独验证保护口令、备份恢复和重启后的根秘钥时，先按上文构建 `focus-timer` 示例插件，再运行 `pnpm test:desktop:windows -Spec tests/e2e/native/backup.e2e.mjs`。该测试使用独立的示例插件数据表和附件，无需安装官方插件。

WebView2 150及以上的管理员宿主会忽略环境变量中的调试参数。Windows 测试入口在普通权限下直接运行；管理员终端则下载并校验固定 gsudo2.6.1，仅用 `--integrity Medium` 降低测试子进程的权限。工具保存在 `.tools/`，不全局安装，不修改注册表或系统 WebView2 策略，也不向发行程序加入调试端口。普通用户终端仍可直接运行 `pnpm test:desktop`。[微软说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags)

## 本地 S3 联调

```powershell
./scripts/test-sync.ps1
```

脚本从固定 MinIO 官方源码提交构建，用校验过的 Go1.24.2 和独立 Python 环境，启动只监听 loopback 的隔离服务、建测试桶、执行 `minio_` 用例，最后停止自身创建的进程。无付费账号要求，不会停止端口上已有的未知服务。`-KeepRunning` 可供调试，之后使用 `-Action Stop`。

同步测试覆盖加密日志、冲突处理、插件专属文件夹授权和按需下载、附件去重、备份恢复以及网络中断后的重试。各存储服务的验证范围见[兼容性矩阵](docs/sync/provider-validation.md)。

## 代码与数据边界

React 外壳位于 `apps/desktop/src`，Rust Core 位于 `apps/desktop/src-tauri/src/core`。主程序按安装清单加载插件页面和小组件。插件页面在独立的浏览器源中运行，通过受控消息桥请求宿主能力，WASM 走绑定身份的 HostBridge。

`pnpm build:desktop` 和 `pnpm dev` 均不需要插件仓库、签名清单或插件包。`pnpm dev:web` 预览宿主界面。插件界面测试在插件仓库中运行。正式使用时可从插件市场按需获取签名目录，确认权限后安装。验证本地签名目录时，仅在调试测试进程中将 `ISLUNE_PLUGIN_CATALOG_DIR` 指向含签名清单和兼容当前协议的插件包目录，运行 `pnpm test:desktop:windows -Spec tests/e2e/native/official-plugins.e2e.mjs`。该用例使用隔离数据目录。

业务修改、版本历史和同步日志在同一事务内提交。跨插件使用授权 Resource API，附件使用 Core API。插件不得获得 SQLite 连接、任意本机路径或主窗口 IPC。收集窗口通过 `capture_targets` 读取目标 ID 和名称，通过受限的 `capture_create` 将文本交给目标插件。

运行数据包含 `user_data/workspace.db`、`attachments/`、`plugins/`、`plugin-data/`、`sync/`、`backups/`、`cache/`。凭据和随机密钥进入操作系统安全存储。完整备份不含插件可执行包和[插件专属文件](docs/user-guide/sync.md#插件文件同步)。恢复保留本机的版本、安装凭据、启停状态和授权。新设备上需重新安装插件后再访问数据。

## 提交改动

从 `dev` 创建工作分支，提交前检查暂存内容并排除运行数据、凭据和构建产物。按[提交规范](GIT_COMMIT_CONVENTION.zh-CN.md)使用 `type(scope): 中文描述` 格式的标题和中文正文，在 PR 中说明测试结果。
