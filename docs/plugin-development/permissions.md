# 权限与运行限制

首次安装默认只授予插件已声明的 `storage.own`。可在插件管理中授权其他能力。升级时保留仍在声明范围内的授权，新增权限需手动开启。

权限逐次检查。禁用、卸载或撤销权限后，现存 WASM 上下文不能继续调用对应 API。

| 权限                              | 用途                      |
| --------------------------------- | ------------------------- |
| storage.own                       | 自身声明表 CRUD、KV、设置 |
| notifications.send                | 发送通知                  |
| resources.read / resources.write  | 授权后的跨插件资源        |
| events.publish / events.subscribe | Core 事件总线             |
| scheduler.own                     | 创建和取消自身定时任务    |
| files.select                      | 选择导入文件和导出位置    |
| clipboard.image                   | 导入剪贴板图片            |
| links.open                        | 打开外部链接              |

桌面端嵌入式页面和小组件读取[参考汇率](sdk.md#查询参考汇率)时也会检查 `storage.own`。所有发布者使用相同的授权规则，插件只能读取宿主提供的固定汇率表。

Host 使用 Extism 1.41，关闭 HTTP 和文件加载特性，只从已经验证的字节加载 WASM。WASI 不挂载任何文件路径，不授予 HTTP 主机，内存上限 2048 页（128 MiB）、执行超时 2 秒、每调用燃料 1 亿，初始化燃料 3 亿。请求和响应各上限 256 KiB，每插件和每窗口每秒最多 30 次入口调用。

插件不能获取 SQLite 文件、S3 凭据或原生通用 IPC。独立窗口必须没有 Tauri capabilities，只通过宿主验证的窗口标签和随机会话令牌进行代理调用；具体 UI 隔离入口由桌面程序管理。插件输出作为 React 文本渲染，不能注入 HTML。
