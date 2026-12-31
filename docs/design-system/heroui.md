# HeroUI 组件系统

桌面基础组件采用 `@heroui/react` 与 `@heroui/styles` 3.2.7，运行于 React 19、Tailwind CSS 4。现行视觉规则见 [DESIGN.md](../../DESIGN.md)。页面结构、白色内容区、图标轨道、Windows 云母窗口框架和右下圆形操作入口沿用原有布局。

## 组件开发要求

新增或修改 UI 组件前，必须使用 HeroUI React MCP 查阅对应版本的官方文档和示例，再开始实现。核对组件的完整组合结构、受控状态、变体、键盘操作和焦点行为；文档版本须与 `packages/ui/package.json` 中的依赖一致。

主程序、官方插件和共享 UI 必须先选用满足需求的 HeroUI 官方组件或组件组合。官方组件只覆盖部分需求时，复用能直接使用的部分，再补充缺少的行为。没有合适的官方方案时才自行实现，并在交付说明和对应组件文档中注明组件名称、HeroUI 缺少的能力及采用的实现。混合实现应区分官方组件与自定义部分。

通用控件统一采用 HeroUI。选择器用 Select，日期和时间用 DatePicker／TimeField，任务菜单用 Dropdown，底部面板用 Sheet，颜色选择用 ColorPicker。浮层、设置和卡片内的普通表单使用 `secondary` 变体，避免叠加输入框外投影。共享封装根据容器上下文选择默认变体，显式 variant 优先。宿主通过 `@islune/ui` 使用共享封装或官方导出，插件通过 `@islune/plugin-sdk/ui` 使用；业务状态与存储留在调用方。

## 共享 API

| 宿主／SDK 入口                                               | 当前实现                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Button、Input、Textarea、Select、Checkbox                    | 对应 HeroUI 控件；保留业务与插件使用的原生值回调和 option 子项           |
| Switch、Toggle                                               | HeroUI Switch；保留原生输入回调                                          |
| Slider                                                       | HeroUI Slider；即时 onChange 与结束后的 onValueCommit                    |
| SegmentedControl                                             | HeroUI Tabs；点击和键盘选择立即提交                                      |
| Breadcrumbs、ScrollShadow                                    | HeroUI 面包屑与滚动渐隐                                                  |
| IconButton、ActionButton                                     | HeroUI Button；保留圆形入口和既有业务回调                                |
| Surface                                                      | HeroUI Surface，使用实色背景                                             |
| Dialog、DialogFooter、confirmDialog                          | HeroUI Modal 与固定底部操作；保留异步确认及 portal 表单关联              |
| FloatingMenu、FloatingMenuItem                               | HeroUI Popover 与 Button；Floating UI 定位，共享封装处理关闭与编辑器焦点 |
| Card、Badge、Progress、Toast                                 | HeroUI Card、Chip、ProgressBar、Toast                                    |
| Sheet                                                        | HeroUI Sheet；底部居中，标题与底部操作固定，正文独立滚动                 |
| DatePicker、DateField、TimeField                             | 对应 HeroUI 日期与时间组件                                               |
| InputOTP                                                     | HeroUI 数字码输入，保留键盘、粘贴和焦点行为                              |
| SelectControl、ListBox                                       | HeroUI Select、ListBox；支持官方多选下拉列表组合                         |
| Dropdown、RadioGroup、CheckboxGroup、NumberField、Disclosure | 对应 HeroUI 菜单、选项组、数字输入与折叠组件                             |
| ColorPicker、ColorArea、ColorSlider、ColorField、ColorSwatch | 对应 HeroUI 颜色组件及组合                                               |

外观设置复用 HeroUI RadioGroup、Select 和 ColorPicker。缩略窗口图示由 CSS 绘制，桌面主题揭幕使用浏览器 View Transition 与 Web Animations API 处理整个窗口的配色切换。

旧光学内核、背景捕获、液桥、专用样式与测试已删除，现用 API 不再保留 Glass／Liquid 前缀或空 GlassEffects 入口。Excalidraw、Tiptap、图表与网格等成熟专业视图继续负责其内容交互。

## 共享控件的布局与编辑器约定

笔记目录路径使用官方 Breadcrumbs 呈现层级，并用官方 ScrollShadow 提供横向滚动和边缘渐隐。笔记页补充鼠标拖动和默认定位到当前笔记，并覆盖全局滚动条样式以隐藏面包屑的滚动条。 [Breadcrumbs](https://heroui.com/en/docs/react/components/breadcrumbs) · [ScrollShadow](https://heroui.com/en/docs/react/components/scroll-shadow)

笔记正文复用同一 ScrollShadow，在内容超出纵向滚动区域时渐隐对应边缘。历史面板打开时由笔记页解除正文遮罩，让面板覆盖整个工作区。

笔记图片尺寸设置使用 HeroUI Popover、NumberField、Checkbox 和 Button。默认按原图长宽比调整尺寸，取消勾选后可独立调整宽高。HeroUI 缺少图片选框调整组件，因此圆角虚线、八向拖动点、箭头形变和尺寸反馈由笔记编辑器实现。拖动中的尺寸用于预览，提交后按笔记正文的文档流显示。

共享 Button 保留最小高度，并让实际高度随内容增长，避免搜索结果的标题和说明被固定按钮高度裁切。图标使用所在组件指定的尺寸，清除 HeroUI 默认 SVG 外边距。搜索结果显式左对齐，文字区域可换行，快捷键保持独立占位；文档树也显式左对齐，长标题在可用宽度内省略。

页面和插件通过 `<Button variant="outline">` 显式选择线框按钮，可用 `outlineTone="accent"` 或 `outlineTone="danger"` 表达主要或危险操作。Dialog 和 Sheet 的关闭按钮也可通过 `closeButtonVariant="outline"` 选择同一变体。设置中需要线框的按钮在各自调用处声明变体。

「搜索与命令」组合 HeroUI Modal、SearchField、Button 和 Kbd。HeroUI 没有跨分组的命令面板组件，桌面宿主负责组合导航、插件命令和异步搜索结果，并处理跨组方向键导航和回车确认。搜索栏和按键提示固定，中间的结果区独立滚动。

设置导航使用 HeroUI Button 作为等宽、左对齐的分类入口。布局由 CSS Grid 提供固定左栏和独立滚动的右栏，1px 分割线延伸到内容面底边。宽度不超过 800px 时收窄左栏，仍保留双栏布局。

「关于」页复用设置组、HeroUI Button 和 Avatar。品牌标志使用本地图片，开发者头像从 GitHub 获取并保存在应用缓存中，项目和许可证地址使用原生链接。应用信息使用 CSS 位移与透明度动画，系统或应用启用减少动态效果时直接显示完整信息。

快捷键设置使用 HeroUI Button 接收焦点与激活，使用 HeroUI Toast 确认保存。HeroUI 没有组合键录入组件，因此录入期间由桌面宿主监听按键，冲突通过按钮内的 Lucide 三角感叹号和行内状态文字提示。页面列出可修改的应用快捷键。出现全局快捷键时，在行标题旁加灰色星号，并在分类副标题说明。

通知设置按接收与显示、暂停与勿扰、自动勿扰分组。通知渠道和临时静音时长使用 HeroUI Select。自定义时长和编辑时段使用 HeroUI Modal，重复星期使用 CheckboxGroup。时段时间使用共享 TimePicker，通过 HeroUI TimeField 原位编辑各位数字，时钟按钮打开 HeroUI Popover。字段和时钟按钮按压时保持尺寸。滚轮可配置时、分、秒，也可启用取系统时间的「现在」。拖动、滚轮和键盘都能选择，各列独立循环。临时静音期间原位显示倒计时，并提供结束按钮。应用样式提醒使用 HeroUI Surface 和 Button。Tauri 独立窗口负责让提醒在主窗口最小化或隐藏时继续显示，并按主屏幕工作区定位。

克隆同步配置的倒计时在 HeroUI Modal 标题下方的正文中独占一行，居中对齐。HeroUI 的 TimeField 用于编辑时间，缺少只读的倒计时轮播。宿主与主页进度共用 `RollingDigit`，每秒只滚动变化的数位，读屏时提供完整剩余时间。系统或应用开启减少动态效果时，数值直接更新。开发者可以用预设链接和核对码在同一套弹窗中预演两端的状态变化。

设置标题停留在滚动区上方，使用与笔记和任务清单共享的 `AnimatedHeadingText`。HeroUI 的过渡组件没有按路由方向收窄内容边缘的效果，正文由 `SettingsContent` 使用 Web Animations API 实现垂直滑动和横向渐缩。离场时为旧正文加轻微模糊，连续切换沿用正在播放的滑动。搜索定位到具体设置项时，正文立即滚到目标位置。系统或应用启用减少动态效果时直接切换。

搜索使用 HeroUI SearchField，共享主题提供浅灰底、内阴影和搜索图标，聚焦时加深底色。带候选项的设置搜索使用 HeroUI ComboBox 和 ListBox，沿用相同样式。搜索框位于左侧分类列表上方，候选项显示设置名称和所属分类，完整结果在右栏内独立滚动。输入后按回车可打开完整结果，通过方向键选中候选项后可按回车定位到该项。定位高亮沿设置行边界渐显为浅灰，停留 1 秒后渐隐。白板画布内的查找沿用 Excalidraw 自带交互，通过共享样式匹配搜索框外观。

插件管理使用 HeroUI SearchField、Table、Switch 和 Dropdown。宽窗内联显示管理动作，较窄时统一收进更多菜单。设置和权限使用右侧 Sheet，标题、关闭按钮与保存操作独立于滚动内容。插件市场使用独立窗口，搜索框下方通过 HeroUI Tabs 切换分类。

隐私密码的设置、关闭、解锁和插件安装验证共用相同数字格阴影的 HeroUI InputOTP。桌面样式将已输入的前几位显示为居中的星号。锁屏将 HeroUI 数字格直接嵌入纯白页面。设置和解锁成功时切换为 Lucide 线框对勾，输错时通过变色和短晃动反馈。设置完成的弹窗收起后显示单行 HeroUI Toast。启用减少动态效果时保留颜色和对勾反馈，关闭晃动、缩放和放射线。罚时期间仅显示放大的倒计时文字。

设置滑条的共享布局为 320px flex 行，间隔 16px，数值读数固定占 38px；滑条填满其余宽度，整行受父容器宽度约束。不超过 600px 时，滑条与读数换到完整一行，不让滑条被右侧读数或说明文字挤短。

存储分析在同一分组内展示总体存储和数据库存储两张卡片。目录明细与插件占用列表使用 HeroUI Disclosure，数据库总体占比使用 HeroUI Meter。环形图需要展示多个类别的占比和悬停状态，使用自定义 SVG 扇区路径及从顶部顺时针推进的遮罩。极小的非零扇区适当放大以便辨认，图例显示实际占比。读数使用 CSS 数字列。图表、数字和计量条各自在进入可见区域后播放一次，图例和最终数值提供可访问文本。

大纲、段落书签和历史条目显式左对齐，筛选框的宽度约束放在控件根容器。小组件选择卡片撑满所在网格列，并允许标题和说明换行。任务清单使用分组列表；日期选择弹层、任务勾选保留紧凑尺寸，任务标题与时间、优先级等元信息上下排列。收藏行操作固定为 32px 方形。旧任务勾选样式限定在 input.task-check，避免覆盖同名 Button 或 HeroUI Checkbox 容器。

笔记侧栏顶部将目录／大纲切换收为 84px 并放在左侧，与四个目录功能键同排；窄窗的侧栏收起键仍保留。NoteEditor 使用 memo，扩展列表和当前文档的初始内容使用 useMemo，工作区稳定传入 rows 和 onDeleted，减少格式操作引起的无关编辑器配置更新。验证时区分父组件重渲染、editor.setOptions、编辑器或根节点重建与真正的页面重载，不能将配置刷新统称为页面重载。

段落格式状态依据目标块及其最近的列表祖先、引用祖先判断；普通正文只在目标为 paragraph 且不属于列表或引用时选中。无序列表、有序列表、任务列表、引用、代码块、分隔线、图片和表格八项使用 menuitemcheckbox 及对应 checked 状态，反映目标段落实际格式。

Floating UI 负责元素、选区与坐标锚点的定位、避让和滚动跟随；锁定位置的编辑器菜单在色盘展开时保持开口位置。关闭时冻结最后有效的 x/y 坐标，避免格式转换移除原段落锚点后，退出菜单跳到页面原点。HeroUI Popover 提供浮层载体，共享 FloatingMenu 为非模态菜单补充外部 pointerdown 和 Escape 关闭：只处理最上层浮层，菜单内部和元素锚点的点击不作为外部关闭。preserveFocus 路径不自动聚焦浮层，菜单操作保留编辑器焦点与选区。

React Aria 的非模态浮层默认会在祖先或文档滚动时关闭，与虚拟选区工具条需要跟随滚动的行为冲突。因此 preserveFocus 路径不把关闭委托给 React Aria 的自动滚动／失焦回调，改由共享层的 pointerdown、Escape 和 focusin 处理。focusin 仍在菜单、打开时的有效原焦点元素及其子元素，或真实锚点内时不关闭，移到这些范围外才关闭；body 和 documentElement 不作为原焦点范围。普通菜单继续保留 React Aria 的关闭回调。

NoteMenus 安装选区监听器时先同步当前选区，已有有效选区无需等待下一次事件才能显示工具条。文字格式工具条关闭后记录当前选区，避免旧 selectionchange 事件将同一范围立即重新打开。用户主动拖选、键盘扩选，或双击／三击重新选择同一词或段落时，可以再次显示工具条。退出中的段落菜单暂时保留 DOM；段落标记判断指针位置时忽略已关闭菜单的遮挡，关闭后即可恢复正确的悬停状态。

## 动画与可访问性

桌面冷启动时，图标星形在窗口中央拼合，接着向左让出标题，四处微光从后方渐显。星形和标题的横排组合落在画面中央，Spinner 显示实际初始化状态，首屏就绪后渐隐。外观设置中的「开屏动画样式」选择这一阶段之后的转场，开发者选项里的开屏预演跟随同一设置。

- 绚丽是默认样式。微光从星形后方向下滑，再连续掠向右上。最后一颗微光遮住镜头时切换背景，随它离场露出首屏。
- 粒子沿用数据重置动效的细颗粒。开屏图标和标题散成颗粒，沿实际首屏的轮廓、图标和文字聚拢，并渐入可交互的首屏。

HeroUI 提供等待提示和错误时的重试按钮。开启减少动态效果时，启动转场简化为短淡出。

开发者选项的「预演开屏」复用冷启动动效，并模拟短暂的初始化等待。播放结束或按 Escape 后返回当前设置。

页面、插件设置面板和组件等待内容就绪时使用共享的 `PageLoading`。四块 SVG 轮廓从各自的方向移入并渐显，拼合后原路退回，再开始下一轮。系统和应用的减少动态效果设置均不影响这段加载动画，内容就绪时立即显示。

`<PageLoading />` 默认使用 88 像素的星形。通过 `size` 传入像素数或 CSS 长度，例如 `<PageLoading size={64} label="正在加载设置" />`。`label` 用于读屏提示，默认是「正在加载页面」。现有的 `Loading` 调用也使用同一个组件。

按钮保留轻量按压，弹窗沿用 HeroUI 的短进出动画，Tabs 使用选中指示器；主页圆形操作保留可中断的展开过渡。普通弹窗与警示弹窗共用 200ms 宽高过渡，内容连续变化时从当前尺寸接续。开启减少动态效果后直接更新尺寸。菜单由共享样式统一为 150ms 进入、100ms 退出，使用项目 ease-out 曲线；进入和退出各执行一次，以 both 填充模式保持端点，退出阶段禁用指针事件。菜单换边或色盘展开不另触发一轮入场。移除液态透镜、光学压力形变、背景捕获和短液桥，不等待动画提交业务状态。

文字色板由 ColorDisclosure 保留八个固定色板按钮实例，切换文字颜色与背景颜色时只更新对应槽位的颜色和选中状态。色板内容以 160ms transform／opacity 过渡展开和收起；收起阶段立即设为 inert、aria-hidden，过渡结束后再 hidden。菜单键盘移动过滤隐藏和 inert 按钮，收起的色板不会成为焦点目标。

FloatingMenu 的可选 backdrop 插槽供笔记工具条放置独立装饰背景。NoteMenuBackdrop 将背景拆成固定14px高、12px圆角的上下端片与中间的方形矩形：上端片固定，中段以 scaleY 伸缩，下端片只做 translateY，阴影由整体 drop-shadow 呈现。180ms WAAPI 过渡只改变中段和下端片，圆角、文字和按钮不随背景高度缩放。

反向切换从当前呈现高度继续，同一目标不重复启动动画；收起期间 ResizeObserver 始终采用收起目标，避免延迟的尺寸回调重新撑开背景。布局在展开与收起的状态边界更新，不逐帧动画化 height 或 blur，避免 ResizeObserver 与浮层定位相互触发。减少动态时，色板内容和三片背景直接采用最终状态。

HeroUI 承担弹窗焦点限制、Escape、焦点恢复和表单控件键盘操作；共享 FloatingMenu 补充上述非模态关闭、菜单键盘移动与编辑器焦点策略。Field 保留标签关联，显式 aria-label／aria-labelledby 优先。应用与系统的减少动态设置均生效；高对比保留边界，减少透明用于窗口框架。

数据迁移和重置使用 HeroUI AlertDialog、Button 和 ProgressBar。交接时的粒子过渡由 Canvas 2D 绘制一次性的窗口画面，HeroUI 继续负责可交互控件与焦点。减少动态效果时改用短淡入。

设置中移除已无作用的“背景柔和度”，保留云母着色、减少动态、减少透明和高对比。未使用的 glassBlur 偏好类型已移除；已有持久化记录中的未知字段按原存储机制保留，不需要数据迁移。

## 插件样式

宿主样式按 Tailwind、HeroUI、项目主题的顺序加载。独立插件继续导入共享 SDK 的 styles.css；插件 CLI 内置 Tailwind／HeroUI 编译并输出离线 CSS，插件作者不需要自行安装或配置 Tailwind。原有 CSP、宿主桥接和本地资源边界继续有效。

## 测试迁移

当前浏览器回归位于 `tests/e2e/browser/`，新增 HeroUI 用例覆盖键盘、值回调、FormData、校验、嵌套弹窗、菜单、通知和减少动态布局。插件 CSP、共享控件、编辑器及固定弹窗底部等业务回归继续维护。

只验证旧光学行为的测试及夹具已移除。验证结果以 [PROGRESS.md](../../PROGRESS.md) 与实际测试日志为准。

## 桌面首次设置与新手教程

首次设置（`SetupWizard`）用共享的 Tabs、SegmentedControl、Toggle、Checkbox 和 Button 完成选择与导航。存储源沿用设置中的 Sheet 和验证 Dialog。HeroUI 的连续进度条无法同时标识当前步骤、已完成步骤与待办步骤，`SetupPage` 用带有 `aria-valuenow` 的分段进度条展示七步。每次切换将焦点移至新标题。右侧插图由图标、品牌标志和 CSS 组合，开启减少动态效果时关闭模糊、位移和分段延迟。

欢迎页先依次显示「你好」「欢迎使用 Islune」和底部操作。中英文每 3 秒轮换一次。上方问候语用 1 秒模糊切换，清晰后下方欢迎语再用 1 秒切换。切回中文时顺序相同。轮换不会切换界面语言或重复触发读屏朗读。系统或应用开启减少动态效果时只显示中文。全屏预演和开屏动画覆盖标题栏时，可拖动背景移动窗口。配置区、列表和按钮保留原有操作。

新手教程（`ProductTour`）通过真实操作推进。HeroUI Modal 会阻止操作背后的按钮，跨页面高亮因此采用非模态浮窗（`Spotlight`），沿用共享 Button 和焦点样式。Tab 在当前目标与浮窗按钮间切换。实操步骤给出操作提示，等用户完成动作后继续。介绍步骤保留「下一步」。进入和返回设置分类都需要用户点击。

切换步骤时，圆角高亮框和提示框从当前位置平滑移动，耗时 250 至 280 毫秒。高亮框与遮罩开口共用同一组 SVG 圆角矩形坐标，移动时保持线宽和圆角大小。跨过屏幕或移向设置项时，两个框错开移动，尽量给彼此留出空间。中途返回可以直接折返。滚动、调整窗口大小和展开编辑工具栏时，高亮框跟随控件实时定位。系统或应用开启减少动态效果后，两个框直接显示在目标位置。

组件练习沿用主页的 WidgetGrid、WidgetPicker、FloatingMenu 与拖拽逻辑。临时布局与持久化队列分开，插件组件复用组件库的预览，避免为临时实例执行插件。

打开组件库、文字编辑器、搜索或通知中心时，`PanelTour` 在 HeroUI 弹窗内显示分步提示，把列表和操作按钮留给用户。切换组件来源、输入文字或筛选通知会推动讲解，高亮框跟着实际控件移动。按 Esc 关闭当前弹窗，点击「跳过」退出整个教程。练习期间不能从搜索结果执行命令，也不能标记或清空通知。

教程中点击「浏览」进入独立的插件市场。主窗口用同源 BroadcastChannel 通知新窗口或已打开的市场窗口显示 `MarketTour`。用户可以切换来源和输入关键词，讲解不会自动下载或安装插件。关闭市场窗口后可以继续主教程。引导状态只在当前会话有效。

最后一步移除高亮和遮罩开口，提示框平滑回到窗口中央，焦点落在「完成」。隐藏主页时在当前页面居中结束。退出预演后返回原页面。

## 命名迁移

旧 GlassIconButton／GlassSwitch／GlassSlider／GlassSegmentedControl／GlassSurface 改为 IconButton／Switch／Slider／SegmentedControl／Surface，相关 props 类型同步更名。LiquidButton／LiquidGlassGroup 改为 ActionButton／ActionGroup。React SDK、声明式 UiComponent、Rust 校验、脚手架和示例统一使用新名称，旧插件需要更新源代码并重新打包。

Surface 与 SegmentedControl 合并同名旧布局包装器，分别提供 HeroUI Surface 和可交互 Tabs；仅需原样式容器时使用 UiElement 的 surface／segmented recipe。IconButton 使用 56px 实色圆面，禁用时保持 opacity: 1，只弱化图标和阴影，避免透出下层内容。Windows 原生 Mica 独立于组件样式；其代码与减少透明偏好继续保留。

桌面浮动操作仍使用 FloatingSpring；其参考来源许可留在 third-party/NOTICE.txt，插件 UI 不再复制桌面动画的许可。

## 统一圆角

普通按钮、输入框、菜单及选项、卡片、Toast、Dialog和Sheet统一为12px，通过--radius与HeroUI圆角变量映射实现。支持时使用superellipse(1.25)平滑曲线；圆形操作按钮、状态圆点及开关/滑块的原生形状不参与矩形圆角覆盖。页面样式和独立插件使用相同共享变量。小尺寸方形复选框使用独立圆角，普通 16px 复选框为 7px，18px 任务清单优先级复选框为 8px。
