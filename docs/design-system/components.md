# 组件规范

共享 React 组件由 `packages/ui` 提供，包括 Button、Input、Field、Empty、Dialog、DialogFooter、DialogHost、GlassSurface、GlassSwitch、GlassSlider、LiquidGlassGroup、LiquidButton 和 Badge，业务确认使用 confirmDialog。视觉由根 [DESIGN.md](../../DESIGN.md) 与共享样式约束；业务持久化通过应用服务完成，共享 UI 不访问数据库、插件凭据或同步密钥。

完整范围扩展到主程序实际使用的 UI：圆形 GlassIconButton、原生表单、设置行、页面标题、加载/错误/图片状态、虚拟列表、通知、布局、筛选、表格、卡片及日历等呈现原语。通用呈现 CSS 存放在 `packages/ui/src/recipes/`，桌面原路径保留导入入口；Windows 原生材质按用户要求保留在桌面端的 `window-material.css`，不作为插件共享样式。插件使用相同组件与原始 CSS；图标、图表、编辑器、白板和网格另有按需入口。逐项来源和 82 个呈现组件见 [UI 开放清单](../plugin-development/ui-inventory.md)，更新界面后运行 `pnpm audit:ui` 检查遗漏。

## 普通按钮与内容面

Button 的 default、primary、ghost、danger 共用结构与状态。普通与主要按钮从静止起就是16%薄白层的清透玻璃，主要操作用蓝色文字，ghost保持透明且无投影，danger使用16%浅红与危险色。按住与松手不切换底色，不再松手恢复白膜；按钮不使用浮层的可配置磨砂模糊。悬停不改变边界或高光；按住才出现局部白色光晕和透亮边缘，键盘保留中性色 focus-visible。按压使用随实际高度计算的膨胀弹簧，拉动产生有界阻力位移和方向形变。减少动态时取消弹簧与位移，保留即时静态按住光晕。busy 显示加载图标、设置 aria-busy 并禁用重复操作；默认 type 为 button，激活不等待动画。

GlassSurface 的兼容接口仍存在，但普通 `.glass`、应用 `.surface` 和 Widget 均是纯白内容面，只有细边线，不自动注册背景镜片。设置正文使用 SettingGroup 按功能分组，组标题在圆角区块外，组内行以细线分隔；日历任务使用连续列表。普通内容不叠加玻璃投影。

SettingGroup 提供 `title`、`description`、`action`、`footer` 与 `padded`，并通过 aria-labelledby 关联组标题。容器为白底、1px 浅边线、16px 圆角；普通设置行保持左侧标签说明、右侧控件，表单和空状态可使用 padded。组间距 32px，窄窗口为 26px；组内不裁切玻璃控件的按压反馈。主程序各设置菜单与插件 SDK 共用此组件。

SettingChildren 提供 `open`、`animated`、`id`、`label` 和 `children`，用于父项控制的子设置。内容缩进28px，左侧22px竖直引导线在28px引导区内居中，与整行内容共用垂直中心，表示从属关系，子组末尾与下方设置项之间使用全宽1px细分隔线；手动开启时以350ms弹簧从90%缩放弹出并回弹，关闭在200ms内收起，6px高斯模糊在200ms内消退。关闭即移出辅助阅读和键盘导航，退出动画完成后隐藏；父开关通过 `aria-controls`、`aria-expanded` 关联子组。初次挂载直接呈现，宿主在用户操作后启用animated，避免异步读取设置和切换菜单时重播。减少动态即时完成，快速反向切换从当前呈现继续。组件及样式向插件开放，Windows材质行为不包含在其中。

## 玻璃开关与滑条

GlassSwitch 保留原生 checkbox 及 role=switch，GlassSlider 保留原生 range 的 min/max/step、键盘和表单语义。两者命中高度 44px，静止滑块为 40×24px 实白，关闭高光与折射。开关轨道 64×28px，填充为绿色；滑条轨道高 6px，填充为蓝色。

只有实际抓住当前滑块才触发压力、1.5 倍基础膨胀和速度形变。轨道点击、Space、方向键等仍按原生输入改变值，不伪造抓取动效。私有轨道场景随实际值更新，反向抵消外层形变，并通过七波段双轴折射显露玻璃；每个控件的参数独立。

快速点击的可见反馈有限且可中断。开关等待位置接近已提交目标后退镜片；滑条达到最小可感知压力再回落。原生值事件与 onValueCommit 不等待视觉回落。Slider 的 onValueCommit 在指针释放、调整键松开或失焦时提交最新值，同一轮不重复提交。

减少动态保留指针状态与即时反馈：抓取时同步显露静态镜片和光晕，形状维持原尺寸；释放同步回白，不运行弹簧或快速点击尾段。减少透明、高对比和强制颜色仍以实色呈现，不取消输入语义。

设置“背景柔和度”使用真实GlassSlider，范围0..20、默认10，单位px。指针以 step="any" 连续拖动，滑块与填充保留小数位置；数字及 aria-valuetext 四舍五入为整数，提交时也保存整数 ui.preferences.glassBlur，同页保存回读期间保留滑块的小数位置。方向键每次调整1px，Home/End保留边界行为。此值调节顶部消息提示，对话框保持清透折射，页面背景始终纯白。设置UI显示“界面背景：纯白”，没有失效的深色/系统主题选择框。

## Dialog

Dialog使用Radix的标题、描述、焦点约束与关闭行为。外层`.dialog-content`只负责固定定位和焦点，独立`.dialog-lens`提供40px圆角、64%乳白层、边缘反射和三通道背景折射，文字在另一层`.dialog-interior`保持原尺寸。镜片背面通过独立伪元素加入固定12px背景柔化，抑制背景文字干扰，边缘仍有0.65px末端光学柔化；不对正文或整页增加filter。宽度默认560px，确认框420px，均限制在视口内。

## WindowTitleBar

主窗口采用36px自绘标题栏、64px透明图标栏和四角12px圆角的白色内容面板。Windows 通过透明主窗口及 Tauri `tabbedLight` 显示只取壁纸的 Mica Alt，只在顶部与左侧露出，不采样桌面图标和后方窗口。外观设置中的“启用 Windows 云母材质”开关可即时切换，并保存 `ui.preferences.windowsBackdrop`；减少透明或高对比会关闭原生材质。浏览器和其他平台使用浅灰框架，减少透明和高对比使用实色。`AppLayout` 内可以直接组合 `WindowTitleBar`、`Sidebar` 与 `Main`；省略标题栏的已有布局不预留顶部空行。

云母开关开启时才显示“着色程度”子设置。连续滑块调节0–100%的壁纸色彩强度，数字与 `ui.preferences.windowsBackdropTint` 四舍五入为整数；默认56%对应44%白色覆盖，保持原有浅色观感。拖动实时更新桌面端专用、非继承的 `--windows-mica-tint`，不逐帧重设DWM材质。关闭父项保留着色值，重启后恢复。

`WindowTitleBar` / `WindowTitleBarProps` 从插件 SDK 同步导出，接受 title、maximized、focused、draggable 及 onMinimize/onToggleMaximize/onClose 回调。未提供回调的按钮禁用；仅宿主负责原生窗口 API 与权限。主程序的关闭回调调用正常 window.close，继续触发原有托盘与保存退出流程。

入场为64px玻璃水滴从下方进入，到中心立即向四周弹性展开。移动和展开使用400ms/bounce0.2的独立弹簧，速度驱动轻微体积补偿形变；途中反向保留位置和速度。只改变空玻璃面的尺寸，正文布局固定，不缩放文字。关闭反向收成水滴后向下退出。按下正文或非Esc键立即完成入场，输入不等待动画；减少动态立即落位，减少透明和高对比使用实色。

`.dialog-interior`是固定、裁切的内容面，最大85dvh；`.dialog-header`固定显示标题和圆形关闭按钮，`.dialog-body`是唯一纵向滚动区。长表单不会撑宽外壳。DialogFooter通过Portal进入独立固定底部，保留原表单ID关联，提交按钮仍触发原表单校验与onSubmit。按钮最小高48px、999px圆角、等比分配可用宽度；取消为清透玻璃，主操作为94%蓝底白字，危险操作为语义红底白字。长按钮各指针状态均无描边和光学边线，只保留轻外投影；高对比和键盘保留可读边界。按住高光通过圆形mask内的brightness(1.3)/saturate(1.06)提亮实际背景，不覆盖白色渐变。半径随压力向外扩散，焦点跟随指针，释放回落；悬停不加亮。

内部普通按钮走 nested 路径，避免对背景重复折射。嵌套弹窗 Escape 只关闭最上层；关闭后恢复仍连接在文档中的触发焦点。带 autoFocus 的 Input 可作为首选焦点，失败时保留输入并显示实际错误。

全局DialogHost承载异步`confirmDialog({title, description, confirmLabel?, cancelLabel?, variant?})`，返回Promise<boolean>。取消、Esc及关闭均为false，默认聚焦取消；并发请求排队，过期重复点击不能确认下一项，Host卸载取消所有未决请求。业务页面不再使用window.confirm。确认文案在正文滚动区，长说明不挤出底部动作。

顶部纯文本提示使用同一玻璃面材质。Excalidraw的Modal和ElementLinkDialog及其底部动作接入同一材质，画布工具和其他Island不受此覆盖。

## 导航与页面操作

应用侧栏宽 64px，只显示图标。入口有 aria-label 和名称提示，当前页面为中性浅灰；没有品牌文字、搜索输入、顶部导航栏或标签栏。底部提供搜索、通知、插件与设置，不显示快速新建加号。所有页面及收藏、搜索、通知入口统一使用 NavigationItem，共用玻璃镜片、每轴最多1px的拉动位移与回弹反馈；通过 asChild 组合路由链接，保留 href、aria-current、键盘和修饰键点击语义。第三方页面贡献由宿主自动使用同一组件呈现。超过6px的拉动松手不跳转；减少动态保留静态按住光效。

PageHeader 只展示标题与可选 meta，不显示副标题；旧 description 参数仅为插件源码兼容保留。页面内容顶部边距为24px，中等/窄窗口分别为20px/16px，标题自身无顶部外边距、底部留24px。内置页面、宿主渲染的插件页和SDK使用同一标题组件；币种选择、待整理数量等功能信息保留。PageActions 通过 Portal 固定在右下角，作为纵向 toolbar；每个 56px 图标圆按钮独立存在，相隔 14px，容器没有胶囊底板。圆按钮不绘制深色描边，仅用柔和阴影与白色光学边缘呈现厚度；键盘焦点、高对比和强制颜色保留可见边界。正文底部留出滚动空间，按钮保持名称提示与 aria-label。

主页 actionMenu 默认只有书写图标“编辑主页”，展开撤销、重做、重置、添加组件和保存五个操作，原按钮为浅红叉号。可见按钮在展开过程中即可接住首次拖动，动画完成不打断手势；短时液桥、弹性展开、阻力拖拽与方向形变见[交互规范](interactions.md)。叉号或 Escape 收起时同时退出所有 Widget 的拖动、缩放与编辑把手状态；保留未保存草稿和撤销、重做历史，再次展开继续编辑，保存成功才写入布局。Escape 同时恢复编辑入口焦点。

筛选、统计币种、想法待整理数、卡片动作和编辑器格式操作留在相关内容附近。没有页级动作时不显示空 toolbar。白板真实画布由 Excalidraw 自行管理，共享样式不覆盖其内层绘图界面。

## 语义与边界

Empty 使用现有图标和真实下一步，Badge 表达业务状态与数量。LiquidGlassGroup 保留组织按钮的兼容接口，LiquidButton 复用 Button；这些名称不代表可以把普通内容重新变为整页玻璃。

删除、卸载、恢复等保留业务确认和失败恢复。浏览器预览、真实桌面 IPC、持久化与系统辅助技术是不同验收范围，执行记录见[验收矩阵](../acceptance.md)。
