# 交互规范

当前基础控件的交互与短动画由 HeroUI 提供。业务操作立即执行；动画不延迟切换、提交、取消或关闭。详细菜单与编辑器约定见 [HeroUI 组件系统](heroui.md)。

## 动画

Button 按住缩至 0.97；圆形入口保持 56px。PageActions 只对工具槽位做 translate3d 与 opacity，使用可中断 FloatingSpring，停稳后停止 requestAnimationFrame；展开后可立即点击，Escape 收起并恢复编辑入口焦点。禁用按钮保持不透明背景。

FloatingMenu 进入 150ms、退出 100ms，使用 ease-out；换边、内容和色盘尺寸变化不重播入场。退出时禁止指针操作，保留最后有效坐标和内容。色板内容 160ms transform／opacity；背景中段与底部端片 180ms，只改变 scaleY／translateY，上下端片保持14px高度与12px圆角，不缩放圆角。反向切换从当前状态继续，同一目标不重启。

SettingChildren 在用户操作后弹性展开，首次读取偏好直接呈现。关闭立即设 inert、aria-hidden，必要时焦点返回父开关，退出后隐藏。Windows 材质切换后的衔接只属于桌面宿主。

减少动态偏好实时生效：取消按压形变、菜单与展开过渡，直接落位；控件值、键盘和表单行为保留。高对比保留明确边界；强制颜色使用系统色。减少透明用于原生窗口框架。

## 焦点与关闭

HeroUI 负责 Modal 焦点限制、Escape 和焦点恢复。共享 FloatingMenu 处理最上层的外部 pointerdown 与键盘移动。preserveFocus 模式关闭 React Aria 自动滚动／失焦回调，由明确的外部点击、Escape 和 focusin 关闭；body/html 不作为有效原焦点范围。普通菜单保留库自身关闭逻辑。

文字选区工具条关闭后记录该选区，避免延迟 selectionchange 将其重新打开；主动拖选、键盘扩选或重新双击选择可再次显示。段落格式状态根据目标块及列表／引用祖先判断，正文只在普通 paragraph 上高亮。

## 保存与危险操作

主页显式编辑与保存，收起工具保留布局草稿与撤销历史；笔记和白板自动保存，失败保留草稿与重试入口。危险操作使用应用内确认，默认聚焦取消。禁用插件保留数据；永久删除、清除插件数据和数据库恢复保持明确区分。

实际执行结果见 [PROGRESS.md](../../PROGRESS.md)；浏览器交互验证不能代替真实桌面 IPC、系统按键或跨平台 WebView 验收。
