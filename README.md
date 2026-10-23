# Islune - 星序

本地优先的模块化个人桌面应用，把笔记、日程与任务、碎片想法、订阅开销和白板放在同一处。技术栈为 Tauri 2、React、TypeScript、Rust、SQLite；当前版本为 `0.1.0`。

**当前处于开发与验收阶段，还不是可交付的完整桌面版本。** 已实现主要界面和后端代码；本机缺少 MSVC 的 `link.exe`，Rust/Tauri 尚未完成编译或运行，没有生成安装包。MinIO、多设备实测和 GitHub Actions 均未执行。逐项状态见 [验收矩阵](docs/acceptance.md) 与 [开发进度](PROGRESS.md)。

## 当前能力

- Core 主页：组件添加、复制、配置、删除、拖动缩放、网格吸附、撤销重做，以及按断点保存布局。
- 五个可启停的官方功能：Tiptap 笔记、日历与任务、想法收集转换、订阅付款统计、Excalidraw 白板。
- 应用外壳：标签与会话、主题、侧栏排序/隐藏、命令搜索、通知中心、快捷键重映射；原生代码提供托盘和独立置顶快速收集窗口。
- 插件系统：本地 `.workspace-plugin` 安装、更新回滚、授权与撤销，Extism WASM 逻辑、声明式组件、隔离页面，以及页面/设置/命令/搜索贡献；附 Focus Timer 示例。
- 单一数据库：Core 管理 `workspace.db`、插件表所有权、Schema 迁移、资源授权、附件与事务变更日志。
- 备份同步：SQLite Online Backup、含附件的加密备份、S3 增量日志、冲突保留、系统凭据存储，以及恢复口令或随机恢复密钥两种独立恢复方式。

以上是实现范围，涉及数据库、原生插件和云服务的项目仍待运行验收。浏览器预览不提供模拟数据库，也不能代替桌面测试。应用只管理单用户的一份当前数据，没有工作空间创建或切换流程。

## 开发运行

需要 Node.js 24+、pnpm 12.6.0。桌面开发还需要 Rust 和对应平台的 Tauri 编译依赖；Windows 必须安装 C++ Build Tools、MSVC、Windows SDK 和 WebView2。当前机器的工具链缺口及操作步骤见 [开发说明](DEVELOPMENT.md)。

```powershell
pnpm install --frozen-lockfile
pnpm dev:web
```

`dev:web` 在 `http://127.0.0.1:1420` 启动界面预览，页面会明确提示真实数据功能需要桌面宿主。补齐原生工具链后运行：

```powershell
pnpm run doctor
pnpm dev
```

构建前端使用 `pnpm build`；构建 Windows NSIS 安装包使用 `pnpm build:desktop`。仓库当前没有经验证的安装包。

## 检查与测试

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm test:rust
```

本轮 `pnpm check` 通过（TypeScript、10个文件中的35项 Vitest、Vite生产构建），6项 Chromium 浏览器测试通过；它们验证前端逻辑、协议和预览交互，不证明 SQLite 持久化、原生 ACL、WASM 隔离或云同步已经通过。Rust、原生 UI、MinIO 集成及 CI 的待执行项目见 [验收矩阵](docs/acceptance.md)。

生产构建仍提示 Excalidraw 相关 chunk 体积较大，尚未完成原生启动/内存/加载性能验收。`cargo fmt --all -- --check` 与离线锁文件生成通过；这些不代表 Rust 编译成功。

## 目录与文档

```text
apps/desktop/          React 界面与 Tauri/Rust Core
packages/ui/          共享组件与视觉样式
packages/plugin-*/    插件协议、SDK 和 CLI
plugins/              官方清单与第三方示例
tests/                前端、浏览器与原生测试入口
docs/                 需求、架构、同步、插件开发与用户指南
```

- [开发与验证步骤](DEVELOPMENT.md)
- [原始任务书](docs/requirements.md)、[架构决策](docs/architecture/decisions.md)、[总体架构](docs/architecture/overview.md)
- [插件开发](docs/plugin-development/getting-started.md)、[数据库约束](docs/database/schema.md)
- [主页使用](docs/user-guide/dashboard.md)、[插件管理](docs/user-guide/plugins.md)、[同步恢复](docs/user-guide/sync.md)、[数据管理](docs/user-guide/data.md)
- [S3 Provider 验证状态](docs/sync/provider-validation.md)、[设计系统](docs/design-system/tokens.md)

源码不包含运行数据库、用户附件和真实凭据。根目录 `.gitignore` 排除依赖、构建产物、工具下载、日志、测试运行目录与本地密钥；`pnpm-lock.yaml` 和 `Cargo.lock` 保留版本控制以便复现依赖。
