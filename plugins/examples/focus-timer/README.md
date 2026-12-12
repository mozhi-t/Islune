# Focus Timer

这是运行在 Extism 中的真实第三方插件，未在主程序中预编译。WASM 不依赖 DOM、Node.js、setTimeout 或网络；状态由宿主 SQLite 保存，到时事件由 Core Scheduler 调用 `handle_event`。

在项目根目录执行：

```powershell
pnpm --filter @workspace/plugin-cli start build plugins/examples/focus-timer
pnpm --filter @workspace/plugin-cli start pack plugins/examples/focus-timer
```

从 Islune 的插件管理页面选择生成的 `.workspace-plugin` 文件，检查权限并确认来源后安装。允许访问自身存储即可运行；提醒及后台完成需要另外授予通知和调度权限。权限撤销不会丢失专注数据。卸载默认保留数据。

编译器安装说明参见 `docs/plugin-development/getting-started.md`。插件包为本地开发示例，默认不签名。

安装后可在命令面板执行开始、暂停、重置和完成；侧边栏的“专注记录”显示最近 20 条真实记录。全局搜索会调用插件的 `search_sessions`，搜索最近 100 条记录的日期和时长，点击结果定位对应记录。“专注偏好”设置入口可修改 1–240 分钟的默认时长，正在运行的时段保持原有时长。
