# 开发与验证

记录日期：2026-10-24。Islune 采用单用户、单份当前数据模型；pnpm workspace 只用于组织代码。各项实际结果见 [验收矩阵](docs/acceptance.md) 和 [进度记录](PROGRESS.md)。

## 环境

本机已安装 Node.js 24.21、pnpm 12.6.0、Rust 1.99.1、Visual Studio Community 2026 C++ 工具链和 Windows SDK，WebView2 为155.0.4283.62。`pnpm run doctor` 已通过。无需再次安装 MSVC。

Windows 构建 SQLCipher 需要 MSVC、Windows 原生 Perl 和 NASM。项目的 Cargo 和 Tauri 入口会自动加载 MSVC，并把子进程的 `TEMP` 和 `TMP` 指向 `.tools/windows-build/temp`。构建会静态编译 OpenSSL，并使用 NASM 生成支持硬件加速的汇编例程。安装与便携工具路径见 [Windows 构建与打包说明](docs/build-and-package.md)。

根目录 `.cargo/config.toml` 限制两个构建任务，debug/test 关闭调试符号，release 使用16个代码生成单元并关闭 LTO，避免 Wasmtime/AWS SDK 在16 GB机器上过量使用内存。锁文件必须提交，依赖安装使用 `--frozen-lockfile` / `--locked`。

开发时使用本地检查和构建。桌面发版 PR 及合并后的安装包草稿由 [GitHub Actions 发布流程](releases/README.md)处理，验收结果以各平台实际执行记录为准。

## UI 组件开发

主程序、官方插件和共享基础组件统一使用 HeroUI v3（`@heroui/react`、`@heroui/styles`），版本以 `packages/ui/package.json` 为准。宿主从 `@islune/ui` 使用共享封装或官方组件导出，插件通过 `@workspace/plugin-sdk/ui` 复用同一实现。Tiptap、Excalidraw、Recharts 和 React Grid Layout 继续承担专业内容交互。

新增或修改 UI 组件前，必须使用 HeroUI React MCP 查阅对应版本的官方文档和示例，核对组件结构、API、变体、状态及键盘和焦点行为，再进行实现。优先使用功能对应的官方组件；布局、颜色和尺寸遵循 [DESIGN.md](DESIGN.md)，具体选型及共享 API 见 [HeroUI 组件系统](docs/design-system/heroui.md)。

每个新插件页面上线前都要满足 [插件基础动效规范](docs/plugin-development/motion.md)。

## 安装与运行

```powershell
pnpm install --frozen-lockfile
pnpm run doctor
pnpm dev
```

`pnpm dev:web` 只提供 `http://127.0.0.1:1590` 界面预览；没有 Tauri 宿主的页面明确报告原生能力不可用，不提供模拟数据库。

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

Rust 默认86项已通过；另外6个真实 MinIO、2个编译插件及1个较慢的性能用例需要显式运行，9个ignored不能算作默认通过。这些显式入口在本轮也已实际执行通过。性能方法和实测数字见 [性能基线](docs/performance.md)。

## 真实插件

```powershell
./docs/plugin-development/install-tools.ps1
pnpm plugin build plugins/examples/focus-timer
pnpm plugin validate plugins/examples/focus-timer
pnpm plugin pack plugins/examples/focus-timer
node scripts/rust.mjs test -p islune compiled_focus_timer_ --locked -- --ignored --test-threads=1
```

工具脚本下载到 `.tools/`，校验官方发布 SHA-256，不更改系统 PATH。Focus Timer 的真实 WASM 安装、执行、贡献入口、后台完成、重启及撤权测试已通过。`src/plugin.d.ts` 必须声明全部导出；CLI 会拒绝声明与源码/Manifest 不一致的包。

## Windows 原生自动化

```powershell
./scripts/setup-native-driver.ps1
pnpm build:desktop --debug --no-bundle
pnpm test:desktop:windows
```

脚本固定 tauri-driver 2.1.0，读取本机 WebView2 版本，下载匹配的 Microsoft Edge Driver 并验证 Microsoft Authenticode 签名。工具只保存在 `.tools/`，不改系统浏览器或全局 PATH。也可通过 `TAURI_DRIVER`、`TAURI_NATIVE_DRIVER`、`ISLUNE_E2E_BINARY` 使用自己的工具。

每轮创建 `.test-runtime/native-*` 私有数据目录。测试运行普通 debug 应用，不增加测试 IPC/权限，不替换真实存储；截图及不含密钥的诊断保存在 `test-results/native/`。恢复密钥只在 WebView 内存中处理，自动化只取得 SHA-256 指纹。

WebView2 150及以上的管理员宿主会忽略环境变量中的调试参数。Windows 测试入口在普通权限下直接运行；管理员终端则下载并校验固定 gsudo2.6.1，仅用 `--integrity Medium` 降低测试子进程的权限。工具保存在 `.tools/`，不全局安装，不修改注册表或系统 WebView2 策略，也不向发行程序加入调试端口。普通用户终端仍可直接运行 `pnpm test:desktop`。[微软说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags)

## 本地 S3 联调

```powershell
./scripts/test-sync.ps1
```

脚本从固定 MinIO 官方源码提交构建，用校验过的 Go1.24.2 和独立 Python 环境，启动只监听 loopback 的隔离服务、建测试桶、执行全部三个 `minio_` 用例，最后停止自身创建的进程。无付费账号要求，不会停止端口上已有的未知服务。`-KeepRunning` 可供调试，之后使用 `-Action Stop`。

最终6项真实联调已通过，13.24秒；包括独立设备数据库双向加密日志、并发与删除冲突、重复接收、大附件去重、损坏密文、错误恢复密钥、远端备份及恢复旧快照后继续同步、1017对象分页、错误凭据/不可达网络队列保留，以及真实PUT成功回包丢失后的幂等重试。AWS 与七牛尚无实际账号验证，记录在 [Provider 矩阵](docs/sync/provider-validation.md)。

## 代码与数据边界

React 外壳位于 `apps/desktop/src`，Rust Core 位于 `apps/desktop/src-tauri/src/core`。Windows 发行包从 [Islune-plugins](https://github.com/mozhi-t/Islune-plugins) 取得五个签名插件包，安装到数据目录后加载各自的页面和小组件。浏览器和未配置插件包的桌面开发构建可继续使用旧版预览。插件页面在独立的浏览器源中运行，通过受控消息桥请求宿主能力，WASM 走绑定身份的 HostBridge。

将 `ISLUNE_OFFICIAL_PLUGIN_DIR` 指向包含全部五个官方插件的签名批次目录后执行 `pnpm build:desktop`。安装器携带清单所列的 `.islune-plugin`、`manifest.json` 和 `manifest.json.sig`。应用启动时验证签名并把插件装到数据目录。`pnpm dev` 同样读取该目录，默认使用 `dist/official-plugins`。`pnpm dev:web` 预览宿主界面。插件的界面测试在 `Islune-plugins` 中运行，宿主的原生装包验收可用 `pnpm test:desktop:windows -Spec tests/e2e/native/official-plugins.e2e.mjs`，该用例使用隔离数据目录。

业务修改、版本历史和同步日志在同一事务内提交。跨插件使用授权 Resource API，附件使用 Core API。插件不得获得 SQLite 连接、任意本机路径或主窗口 IPC。收集窗口仅允许受限的 `capture_create`。

运行数据包含 `user_data/workspace.db`、`attachments/`、`plugins/`、`sync/`、`backups/`、`cache/`。内部数据库文件名不对应产品中的工作空间。凭据和随机密钥进入操作系统安全存储。完整备份不含第三方可执行包，恢复后按需重装。

## 本地验证与提交

目前不需要远程 CI，已移除 `.github/workflows/` 下的自动检查和手动原生集成测试工作流。开发时按上方命令在本地执行所需检查、构建及集成测试。删除配置的提交推送到对应 GitHub 分支后，该分支不再触发这些工作流。

在现有 dev 分支开发，独立功能/修复完成后提交，提交消息只写中文标题。提交前检查暂存内容，排除工具、构建产物、运行数据库和凭据；保留源码、锁文件、迁移及必要夹具。

当前Windows自行打包流程、产物位置与常见问题见 [构建与打包说明](docs/build-and-package.md)。按用户要求，桌面构建和打包由用户手动执行；小范围组件或文档修改只运行相关检查。
