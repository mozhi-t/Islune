# Islune 架构

Islune 是单用户、单当前数据库的模块化桌面应用。Windows 是当前主要目标，代码保留 macOS/Linux 平台配置；界面没有创建或切换工作空间的流程。浏览器运行时是明确标识的界面预览，真实持久化和插件执行需要 Tauri。

```mermaid
flowchart TD
  UI[React 应用外壳 / Core Dashboard] --> IPC[Tauri 主窗口 IPC]
  UI --> Official[预编译官方业务页面]
  Official --> IPC
  IPC --> DB[Database Service]
  IPC --> Services[Resource / Attachment / Scheduler / Event]
  IPC --> Plugins[Plugin Manager / Extism Host]
  Plugins --> Bridge[身份绑定 / 授权 / 有界 JSON Host API]
  Bridge --> DB
  Bridge --> Services
  DB --> SQLite[唯一 workspace.db]
  Services --> Files[内容寻址附件 / 本地缓存]
  DB --> Changes[同事务变更日志]
  Changes --> Sync[独立 SyncService]
  Sync --> Cloud[S3 / MinIO / 七牛适配]
  Sync --> Keyring[系统安全凭据存储]
```

前端使用 React、TypeScript Strict、Vite、HeroUI v3、Tailwind 4、Zustand、TanStack Query 和 React Router；通用组件通过 packages/ui 统一封装或导出 HeroUI，开发要求见 [HeroUI 组件系统](../design-system/heroui.md)。五个官方功能是 Notes、Task List、Fragments、Subscriptions、Whiteboard，可启停；Dashboard、数据库、同步和权限属于 Core。

数据库通过 Schema Registry、真实表所有权、声明式查询与事务管理插件数据。插件接触逻辑表和 ResourceRef，不能获得原始连接、完整数据库路径或 S3 凭据。动态第三方逻辑使用 Extism WASM；声明式 UI 与隔离 WebView 由不同受控宿主渲染。

同步按设备追加加密日志，备份使用 SQLite Online Backup API。资源转换、任务完成与重复实例派生由 Core 事务协调，避免跨插件部分成功。附件按 SHA256 不可变存储，元数据按插件隔离。

当前验证边界：原生 MSVC 工具链不完整，Rust 与 Tauri 尚不能在本机完整构建/运行；MinIO/AWS/七牛网络链路没有实测；CI 尚未运行。已编写的测试、适配器和界面不等同于已验证的最终产品，实际结果以 PROGRESS.md 和 provider-validation.md 为准。
