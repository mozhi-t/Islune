# Islune 架构

桌面端由 React 界面、Tauri 宿主和插件组成。浏览器预览用于调试界面，数据持久化和插件执行由宿主提供。

```mermaid
flowchart TD
  UI[React 应用外壳 / Core Dashboard] --> IPC[Tauri 主窗口 IPC]
  IPC --> DB[Database Service]
  IPC --> Services[Resource / Attachment / Scheduler / Event]
  IPC --> Plugins[Plugin Manager / Extism Host]
  Plugins --> Bridge[身份绑定 / 授权 / 有界 JSON Host API]
  UI --> Official[插件页面]
  Official --> Bridge
  Bridge --> DB
  Bridge --> Services
  DB --> SQLite[唯一 workspace.db]
  Services --> Files[内容寻址附件 / 本地缓存]
  DB --> Changes[同事务变更日志]
  IPC --> Sync[Islune Sync Core]
  Changes --> Sync
  Sync --> Primary[主存储源]
  Primary --> Provider[StorageProvider]
  Provider --> Cloud[S3 / MinIO / 七牛等兼容服务]
  Sync --> Keyring[系统安全凭据存储]
```

前端使用 React、TypeScript Strict、Vite、HeroUI v3、Tailwind 4、Zustand、TanStack Query 和 React Router；通用组件通过 packages/ui 统一封装或导出 HeroUI，开发要求见 [HeroUI 组件系统](../design-system/heroui.md)。用户可按需启用或停用插件。主页、数据库、同步和权限由宿主负责。

数据库通过 Schema Registry、真实表所有权、声明式查询与事务管理插件数据。插件接触逻辑表和 ResourceRef，不能获得原始连接、完整数据库路径或 S3 凭据。动态第三方逻辑使用 Extism WASM；声明式 UI 与隔离 WebView 由不同受控宿主渲染。

[Islune Sync Core](../sync/architecture.md) 按设备追加加密日志，备份使用 SQLite Online Backup API。资源转换、任务完成与重复实例派生由 Core 事务协调，避免跨插件部分成功。附件按 SHA256 不可变存储，元数据按插件隔离。

开发环境和测试命令见[开发与验证](../../DEVELOPMENT.md)。
