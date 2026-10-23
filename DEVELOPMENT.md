# 开发与验证

记录日期：2026-10-24。工程已进入实现后的整合阶段，尚未完成桌面交付验收。[PROGRESS.md](PROGRESS.md) 记录阶段进度，[验收矩阵](docs/acceptance.md) 记录需求与证据。

## 环境

| 项目        | 要求与当前状态                                                   |
| ----------- | ---------------------------------------------------------------- |
| Node.js     | 24+                                                              |
| pnpm        | 12.6.0，以根 `packageManager` 为准                               |
| Rust        | edition 2024，仓库使用 stable；本机已安装 1.99.1                 |
| Windows     | MSVC C++ Build Tools、Windows SDK、WebView2；当前缺少 `link.exe` |
| Linux/macOS | CI 配有构建任务，但尚未执行，不能视为平台兼容验收通过            |
| 插件编译    | Extism JS PDK、Binaryen；与宿主 Rust 编译工具链独立              |

Windows 在 Visual Studio Build Tools 安装器中选择“使用 C++ 的桌面开发”，包含 MSVC 和 Windows SDK。仓库提供 `scripts/setup-windows.ps1` 作为人工安装入口；脚本存在不表示安装已完成。安装后重新打开终端，运行 `pnpm run doctor`，必要时使用 Developer PowerShell。

本机 `cargo check` 曾在依赖构建阶段因找不到 `link.exe` 失败，尚未到达可确认应用 Rust 类型正确的阶段。`rustfmt` 通过只说明语法可以解析、格式符合要求，不代表 `cargo check`、Clippy 或测试通过。不需要反复执行相同的失败编译；应在工具链补齐后继续。

## 安装与启动

在仓库根目录执行：

```powershell
pnpm install --frozen-lockfile
pnpm dev:web
```

界面预览使用 `http://127.0.0.1:1420`。没有 Tauri 宿主时，真实数据库、文件、插件和同步操作会报告原生能力不可用；预览不会写入虚构个人数据。

具备原生工具链后：

```powershell
pnpm run doctor
pnpm dev
```

开发运行仍使用真实数据库。测试时使用隔离数据目录，避免把个人日常数据当成测试夹具：

```powershell
$env:ISLUNE_DATA_DIR = Join-Path (Get-Location) '.test-runtime/manual'
pnpm dev
```

目录覆盖只用于 debug 构建，路径必须是绝对路径；release 构建使用操作系统应用数据目录。测试结束可在当前终端执行 `Remove-Item Env:ISLUNE_DATA_DIR` 取消覆盖。不要手动复制运行中的 SQLite 文件来替代一致性备份。

## 常用命令

| 命令                                                             | 用途                                  |
| ---------------------------------------------------------------- | ------------------------------------- |
| `pnpm typecheck`                                                 | 各 TypeScript 包的类型检查            |
| `pnpm test`                                                      | Vitest 逻辑与契约检查                 |
| `pnpm build`                                                     | 前端生产构建，不生成桌面可执行文件    |
| `pnpm check`                                                     | 顺序执行类型检查、Vitest、前端构建    |
| `pnpm test:e2e`                                                  | Chromium 界面预览测试                 |
| `cargo fmt --all -- --check`                                     | Rust 格式检查                         |
| `cargo check --workspace --locked`                               | Rust 类型及依赖检查                   |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | Rust 静态检查                         |
| `pnpm test:rust`                                                 | Rust 单元与 Core 集成测试             |
| `pnpm test:desktop`                                              | tauri-driver 原生 UI 测试             |
| `pnpm build:desktop`                                             | 桌面发行构建；当前目标为 Windows NSIS |

本轮最终 `pnpm check` 全量通过：TypeScript 类型检查、10个文件中的35项 Vitest、Vite生产构建；Chromium浏览器测试6/6通过，新增覆盖五个官方页面及设置路由无pageerror。Vite仍报告 Excalidraw 相关 chunk 体积较大，尚未完成原生性能基线。原生测试从未在本机成功执行；测试源码中已有数据库授权、迁移、插件安装回滚、加解密、备份、转换与调度用例，不能据此写成“测试通过”。

另外实际通过 `cargo generate-lockfile --offline`、`cargo fmt --all -- --check` 和 `scripts/native.mjs dev --help`。锁文件生成与格式检查不编译应用；启动脚本帮助输出只验证CLI路径可用，不代表桌面应用已启动。

## 代码边界

`apps/desktop/src` 是 React 应用外壳、Core Dashboard 和五个官方业务页面。第三方代码不得进入主 React 上下文。`apps/desktop/src-tauri/src/core` 分为 database、plugin、services、sync；Tauri commands 负责身份和能力边界并调用服务。

业务写入走 Database API，表所有权、业务变更和同步日志必须保持同事务。跨插件使用 Resource API；附件使用 Core Attachment API；WASM 通过绑定身份的 HostBridge 请求能力。禁止向第三方提供 SQLite 连接、原生任意路径访问或主窗口高权限 IPC。

运行数据由 Tauri 应用数据目录管理，主要包括 `data/workspace.db`、`attachments`、`plugins`、`sync`、`backups`、`cache`。S3 凭据与随机数据密钥写系统安全凭据存储，不允许加入 SQLite、日志或 Git。加密备份不包含第三方插件二进制包，恢复后按需要重新安装匹配插件。

## 插件示例

工具安装、校验和及协议见 [插件开发指南](docs/plugin-development/getting-started.md)。项目根目录可运行：

```powershell
pnpm plugin build plugins/examples/focus-timer
pnpm plugin validate plugins/examples/focus-timer
pnpm plugin pack plugins/examples/focus-timer
```

本轮已实际编译 Focus Timer WASM 并生成安装包，也验证了 CLI 新建项目不会覆盖既有目录。编译 WASM 和生成包成功，与原生宿主能安装、执行、按时通知是不同验收项。需要在原生环境继续运行：

```powershell
cargo test -p islune compiled_focus_timer_runs_without_recompiling_host --locked -- --ignored
```

## 原生 UI 与本地 S3

原生 UI 的工具与驱动配置见 [tests/e2e/README.md](tests/e2e/README.md)。先安装 tauri-driver 与匹配的系统 WebDriver，再构建普通 debug 应用：

```powershell
cargo install tauri-driver --locked
pnpm --filter @islune/desktop tauri build --debug --no-bundle
pnpm test:desktop
```

该入口创建独立测试数据目录，验证真实 UI 写入、重启读取和插件停用后保留数据；目前未运行。还需补充或执行原生 ACL 越权、恶意包、运行超时、进程崩溃与权限撤销场景。

MinIO 使用独立本地服务和专用 Bucket，不依赖付费账号。配置四个环境变量后运行真实集成用例：

```powershell
$env:ISLUNE_TEST_S3_ENDPOINT = 'http://127.0.0.1:9000'
$env:ISLUNE_TEST_S3_BUCKET = 'islune-test'
$env:ISLUNE_TEST_S3_ACCESS_KEY = '<local-test-access>'
$env:ISLUNE_TEST_S3_SECRET_KEY = '<local-test-secret>'
cargo test -p islune minio_two_device_encrypted_sync_and_remote_backup_restore --locked -- --ignored --nocapture
```

用例涉及独立本地数据库、增量交换、恢复密钥、第三设备仅口令解锁和远端备份恢复；当前尚未启动 MinIO 或执行它。服务兼容性、条件创建限制与故障注入清单见 [Provider 验证矩阵](docs/sync/provider-validation.md)。AWS 与七牛同样没有实际网络验证。

## CI 与交付门槛

`.github/workflows/ci.yml` 声明前端检查、Windows/Linux/macOS Rust 检查、插件示例执行和 Windows 安装包构建；`native-e2e.yml` 是手动触发的原生 UI/MinIO 工作流。两者均未实际运行，也没有通过记录或安装包产物。

交付前必须补齐：Rust 类型检查/Clippy/全部测试、真实桌面重启持久化、系统 keyring/通知/快捷键、恶意插件与 native ACL、双设备冲突和故障恢复、性能基线、目标平台构建及安装卸载验证。以实际结果更新验收矩阵，不能把工作流配置或测试文件存在当作成功证据。

## 文档与提交

保留原始任务书，用户修订记录在架构决策；产品保持单用户单当前数据库。修改用户可见行为时同步维护用户指南，记录测试的执行环境与范围。根 `.gitignore` 排除依赖、产物、凭据和运行数据，提交前检查暂存区；本地提交消息只使用中文标题。未经用户要求不自动推送。
