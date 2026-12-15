# Islune

<!-- impeccable:product-schema 1 -->

## Platform

web

桌面端使用 Tauri 2 承载 React 界面，本文描述桌面端的设计要求。

## Users

希望在本地管理个人信息、自由组合插件并在多台设备间同步数据的用户。

## Product Purpose

把个人记录和日常安排放在一处，主页可配置不同工具的小组件；支持真实本地数据、插件、加密备份和同步。

## Constraints

- 沿用 Tauri 2、React、TypeScript、Rust、SQLite 和现有 pnpm Monorepo。
- 左侧仅保留图标入口，无品牌文字、搜索框；不显示业务顶部导航及标签栏。窗口使用自绘标题栏，提供拖动、最小化、最大化/还原和关闭。
- 页面操作使用右下角独立竖向圆形图标按钮。主页编辑入口展开子操作，收起保留草稿。
- 右侧内容使用圆角面板，配色可选浅色、深色或跟随系统。顶部和左侧在受支持的 Windows 系统上使用对应主题的壁纸云母材质，其余环境使用实色背景。
- 主程序、官方插件和共享基础组件统一采用 HeroUI v3；保留轻量、流畅的交互动画和原生键盘、焦点及表单语义。组件开发前通过 HeroUI React MCP 查阅官方文档，具体要求见 DEVELOPMENT.md。

## Accessibility

图标保留可访问名称；保留键盘焦点、原生输入和减少动态、透明度及高对比降级。

## Source of Truth

参阅[产品需求](docs/requirements.md)和[设计规范](DESIGN.md)。
