
> 历史任务书：组件视觉与实现现已按用户后续要求迁移为 HeroUI，当前规范以 [HeroUI 组件系统](design-system/heroui.md) 和根 DESIGN.md 为准。下文保留最初需求记录。

# 模块化 All-in-One 个人工作空间 —— 完整项目开发任务书

> 文档版本：1.0
> 项目阶段：正式开发
> 项目类型：跨平台桌面应用
> 技术方向：Tauri 2 + React + TypeScript + Tailwind CSS + Rust + SQLite
> 产品理念：Local-first、Plugin-first、Modular、Customizable
> 首要目标平台：Windows
> 后续兼容平台：macOS、Linux
> 默认界面语言：简体中文
>
> 本文档同时作为技术设计文档、UI/UX 设计规范、功能需求文档和开发验收标准。

---

# 0. Codex 开发执行指令

你现在是本项目的首席软件架构师、全栈开发工程师、Rust 工程师、插件系统工程师和 UI/UX 工程师。

请根据以下完整规范，**直接在当前项目目录中实施开发**，而不是仅提供方案、示例代码或设计稿。

## 0.1 执行原则

1. 首先检查当前项目目录，判断是否存在已有代码。
2. 如果项目为空，则初始化完整的 Monorepo。
3. 如果存在已有代码，必须先理解现有结构，再进行兼容性修改，不要直接覆盖用户已有文件。
4. 优先采用稳定、维护活跃、文档完善的开源库。
5. 安装依赖前检查官方文档和版本兼容性，不盲目使用过时 API。
6. 不允许为了简化开发而改变本需求文档已经明确的产品架构。
7. UI 必须达到可实际使用的完整产品质量，不能停留在静态原型。
8. 所有主要按钮、表单、开关、菜单都必须具有真实功能。
9. 持久化数据必须真正写入 SQLite，不能只存放在 React State 或临时 Mock 数据中。
10. 插件安装、数据库权限、数据备份和同步必须有真实实现，不允许使用演示性伪逻辑代替。
11. 不允许将所有业务代码集中在几个超大文件中，必须按照职责进行模块化设计。
12. 使用 TypeScript Strict Mode，Rust 遵循 Clippy 建议。
13. 每完成一个开发阶段，运行相关构建、类型检查和测试。
14. 如遇到技术限制，优先研究官方文档并采用安全、可维护的解决方案。
15. 对于确实无法验证的功能，明确记录实际完成情况，不要虚报已经完成。
16. 在整个开发过程中维护进度文档，并持续推进后续阶段。
17. 不要停留在“项目框架已创建”阶段，必须继续实现完整业务功能。

## 0.2 最终交付要求

最终项目必须包含：

- 可以启动的 Tauri 桌面程序。
- 完整的主页 Dashboard。
- 支持拖动、缩放和网格吸附的小组件系统。
- 官方功能插件。
- 可安装第三方插件的运行机制。
- 统一的 SQLite 数据库及表权限管理。
- 独立的同步核心。
- S3 自动备份与多设备同步。
- 完整的设置界面。
- Liquid Glass 风格 UI 组件库。
- 明暗主题。
- 完整的数据导入、导出和恢复能力。
- 自动化测试。
- 开发者文档。
- 第三方插件示例。
- 构建与运行说明。

所有开发内容应优先保证真实可用性、数据安全性和长期扩展性。

---

# 1. 产品总体定位

## 1.1 产品定义

本项目是一款高度模块化、可自由扩展的 All-in-One 桌面个人工作空间软件。

它将以下功能整合在一个统一的软件环境中：

1. 笔记管理。
2. 日程管理。
3. 待办任务管理。
4. 碎片笔记收集与整理。
5. 付费订阅服务管理。
6. 每月开销统计。
7. 白板。
8. 可 DIY 的信息看板主页。
9. 统一的搜索和快捷命令。
10. 官方与第三方插件管理。
11. S3 自动备份和多设备同步。

用户可以启用或禁用官方插件，也可以安装第三方插件或自行开发插件。

软件应具备优秀的视觉表现，同时保持高性能、低内存占用和良好的离线体验。

## 1.2 产品设计原则

### Local-first

所有用户数据优先保存于本地。

没有网络连接时，笔记、日程、任务、白板及其他本地功能应继续正常使用。

用户可以选择启用云同步，但云服务不能成为软件启动和使用的必要条件。

### Plugin-first

大部分业务功能以插件形式存在。

插件可以扩展完整页面、侧边栏、主页小组件、命令面板、搜索和相关业务功能。

Core 只负责不可替代的基础能力。

### Core-owned Infrastructure

所有核心基础设施都由 Core 管理。

包括：

- 应用外壳。
- 主页 Dashboard。
- 插件管理器。
- 数据库管理器。
- 同步引擎。
- 权限系统。
- 全局搜索框架。
- 资源共享框架。
- 事件系统。
- 通知调度。
- 设置系统。

这些模块不是可卸载的普通功能插件。

### User-controlled

用户应可以：

- 决定启用哪些插件。
- 自定义侧边栏。
- DIY 主页布局。
- 控制插件权限。
- 管理自己的数据。
- 选择数据备份及同步位置。
- 导出全部个人数据。

---

# 2. 核心系统与插件的边界

必须严格区分 Core 与 Plugins。

## 2.1 Core

Core 是整个软件的基础。

Core 包括：

- Application Shell
- Dashboard Engine
- Plugin Manager
- Plugin Runtime
- Database Service
- Sync Engine
- Resource Service
- Event Bus
- Command Registry
- Search Service
- Notification Service
- Scheduler
- Settings Service
- Attachment Storage
- Security Service

Core 不允许通过普通插件管理器关闭。

## 2.2 Dashboard 不属于插件

特别强调：

**Dashboard 主页不是一个插件。**

它是软件启动后的默认主界面。

主页本身只提供布局、网格、Widget 管理和信息展示容器。

主页中的实际内容主要来自各个插件贡献的 Widget。

即使禁用所有官方业务插件，主页依然可以正常打开并进入编辑模式。

## 2.3 官方插件

第一版需要实现以下五个官方插件：

1. Notes：笔记管理。
2. Calendar：任务清单。
3. Fragments：碎片笔记收集。
4. Subscriptions：订阅与开销管理。
5. Whiteboard：白板。

这些官方插件默认安装，并允许用户启用或禁用。

官方插件应尽可能遵循与第三方插件一致的 API、资源协议和生命周期规范。

但是，官方可信任代码可以随应用预编译，不强制要求它们全部通过 WASM 动态运行。

## 2.4 第三方插件

第三方插件应能够在主应用不重新编译的情况下安装、启用、禁用、更新和卸载。

插件可以：

- 注册独立功能页面。
- 注册侧边栏入口。
- 提供主页 Widget。
- 注册命令。
- 注册设置页面。
- 注册全局搜索数据源。
- 提供和消费经过授权的资源。
- 请求系统通知。
- 使用属于自己的数据库表。
- 注册事件处理器。

插件不能：

- 直接访问其他插件的数据表。
- 修改 Core 系统表。
- 直接访问完整 SQLite 数据库文件。
- 绕过 Core 权限系统。
- 任意执行系统命令。
- 任意访问用户文件。
- 未经授权访问其他插件的数据。
- 直接获取 S3 凭据。
- 绕过 Sync Engine 修改同步状态。

---

# 3. 总体技术选型

## 3.1 核心技术栈

| 领域 | 技术 |
|---|---|
| 桌面框架 | Tauri 2 |
| 原生后端 | Rust |
| 前端 | React |
| 编程语言 | TypeScript |
| 构建工具 | Vite |
| 样式系统 | Tailwind CSS 4 |
| 基础 UI | shadcn/ui + Radix UI |
| 图标 | Lucide React |
| 动画 | Motion for React |
| 状态管理 | Zustand |
| 异步状态与缓存 | TanStack Query |
| 路由 | React Router |
| 数据库 | SQLite |
| Rust 数据库访问 | rusqlite |
| 插件逻辑运行时 | Extism WASM |
| 插件 UI | 受控声明式 UI + 隔离 WebView |
| 主页网格 | react-grid-layout v2 |
| 富文本编辑 | Tiptap |
| 白板 | Excalidraw |
| 日期时间 | date-fns + 时区支持 |
| 数据验证 | Zod + JSON Schema |
| S3 客户端 | AWS SDK for Rust |
| 安全凭据 | Tauri Stronghold / 操作系统凭据存储 |
| 包管理 | pnpm |
| 工程组织 | Monorepo |
| 前端单元测试 | Vitest |
| UI/E2E 测试 | Playwright |
| Rust 测试 | cargo test |
| CI | GitHub Actions |

实际安装时使用相互兼容的稳定版本，并提交锁文件。

## 3.2 SQLite 访问库选择

建议 Core 数据库系统使用 `rusqlite`。

原因：

- 统一使用 Rust 访问数据库。
- 需要动态创建插件数据表。
- 需要事务管理。
- 需要 SQLite Online Backup API。
- 需要更底层的 SQLite 控制。
- 可能需要 SQLite authorizer 机制。
- 需要灵活处理插件 Schema 迁移。

根据当前 rusqlite 版本和 feature 支持情况配置相应能力。

## 3.3 Tauri 原生插件

按实际需求接入：

- global-shortcut
- notification
- dialog
- stronghold
- updater
- autostart
- single-instance
- window-state
- system-tray
- log

注意：

Tauri 原生插件系统不等同于本软件的动态业务插件系统。

用户安装的第三方插件必须通过独立的 Plugin Runtime 管理。

---

# 4. 整体技术架构

采用：

**Modular Monolith + Local-first + Plugin Runtime + Core Services**

架构分为五层。

## 第一层：Presentation

React 前端：

- Application Shell
- Dashboard
- Plugin Views
- Settings
- Command Palette
- Dialog
- Liquid UI Design System

## 第二层：Application Services

统一应用服务：

- Dashboard Service
- Navigation Service
- Plugin Service
- Search Service
- Resource Service
- Notification Service
- Settings Service

## 第三层：Core Backend

Rust：

- Database Core
- Sync Core
- Plugin Host
- Permission Engine
- Storage Service
- Scheduler
- Event Bus

## 第四层：Persistence

- SQLite
- Attachment Files
- Local Cache
- Secure Credentials

## 第五层：External Storage

- S3
- 七牛云 Kodo
- MinIO
- 其他 S3 兼容对象存储

第一版不依赖自建云端业务服务器。

---

# 5. 完整项目目录结构

使用 pnpm Monorepo，Rust Core 初期放在 Tauri 应用内部。

```text
workspace/
│
├── apps/
│   └── desktop/
│       ├── src/
│       │   ├── app/
│       │   │   ├── App.tsx
│       │   │   ├── router.tsx
│       │   │   └── providers/
│       │   │
│       │   ├── shell/
│       │   │   ├── sidebar/
│       │   │   ├── header/
│       │   │   ├── tabs/
│       │   │   ├── navigation/
│       │   │   └── command-palette/
│       │   │
│       │   ├── pages/
│       │   │   ├── dashboard/
│       │   │   │   ├── DashboardPage.tsx
│       │   │   │   ├── DashboardGrid.tsx
│       │   │   │   ├── DashboardEditor.tsx
│       │   │   │   ├── WidgetHost.tsx
│       │   │   │   ├── WidgetPicker.tsx
│       │   │   │   └── layouts/
│       │   │   │
│       │   │   ├── plugins/
│       │   │   ├── settings/
│       │   │   └── onboarding/
│       │   │
│       │   ├── components/
│       │   ├── hooks/
│       │   ├── stores/
│       │   ├── services/
│       │   ├── styles/
│       │   └── main.tsx
│       │
│       ├── src-tauri/
│       │   ├── src/
│       │   │   ├── lib.rs
│       │   │   ├── main.rs
│       │   │   ├── commands/
│       │   │   │
│       │   │   └── core/
│       │   │       ├── plugin/
│       │   │       │   ├── manager.rs
│       │   │       │   ├── installer.rs
│       │   │       │   ├── runtime.rs
│       │   │       │   ├── manifest.rs
│       │   │       │   ├── permissions.rs
│       │   │       │   ├── lifecycle.rs
│       │   │       │   └── registry.rs
│       │   │       │
│       │   │       ├── database/
│       │   │       │   ├── connection.rs
│       │   │       │   ├── schema.rs
│       │   │       │   ├── ownership.rs
│       │   │       │   ├── query.rs
│       │   │       │   ├── migrations.rs
│       │   │       │   └── transactions.rs
│       │   │       │
│       │   │       ├── sync/
│       │   │       │   ├── engine.rs
│       │   │       │   ├── protocol.rs
│       │   │       │   ├── change_log.rs
│       │   │       │   ├── merge.rs
│       │   │       │   ├── conflicts.rs
│       │   │       │   ├── backup.rs
│       │   │       │   ├── restore.rs
│       │   │       │   ├── encryption.rs
│       │   │       │   ├── scheduler.rs
│       │   │       │   └── providers/
│       │   │       │       ├── mod.rs
│       │   │       │       └── s3.rs
│       │   │       │
│       │   │       ├── dashboard/
│       │   │       │   ├── layouts.rs
│       │   │       │   └── widgets.rs
│       │   │       │
│       │   │       ├── resources/
│       │   │       ├── events/
│       │   │       ├── scheduler/
│       │   │       ├── notifications/
│       │   │       ├── storage/
│       │   │       ├── search/
│       │   │       ├── security/
│       │   │       └── settings/
│       │   │
│       │   ├── migrations/
│       │   ├── capabilities/
│       │   ├── Cargo.toml
│       │   └── tauri.conf.json
│       │
│       ├── package.json
│       ├── vite.config.ts
│       └── tsconfig.json
│
├── packages/
│   ├── ui/
│   │   ├── src/primitives/
│   │   ├── src/liquid/
│   │   ├── src/application/
│   │   ├── src/themes/
│   │   └── src/tokens/
│   │
│   ├── shared/
│   ├── plugin-protocol/
│   ├── plugin-sdk/
│   └── plugin-cli/
│
├── plugins/
│   ├── official/
│   │   ├── notes/
│   │   ├── calendar/
│   │   ├── ideas/
│   │   ├── subscriptions/
│   │   └── whiteboard/
│   │
│   └── examples/
│       └── focus-timer/
│
├── docs/
│   ├── architecture/
│   ├── database/
│   ├── sync/
│   ├── plugin-development/
│   ├── design-system/
│   └── user-guide/
│
├── tests/
│   ├── integration/
│   ├── e2e/
│   ├── security/
│   └── fixtures/
│
├── .github/workflows/
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── Cargo.toml
├── README.md
└── DEVELOPMENT.md
```

如果部分 Rust 模块后续过于庞大，可以进一步拆分为独立 Workspace Crate。

但第一版不要为了形式上的微服务化而引入复杂部署架构。

---

# 6. Application Shell 设计

## 6.1 整体布局

采用 ChatGPT 风格的桌面应用布局。

```text
┌──────────────────────────────────────────────────────┐
│               Window Title / Toolbar                 │
├────────────────┬─────────────────────────────────────┤
│                │                                     │
│  Sidebar       │  Main Content                       │
│                │                                     │
│  主页          │  Dashboard / Plugin Page            │
│  ───────       │                                     │
│  笔记          │                                     │
│  日程          │                                     │
│  碎片笔记      │                                     │
│  订阅          │                                     │
│  白板          │                                     │
│                │                                     │
│  ───────       │                                     │
│  插件管理      │                                     │
│  设置          │                                     │
│                │                                     │
└────────────────┴─────────────────────────────────────┘
```

## 6.2 侧边栏

参考 ChatGPT 的侧边栏风格。

设计要求：

- 简洁。
- 低视觉噪声。
- 支持展开和折叠。
- 支持自定义插件排列顺序。
- 支持隐藏不常用的插件入口。
- 当前页面有柔和的选中背景。
- Hover 时呈现轻量高亮。
- 图标采用 Lucide。
- 支持侧边栏滚动。
- 底部固定设置和插件管理入口。

建议：

- 展开宽度：260px。
- 折叠宽度：64px。
- 普通导航行高：38–42px。
- 侧边栏背景与主界面有轻微明度差异。
- 不使用过重的分割线。

侧边栏入口分为：

1. 固定主页入口。
2. 插件页面入口。
3. 用户收藏入口。
4. 插件管理。
5. 设置。

允许插件贡献子级导航。

## 6.3 顶部栏

顶部包含：

- 返回。
- 前进。
- 页面名称。
- 多标签页区域。
- 全局搜索。
- 快速新建。
- 右侧面板开关。
- 更多操作。

多标签页需要支持：

- 新建。
- 关闭。
- 切换。
- 恢复最近关闭的标签。
- 重新启动后恢复会话。

## 6.4 全局命令面板

快捷键：

`Ctrl/Cmd + K`

需要支持：

- 搜索笔记。
- 搜索任务。
- 搜索日程。
- 搜索插件。
- 执行插件命令。
- 打开设置。
- 快速创建内容。
- 最近访问记录。

搜索结果按照分类展示。

Command Registry 属于 Core，插件通过 SDK 注册命令。

## 6.5 全局快捷收集

快捷键：

`Ctrl/Cmd + Shift + Space`

打开独立悬浮窗口。

支持输入：

- 想法。
- 任务。
- 笔记。
- 链接。

输入后可快速选择目标插件。

快捷键允许用户重新设置，并检测快捷键冲突。

---

# 7. Dashboard 主页系统

这是项目的核心界面之一。

## 7.1 核心定位

Dashboard 是 Core 页面，不是插件。

它负责：

- 展示 Widget。
- Widget 添加和删除。
- 网格布局。
- 拖动。
- 自动对齐。
- 尺寸调整。
- 布局保存。
- 响应式布局。
- Widget 配置。
- Widget 生命周期。

Widget 由 Core 或已安装插件提供。

## 7.2 首页默认布局

初次启动后，主页默认展示：

- 欢迎区域。
- 今日日期。
- 今日日程。
- 待办任务。
- 最近笔记。
- 碎片笔记。
- 订阅月均成本。
- 即将到期的订阅。
- 快捷操作。

用户可以删除或重新排列这些组件。

## 7.3 网格系统

使用 react-grid-layout v2。

桌面大屏建议：

- 12 列网格。
- 网格间距 16px。
- 外边距 24px。
- 基础行高约 40px。
- 支持拖动与改变尺寸。
- 支持自动避让。
- 支持边界限制。
- 支持非重叠布局。

响应式断点建议：

| 屏幕宽度 | 网格列数 |
|---|---|
| >= 1200px | 12 |
| 900–1199px | 8 |
| 600–899px | 4 |
| < 600px | 2 |

布局必须按照断点独立持久化。

## 7.4 浏览模式

默认处于浏览模式。

此时：

- Widget 正常工作。
- 不显示网格线。
- 不显示拖拽控制柄。
- 不允许意外移动组件。
- 点击组件内部按钮正常执行操作。

## 7.5 编辑模式

点击“编辑主页”进入编辑模式。

编辑模式需要：

- 显示半透明网格辅助线。
- 小组件显示可拖拽区域。
- 显示缩放控制柄。
- 拖动时网格吸附。
- 显示当前位置预览。
- 其他组件自动让位。
- 支持添加小组件。
- 支持删除小组件。
- 支持复制。
- 支持组件独立设置。
- 支持撤销与重做。
- 支持恢复默认布局。
- 保存后返回浏览模式。

拖动应具有平滑动画。

不能出现拖动后组件突然跳动、坐标错乱或互相覆盖。

## 7.6 Widget 数据模型

```typescript
interface WidgetDefinition {
  id: string;
  pluginId: string;
  title: string;
  description?: string;
  icon?: string;

  viewId: string;

  defaultSize: {
    w: number;
    h: number;
  };

  minSize?: {
    w: number;
    h: number;
  };

  maxSize?: {
    w: number;
    h: number;
  };

  settingsSchema?: Record<string, unknown>;
}

interface WidgetInstance {
  instanceId: string;
  pluginId: string;
  widgetId: string;

  x: number;
  y: number;
  w: number;
  h: number;

  settings: Record<string, unknown>;
}
```

同一个 WidgetDefinition 可以创建多个 WidgetInstance。

例如用户可以添加两个日历 Widget，分别显示工作日程与个人日程。

## 7.7 Widget 生命周期

设计：

```text
register
   ↓
create instance
   ↓
mount
   ↓
update
   ↓
suspend / resume
   ↓
unmount
```

当 Widget 不在屏幕可视区域时，允许减少刷新。

当插件被禁用时，Widget 保留布局位置，显示插件不可用占位状态。

重新启用插件后，恢复小组件。

插件卸载时，默认保留相关 Widget 布局配置与插件数据，只有用户确认彻底清除时才删除。

## 7.8 Widget API

插件通过统一 API 注册：

```typescript
ctx.widgets.register({
  id: "calendar.today",
  title: "今日日程",
  viewId: "today-calendar",

  defaultSize: {
    w: 4,
    h: 5
  },

  minSize: {
    w: 3,
    h: 3
  }
});
```

以上是目标 SDK 接口，具体实现应与插件运行时设计一致。

## 7.9 Widget UI 统一性

Widget 容器由 Core 绘制。

统一提供：

- 圆角。
- 背景。
- 阴影。
- 标题区域。
- 图标。
- 更多菜单。
- 加载状态。
- 空状态。
- 错误状态。
- 尺寸约束。
- 主题变量。

插件控制 Widget 的内容，但不能控制整个 Dashboard 页面。

---

# 8. 插件系统设计

## 8.1 技术原则

不能直接使用 Tauri 官方插件系统代替业务插件系统。

第三方插件逻辑运行时优先使用：

Extism + WebAssembly。

推荐结构：

```text
Plugin Package
├── Manifest
├── Logic WASM
├── UI Assets
├── Database Schema
└── Resources
```

插件分为：

- Logic Plugin。
- UI Contribution。
- Widget Contribution。
- Resource Provider。

一个插件可以包含上述多项。

## 8.2 Extism 的限制

必须正确理解：

Extism 的 JavaScript/TypeScript PDK 并不是完整的 Node.js 或浏览器环境。

WASM 内没有普通 DOM，不应在其中直接运行完整 React 客户端。

也不能假设 `setTimeout`、后台事件循环或 Node.js 文件系统可用。

因此：

- 插件业务逻辑由宿主调用 WASM 导出函数。
- 定时任务由 Core Scheduler 触发。
- 持久化由 Core Database Service 处理。
- UI 由单独的 UI 宿主提供。
- 后台插件事件由 Core Event Bus 分发。

SDK 需要把以上底层协议封装成易用接口。

## 8.3 第三方 UI 安全架构

这是安全关键要求。

不能简单地将不可信第三方 HTML/JavaScript iframe 插入具有完整 Tauri IPC 权限的主界面，然后假定 iframe 就是安全沙箱。

Tauri 在不同系统上的 iframe 权限边界存在差异。

设计两级 UI 扩展能力。

### A. Declarative Widget UI

用于主页 Widget 和简单插件面板。

第三方插件返回经过 Schema 校验的 UI 描述。

由 Core 使用 React 组件渲染。

允许组件：

- Text。
- Icon。
- Button。
- Badge。
- Card。
- List。
- Progress。
- Input。
- Select。
- Checkbox。
- Chart。
- Layout。

事件通过 Core 转发到插件。

这种方式不允许第三方任意 JavaScript 在主应用高权限上下文执行。

### B. Isolated Full-page UI

用于需要复杂 React 页面或高度自由界面的第三方插件。

应采用独立、无 Tauri 权限的 WebView 或其他经过验证的隔离宿主。

只通过受控消息协议与 Core 通信。

需要：

- 独立执行上下文。
- 最小权限。
- 严格 CSP。
- 消息来源验证。
- 请求身份验证。
- API 参数验证。
- 超时与消息大小限制。
- 禁止任意原生 IPC 调用。

如果某个平台无法安全地将独立 WebView 嵌入主界面，应使用独立的无权限插件窗口，而不是降级为不安全的 iframe。

不得为了 UI 嵌入体验牺牲插件安全边界。

## 8.4 插件包格式

使用自定义扩展名：

`.workspace-plugin`

本质为 ZIP 格式。

```text
com.example.focus.workspace-plugin
├── manifest.json
├── engine.wasm
├── ui/
│   ├── index.html
│   └── assets/
├── database/
│   └── schema.json
├── icon.svg
└── README.md
```

## 8.5 Manifest

```json
{
  "id": "com.example.focus",
  "name": "Focus Timer",
  "version": "1.0.0",
  "apiVersion": "1.x",
  "dbNamespace": "focus",

  "entrypoints": {
    "wasm": "engine.wasm",
    "ui": "ui/index.html"
  },

  "permissions": [
    "storage.own",
    "notifications.send"
  ],

  "contributes": {
    "pages": [],
    "sidebar": [],
    "widgets": [],
    "commands": [],
    "settings": []
  }
}
```

此 Manifest 是本项目自定义协议。

需要实现 JSON Schema 校验。

## 8.6 插件管理

支持：

- 查看官方插件。
- 查看已安装插件。
- 本地导入插件包。
- 安装。
- 启用。
- 禁用。
- 卸载。
- 查看版本。
- 查看作者。
- 查看权限。
- 修改权限。
- 插件更新。
- 安装失败回滚。
- 查看插件运行错误。

第一版插件中心可以使用本地插件目录与官方插件清单。

不需要为了展示“插件市场”而伪造一个不存在的在线商店。

但需要保留后续接入远程插件仓库的标准接口。

## 8.7 插件安装流程

```text
选择安装包
    ↓
检查包完整性
    ↓
验证 Manifest
    ↓
验证版本兼容
    ↓
检查插件 ID
    ↓
检查数据库命名空间
    ↓
检查权限声明
    ↓
用户确认
    ↓
准备数据库 Schema
    ↓
安装插件文件
    ↓
注册扩展点
    ↓
启用插件
```

签名插件需校验签名。

手动安装的未签名插件应明确提示风险。

## 8.8 Plugin SDK

实现：

`@workspace/plugin-sdk`

提供：

```typescript
interface PluginContext {
  database: DatabaseAPI;
  resources: ResourceAPI;
  widgets: WidgetAPI;
  commands: CommandAPI;
  notifications: NotificationAPI;
  events: EventAPI;
  storage: StorageAPI;
  settings: SettingsAPI;
}
```

SDK 对外提供良好的 TypeScript 类型定义。

宿主协议必须支持：

- API 版本。
- Request ID。
- Plugin ID。
- Operation。
- Payload。
- Error Code。
- 超时。
- 权限错误。

Plugin ID 必须由宿主根据运行上下文识别，不能信任插件自己传来的身份信息。

## 8.9 插件 CLI

实现开发命令：

```bash
workspace-plugin create
workspace-plugin dev
workspace-plugin build
workspace-plugin validate
workspace-plugin pack
```

开发者应该能够生成插件模板，打包为可安装文件，并在主程序中测试。

需要提供真正可安装的 Focus Timer 示例插件。

必须验证第三方插件在主程序不重新编译的情况下被安装和运行。

---

# 9. 统一 SQLite 数据库

## 9.1 核心原则

整个软件使用一个 SQLite 数据库：

`workspace.db`

Core 与全部插件共用同一个数据库文件。

但是每个插件只拥有自己的数据表。

插件不能直接获得 SQLite 数据库连接。

全部数据库访问通过 Rust Core。

## 9.2 表命名规则

统一格式：

`插件命名空间_逻辑表名`

示例：

```text
notes_documents
notes_folders
notes_tags

task_list_events
task_list_tasks

fragments_items

subs_services
subs_payments

whiteboard_boards

focus_sessions
```

插件命名空间必须：

- 全局唯一。
- 在安装时注册。
- 使用稳定英文标识。
- 不因展示名称修改而改变。
- 禁止覆盖保留命名空间。
- 安装后不得随意改变。

实际权限判断基于 Core 中的表所有权记录，而非仅判断字符串前缀。

## 9.3 Core 系统表

至少设计：

```text
core_meta
core_settings

core_plugins
core_plugin_tables
core_plugin_permissions
core_plugin_migrations

core_dashboards
core_widget_instances

core_resource_links
core_attachments

core_notifications
core_notification_jobs

core_sync_devices
core_sync_changes
core_sync_cursors
core_sync_conflicts
core_backup_records
```

按需要添加索引与辅助表。

## 9.4 插件申请建表

插件不能执行任意建表 SQL。

安装时向 Core 提供声明式数据库 Schema。

例如：

```json
{
  "schemaVersion": 1,
  "tables": [
    {
      "name": "documents",
      "columns": [
        {
          "name": "id",
          "type": "TEXT",
          "primaryKey": true
        },
        {
          "name": "title",
          "type": "TEXT",
          "notNull": true
        },
        {
          "name": "content",
          "type": "TEXT"
        }
      ]
    }
  ]
}
```

Core 校验后创建：

`notes_documents`

允许一个插件申请多个数据表。

## 9.5 数据访问 API

插件只使用逻辑表名。

例如：

```typescript
await ctx.database.select("documents", {
  where: {
    id: "document-001"
  }
});

await ctx.database.insert("documents", {
  id: "document-002",
  title: "新笔记",
  content: ""
});
```

Core 负责解析表名、验证所有权并执行参数化查询。

默认权限：

| 操作 | 自己的数据表 | 其他插件表 | Core 表 |
|---|---|---|---|
| SELECT | 允许 | 拒绝 | 拒绝 |
| INSERT | 允许 | 拒绝 | 拒绝 |
| UPDATE | 允许 | 拒绝 | 拒绝 |
| DELETE | 允许 | 拒绝 | 拒绝 |
| CREATE | Core 代执行 | 拒绝 | 拒绝 |
| ALTER | Core 代执行 | 拒绝 | 拒绝 |
| DROP | Core 代执行 | 拒绝 | 拒绝 |

禁止插件执行任意原生 SQL。

限制：

- ATTACH。
- 危险 PRAGMA。
- 跨插件 JOIN。
- 未授权的 Schema 访问。
- 未授权的触发器。
- 超出资源限制的大型查询。

SQLite authorizer 可以作为附加防护，但不能取代 Core 权限系统。

## 9.6 数据迁移

插件升级时，允许通过版本化 Schema Migration 修改自己拥有的表。

需要：

- 迁移版本检查。
- 事务执行。
- 失败回滚。
- Schema 校验。
- 数据安全保护。
- 兼容性检查。

插件不能在升级时重建或破坏其他插件的数据。

## 9.7 跨插件资源访问

插件之间不能直接互相访问数据库表。

需要统一 Resource API。

例如：

```typescript
await ctx.resources.query({
  provider: "official.task-list",
  resource: "tasks",
  action: "read"
});
```

Core 负责：

- 用户授权。
- 检查资源提供者。
- 验证操作。
- 限制可访问字段。
- 返回数据。

统一资源引用：

```typescript
interface ResourceRef {
  pluginId: string;
  resourceType: string;
  resourceId: string;
}
```

例如笔记可以引用任务，白板可以引用笔记。

---

# 10. 独立 Sync Core

## 10.1 核心要求

同步系统是 Core 中的独立子系统。

不是插件。

统一负责：

- 本地变更追踪。
- S3 上传和下载。
- 多设备同步。
- 自动备份。
- 数据恢复。
- 数据加密。
- 冲突检测。
- 同步状态。
- 失败重试。
- 离线队列。

插件不需要自行开发同步功能。

## 10.2 备份与同步必须分离

Backup 和 Sync 是两个不同的业务流程。

### Backup

以数据恢复为目的。

包含：

- 一致性 SQLite 快照。
- 附件。
- 插件 Schema 信息。
- 主页布局。
- 必要的恢复元数据。

### Sync

以多设备数据一致性为目的。

包含：

- 增量变更。
- 设备身份。
- 版本信息。
- 附件同步。
- 冲突处理。
- 删除记录。

不能简单地在设备之间覆盖整个 SQLite 文件。

## 10.3 S3 Provider

第一版支持：

- AWS S3。
- 七牛云 Kodo。
- MinIO。
- 其他常见 S3 兼容服务。

支持配置：

- Endpoint。
- Region。
- Bucket。
- Access Key。
- Secret Key。
- 路径前缀。
- Path-style / Virtual-host-style。

AWS SDK for Rust 负责请求签名和通信。

不需要自行实现 AWS Signature。

七牛云兼容程度需要以官方 API 文档为准。

不要默认所有 S3 兼容提供商都支持完整的对象版本控制、条件写入和相同的一致性语义。

## 10.4 用户配置

设置界面提供：

- 启用同步。
- 启用备份。
- 存储服务配置。
- 测试连接。
- 选择存储路径。
- 备份频率。
- 同步频率。
- 上次同步时间。
- 上次备份时间。
- 当前同步状态。
- 错误信息。
- 手动立即同步。
- 手动立即备份。
- 查看历史备份。
- 从备份恢复。

未配置 S3 时，本地功能仍必须正常使用。

## 10.5 云端数据组织

```text
bucket/
└── workspace/
    └── vault-id/
        ├── metadata/
        ├── backups/
        ├── changes/
        │   ├── device-a/
        │   └── device-b/
        └── attachments/
```

Vault ID 表示同一套个人数据。

Device ID 表示独立设备。

同一套 Vault 可以被多台设备使用。

## 10.6 自动备份

使用 SQLite Online Backup API 创建一致性数据库快照。

不能在 WAL 模式下随意直接复制正在使用的 `.db` 文件作为可靠备份。

备份流程：

1. 生成 SQLite 一致性快照。
2. 收集附件清单。
3. 收集数据库和插件 Schema 版本。
4. 生成备份 Manifest。
5. 计算完整性校验值。
6. 加密数据。
7. 上传 S3。
8. 验证上传完成。
9. 更新本地备份记录。
10. 按保留策略清理旧备份。

建议默认每日自动备份一次。

用户可以自定义频率。

备份必须允许恢复测试。

## 10.7 增量同步

采用：

**Per-device Immutable Change Log**

每个设备上传独立的、不可变更的变更记录。

例如：

```text
changes/
├── device-a/
│   ├── 000001.enc
│   └── 000002.enc
└── device-b/
    ├── 000001.enc
    └── 000002.enc
```

同一设备的变更具有单调递增序列号。

每个变更还应具有全局唯一的 Operation ID。

同步记录需要：

- Operation ID。
- Device ID。
- Sequence。
- Plugin ID。
- Table ID。
- Record ID。
- Operation Type。
- Parent Revision。
- New Revision。
- Schema Version。
- Payload。
- Timestamp。

不要仅使用系统时间作为冲突判断依据。

## 10.8 数据库变更日志

所有需要同步的数据库写入必须经过 Core Database Service。

业务修改与同步日志记录必须处于同一个 SQLite 事务中。

```text
Plugin Write
    ↓
Core Database Service
    ↓
Begin Transaction
    ├── Update Business Table
    └── Insert Sync Change
    ↓
Commit
```

避免出现数据已修改但没有同步日志的情况。

## 10.9 同步处理流程

```text
读取本地待同步变更
    ↓
生成增量数据包
    ↓
加密
    ↓
上传 S3
    ↓
列举其他设备的新变更
    ↓
下载
    ↓
解密与校验
    ↓
去重
    ↓
Schema 兼容检查
    ↓
冲突检测
    ↓
合并或保留冲突版本
    ↓
事务写入 SQLite
    ↓
更新同步游标
```

同步必须支持：

- 离线修改。
- 断点恢复。
- 失败重试。
- 幂等操作。
- 同步暂停。
- 手动重试。
- 网络不可用时不丢失待上传变更。
- 同一变更多次接收时不重复应用。

## 10.10 冲突处理

不同类型的数据使用不同策略。

### 普通记录

根据父版本与当前版本判断是否存在并发修改。

没有冲突时正常应用。

### 笔记

如两个设备同时修改同一篇笔记：

- 不静默覆盖。
- 保留两个版本。
- 创建冲突副本或进入版本比较页面。
- 用户可手动选择保留或合并。

### 白板

如存在并发修改：

- 保留不同版本。
- 避免直接覆盖完整场景。
- 第一版允许冲突副本。
- 后续可以引入 CRDT。

### 主页布局

使用布局版本控制。

如两台设备同时修改布局，保留双方布局版本，允许用户选择。

### 插件自定义表

插件可声明同步与合并策略。

对于无法理解的数据，Core 应优先保留冲突，而非随意覆盖。

## 10.11 删除同步

采用 Tombstone。

删除记录时，不应简单丢弃所有同步历史。

必须确保其他设备能够知道该记录已经删除。

需要设计：

- 删除标记。
- 删除版本。
- 同步确认。
- 历史保留周期。
- 设备注销和长期离线设备恢复策略。

## 10.12 附件同步

附件单独存储。

使用内容校验和唯一文件标识。

需要：

- 上传。
- 下载。
- 缓存。
- 完整性验证。
- 重试。
- 去重。
- 孤立附件清理。
- 大文件处理。

下载未完成或校验失败时不能覆盖本地有效附件。

## 10.13 加密

云端个人数据必须支持客户端加密。

推荐使用成熟 Rust 加密库。

设计：

- 每个 Vault 独立数据加密密钥。
- 通过安全随机数生成主密钥。
- 使用认证加密，例如 XChaCha20-Poly1305。
- 使用经过验证的密钥派生机制。
- 用户恢复口令使用 Argon2id 派生密钥。
- S3 对象上传前加密。
- 恢复时验证认证标签与内容完整性。

密钥不得明文保存在普通配置文件中。

提供恢复密钥导出或安全恢复流程。

更换设备时，需要能够安全导入恢复密钥。

注意：S3 Access Key 与 Vault 数据加密密钥是两个不同概念。

默认不将明文凭据同步到其他设备。

## 10.14 S3 测试

开发环境使用 MinIO 作为 S3 兼容测试服务。

需要完成：

- 上传对象。
- 下载对象。
- 列举对象。
- 删除对象。
- 错误凭据。
- 网络中断。
- 重复同步。
- 两设备同时修改。
- 加密密钥错误。
- 远端文件损坏。
- 备份恢复。

不能依赖开发者拥有真实付费云存储账号才能完成自动化测试。

---

# 11. 数据与附件存储

## 11.1 数据路径

使用操作系统应用数据目录。

示意：

```text
AppData/
└── Workspace/
    ├── data/
    │   └── workspace.db
    ├── attachments/
    ├── plugins/
    ├── sync/
    ├── backups/
    ├── cache/
    └── logs/
```

这些不是源码目录。

路径由 Tauri 系统路径接口获取。

## 11.2 附件管理

Core 提供 Attachment API。

负责：

- 附件导入。
- 生成唯一 ID。
- 文件元数据。
- 内容校验。
- 文件引用。
- 附件删除。
- 孤立文件清理。
- 同步状态。

插件只保存附件引用。

不要让插件随意访问整个文件系统。

## 11.3 全文搜索

优先使用 SQLite FTS5。

Core 提供统一搜索框架。

插件注册可搜索资源类型。

搜索结果包含：

- 标题。
- 摘要。
- 类型。
- 所属插件。
- 资源引用。
- 最近修改时间。

全局搜索需要遵守插件资源权限。

---

# 12. 官方插件：Notes

## 12.1 基础功能

实现完整笔记系统。

功能包括：

- 创建笔记。
- 编辑笔记。
- 删除笔记。
- 回收站。
- 永久删除。
- 自动保存。
- 文件夹。
- 标签。
- 收藏。
- 最近访问。
- 全文搜索。
- 双向链接。
- 附件。
- 图片。
- 代码块。
- 表格。
- 引用。
- Markdown 导入导出。
- 历史版本。

## 12.2 编辑器

使用 Tiptap。

编辑区要求：

- 所见即所得。
- Markdown 快捷输入。
- 标题层级。
- 无序列表。
- 有序列表。
- 任务列表。
- 引用块。
- 分割线。
- 链接。
- 图片。
- 代码块。
- 表格。
- 快捷格式工具栏。

笔记需要自动保存，不能在正常切换页面时丢失修改。

## 12.3 数据表

建议：

```text
notes_documents
notes_revisions
notes_folders
notes_tags
notes_document_tags
notes_links
```

数据库设计需要支持稳定 ID 与同步版本。

## 12.4 Notes Widgets

至少实现：

- 最近笔记。
- 收藏笔记。
- 快速新建笔记。
- 指定笔记预览。

---

# 13. 官方插件：Calendar

## 13.1 日程管理

提供：

- 日视图。
- 周视图。
- 月视图。
- 创建日程。
- 编辑日程。
- 删除日程。
- 全天事件。
- 开始时间。
- 结束时间。
- 时区。
- 地点。
- 描述。
- 重复规则。
- 提醒。
- 颜色分类。

## 13.2 任务管理

提供：

- 新建任务。
- 编辑任务。
- 完成任务。
- 删除任务。
- 优先级。
- 截止日期。
- 子任务。
- 重复任务。
- 项目分类。
- 任务筛选。
- 今日任务。
- 已完成任务。

任务和日历事件需要分别建模。

允许任务关联日历时间段。

## 13.3 日历交互

支持：

- 点击日期创建日程。
- 拖动调整日程时间。
- 任务列表和日历间联动。
- 今日定位。
- 上一周和下一周切换。
- 选择日历颜色。

## 13.4 数据表

```text
task_list_events
task_list_tasks
task_list_subtasks
task_list_categories
task_list_reminders
task_list_recurrence
```

## 13.5 Calendar Widgets

- 今日日程。
- 本周日历。
- 今日待办。
- 即将截止任务。
- 任务完成进度。

---

# 14. 官方插件：Fragments（碎片笔记）

用于随手记录文字、链接和图片，采用标签树与单列卡片流。内部插件ID为 `official.fragments`，页面为 `/fragments`。顶部记录框与卡片原地编辑复用轻量富文本工具栏，支持基础文字格式、列表、引用和链接。输入 `#` 选择或创建标签，`/` 建立子标签；父标签包含后代，数量按笔记去重。

卡片显示创建时间、正文和图片，更多菜单提供编辑、复制、删除。删除进入回收站，支持还原及永久删除。移除收藏、归档、整理状态、独立搜索和跨插件转换入口，保留已有资源引用的读取兼容。

数据表为 `fragments_items`、`fragments_tags`、`fragments_item_tags`。正文、标签索引、草稿、分页接口和旧身份迁移见 [碎片笔记架构](architecture/fragments.md)。首页组件包括快速记录、最近笔记、笔记总数、随机回顾。

---

# 15. 官方插件：Subscriptions

## 15.1 产品定位

管理用户的周期性付费服务。

例如：

- 软件会员。
- 云存储。
- AI 服务。
- 视频会员。
- 域名。
- VPS。
- 其他周期性收费项目。

## 15.2 服务字段

至少包括：

```text
id
name
category
description
price_minor
currency
billing_cycle
billing_interval
start_date
next_billing_date
trial_end_date
cancel_before_date
auto_renew
payment_method
status
reminder_policy
created_at
updated_at
```

`price_minor` 表示货币最小单位。

不要使用普通浮点数进行金额累计。

## 15.3 功能

- 添加订阅。
- 修改订阅。
- 删除订阅。
- 暂停订阅。
- 取消订阅。
- 记录付款。
- 免费试用。
- 到期提醒。
- 自动续费提醒。
- 订阅分类。
- 付款历史。
- 费用统计。
- 月度报表。
- 年度报表。

## 15.4 费用计算

必须区分：

### 本月实际支出

本月已经确认发生的付款总额。

### 本月预计扣费

根据订阅计划预计在本月发生的费用。

### 等效月均成本

将周期性订阅折算到月度。

例如：

每年 120 元的订阅：

- 实际扣款月份记录 120 元。
- 其他月份不记录实际扣款。
- 月均成本折算为 10 元。

不能把预计扣费和实际支出混为一谈。

## 15.5 统计界面

需要：

- 本月实际支出。
- 本月预计扣费。
- 订阅等效月均成本。
- 年度费用预测。
- 分类占比。
- 费用趋势图。
- 即将到期列表。

支持多币种记录。

跨币种汇总必须有明确的汇率来源和换算时间。

没有汇率时按币种分别展示，不允许直接相加。

## 15.6 数据表

```text
subs_services
subs_payments
subs_categories
subs_reminders
```

## 15.7 Subscriptions Widgets

- 月度费用。
- 即将扣费。
- 即将到期。
- 订阅数量。
- 分类开销图表。

---

# 16. 官方插件：Whiteboard

## 16.1 基础技术

使用 Excalidraw React 组件。

## 16.2 功能

- 新建白板。
- 删除白板。
- 重命名。
- 自动保存。
- 无限画布。
- 缩放。
- 平移。
- 形状。
- 箭头。
- 连接线。
- 文字。
- 便签。
- 图片。
- 分组。
- 图层顺序。
- 撤销。
- 重做。
- 导入导出。

## 16.3 资源关联

允许向白板插入：

- 笔记引用卡片。
- 任务引用卡片。
- 想法引用卡片。

卡片点击后可打开原始资源。

引用使用统一 ResourceRef。

不直接复制其他插件的内部数据库记录。

## 16.4 数据表

```text
whiteboard_boards
whiteboard_revisions
whiteboard_resources
```

## 16.5 Whiteboard Widgets

- 最近白板。
- 收藏白板。
- 指定白板预览。

---

# 17. 通知与提醒系统

Notification Service 属于 Core。

全部插件使用统一 Notification API。

通知来源包括：

- 日程。
- 任务。
- 订阅到期。
- 插件自定义提醒。
- 同步错误。
- 备份结果。

## 17.1 通知能力

支持：

- 系统通知。
- 应用内通知。
- 通知中心。
- 已读和未读。
- 通知跳转。
- 自定义提前提醒时间。
- 勿扰模式。

## 17.2 后台行为

不能只使用 React setTimeout 实现长期提醒。

需要统一 Scheduler。

第一版可以通过系统托盘常驻保持后台提醒。

启动时检查错过的提醒并进行补偿。

如果用户真正结束整个后台进程，则不能虚假承诺仍可提醒。

关闭进程后仍持续提醒的功能必须依赖对应操作系统的持久调度能力，并经过平台验证。

---

# 18. UI / UX 总体设计

## 18.1 设计方向

结合：

- ChatGPT 的简洁侧边栏。
- Apple 的精致控件。
- Liquid Glass 的玻璃材质与动态融合效果。
- 现代生产力软件的信息布局。
- 高质量桌面应用的键盘交互。

整体原则：

**简洁、轻盈、柔和、高级、稳定、低干扰。**

避免：

- 过多渐变。
- 过重阴影。
- 大面积强烈模糊。
- 复杂装饰背景。
- 高饱和度配色泛滥。
- 所有元素都使用玻璃效果。

## 18.2 字体

字体栈：

```css
font-family:
  Inter,
  -apple-system,
  BlinkMacSystemFont,
  "SF Pro Display",
  "Segoe UI",
  "PingFang SC",
  "Microsoft YaHei",
  sans-serif;
```

使用系统可用字体和允许分发的字体资源，不要擅自打包 Apple 专有字体文件。

建议字号：

| 元素 | 字号 |
|---|---|
| 主页面标题 | 26px |
| 模块标题 | 20px |
| 卡片标题 | 15px |
| 正文 | 14px |
| 辅助文字 | 12px |
| 标签 | 11–12px |

注意中文排版的字重、行高和间距。

## 18.3 圆角

建议：

```text
Button Radius: 12px
Input Radius: 12px
Card Radius: 18px
Dialog Radius: 22px
Floating Toolbar Radius: 24px
Pill Radius: 999px
```

统一使用 Design Tokens 管理。

## 18.4 Light Theme

建议：

```css
--background: #F6F7F9;
--sidebar: #EFF1F5;
--surface: #FFFFFF;
--surface-hover: #F2F4F7;

--text-primary: #1B1D22;
--text-secondary: #737987;

--accent: #007AFF;
--border: rgba(20, 30, 50, 0.08);
```

## 18.5 Dark Theme

建议：

```css
--background: #111318;
--sidebar: #191C22;
--surface: #252932;
--surface-hover: #303540;

--text-primary: #F5F6F8;
--text-secondary: #A9AFBB;

--accent: #4D9EFF;
--border: rgba(255, 255, 255, 0.08);
```

支持：

- 浅色。
- 深色。
- 跟随系统。

Theme Tokens 必须能被官方插件和第三方插件使用。

---

# 19. Liquid Glass 设计系统

## 19.1 核心效果

项目需要实现 Apple 风格的玻璃材质组件。

重点包括：

- 半透明背景。
- 背景模糊。
- 柔和高光。
- 细边缘描边。
- 光照变化。
- 轻微折射感。
- 弹性动画。
- 相邻按钮融合。
- 分离回弹。

用户提供的参考 GIF 中包含：

一个主要胶囊按钮与旁边的圆形关闭按钮。

两者接近时，背景材质出现连续融合效果。

分离时像液体一样平滑拉开。

这是重点设计参考。

## 19.2 Liquid UI 组件库

创建：

```text
packages/ui/src/liquid/
├── GlassSurface.tsx
├── LiquidButton.tsx
├── LiquidGlassGroup.tsx
├── LiquidToolbar.tsx
├── LiquidPopover.tsx
├── LiquidSegmentedControl.tsx
├── LiquidToggle.tsx
├── LiquidDialog.tsx
└── effects/
    ├── gooey.ts
    ├── spring.ts
    └── highlight.ts
```

## 19.3 玻璃基础材质

参考实现：

```css
.liquid-glass {
  position: relative;

  background: rgba(255, 255, 255, 0.48);

  backdrop-filter:
    blur(20px)
    saturate(1.5);

  -webkit-backdrop-filter:
    blur(20px)
    saturate(1.5);

  border:
    1px solid rgba(255, 255, 255, 0.6);

  border-radius: 999px;

  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.65),
    0 6px 24px rgba(22,30,46,.08);
}
```

需要增加暗色适配。

不能直接把上述 CSS 用于所有组件。

## 19.4 按钮融合

实现 LiquidGlassGroup。

要求：

- 两个或更多控件处于同一融合组。
- 支持胶囊与圆形按钮。
- 按钮距离接近时产生流体融合。
- 分离时平滑回弹。
- 图标与文字保持清晰。
- 鼠标悬停时可以产生微弱高光反馈。
- 不影响各按钮独立点击区域。

技术建议：

- SVG Gooey Filter。
- Alpha Mask。
- Gaussian Blur。
- Threshold。
- Motion Spring。
- CSS Backdrop Filter。

Gooey 处理背景形状层，不对文字与图标进行模糊。

## 19.5 动画参数

建议初始值：

```text
Transition Duration: 180–320ms
Spring Stiffness: 320
Spring Damping: 28

Hover Scale: 1.02
Active Scale: 0.97

Merge Distance: 8–16px
```

根据实际效果调整。

需要避免：

- 按钮抖动。
- 融合轮廓锯齿。
- 过度发光。
- 大面积重绘。
- 多组件同时播放高开销滤镜。

## 19.6 性能降级

提供：

- 减少动态效果。
- 减少透明效果。
- 高对比度模式。

低性能设备可关闭复杂融合渲染。

Windows、macOS、Linux 的 WebView 效果需要分别验证。

## 19.7 Glass 使用范围

重点使用：

- 顶部浮动按钮组。
- 搜索浮层。
- 右键菜单。
- 悬浮工具栏。
- 白板工具栏。
- 小型弹窗。
- Segmented Control。

适度使用：

- 侧边栏。
- 卡片。
- Widget。

不建议大量用于：

- 长篇笔记正文。
- 代码编辑区。
- 密集数据表格。
- 大型日历网格。

---

# 20. 各页面 UI 规范

## 20.1 主页

主页采用信息看板。

顶部：

- 页面名称。
- 当前日期。
- 添加 Widget。
- 编辑布局。
- 更多操作。

下方：

- 响应式网格。
- 各插件贡献的 Widget。
- 卡片化信息展示。

默认状态不显示网格线。

编辑时显示网格辅助线与拖动控制柄。

## 20.2 笔记页面

建议：

```text
┌──────────┬──────────────┬─────────────────────┐
│ Sidebar  │ Note List    │ Editor              │
│          │              │                     │
│ Notes    │ Document A   │ Document Title      │
│ Folders  │ Document B   │                     │
│ Tags     │ Document C   │ Rich Text Content   │
└──────────┴──────────────┴─────────────────────┘
```

笔记编辑区域需要适当最大宽度。

编辑体验优先于装饰性 UI。

## 20.3 日历页面

顶部：

- 日 / 周 / 月切换。
- 日期导航。
- 今日按钮。
- 新建日程。
- 筛选。

主体：

- 日历网格。
- 任务列表。
- 事件详情。

事件使用低饱和颜色区分。

## 20.4 想法页面

建议卡片流或简洁列表布局。

顶部固定快速输入区域。

提供：

- 全部。
- 待整理。
- 已整理。
- 收藏。
- 归档。

记录卡片可进行快速转换。

## 20.5 订阅页面

顶部显示统计卡片。

主体包含：

- 订阅列表。
- 即将扣费。
- 分类统计。
- 支出趋势。

用户可以切换列表与卡片视图。

金额使用等宽数字或 Tabular Numbers。

## 20.6 白板页面

白板画布尽可能占据主区域。

工具栏使用悬浮式 Liquid Glass 设计。

左侧主侧边栏可折叠。

需要保存、缩放、导出等操作。

## 20.7 插件管理页面

顶部标签：

- 已安装。
- 官方插件。
- 发现。
- 更新。

插件卡片包含：

- 图标。
- 名称。
- 描述。
- 版本。
- 作者。
- 启用状态。
- 管理操作。

点击插件进入详细页面。

插件详情包含：

- 简介。
- 权限。
- 数据占用。
- 版本。
- 更新记录。
- 卸载。

## 20.8 设置页面

建议设置分类：

```text
设置
├── 通用
├── 外观
├── 侧边栏
├── 快捷键
├── 通知
├── 数据管理
├── 备份与同步
├── 插件权限
├── 隐私与安全
└── 关于
```

采用左侧分类 + 右侧设置项的布局。

---

# 21. 全局交互规范

## 21.1 快捷键

建议：

| 操作 | 快捷键 |
|---|---|
| 全局搜索 | Ctrl/Cmd + K |
| 快速收集 | Ctrl/Cmd + Shift + Space |
| 新建内容 | Ctrl/Cmd + N |
| 打开设置 | Ctrl/Cmd + , |
| 关闭当前标签 | Ctrl/Cmd + W |
| 撤销 | Ctrl/Cmd + Z |
| 重做 | Ctrl/Cmd + Shift + Z |

快捷键需要避免与系统快捷键冲突。

## 21.2 反馈状态

所有异步操作必须提供：

- Loading。
- Success。
- Error。
- Empty。
- Disabled。

不允许用户点击按钮后完全没有反馈。

## 21.3 错误处理

错误提示需要：

- 易于理解。
- 避免直接显示底层堆栈。
- 提供重试操作。
- 记录详细日志。
- 不因单个插件报错导致整个应用崩溃。

## 21.4 删除操作

需要明确区分：

- 删除。
- 移入回收站。
- 永久删除。
- 卸载插件。
- 清除插件数据。

危险操作提供确认对话框。

---

# 22. 系统设置与首次启动

## 22.1 首次启动流程

提供简洁引导：

1. 欢迎页。
2. 选择主题。
3. 选择需要启用的官方插件。
4. 可选配置 S3。
5. 进入主页。

允许跳过云同步配置。

## 22.2 数据设置

提供：

- 查看本地数据库位置。
- 查看附件空间占用。
- 数据完整性检查。
- 导出完整备份。
- 导入备份。
- 恢复备份。
- 清理缓存。

## 22.3 插件设置

提供：

- 插件开关。
- 已授予权限。
- 权限撤销。
- 插件存储占用。
- 插件更新。
- 插件卸载。

---

# 23. 安全设计

## 23.1 基本原则

遵循最小权限。

所有第三方插件默认不可信任。

插件只有在用户授权后才能访问相关资源。

## 23.2 Tauri IPC

所有 IPC Commands 必须进行：

- 参数校验。
- 身份校验。
- 权限校验。
- 错误处理。

不能存在第三方插件可以调用的万能 SQL 或万能文件系统命令。

## 23.3 WASM 安全

限制：

- 内存。
- 执行时间。
- 可访问 Host Functions。
- 文件权限。
- 网络权限。
- 资源使用量。

不要让第三方插件 WASM 获得无约束 WASI 环境。

## 23.4 插件 UI

对于不可信的第三方 UI：

- 严格区分 Core 和插件运行上下文。
- 不允许直接访问 Core DOM。
- 不允许任意调用 Tauri Commands。
- 所有消息经过代理。
- 验证插件身份。
- 验证权限。
- 限制请求大小。
- 限制频率。
- 使用明确的 CSP。

## 23.5 S3 凭据

S3 Access Key 和 Secret Key 不得保存在普通 SQLite 配置表的明文字段中。

不得写入日志。

不得暴露给插件。

不得上传到云端同步数据。

---

# 24. 数据一致性与稳定性

## 24.1 数据库操作

所有复杂写入使用事务。

数据库开启合理的 WAL、foreign_keys 和 busy_timeout 设置。

确保多个业务模块不会随意操作数据库连接。

## 24.2 自动保存

笔记、白板、主页布局使用可靠的自动保存策略。

需要处理：

- 连续输入。
- 页面切换。
- 应用关闭。
- 程序异常。
- 写入失败。

UI 显示保存状态。

## 24.3 插件异常

插件崩溃后：

- 不影响 Core。
- 不破坏数据库。
- Widget 显示错误状态。
- 允许重试。
- 允许禁用问题插件。

## 24.4 同步异常

同步失败不能阻止本地使用。

需要：

- 本地排队。
- 自动重试。
- 错误展示。
- 状态恢复。

---

# 25. 性能要求

目标是常规桌面设备上流畅使用。

需要重点优化：

- 启动速度。
- 插件延迟加载。
- React 重渲染。
- Dashboard 拖拽性能。
- 大量笔记列表。
- SQLite 查询。
- 搜索索引。
- 白板内存使用。
- 背景同步。
- Liquid Glass 动画。

具体性能目标可以先设置为：

- 普通页面切换无明显卡顿。
- Widget 拖动尽量保持接近 60 FPS。
- 大型列表使用虚拟滚动。
- 插件未启用时不加载其业务资源。
- 后台同步不阻塞主线程。
- 输入过程中不执行耗时同步数据库操作。

具体启动时间与内存指标应通过实际测试确定并记录基线。

---

# 26. 自动化测试要求

## 26.1 Core Tests

测试：

- 插件注册。
- 插件启用与禁用。
- 插件卸载。
- 数据库命名空间。
- 表所有权校验。
- 数据库迁移。
- 跨插件访问拒绝。
- Resource API 授权。
- 同步日志事务一致性。

## 26.2 Dashboard Tests

测试：

- 添加 Widget。
- 删除 Widget。
- 拖动。
- 调整尺寸。
- 自动网格对齐。
- 保存布局。
- 恢复布局。
- 插件禁用后的占位。
- 重新启用后的恢复。

## 26.3 Sync Tests

使用本地 S3 兼容测试服务。

测试：

- 连接成功。
- 错误凭据。
- 备份。
- 恢复。
- 增量同步。
- 双设备同步。
- 离线修改。
- 冲突保留。
- 重复变更去重。
- 网络中断。
- 文件损坏。
- 错误恢复密钥。
- 附件同步。
- 缺失插件的数据保留。

## 26.4 Plugin Tests

测试：

- 本地安装包。
- Manifest 校验。
- 表创建。
- 启用与禁用。
- Widget 注册。
- 命令注册。
- 权限提示。
- 权限撤销。
- 非法数据库操作拒绝。
- 非法 IPC 拒绝。
- 插件运行超时。
- 升级与回滚。

## 26.5 Business Tests

至少覆盖：

- 新建、编辑、删除笔记。
- 新建任务。
- 修改日程。
- 碎片笔记转换。
- 订阅费用计算。
- 订阅到期提醒。
- 白板保存和恢复。
- 全局搜索。

---

# 27. 开发阶段及交付顺序

请按照以下顺序推进，但最终目标是完成全部功能。

## Phase 1：工程初始化

完成：

- Monorepo。
- Tauri。
- React。
- Tailwind。
- 基础 UI。
- Rust Core。
- 路由。
- 状态管理。
- 基础日志。
- 开发脚本。

验收：

程序能启动并正常关闭。

## Phase 2：Core Database

完成：

- SQLite 连接。
- Core 表。
- Schema Registry。
- Plugin Table Ownership。
- Database API。
- 事务。
- 迁移。

验收：

一个插件只能读取和修改属于自己的表。

## Phase 3：Plugin Runtime

完成：

- Manifest。
- 安装器。
- Extism Host。
- 权限系统。
- 插件生命周期。
- Widget 注册协议。
- Command Registry。
- Resource API。
- Focus Timer 示例插件。

验收：

第三方插件无需重新编译主应用即可安装、启用、禁用和卸载，并能使用被授权的 API。

## Phase 4：Dashboard

完成：

- 主页。
- 网格布局。
- WidgetHost。
- WidgetPicker。
- 编辑模式。
- 拖动。
- 尺寸调整。
- 布局存储。
- 插件 Widget。

验收：

可以自由组合、保存和恢复主页。

## Phase 5：Sync Core

完成：

- S3 Provider。
- 凭据存储。
- Backup。
- Restore。
- Change Log。
- 增量同步。
- 冲突处理。
- 加密。
- 同步设置 UI。

验收：

两套独立本地数据目录可通过同一 MinIO/S3 Vault 交换数据；并且可以使用备份恢复数据。

## Phase 6：Liquid UI

完成：

- Design Tokens。
- 明暗主题。
- App Shell。
- Liquid Button。
- Liquid Glass Group。
- 浮动工具栏。
- 命令面板。
- 动效。
- 可访问性与性能降级。

验收：

全局 UI 统一，融合按钮达到参考效果，不能影响正常操作。

## Phase 7：Notes

完成全部笔记功能与 Widgets。

验收：

完整 CRUD、编辑、搜索、关联、持久化与恢复。

## Phase 8：Calendar

完成日程、任务、重复规则、提醒与 Widgets。

验收：

可以创建和管理完整日程、待办，并触发已配置的提醒。

## Phase 9：Fragments

完成想法收集、整理、转换与 Widgets。

验收：

想法能够保存并转换为其他插件资源。

## Phase 10：Subscriptions

完成订阅管理、付款记录、费用统计、到期提醒与 Widgets。

验收：

月度实际支出和等效月均成本计算准确。

## Phase 11：Whiteboard

完成白板、保存、导出、资源引用与 Widgets。

验收：

白板能够创建、编辑、关闭后恢复。

## Phase 12：整合与测试

完成：

- 全局搜索。
- 资源联动。
- 跨插件协作。
- 备份恢复。
- 多设备同步。
- 自动化测试。
- UI 细节。
- 性能优化。
- 安全检查。
- 构建打包。

最终完成后提供真实的功能完成情况和测试结果。

---

# 28. 开发过程必须维护的文档

请在 `docs/` 下持续更新：

```text
docs/
├── architecture/
│   ├── overview.md
│   ├── core-services.md
│   └── decisions.md
│
├── database/
│   ├── schema.md
│   ├── plugin-ownership.md
│   └── migrations.md
│
├── sync/
│   ├── architecture.md
│   ├── protocol.md
│   ├── backup.md
│   ├── conflicts.md
│   └── encryption.md
│
├── plugin-development/
│   ├── getting-started.md
│   ├── manifest.md
│   ├── sdk.md
│   ├── permissions.md
│   └── widgets.md
│
├── design-system/
│   ├── tokens.md
│   ├── components.md
│   ├── heroui.md
│   └── interactions.md
│
└── user-guide/
    ├── dashboard.md
    ├── plugins.md
    └── sync.md
```

根目录增加：

`PROGRESS.md`

每阶段记录：

- 已完成内容。
- 当前未完成内容。
- 测试结果。
- 技术问题。
- 下一阶段。

此外，重大架构调整需要记录 Architecture Decision Record。

---

# 29. 开发中的禁止事项

以下内容不能出现：

1. 不允许把 Dashboard 实现为普通插件。
2. 不允许每个插件单独使用自己的 SQLite 数据库文件。
3. 不允许第三方插件直接获取数据库文件或连接。
4. 不允许插件直接修改其他插件表。
5. 不允许使用普通文件复制代替在线 SQLite 一致性备份。
6. 不允许多设备同步直接互相覆盖完整数据库。
7. 不允许把 S3 Secret Key 明文写入 SQLite 或日志。
8. 不允许使用不安全的 iframe 作为第三方插件安全隔离的全部措施。
9. 不允许把 Extism 当成完整浏览器或 Node.js 运行时。
10. 不允许第三方插件在高权限 React 主界面任意执行代码。
11. 不允许为了实现玻璃视觉效果而牺牲阅读体验。
12. 不允许把按钮做成没有功能的装饰。
13. 不允许所有页面共享同一套硬编码 Mock 数据。
14. 不允许在 Core 中到处直接引用某个官方插件内部的数据表。
15. 不允许把业务逻辑全部写在 React 页面组件内部。
16. 不允许在没有测试的情况下宣称数据同步可靠。
17. 不允许依赖某个 S3 提供商特有能力却宣称所有兼容服务均受支持。
18. 不允许将第三方插件卸载等同于自动删除全部用户数据。

---

# 30. 最终验收清单

全部项目开发完成后，需要逐项检查：

## 主程序

- [ ] 桌面应用正常启动。
- [ ] 侧边栏正常工作。
- [ ] 多标签页正常工作。
- [ ] 明暗主题正常工作。
- [ ] 设置能够持久化。
- [ ] 窗口状态能够恢复。

## Dashboard

- [ ] 可以添加 Widget。
- [ ] 可以删除 Widget。
- [ ] 可以拖动。
- [ ] 可以缩放。
- [ ] 自动吸附网格。
- [ ] 支持撤销重做。
- [ ] 可以保存布局。
- [ ] 重启后布局保持。
- [ ] 禁用插件不破坏布局。

## Plugin System

- [ ] 可以安装第三方插件。
- [ ] 可以启用与禁用。
- [ ] 可以卸载。
- [ ] 可以注册页面。
- [ ] 可以注册 Widget。
- [ ] 可以注册命令。
- [ ] 可以申请创建数据表。
- [ ] 数据权限真正生效。
- [ ] 非法请求被拒绝。
- [ ] 插件出错不导致主程序崩溃。

## Sync

- [ ] 支持配置 S3。
- [ ] 支持 MinIO。
- [ ] 可连接兼容的七牛云 Kodo。
- [ ] 可以自动备份。
- [ ] 可以手动备份。
- [ ] 可以恢复。
- [ ] 支持增量同步。
- [ ] 支持离线变更。
- [ ] 支持多设备。
- [ ] 不会静默覆盖冲突数据。
- [ ] 远端数据经过客户端加密。
- [ ] 错误凭据与错误密钥有明确提示。

## Notes

- [ ] 新建、编辑和删除。
- [ ] 自动保存。
- [ ] 文件夹和标签。
- [ ] 搜索。
- [ ] 导入导出。
- [ ] 版本历史。
- [ ] 关联其他资源。

## Calendar

- [ ] 日、周、月视图。
- [ ] 日程管理。
- [ ] 任务管理。
- [ ] 重复规则。
- [ ] 提醒。
- [ ] 任务日历联动。

## Fragments

- [ ] 快速收集。
- [ ] 分类整理。
- [ ] 搜索。
- [ ] 转为笔记。
- [ ] 转为任务。
- [ ] 添加到白板。

## Subscriptions

- [ ] 添加订阅。
- [ ] 编辑订阅。
- [ ] 付款记录。
- [ ] 到期提醒。
- [ ] 实际支出统计。
- [ ] 预计扣费统计。
- [ ] 月均成本统计。
- [ ] 年度统计。

## Whiteboard

- [ ] 创建白板。
- [ ] 编辑。
- [ ] 自动保存。
- [ ] 导出。
- [ ] 资源引用。
- [ ] 重启后恢复。

## UI

- [ ] 整体视觉统一。
- [ ] 侧边栏达到设计要求。
- [ ] Liquid Glass 效果正常。
- [ ] 按钮融合效果正常。
- [ ] 动效自然。
- [ ] 支持减少动态效果。
- [ ] 支持减少透明效果。
- [ ] 暗色模式正常。
- [ ] 无明显布局错乱。
- [ ] 关键操作支持键盘。

## 测试与交付

- [ ] TypeScript 类型检查通过。
- [ ] Rust 代码测试通过。
- [ ] 核心集成测试通过。
- [ ] UI 自动化测试通过。
- [ ] 开发文档完整。
- [ ] 插件开发示例可运行。
- [ ] 项目可以构建桌面安装包。

---

# 31. 官方技术参考资料

开发前请查阅以下官方资料，并以对应依赖版本的文档为准。

Tauri：
https://v2.tauri.app/

Tauri Security：
https://v2.tauri.app/security/

Tauri Capabilities：
https://v2.tauri.app/security/capabilities/

React：
https://react.dev/

Tailwind CSS：
https://tailwindcss.com/

shadcn/ui：
https://ui.shadcn.com/

Motion：
https://motion.dev/

Extism：
https://extism.org/

Extism JavaScript PDK：
https://github.com/extism/js-pdk

React Grid Layout：
https://github.com/react-grid-layout/react-grid-layout

Tiptap：
https://tiptap.dev/

Excalidraw：
https://docs.excalidraw.com/

SQLite：
https://sqlite.org/

SQLite Online Backup：
https://sqlite.org/backup.html

SQLite Authorizer：
https://sqlite.org/c3ref/set_authorizer.html

AWS SDK for Rust：
https://docs.aws.amazon.com/sdk-for-rust/

七牛云 S3 服务域名：
https://developer.qiniu.com/kodo/4088/s3-access-domainname

七牛云 S3 API 兼容说明：
https://developer.qiniu.com/kodo/4087/compatible-s3-api

---

# 32. 最终执行要求

现在请正式开始开发。

首先检查当前项目目录和运行环境。

如果目录为空，则创建完整项目工程。

如果已有工程，则分析现有代码后继续实现。

开发过程中：

1. 严格执行本文档定义的 Core、Dashboard 和 Plugin 架构。
2. 优先完成数据库权限、插件运行时、Widget API 和 Sync Core 等长期基础设施。
3. 在基础设施完成后持续实现所有官方插件功能。
4. 每个阶段都必须保留可运行的代码。
5. 每完成一个阶段运行测试，并修复实际发现的问题。
6. 持续维护 PROGRESS.md。
7. 不要以静态演示页面代替真实业务功能。
8. 不要只输出后续开发计划而不执行。
9. 遇到问题时优先使用现有项目和官方文档研究解决方案。
10. 遇到环境、平台或凭据限制时，明确记录，并完成能够在本地验证的部分。
11. 优先交付可靠、可维护的代码，不为了赶进度绕过安全边界。
12. 最终提供运行命令、测试结果、完成清单和剩余问题。

**最终目标是交付一款真正可运行、可持续扩展、数据安全、具有完整插件生态基础和高质量 Liquid Glass 界面的 All-in-One 桌面软件，而不是一组相互独立的功能原型。**

请立即从仓库检查、技术环境验证和工程初始化开始，按阶段持续实施。
