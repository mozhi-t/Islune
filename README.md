# Islune - 星序

本地优先的个人桌面应用，把笔记、任务清单、碎片笔记、订阅开销和白板放在同一处。采用 Tauri2、React、TypeScript Strict、HeroUI v3、Tailwind4、Rust 和 SQLite。

**当前源码0.1.0为Windows验收版。** 当前界面使用 HeroUI 实色组件与轻量交互，桌面构建和打包由用户手动执行。自行打包见 [Windows构建与打包说明](docs/build-and-package.md)；旧发行产物保留为历史交付。功能及验证边界见 [验收矩阵](docs/acceptance.md)。

## 功能

- 可编辑主页：添加/复制/配置组件，拖动缩放、网格吸附、断点布局、撤销重做及插件禁用占位。
- 五个官方工具：Tiptap笔记、任务清单、想法收集转换、订阅付款统计、Excalidraw白板。
- 应用外壳：图标侧栏与具体资源收藏、独立圆形页面操作、命令搜索、界面偏好、通知、快捷键、托盘和置顶收集窗。
- 真实插件机制：本地包安装/更新回滚、权限撤销、受限WASM、声明式Widget、隔离WebView，以及协议/SDK/CLI和Focus Timer示例。
- 单一SQLite：表所有权、声明式CRUD/迁移、资源授权、版本历史、中文搜索、附件与同事务同步日志。
- 加密备份同步：Online Backup、S3增量日志、冲突保留、独立附件传输、系统keyring、恢复口令与恢复密钥。遗留附件支持保守扫描与确认清理。

应用只管理当前用户的一份数据，没有工作空间创建、选择或切换。内部`workspace.db`文件名、pnpm workspace和`.workspace-plugin`包格式均不是产品工作空间。

## 安装与运行

调试程序位于 `target/debug/islune.exe`。确认功能后自行执行打包，生成 `target/release/bundle/nsis/Islune - 星序_0.1.0_x64-setup.exe`；当前旧安装文件不代表最新源码。历史安装与示例插件说明见 [Windows交付指南](docs/release/windows-0.1.0.md)。构建产物不进入Git。

源码需要Node24+、pnpm12.6、Rust及对应平台桌面依赖。Windows需要MSVC C++、Windows SDK和WebView2，本机工具链已验证。

```powershell
pnpm install --frozen-lockfile
pnpm run doctor
pnpm dev
```

`pnpm dev:web`仅提供浏览器界面预览，真实数据操作需桌面宿主。`pnpm build:desktop`构建发行安装包。

## 验证

```powershell
pnpm check
pnpm test:rust
pnpm lint:rust
pnpm test:e2e
pnpm test:desktop:windows
./scripts/test-sync.ps1
```

当前 HeroUI 组件、任务清单及其他功能的已执行检查见 [PROGRESS.md](PROGRESS.md)，包含类型检查、Vitest、共享 UI 审计、浏览器和 Windows 原生测试的分轮结果。旧玻璃实现的像素和动效测试仅为历史记录。Windows 测试入口可从管理员终端降至 Medium；Rust 的 ignored 用例需显式运行，不能计入默认通过数量。

仍未完成macOS/Linux实际构建、AWS/七牛账号验证和完整异常/性能矩阵；当前未配置 GitHub Actions 工作流。Excalidraw相关chunk仍有体积提示。各项证据与剩余事项见下列文档。

## 工程与文档

```text
apps/desktop/        React界面、Tauri与Rust Core
packages/ui/         共享组件与设计样式
packages/plugin-*/   协议、SDK与CLI
plugins/             官方清单与真实第三方示例
tests/               前端、浏览器、原生与安装验证
docs/                需求、架构与使用指南
```

- [进度](PROGRESS.md)、[开发说明](DEVELOPMENT.md)、[逐项验收](docs/acceptance.md)、[性能基线](docs/performance.md)
- [原始任务书](docs/requirements.md)、[架构决策](docs/architecture/decisions.md)、[总体架构](docs/architecture/overview.md)
- [插件开发](docs/plugin-development/getting-started.md)、[数据库](docs/database/schema.md)、[S3验证](docs/sync/provider-validation.md)
- [主页](docs/user-guide/dashboard.md)、[导航收藏](docs/user-guide/navigation.md)、[插件](docs/user-guide/plugins.md)、[同步恢复](docs/user-guide/sync.md)、[数据管理](docs/user-guide/data.md)

通用 UI 组件统一使用 [HeroUI v3](docs/design-system/heroui.md)，由 `packages/ui` 向主程序和插件 SDK 提供共享实现。新增或修改 UI 组件前，必须使用 HeroUI React MCP 查阅对应版本的官方文档和示例，具体要求见 [开发说明](DEVELOPMENT.md#ui-组件开发)。视觉规则见 [DESIGN.md](DESIGN.md)，主题变量来自 `packages/ui/src/theme.css`、`@heroui/styles` 及共享 recipes。

根`.gitignore`排除依赖、工具、构建产物、运行数据库、附件和凭据，保留锁文件、迁移、源码与必要夹具。沿用现有dev分支；仅在用户要求时创建本地提交，不自动推送Git。

## 开源许可

Copyright © 2026 MoZhi.

Islune（星序）采用 Apache License 2.0，完整条款见 [LICENSE](LICENSE)。
