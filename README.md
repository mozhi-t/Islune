# Islune - 星序

本地优先的个人桌面应用，把笔记、日程与任务、碎片想法、订阅开销和白板放在同一处。采用 Tauri2、React、TypeScript Strict、Tailwind4、Rust 和 SQLite。

**当前源码0.1.0为Windows验收版。** 本轮已重做纯白界面与按住玻璃交互，按用户要求仅更新调试程序，不生成新安装包。自行打包见 [Windows构建与打包说明](docs/build-and-package.md)；旧发行产物保留为历史交付。功能及验证边界见 [验收矩阵](docs/acceptance.md)。

## 功能

- 可编辑主页：添加/复制/配置组件，拖动缩放、网格吸附、断点布局、撤销重做及插件禁用占位。
- 五个官方工具：Tiptap笔记、日历任务、想法收集转换、订阅付款统计、Excalidraw白板。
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

最新圆按钮无深色描边与展开中首次拖动修复，通过18项相关Chromium、4项Windows原生回归及调试构建；首次拖动浏览器回归另连续8次通过。此前按钮幅度/红底17项浏览器及3项原生、46项Vitest、40项独立Chromium及7项相关原生用例保留分轮证据；更早的25项Windows原生全量、86项Rust常规、2项真实Focus WASM和6项MinIO也保留历史结果。一万条笔记性能与备份完整性已实测，详情见PROGRESS.md。Windows测试入口能从管理员终端安全降至Medium，不改系统策略；Rust中9个ignored须显式运行，不能算作默认通过。

仍未完成macOS/Linux实际构建、AWS/七牛账号验证和完整异常/性能矩阵；GitHub Actions尚未触发。Excalidraw相关chunk仍有体积提示。各项证据与剩余事项见下列文档。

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

当前采用[纯白视觉规范](DESIGN.md)，Tokens 源为 [packages/ui/src/styles.css](packages/ui/src/styles.css)：动作文字 `--accent: #086ad8`，白底对比度为 5.168:1；滑条蓝 `#0088ff` 和开关绿 `#29c64f` 用于轨道状态，保持独立。

根`.gitignore`排除依赖、工具、构建产物、运行数据库、附件和凭据，保留锁文件、迁移、源码与必要夹具。沿用现有dev分支；按用户最新要求，不自动提交或推送Git。
