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
    fontFamily: 'HarmonyOS Sans, HarmonyOS Sans SC, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, Microsoft YaHei, sans-serif'
    fontSize: '28px'
    fontWeight: 650
    letterSpacing: '-0.8px'
  title:
    fontSize: '20px'
    fontWeight: 630
  body:
    fontFamily: 'HarmonyOS Sans, HarmonyOS Sans SC, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, Microsoft YaHei, sans-serif'
    fontSize: '15px'
    fontWeight: 400
  list-marker:
    fontFamily: 'Times New Roman, Times, serif'
  code:
    fontFamily: 'ui-monospace, Cascadia Code, Consolas, Liberation Mono, monospace'
  button:
    fontSize: '14px'
  subheading:
    fontSize: '16px'
  secondary:
    fontSize: '12px'
rounded:
  control: '12px'
  button: '12px'
  surface: '12px'
  menu: '12px'
  dialog: '12px'
  chip: '12px'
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

这是供单个当前用户持续操作的桌面工具。右侧页面与普通内容在浅色主题下采用纯白，在深色主题下采用深灰，用文字层级、间距和边界组织记录。顶部自绘标题栏与左侧图标导航共用 Windows 壁纸云母窗口背景。

桌面交互统一采用 HeroUI v3。按钮、表单、开关、滑条、分段导航、弹窗、菜单和消息提示由成熟组件承担状态、键盘与焦点行为；视觉反馈使用轻量按压、选中变化和短进出动画。自研液态玻璃、WebGL 背景捕获和光学形变已退出桌面运行路径。

新增或修改 UI 组件前，必须使用 HeroUI React MCP 查阅对应版本的官方文档和示例，核对组件组合、API 与变体，再按本设计规范实现。优先选择功能对应的官方组件；共享封装保留官方的键盘、焦点和表单行为。

官方组件或组件组合无法覆盖需求时才补充自定义实现。交付说明和组件文档须明确记录未使用 HeroUI 的部分及原因。 [组件开发要求](docs/design-system/heroui.md#组件开发要求)

**Key Characteristics:**

- 纯白或深灰内容背景与中性导航状态。
- HeroUI 控件、清晰标签与可见键盘焦点。
- 独立圆形页面操作与短暂、可减少的动态反馈。
- 表单校验、业务提交和错误恢复不等待动画。

## Colors

纯白或深灰承载内容。主题色表达主要操作、选中和数值状态，默认使用动作蓝。中性色表达次要动作与当前入口，危险红用于对应的操作和反馈。

### Primary

- **动作蓝**：主要按钮、选中控件、输入光标和选中文字。
- **危险红**：危险操作与错误。状态徽标由 HeroUI 的相应语义色表达。

### Neutral

- **纸白**：右侧页面、内容面、表单和浮层。
- **墨色**：标题、正文与主要图标。
- **辅助灰**：说明和元信息。
- **分隔灰**：内容分组、输入和表单底部边界。
- **选中灰与控件灰**：图标轨道、筛选、设置分类和次要按钮。

**主题设置。** 外观页顶部以缩略卡片展示浅色、深色和跟随系统，主题色下拉框支持预设和自定义颜色。色点显示所选颜色，界面按当前主题调整强调色的对比度。桌面主题变化从随机窗口角落呈圆形揭幕，启用减少动态效果时即时切换。Windows 壁纸云母用于顶部和左侧窗口框架。

## Typography

桌面宿主界面的西文使用 HarmonyOS Sans，简体中文使用 HarmonyOS Sans SC，字体缺少的字形回退到系统字体。宿主正文采用 15px，常用控件文字采用 14px。应用设置分类标题采用 23px，分组标题采用 17px，设置项标题采用 15px 中等字重，副标题采用 13px 常规字重和辅助灰。各插件使用自身的字号。

笔记正文保留既有富文本规则：行内代码用等宽字体、浅灰底和适量内边距；列表标记使用动作蓝，编号用 Times New Roman、Times、serif 及等高等宽数字。无序列表前三层依次使用圆点、方块和三角形。金额、统计和滑条数值使用等宽数字，避免更新时横向跳动。

## Layout

主窗口由顶部自绘标题栏、左侧图标轨道和右侧可滚动内容面组成。标题栏高 36px，轨道宽 64px，内容面四角圆角 12px，右侧和底部各留 8px。没有业务顶部导航或文字侧栏。

内容常规内边距为顶部 24px、横向 40px，底部为浮动操作预留 116px。宽度不超过 1100px 时顶部和横向边距收为 20px/28px；不超过 800px 时为 16px/22px。高度不超过 740px 时轨道入口收为 38px。

设置页在桌面最小窗口尺寸下仍保留左侧分类栏，竖向分割线延伸至内容面底边。右侧设置项独立滚动，切换分类时从该分类顶部显示。

页面动作固定在右下方，使用逐个独立的圆形图标按钮，间隔 14px。主页编辑入口保留展开、收起、键盘移动和草稿状态。筛选、币种、行操作和编辑器格式操作继续放在其影响的内容附近。

笔记工作区保留可调整侧栏、文档树、大纲、段落书签和独立滚动区域。日历、主页网格、图表、编辑器和白板保留各自业务布局；Excalidraw、Tiptap 和现有第三方视图继续负责专业内容交互。

## Elevation & Depth

普通内容采用平面白底与浅边线。浮层采用实色背景和柔和阴影建立层级，不再采样或折射背景。

- **页面圆形动作**：`0 6px 24px rgb(0 0 0 / 12%)`。
- **菜单**：`0 8px 30px rgb(0 0 0 / 14%)`。
- **弹窗**：`0 16px 60px rgb(0 0 0 / 18%)`。

**The Solid Surface Rule.** 控件和浮层使用 HeroUI 的实色表面；Windows 原生云母只属于窗口框架，不重新引入组件级光学渲染器。

## Shapes

普通圆角矩形统一使用12px圆角，包括按钮、输入框、菜单、卡片、提示和弹窗。HeroUI圆角尺寸及页面样式均引用共享--radius；支持时使用superellipse(1.25)平滑曲线，不支持时回退为普通圆角。独立圆形页面动作、头像和颜色圆点保持圆形，开关轨道和滑块保留原生形状；拼接边界保留必要的直角。小尺寸方形复选框使用独立圆角，普通 16px 复选框为 7px，18px 任务清单优先级复选框为 8px。

开关、滑条和分段导航使用 HeroUI 自带轨道与指示器，不保留旧滑块的固定光学尺寸、压力膨胀或拖拽选中预览。控件外观不改变其键盘和表单语义。

## Components

### Buttons

共享 Button 将 default/primary/ghost/danger 映射为 HeroUI 的相应变体。默认高度至少 36px；弹窗操作至少 40px；页面动作使用 frontmatter 的圆形规格。busy 状态显示进度并阻止重复操作。

按压使用 0.97 倍缩放，悬停、焦点、禁用和等待状态沿用 HeroUI。动画以短暂反馈为目的，原生激活和提交即时发生。窗口控制按钮保留 Windows 尺寸和关闭语义。

### Inputs / Fields

Input、Textarea、Select 和 Checkbox 使用 HeroUI。搜索统一采用浅灰底和内阴影，聚焦时加深底色。普通搜索使用 SearchField，带候选项的搜索使用 ComboBox。Field、设置组、卡片、Surface、Dialog、Sheet 和菜单中的普通表单使用灰底 secondary，显式 variant 可覆盖容器默认值。Field 提供标签关联，明确的可访问名称优先于上下文回退。输入保留校验、表单关联、禁用、只读和原生值回调。Select 以选项列表呈现，调用方仍可传入 option 子项。

### Switch / Slider / Tabs

开关和滑条使用 HeroUI 的指针、键盘、焦点和表单行为。滑条即时更新值，结束调整后通过 onValueCommit 提交。目录／大纲采用 HeroUI Tabs，点击和键盘选择立即切换，选中指示器承担状态反馈。

### Dialog / FloatingMenu / Toast

Dialog 使用 HeroUI Modal 的焦点限制、Escape 和退出后焦点恢复。标题与底部操作固定，正文独立滚动；Footer 的表单关联保持有效。默认内容宽度为 560px，compact 最大宽度为 420px，均受视口宽度与高度限制；全屏定位容器负责居中和外侧留白。

FloatingMenu 使用 HeroUI Popover 处理浮层、避让、关闭和进出动画，适配 DOM、文字选区和坐标锚点。编辑器工具条保持选区与编辑焦点。消息提示使用 HeroUI Toast，业务消息仍由宿主状态控制。

### Cards / Chips / Progress

共享 Card、Surface、Badge 和 Progress 分别采用 HeroUI Card、Surface、Chip 和 ProgressBar。普通内容面保持白底及浅边界；状态色只承担语义。

### Motion and accessibility

按钮、菜单、弹窗和选中指示使用 HeroUI 已有的短动态反馈，主页动作保留可中断展开过渡。系统与应用的减少动态设置共同生效；高对比保留清晰文字和边界，减少透明只影响窗口框架。独立插件通过共享 SDK 获得同一套组件与编译后的离线样式。

### 任务清单

任务清单在现有纯白内容面内使用分类侧栏（220px）与单列分组列表，按已过期、日期和无日期组织任务。侧栏保留所有任务、今天、近7天、分类、已完成和回收站；新建入口使用页面右下角独立的52px圆形加号按钮，距右侧和底部24px。窄于或等于800px时，侧栏由标题旁按钮展开为带遮罩的面板，列表继续占据可用宽度。长描述自然换行，日期、分类、标签与更多操作保持可读。

每行以细圆角竖线（3px）和方圆复选框（18px）标识优先级：高为红、中为橙、低为蓝、无为灰。正文保持中性墨色，元信息采用辅助灰；已完成内容以删除线区分。双击描述或聚焦后按Enter、F2进入原位编辑，Enter或失焦提交，Escape取消。

新建、编辑任务和分类使用从底部进入并水平居中的HeroUI官方Sheet，面板宽度受视口限制（最大640px），任务面板高至760px，分类面板高至360px；标题与底部操作固定，表单正文独立滚动。日期、时间、任务菜单分别使用官方DatePicker、TimeField和Dropdown；优先级、重复间隔、备注折叠和分类颜色分别组合RadioGroup、NumberField、Disclosure和ColorPicker，提醒时间使用Select多选下拉列表。表单输入采用secondary灰底变体，移除外投影；分类颜色标签独占一行，色块和代码垂直对齐，颜色弹层在触发控件上方居中，色区为居中的正方形。新任务默认无日期，第一次打开日期选择时选中今天；日期与可选时间分开，未指定时间的提醒以当天23:59为基准。通知与重复分别控制，后续重复规则和停止系列使用明确的独立操作；编辑已有重复任务时，“保存任务”只修改本次。

完成后任务向右退出（220ms），系统或应用减少动态设置将其改为短淡出（120ms）；业务更新即时发生。完成与删除均通过HeroUI Toast提供撤回，提示图标、文字和操作按钮垂直居中，非输入及对话框区域的Ctrl/Cmd+Z也可撤回。回收站复用任务行，提供还原入口、剩余天数与准确到期时间提示，并说明保留30天后自动永久删除。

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
