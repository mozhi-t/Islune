# Islune - 星序

<!-- impeccable:product-schema 1 -->

## Platform

web

Tauri 2 桌面宿主中的 React 界面，首个交付平台为 Windows；并非移动端应用。

## Users

单个当前用户。用户在同一应用中管理笔记、日程与任务、碎片想法、订阅开销和白板。

## Product Purpose

把个人记录和日常安排放在一处，主页可配置不同工具的小组件；支持真实本地数据、插件、加密备份和同步。

## Constraints

- 用户明确采用单用户、单份当前数据库、附件和配置；没有产品工作空间创建或切换。
- 沿用 Tauri 2、React、TypeScript、Rust、SQLite 和现有 pnpm Monorepo。
- 左侧仅保留图标入口，无品牌文字、搜索框；不显示业务顶部导航及标签栏。窗口使用自绘标题栏，提供拖动、最小化、最大化/还原和关闭。
- 页面操作使用右下角独立竖向圆形图标按钮。主页编辑入口展开子操作，收起保留草稿。
- 右侧内容保持纯白，作为四角轻微圆角面板；顶部和左侧使用 Windows 壁纸云母材质，浏览器及不支持的系统使用浅色底。清理旧渐变和蓝色悬停边圈。
- 开关和滑条的静止滑块是白色，无玻璃高光；按住滑块才进入玻璃折射、变形和拖动状态。轨道点击与键盘仍有原生语义。
- 参考用户提供的四张控件样张以及 AndroidLiquidGlass、liquid-glass-webgl 的代码和演示。
- 不自动提交或推送 Git。

## Accessibility

图标保留可访问名称；保留键盘焦点、原生输入和减少动态、透明度及高对比降级。

## Source of Truth

以上均来自用户的项目计划及本轮明确修订。完整业务需求见 docs/requirements.md，验证与未验证范围见 PROGRESS.md。
