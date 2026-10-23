# 设计 Tokens

当前样式源为 `packages/ui/src/styles.css`，Tailwind 4 扫描共享包和桌面源码。Tokens 使用 CSS 自定义属性，主题通过根节点 data-theme 切换，不将业务配色写入数据库记录。

| Token           | 浅色    | 深色    |
| --------------- | ------- | ------- |
| --background    | #f6f7f9 | #111318 |
| --sidebar       | #eff1f5 | #191c22 |
| --surface       | #ffffff | #252932 |
| --surface-hover | #f2f4f7 | #303540 |
| --text          | #1b1d22 | #f5f6f8 |
| --muted         | #737987 | #a9afbb |
| --accent        | #3478ed | #74a9ff |
| --accent-soft   | #eaf1ff | #24354d |

默认圆角 18 px；按钮与输入框 11 px；Dialog 22 px。字体优先 Inter，再使用 Segoe UI、PingFang SC、Microsoft YaHei 等系统回退。标题、正文、辅助信息采用明确层级，金额等数值由业务样式使用 tabular 数字。

焦点环采用 accent 的透明混色，需保留键盘 focus-visible。高对比度、减少透明和减少动态效果分别由根节点 class 控制。尚未进行跨 WebView 字体度量和系统级可访问性验收，具体对比度与性能仍需实测。
