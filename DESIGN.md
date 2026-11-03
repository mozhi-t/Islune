---
name: Islune - 星序
description: 纯白界面与成熟交互
colors:
  primary: '#086ad8'
  paper: '#fff'
  ink: '#202124'
  muted: '#686b70'
  line: '#ebebec'
  hover: '#f5f5f5'
  selection: '#f1f2f3'
  control: '#f1f2f4'
  control-ink: '#34373b'
  accent-soft: '#f2f5f8'
  danger: '#c84650'
typography:
  headline:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, Microsoft YaHei, sans-serif'
    fontSize: '28px'
    fontWeight: 650
    letterSpacing: '-0.8px'
  title:
    fontSize: '19px'
    fontWeight: 630
  body:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, Microsoft YaHei, sans-serif'
    fontSize: '14px'
    fontWeight: 400
  list-marker:
    fontFamily: 'Times New Roman, Times, serif'
  code:
    fontFamily: 'ui-monospace, Cascadia Code, Consolas, Liberation Mono, monospace'
  button:
    fontSize: '13px'
rounded:
  control: '12px'
  button: '36px'
  surface: '12px'
  menu: '14px'
  dialog: '20px'
  chip: '24px'
  circle: '50%'
spacing:
  control-gap: '7px'
  floating-gap: '14px'
  form-gap: '16px'
  section: '24px'
  page-block: '24px'
  page-inline: '40px'
components:
  button-default:
    backgroundColor: '{colors.control}'
    textColor: '{colors.ink}'
    typography: '{typography.button}'
    rounded: '{rounded.button}'
    height: '36px'
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.paper}'
    rounded: '{rounded.button}'
    height: '36px'
  button-ghost:
    backgroundColor: 'transparent'
    textColor: '{colors.control-ink}'
    rounded: '{rounded.button}'
  button-danger:
    backgroundColor: '{colors.danger}'
    textColor: '{colors.paper}'
    rounded: '{rounded.button}'
  dialog:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.dialog}'
  window-titlebar:
    backgroundColor: 'transparent'
    textColor: '{colors.control-ink}'
    height: '36px'
  input:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '8px 12px'
  navigation-item:
    backgroundColor: 'transparent'
    textColor: '#72757a'
    rounded: '{rounded.control}'
    width: '42px'
    height: '42px'
  badge:
    backgroundColor: '{colors.control}'
    textColor: '{colors.primary}'
    rounded: '{rounded.chip}'
  content-surface:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.surface}'
  floating-action:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.circle}'
    width: '56px'
    height: '56px'
---

# Design System: Islune - 星序

## Overview

**Creative North Star: "纯白界面与成熟交互"**

这是供单个当前用户持续操作的桌面工具。右侧页面与普通内容保持纯白，用文字层级、间距和浅边界组织记录；顶部自绘标题栏与左侧图标导航共用 Windows 壁纸云母窗口背景。界面沿用现有页面结构和工具位置。

桌面交互统一采用 HeroUI v3。按钮、表单、开关、滑条、分段导航、弹窗、菜单和消息提示由成熟组件承担状态、键盘与焦点行为；视觉反馈使用轻量按压、选中变化和短进出动画。自研液态玻璃、WebGL 背景捕获和光学形变已退出桌面运行路径。

**Key Characteristics:**

- 纯白内容背景与中性导航状态。
- HeroUI 控件、清晰标签与可见键盘焦点。
- 独立圆形页面操作与短暂、可减少的动态反馈。
- 表单校验、业务提交和错误恢复不等待动画。

## Colors

白色承载内容；动作蓝表达主要操作、选中和数值状态，中性浅灰表达次要动作与当前入口，危险红只用于相应操作和反馈。

### Primary

- **动作蓝**：主要按钮、选中控件、输入光标和选中文字。
- **危险红**：危险操作与错误。状态徽标由 HeroUI 的相应语义色表达。

### Neutral

- **纸白**：右侧页面、内容面、表单和浮层。
- **墨色**：标题、正文与主要图标。
- **辅助灰**：说明和元信息。
- **分隔灰**：内容分组、输入和表单底部边界。
- **选中灰与控件灰**：图标轨道、筛选、设置分类和次要按钮。

**The White Ground Rule.** 右侧内容背景始终保持纯白；Windows 壁纸云母只用于顶部和左侧窗口框架，系统深色偏好不改变内容区的白底阅读环境。

## Typography

正文与工具标题使用 frontmatter 的系统字体栈，中文回退为 PingFang SC 或 Microsoft YaHei。页面标题、章节标题、正文和控件文字保持现有层级；说明和元信息通常采用较小字号。

笔记正文保留既有富文本规则：行内代码用等宽字体、浅灰底和适量内边距；列表标记使用动作蓝，编号用 Times New Roman、Times、serif 及等高等宽数字。无序列表前三层依次使用圆点、方块和三角形。金额、统计和滑条数值使用等宽数字，避免更新时横向跳动。

## Layout

主窗口由顶部自绘标题栏、左侧图标轨道和右侧可滚动内容面组成。标题栏高 36px，轨道宽 64px，内容面四角圆角 12px，右侧和底部各留 8px。没有业务顶部导航或文字侧栏。

内容常规内边距为顶部 24px、横向 40px，底部为浮动操作预留 116px。宽度不超过 1100px 时顶部和横向边距收为 20px/28px；不超过 800px 时为 16px/22px，设置分类可以横向滚动。高度不超过 740px 时轨道入口收为 38px。

页面动作固定在右下方，使用逐个独立的圆形图标按钮，间隔 14px。主页编辑入口保留展开、收起、键盘移动和草稿状态。筛选、币种、行操作和编辑器格式操作继续放在其影响的内容附近。

笔记工作区保留可调整侧栏、文档树、大纲、段落书签和独立滚动区域。日历、主页网格、图表、编辑器和白板保留各自业务布局；Excalidraw、Tiptap 和现有第三方视图继续负责专业内容交互。

## Elevation & Depth

普通内容采用平面白底与浅边线。浮层采用实色背景和柔和阴影建立层级，不再采样或折射背景。

- **页面圆形动作**：`0 6px 24px rgb(0 0 0 / 12%)`。
- **菜单**：`0 8px 30px rgb(0 0 0 / 14%)`。
- **弹窗**：`0 16px 60px rgb(0 0 0 / 18%)`。

**The Solid Surface Rule.** 控件和浮层使用 HeroUI 的实色表面；Windows 原生云母只属于窗口框架，不重新引入组件级光学渲染器。

## Shapes

输入和普通内容采用适度圆角，菜单和弹窗采用各自的浮层圆角。默认 HeroUI 按钮和徽标保持较圆的轮廓，局部紧凑按钮可按所在工具栏缩小。页面动作保持完整圆形。

开关、滑条和分段导航使用 HeroUI 自带轨道与指示器，不保留旧滑块的固定光学尺寸、压力膨胀或拖拽选中预览。控件外观不改变其键盘和表单语义。

## Components

### Buttons

共享 Button 将 default/primary/ghost/danger 映射为 HeroUI 的相应变体。默认高度至少 36px；弹窗操作至少 40px；页面动作使用 frontmatter 的圆形规格。busy 状态显示进度并阻止重复操作。

按压使用 0.97 倍缩放，悬停、焦点、禁用和等待状态沿用 HeroUI。动画以短暂反馈为目的，原生激活和提交即时发生。窗口控制按钮保留 Windows 尺寸和关闭语义。

### Inputs / Fields

Input、Textarea、Select 和 Checkbox 使用 HeroUI。Field 提供标签关联；明确的可访问名称优先于上下文回退。输入保留校验、表单关联、禁用、只读和原生值回调。Select 以选项列表呈现，调用方仍可传入 option 子项。

### Switch / Slider / Tabs

开关和滑条使用 HeroUI 的指针、键盘、焦点和表单行为。滑条即时更新值，结束调整后通过 onValueCommit 提交。目录／大纲采用 HeroUI Tabs，点击和键盘选择立即切换，选中指示器承担状态反馈。

### Dialog / FloatingMenu / Toast

Dialog 使用 HeroUI Modal 的焦点限制、Escape 和退出后焦点恢复。标题与底部操作固定，正文独立滚动；Footer 的表单关联保持有效。默认内容宽度为 560px，compact 最大宽度为 420px，均受视口宽度与高度限制；全屏定位容器负责居中和外侧留白。

FloatingMenu 使用 HeroUI Popover 处理浮层、避让、关闭和进出动画，适配 DOM、文字选区和坐标锚点。编辑器工具条保持选区与编辑焦点。消息提示使用 HeroUI Toast，业务消息仍由宿主状态控制。

### Cards / Chips / Progress

共享 Card、Surface、Badge 和 Progress 分别采用 HeroUI Card、Surface、Chip 和 ProgressBar。普通内容面保持白底及浅边界；状态色只承担语义。

### Motion and accessibility

按钮、菜单、弹窗和选中指示使用 HeroUI 已有的短动态反馈，主页动作保留可中断展开过渡。系统与应用的减少动态设置共同生效；高对比保留清晰文字和边界，减少透明只影响窗口框架。独立插件通过共享 SDK 获得同一套组件与编译后的离线样式。

## Do's and Don'ts

### 碎片笔记

碎片笔记采用220px标签侧栏与单列白色卡片流，沿用共享按钮、菜单和弹窗。顶部输入卡片与卡片内编辑器使用同一轻量富文本工具栏，右侧显示字数与发送按钮；双击正文原地编辑。卡片顶部展示创建时间和更多菜单，正文标签使用浅蓝底与蓝色文字。父标签包含后代并显示去重数量，侧栏保留全部笔记和回收站。800px以下标签侧栏可折叠，不出现横向页面溢出。菜单复用当前HeroUI FloatingMenu实现。

标签子层级以180ms的共享ease-out曲线向下展开、向上收起，箭头同步旋转；快速切换从当前进度反向过渡。首次显示、键盘操作和减少动态设置直接呈现目标状态，收起的后代不可聚焦。

回收站卡片在创建时间旁显示30天保留期倒计时，附时钟图标与准确到期时间提示。最后一天采用危险色并细化为小时或分钟，超过期限但清理尚未执行时显示等待清理。回收站顶部说明自动永久删除规则，减少动态时继续正常刷新数值。

### Do:

- **Do** 优先组合 HeroUI 组件，保留业务位置、内容和真实状态。
- **Do** 为图标、字段、菜单和选中状态提供清楚的可访问名称。
- **Do** 同时验证鼠标、键盘、焦点恢复、表单提交和小窗口布局。
- **Do** 在失败时保留草稿与实际错误，让业务操作即时响应。

### Don't:

- **Don't** 恢复组件级 WebGL、背景捕获、液桥或压力光学形变。
- **Don't** 用视觉副本替代真实输入、焦点或可访问名称。
- **Don't** 为动效延迟值变更、提交或原生按钮激活。
- **Don't** 在共享 UI 或插件中引入桌面窗口原生材质依赖。
