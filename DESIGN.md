---
name: Islune - 星序
description: 纯白背景上的液态控件
colors:
  primary: '#086ad8'
  slider-blue: '#0088ff'
  switch-green: '#29c64f'
  paper: '#fff'
  ink: '#202124'
  muted: '#686b70'
  line: '#ebebec'
  hover: '#f5f5f5'
  selection: '#f1f2f3'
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
    fontWeight: 550
    lineHeight: 1.4
rounded:
  badge: '6px'
  control: '12px'
  surface: '14px'
  dialog: '40px'
  pill: '999px'
  circle: '50%'
spacing:
  control-gap: '7px'
  floating-gap: '14px'
  form-gap: '16px'
  section: '24px'
  page-block: '32px'
  page-inline: '40px'
components:
  button-default:
    backgroundColor: 'rgb(255 255 255 / 16%)'
    textColor: '{colors.ink}'
    typography: '{typography.button}'
    rounded: '{rounded.control}'
    padding: '8px 14px'
  button-primary:
    backgroundColor: 'rgb(255 255 255 / 16%)'
    textColor: '{colors.primary}'
    rounded: '{rounded.control}'
    padding: '8px 14px'
  button-ghost:
    backgroundColor: 'transparent'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '8px 14px'
  button-danger:
    backgroundColor: 'rgb(245 170 180 / 16%)'
    textColor: '{colors.danger}'
    rounded: '{rounded.control}'
    padding: '8px 14px'
  dialog:
    backgroundColor: 'rgb(255 255 255 / 64%)'
    textColor: '{colors.ink}'
    rounded: '{rounded.dialog}'
  window-titlebar:
    backgroundColor: 'transparent'
    textColor: '{colors.ink}'
    height: '36px'
  dialog-primary:
    backgroundColor: 'rgb(0 95 207 / 94%)'
    textColor: '#fff'
    rounded: '{rounded.pill}'
    padding: '12px 20px'
  input:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '10px 12px'
  navigation-item:
    backgroundColor: 'transparent'
    textColor: '#72757a'
    rounded: '{rounded.control}'
    width: '42px'
    height: '42px'
  badge:
    backgroundColor: '#f2f5f8'
    textColor: '{colors.primary}'
    rounded: '{rounded.badge}'
    padding: '4px 8px'
  content-surface:
    backgroundColor: '{colors.paper}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
  floating-action:
    rounded: '{rounded.circle}'
    width: '56px'
    height: '56px'
  control-thumb:
    backgroundColor: '{colors.paper}'
    rounded: '{rounded.pill}'
    width: '40px'
    height: '24px'
---

# Design System: Islune - 星序

## Overview

**Creative North Star: "纯白背景上的液态控件"**

这是供单个当前用户持续操作的桌面工具。右侧页面与普通内容保持纯白，用文字层级、间距和极浅边界组织记录；顶部自绘标题栏与左侧图标导航共用 Windows 壁纸云母窗口背景。内容面板以四角12px圆角衔接窗口框架。背景不使用旧蓝粉渐变或整页磨砂；导航只显示图标，右侧直接呈现当前工具。

液态表现集中在可操作的局部。按钮通过背景折射、按压膨胀和独立光效反馈操作；开关与滑条的滑块静止时是没有玻璃高光的白色实体，只有实际抓住滑块才显露折射与弹性变形。按钮悬停不改变底色或高光，按住才出现局部光晕；键盘焦点继续清晰可见。

**Key Characteristics:**

- 纯白内容背景与中性导航状态。
- 静止白色滑块，抓取后才显露液态光学。
- 独立圆形页面操作与可中断弹性反馈。
- 清晰文字、真实输入语义与即时业务提交。

## Colors

白色占据主要面积；蓝色表达动作或数值，绿色表达开关状态，危险色只用于相应操作与反馈。

### Primary

- **动作蓝**：主要按钮文字、输入光标与选中文字。滑条填充使用独立的轨道蓝。
- **状态绿**：只承担开关选中与切换进度。
- **危险红**：危险操作与错误。主页展开后的浅红叉号属于局部状态，不作为背景色铺满页面。

### Neutral

- **纸白**：右侧页面、普通卡片与静止滑块；窗口框架使用系统壁纸云母或浅灰实色。
- **墨色**：标题、正文与图标。
- **辅助灰**：说明和元信息。
- **分隔灰**：输入边框与内容分隔。
- **选中灰**：侧栏当前入口、筛选与设置分类。

**The White Ground Rule.** 右侧内容背景始终保持纯白；Windows 壁纸云母只用于顶部和左侧窗口框架，系统深色偏好不重新引入旧暗色内容背景。

## Typography

正文与工具标题使用现有系统字体栈，中文回退为 PingFang SC 或 Microsoft YaHei。没有单独的营销展示字体。一级标题提供页面定位，正文和组件标签承担长时间操作的阅读。

- **Headline**：页面一级标题，使用 frontmatter 的 headline 角色。
- **Title**：章节标题；列表、设置和 Widget 的标题根据密度使用较小字号。
- **Body**：应用正文；说明通常为 12–13px，段落行高为 1.7。
- **Inline code**：使用 code 等宽字体栈、正文 95% 字号、浅灰 `#f1f2f3` 背景和 4px 圆角，以少量内边距区分正文；换行时各行保留背景与内边距。
- **List marker**：笔记列表标记使用动作蓝，字号继承正文；编号采用 Times New Roman、Times、serif 字体栈及等高、等宽数字，与主页和正文的系统字体区分。无序列表前三个缩进层级依次使用圆点、方块和三角形。
- **Button**：共享按钮文字，不使用全大写装饰或额外眉题。
- 金额、统计与滑条数值使用等宽数字特性，避免更新时横向跳动。

## Layout

Windows 主窗口不使用系统标题栏。36px自绘标题栏固定在顶部，左侧64px图标栏从其下方开始，两者露出系统壁纸云母背景。右侧白色面板占满剩余区域，四角圆角12px，右侧与底部各留8px；标题栏、侧栏和内容各自保持独立布局，只有内容区域滚动。标题栏空白与标题文字可拖动，双击最大化/还原；右侧46px宽按钮提供最小化、最大化/还原和关闭，关闭沿用托盘及退出偏好。浏览器预览使用浅灰框架，窗口按钮禁用。减少透明、高对比和强制颜色使用实色框架。

应用采用固定左侧图标轨道与一个可滚动主内容区。轨道宽度为 64px；没有品牌文字、侧栏搜索输入、顶部导航栏或标签栏。主内容常规内边距为顶部 24px、横向 40px，底部预留 116px，便于将内容滚动到浮动操作上方。共享 PageHeader 不增加顶部外边距，只显示页面标题与可选功能信息，不显示副标题；标题区底部间距为24px。

宽度不超过 1100px 时内容顶部/横向边距收为 20px/28px，日历切为单列；不超过 800px 时为 16px/22px，设置分类改为可横向滚动的一行。高度不超过 740px 时轨道入口从 42px 缩为 38px，并收紧间隔。

页面动作固定在右下方，逐个独立的 56px 圆按钮纵向排列，间隔 14px。布局容器没有胶囊底板。筛选、币种、行操作和编辑器格式操作留在其影响的内容附近。主页编辑网格只在编辑状态出现；白板真实画布由 Excalidraw 自行管理。

## Elevation & Depth

普通内容采用平面白底与细边线，没有大面积背景滤镜或卡片投影。按钮、右下圆形操作和 Dialog 才使用局部层级。按钮与 Dialog 采样实际 DOM 背景；开关和滑条在按压时折射随值变化的私有轨道场景，避免白底上只剩一圈装饰高光。

**The Local Optics Rule.** 光学只作用于操作表面或浮层；侧栏图标入口复用按钮镜片，整片侧栏、整张日历和普通内容容器不注册为镜片。

浮动操作保留轻量 raised 阴影；Dialog 使用更宽的柔和层级投影，普通按钮仅有轻投影。弹窗内部按钮避免对同一片背景重复折射。光学和材质细节以 [Liquid Glass](docs/design-system/liquid-glass.md) 为准。

## Shapes

普通按钮、输入和内容卡片采用适度圆角，徽标更紧凑；Dialog 保持更大的浮层圆角。页面动作是完整圆形，开关和滑条滑块是短胶囊。开关轨道为 64×28px，滑条轨道高 6px；两者静止滑块均为 40×24px，交互命中高度为 44px。

按压滑块时基础形状向 1.5 倍扩张，横纵方向与速度有独立弹簧，因此拖动会产生变形而非整块匀速平移。材质装饰裁切在宿主边界中，不增加滚动区域。

## Components

### Buttons

default、primary、ghost、danger 共享按钮结构，区别在底色、文字及危险语义。普通和主要按钮静止即为16%白色的清透玻璃，危险按钮为16%浅红语义底色，ghost保持透明；各状态不切换背景覆盖层，松手不恢复白色磨砂。按钮不使用浮层的可配置模糊，增强路径保留原透镜末端0.65px光学柔化。悬停不改变按钮底色、边界或高光；指针按住才出现局部白色光晕和透亮边缘。按下时目标比例为 `1 + 4 / max(38, 实际高度)`，使用 response 0.3s 的临界阻尼弹簧；普通按钮随拉动产生有界位移和方向形变，圆形操作由外层独立处理拖拽阻尼。文字和图标保持清晰，激活不等待回弹。键盘使用中性色 `focus-visible` 焦点环。

### Inputs / Fields

输入框使用白底、浅边框和共享圆角；玻璃 Dialog 内输入框、文本域和选择框不显示边框、内阴影或外轮廓，聚焦使用轻微中性底色与输入光标提示，高对比和强制颜色保留实色边界。占位符使用辅助灰。错误、禁用、busy 与值由真实组件状态表达。开关保留 checkbox 事件及 `role="switch"`，滑条保留 range 的值域、步长与键盘语义。

### Navigation

左侧入口只显示图标，名称通过 `aria-label` 和提示提供。主页、内置工具、插件管理、设置、第三方插件页面以及收藏、搜索、通知入口统一使用共享 NavigationItem，共用玻璃镜片、按压光效、每轴最多1px的拉动位移与弹簧回弹；当前入口保持中性浅灰选中面，无蓝色边圈。拖动超过6px后松手不跳转，键盘仍直接激活链接；减少动态时保留静态按住光效。侧栏不显示快速新建加号，快捷键与命令面板继续可用。设置分类与内容筛选沿用中性状态，不增加顶部导航。

`WindowTitleBar` 作为共享组件开放，呈现与按钮状态由 UI 库提供，窗口事件由宿主传入。Windows Mica Alt 壁纸云母由桌面宿主通过 Tauri/DWM 提供；原生材质逻辑和 CSS 均不进入共享 UI。自绘标题栏不承载业务导航。

### Cards / Containers

普通内容白底、极浅边线，无玻璃滤镜或套叠投影。设置页面按功能分组：组标题在容器外，组内使用白底、1px 浅边线、16px 圆角和行间细分隔；不同组以更大的间距区分。组内左侧是名称与说明，右侧是原有控件，复杂连接表单放在相应功能组中。日历任务是连续列表。空状态使用现有图标与真实下一步操作，不新增装饰轨道。

父开关控制的子设置仅在开启时显示，以28px缩进及左侧22px竖直引导线在28px引导区内水平、垂直居中，表达从属关系，子设置与下一设置项之间保留完整的1px细分隔线。手动展开采用350ms弹簧从90%缩放弹出并回弹，同时高斯模糊由6px逐渐减弱至0；占位高度平稳展开，快速开关从当前状态继续；首次进入及切换菜单直接显示当前状态，不播放展开动画。减少动态立即落位，关闭的子设置移出键盘和辅助阅读。云母着色默认56%，连续滑动、整数显示与保存；材质与着色只由Windows桌面端实现，通用子设置组件向插件开放。

### Chips

紧凑徽标表达数量、来源或业务状态，筛选的选中态为中性灰。状态颜色按内容语义使用，不作为整个页面氛围。

### Floating Actions

主页默认只有书写图标的“编辑主页”。激活后向上弹性分离五个编辑操作，原按钮变为浅红叉号；短时液桥只连接分离过程。圆按钮不显示深色描边，保留柔和阴影与白色光学边缘。按钮可见时即可按住拖动，无需等待展开完成，过渡结束不打断指针捕获；超过 6px 指针阈值才进入阻力位移，按钮本身径向位移限制在原位周围约6px，方向形变最多4.5%；松开归位并抑制该次拖拽的误点击。高光焦点在固定表面内随指针移动，红色叉号底材质在按住和拖动时保持。叉号与 Escape 收起时立即退出所有 Widget 的拖动、缩放和编辑把手状态，保留未保存的布局草稿与撤销记录；再次展开继续编辑，保存成功才写入布局。Escape 同时返回触发焦点。

### GlassSwitch / GlassSlider

静止时显示实白滑块，不显示高光、色散或轨道折射。只有指针抓住当前滑块才进入 pressure 状态；轨道点击和键盘直接完成原生操作，不伪造抓取动效。压力、横纵形变和速度分别驱动弹簧；光学采用七波段、随位置变化的双轴采样，轨道场景反向抵消外层缩放以维持正确尺寸。快速点击仍有有限可见反馈；值与提交立即发生，光学回退不延迟业务。减少动态时停止弹簧、形变与惯性，按住仍立即显露静态镜片和光晕，松手立即回白；减少透明或高对比仍使用实色可读反馈。

### Dialog

40px大圆角玻璃面采用64%乳白底、边缘反射和三通道真实背景折射，以白色覆盖提升前景文字可读性；镜片背面增加固定12px背景柔化，减弱背景文字干扰；正文位于独立清晰层，不模糊文字本身。默认宽560px，确认框420px，均限制在视口内且不超过85dvh。64px玻璃水滴先从下方上滑，到中心立即弹性展开；移动与展开使用400ms、bounce0.2独立弹簧，速度产生轻微形变，文字保持原尺寸。关闭反向回落，输入可随时完成入场，Esc可中断；减少动态立即显示。

标题和DialogFooter固定，正文独立滚动。底部48px高椭圆长按钮不描边，取消清透、主操作蓝底白字、危险操作红底白字；按住时圆形光域向外扩散并提亮实际背景，不覆盖白色渐变。表单提交保留原生form关联。所有业务确认使用异步confirmDialog，默认聚焦取消，取消与Esc不修改数据；嵌套Esc只处理最上层，关闭恢复原焦点。白板自带Dialog复用相同入场和材质，减少透明使用实色。

## Do's and Don'ts

### 笔记工作区与悬浮菜单

笔记页标题下方为可调整的文档／书签侧栏和白色正文面，默认侧栏270px，文档与书签按65%／35%分配；三个区域独立滚动。文档树使用紧凑单行和中性选中态。正文标题在首位，段落标记平时仅悬停对应块时显示；点击打开段落菜单后，触发标记在菜单打开期间保持可见，关闭时立即按当前鼠标落点重新判断，无需移动鼠标。标记统一使用Lucide图标，锁定时移除；锁定时标题为静态文字、正文不可编辑且无输入光标，仍可选择复制。

文档树不显示分类筛选框或空组提示，根级分组与未分组对齐。点击组名展开或收起，子行以180ms滑入滑出；长按320ms提起单行，浅蓝插入线以160ms跟随目标层级，悬停450ms展开目标组。新组直接创建在选中分组内并进入名称编辑，双击名称或F2就地重命名。标题聚焦只显示从左向右展开的下划线。段落标识使用30px命中区和18px Lucide SVG，代码块标识位于代码滚动容器之外。分隔线占据30px高的完整正文行，上下各留16px间距；线条使用30%不透明度的辅助灰，厚2px，两端呈圆头，段落标识与线条垂直居中，锁定阅读时保持原有占位。

段落格式使用纵向 FloatingMenu，对齐操作位于首行；文字格式使用选区上方的横向工具条，鼠标松开或键盘选区操作结束后才显示，拖选期间隐藏。共享浮层采用18px圆角、局部真实背景折射，透镜和清晰内容分层；锚点处24px小透镜以250ms、bounce0.2弹簧展开，前景6px模糊消退，退出150ms无回弹。段落菜单优先向右下，空间不足时避让；文字菜单在实际选区附近打开，保持相对正文的位置并随内容滚动同步移动；格式操作和色盘展开不重新定位，重新选择文字时再定位。颜色／背景颜色面板保持原工具条宽度，以250ms、bounce0.2弹性展开高度，玻璃表面同步变化；减少动态立即落位。键盘保留焦点导航，减少透明和高对比使用实色。插件通过SDK和声明式节点调用同一实现。

浮层使用70%白色材质和4px背景柔化，紧凑菜单由单个完整透镜采样、折射及柔化，避免分块边缘与中央的重复合成接缝。菜单RGB通道使用相同位移，保留折射并取消边缘色散；大型Dialog继续使用边缘分块以限制开销。背景模糊直接作用于展开中的玻璃表面，整个动画期间持续采样；不再放在受父层透明度隔离的伪元素中，避免动画结束后才突然出现模糊。前景不施加圆形裁切。快速关闭再打开时重新定位，取消动画后恢复清晰完整文字。颜色面板在当前文字色／背景色的色盘外显示蓝色选中环；中文允许合成斜体，删除线与下划线显式呈现。

笔记历史为覆盖下方工作区的独立阅读视图：左侧正文预览，右侧 308px 时间线，顶部保留返回、变化导航和右侧还原按钮。绿色下划线与底色表示新增，红色删除线表示删除，蓝色段边与底色表示格式／结构变化；颜色同时配合线型和文字图例。正文保持静止可读，关闭标注即显示选中历史的纯正文。窄于 600px 时上下分区，各自滚动。

进入历史和选中指示使用 250ms、bounce 0.2 的可中断弹簧；时段子项和时间筛选以同一弹簧展开／收起高度，正文切换以 150ms 淡入衔接。退出为 150ms，无回弹。键盘焦点、减少动态及应用降级同步生效，保存和还原不等待动画。已选事件在刷新及还原后保持可见，新还原事件即时进入时间线。

### Do:

- **Do** 保持页面纯白，让液态光学集中在操作与浮层。
- **Do** 在滑块实际被抓住时才启动 pressure，并保留原生键盘和表单行为。
- **Do** 保持按钮悬停表面不变，按住才显露光晕，给键盘保留清晰焦点。
- **Do** 在失败时保留草稿与实际错误，在停稳后停止动画调度。

### Don't:

- **Don't** 恢复旧蓝粉背景、顶部导航、文字侧栏或整页玻璃卡片。
- **Don't** 给静止滑块加玻璃高光，或用彩色边圈代替真实折射。
- **Don't** 将轨道点击、键盘调整伪装成滑块抓取。
- **Don't** 为动效延迟值变更、提交或原生按钮激活。
