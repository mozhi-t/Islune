# Islune - 星序 开发进度

更新日期：2026-11-02。桌面基础组件已迁移 HeroUI，本轮修复段落格式、高亮状态、色板圆角和侧栏／设置布局。最新结果见文末。历史发行及各轮验证证据见 [验收矩阵](docs/acceptance.md)、[性能基线](docs/performance.md)、[开发说明](DEVELOPMENT.md)。

## 2026-10-28：段落菜单保持触发标记

- 点击段落标记后，菜单打开期间固定显示该标记；移入菜单或其他段落不使其消失。菜单关闭后根据当前指针位置立即恢复悬停判断，支持鼠标停在原段、其他段或编辑器外，无需再次移动。
- 界面控制器按编辑器隔离，不产生正文事务或段落修订；关闭时透过仍在退出的不可交互菜单读取实际鼠标落点。格式转换、锁定和卸载清理显示状态，标记同步提供aria-expanded。
- 类型检查、70项Vitest、19项浏览器、4项Windows原生、UI审计与生产／调试构建通过。浏览器覆盖菜单内保持、跨段移动、原段保留、外部隐藏及菜单项关闭；Windows验证固定显示与Esc关闭后无额外鼠标移动的逐段切换。日志为`.test-runtime/marker-menu-*.log`；调试程序已更新，未生成安装包或提交／推送Git。

## 2026-10-28：70%白度与悬停段落图标

- 菜单白色覆盖提高到70%，保持无边缘色散、实时模糊与折射。
- 段落标记仅悬停对应块时显示，移至其他段落或移出编辑器后隐藏；保留40px透明连接区域，使鼠标可从正文移到标记。锁定后移除标记装饰，解锁不主动显示。
- 正文、H1–H6、列表、任务、引用、代码、图片、表格与分隔线标记全部采用Lucide 1.61.0 SVG；DOM适配与现有React界面使用同一套图标。统一18px图标和30px命中区，移除手绘路径与可见文字字形。表格节点视图通过装饰层身份定位，代码标记保持在滚动容器外。
- 类型检查、70项Vitest、18项浏览器、4项Windows原生、UI审计、生产／调试构建通过。验证逐段悬停、连接区域、锁定移除／解锁、Lucide图标、代码与表格菜单、70%白度及无色散；已目检`.test-runtime/note-hover-marker.png`。日志为`.test-runtime/note-markers-*.log`；调试程序已更新，未生成安装包或提交／推送Git。

## 2026-10-28：悬浮菜单68%白度与无色散边缘

- 菜单白色覆盖从60%提高到68%；仅FloatingMenu取消RGB采样差异，三通道位移均为48，保留背景折射、实时4px模糊及弹性动画。其他玻璃组件保持各自光学参数。
- 70项Vitest、17项浏览器、4项Windows原生、UI审计、类型／生产及调试构建通过。原生确认68%白度、RGB同位移，动画中途模糊像素对照差15.08；已目检颜色面板。
- 证据为`.test-runtime/menu-neutral-{unit,browser,native,build}.log`及`test-results/native/menu-opening-blur.json`。调试程序已更新，未生成安装包或提交／推送Git。

## 2026-10-28：菜单材质接缝、选区与颜色展开

- 悬浮菜单白度提高到60%。紧凑菜单改为整片透镜读取背景，折射、色散、4px模糊一次合成，消除边缘分块与中央的重复覆盖接缝；大型Dialog保留原分块方案。
- 段落对齐操作移到首行。文字工具条等鼠标释放或键盘选区结束后再出现，拖选中不显示；编辑区右上角更多按钮支持再次点击关闭，并提供展开状态语义。
- 文字／背景颜色面板不参与工具条的固有宽度计算，在原宽度内换行；高度以250ms、bounce 0.2弹簧及模糊展开，玻璃镜片同步伸展，支持中断与减少动态。
- 已执行类型检查、70项Vitest、UI开放审计、生产及Windows调试构建；21项浏览器通过，包含1440／540px等宽弹性展开、鼠标／键盘选区完成、菜单再次点击及大型Dialog光学回归；4项Windows原生通过，覆盖对齐首行、更多开关、颜色面板宽度、实际背景滤镜与接缝像素。
- Windows均匀背景的原18px接合位置与中央RGB平均差为0；动画60ms处透明度0.721时背景模糊对照差19.05，实时模糊保持。原生截图已目检：`test-results/native/note-color-panel.png`、`notes-code-menu.png`；接缝数据为`menu-seams.json`。日志为`.test-runtime/notes-menu-{check,browser,native,build}.log`。调试程序已更新，未生成安装包、提交或推送Git。

## 2026-10-28：悬浮菜单白度与实时模糊

- 共享FloatingMenu白色覆盖从28%提高到38%，保持4px背景模糊、真实折射和色散，主程序与插件同步生效。
- 背景滤镜从子伪元素移至正在动画的玻璃表面，避免父层透明度动画隔离背景采样；展开／退出期间持续模糊，停稳后不再切换模糊层。减少透明及高对比使用实色并关闭背景滤镜。
- TypeScript、70项Vitest、生产及Windows调试构建、UI审计通过；12项浏览器及4项Windows原生测试通过。新增像素对照同时暂停缩放和透明度于60ms：原生镜片透明度0.721、横向缩放0.753时，4px模糊与0px对照的中心RGB平均差为31.46，确认动画途中实际生效。
- 日志为`.test-runtime/menu-blur-{check,browser,pixels-browser,native,build}.log`；原生像素对照和数据为`test-results/native/menu-opening-{blur,sharp}.png`及`menu-opening-blur.json`。未修改Rust、生成安装包或提交／推送Git。

## 2026-10-28：笔记交互十二项修复

- 移除左栏分类筛选框与空组提示，根级分组／未分组统一缩进；组名与箭头均可展开收起，子行滑入滑出。最近、收藏和回收站移至文档栏底部更多入口。
- 长按320ms提起单个分组或笔记，支持同级排序、跨层移动、悬停展开及键盘操作；浅色指示线与目标分组文字随层级过渡。分组携带子树，后端事务校验循环并持久保存父级及排序。
- 新分组直接创建在选中分组下并就地编辑名称；双击名称／F2重命名。文档菜单补齐重命名、收藏、Markdown导出、回收站；修复反复点击分组更多菜单丢项。
- 标题去除边框，聚焦下划线从左向右展开；放大段落标识，代码块标识移至代码滚动容器外。中文允许合成斜体，删除线显式显示，当前文字色／背景色色盘增加蓝色选中圈。
- 共享浮层改为28%白底与4px背景柔化；保留真实折射、边角扭曲和色散。删除前景圆形裁切，修复快速重开未重新定位和中断后的残留模糊，保持完整菜单内容。
- schema 3增加文档排序字段，兼容升级前schema 1／2待同步笔记；未来不兼容schema仍延后。移动、排序和收藏不增加段落修订。Markdown导出支持已着色／高亮的正文，不因缺少标记扩展而丢失文字。
- 已执行：TypeScript、70项Vitest、103项Rust（另10项默认ignored）、Clippy／fmt、UI审计、12项Chromium及3项真实Windows WebView2流程。原生覆盖重命名、斜体／删除线、色盘选中、代码标识、跨层指示／持久移动、收藏、回收站、修订与锁定；导出内容通过真实序列化与模拟路径返回验证，系统文件对话框不计为本轮自动化通过。
- 证据：`.test-runtime/notes-{check,rust,browser,native,build}.log`、`test-results/native/notes-code-menu.png`、`notes-drag.png`。调试程序已更新；没有生成安装包、提交或推送Git。

## 2026-10-28：笔记块编辑与独立修订

- 笔记页提供多级分组文档树、当前段落书签、独立滚动和持久分栏尺寸；定位、新建、移动、重命名、筛选及原有笔记操作保留入口。
- 正文采用 NoteDocument／NoteBlock／InlineRun 私有JSON；后端为每块分配修订号并原子保存历史快照，书签和文档元信息不增加段落修订。兼容旧正文、旧整篇历史及数据库schema迁移；存储说明见 docs/database/note-format.md。
- 段落列表菜单、选区横向工具条提供类型、颜色和文字格式。FloatingMenu 系列通过 SDK 与声明式节点开放，示例覆盖自定义动作、插件内锚点及关闭事件。
- 锁定持久化并使用真正只读编辑器，前后端阻止内容修改；保留选择复制与查看。修复成功保存后陈旧查询退回并发令牌、导致紧接着锁定失败的竞态。
- 已执行：TypeScript、68项Vitest、101项Rust常规测试（另10项默认ignored）、Clippy、fmt、UI开放审计、7项Chromium测试及Windows WebView2笔记原生流程。真实IPC验证独立编号、颜色、书签、锁定、刷新保持和解锁新段落；调试构建可用。
- 段落历史查看界面按计划留待后续；历史快照已开始保存。本轮未重跑外部MinIO与10,000笔记性能基线，不将既有结果计作本轮验证。

## 固定约束

- 单用户、单份当前数据库/附件/配置，没有产品工作空间创建、选择或切换。
- Core 管理数据库、Dashboard、同步、插件安装和权限；业务改动与同步日志同事务。
- 原始需求保留在 docs/requirements.md，用户修订优先。
- 根 .gitignore 排除依赖、工具、构建产物、凭据和运行数据；保留锁文件、源码、迁移和必要测试夹具。
- 继续使用现有 dev 分支；按用户最新要求，后续不再自动提交 Git，也不推送。保留用户自行提交的 Skills 记录。

## 当前引导线居中

- 移除固定top定位，子设置采用28px引导列与自适应内容列的Grid布局，竖线在引导列内水平、垂直居中；行内上下padding统一为14px，与标题和说明的整体中心对齐。RTL自动换侧，分隔线及展开动效继续共用原组件。
- 两项相关浏览器用例通过，覆盖居中位置测量、弹出、分隔线、窄窗口和RTL；竖线与文字块的垂直中心偏差小于0.5px，水平中心位于28px留白的中点。已目检 `test-results/setting-children/open.png`；UI审计与格式检查通过。
- 前端生产和Windows调试构建通过（Rust37.37秒），日志为 `.test-runtime/setting-guide-center-debug.log`，调试版已更新。本轮为共享布局修正，未重复运行原生整窗交互或生成安装包，没有提交/推送Git。

## 上一轮子设置直线与分隔

- 左侧弯曲引导线改为22px竖直短线，沿用28px缩进；子设置组尾与下一设置项之间补齐全宽1px浅色分隔线，对齐组内其他行。分隔层不占布局高度，收起后随子组隐藏，末尾没有后续设置项时不额外画线。
- 8项相关浏览器回归、4项UI覆盖契约及UI审计通过；前端生产与Windows调试构建通过（Rust36.73秒）。Windows原生定向用例通过（19.9秒），保留弹出回弹、菜单返回不重播、连续着色及重启记忆；已目检浏览器的新直线和分隔线。实机屏幕截图被其他前台窗口遮挡，已丢弃，不计为本轮外观目检证据。
- 证据为 `.test-runtime/setting-straight-guide-debug.log`、`setting-straight-guide-native.log`、`test-results/setting-children/open.png` 和 `test-results/native/mica-shell-real.json`。调试版已更新；未生成安装包或提交/推送Git。

## 上一轮子设置弹出修正

- 引导线从32×40px缩至20×24px，弯角半径8px、线宽1.25px，缩进从40px收为28px。手动开启采用90%→100%的350ms弹簧、bounce0.4，保留渐弱模糊；关闭200ms无回弹收起。
- SettingChildren初次挂载即时呈现；新增通用animated属性，宿主只为开关操作启用动画。首次进入、异步读取偏好、切换菜单及返回外观不重播，导航同时清除待播放意图。通用组件继续向插件开放。
- 实机逐帧检查发现系统云母重建可暂停WebView绘制数百毫秒，旧动画直接越过回弹。桌面端增加材质完成状态，在原生调用完成并恢复连续3个响应帧后释放本次弹出，不阻塞原生串行队列；后续减少透明等偏好变化不重新触发子项。Windows行为未进入共享库。
- 8项浏览器回归、4项UI覆盖契约、类型检查与UI审计通过；最终前端与Windows调试构建通过（Rust28.05秒）。原生定向用例通过（19秒），两次菜单返回83/82帧均保持scale1且无opening；手动开启记录25个opening帧，缩放峰1.0085后回到1，着色连续拖动、整数保存、关闭/重启记忆及减少透明仍通过。
- 已目检缩小引导线的实机截图。证据为 `.test-runtime/mica-reveal-responsive-debug.log`、`mica-reveal-responsive-native.log`、`test-results/native/mica-shell-real.json`、`mica-settings-real.png`。调试版已更新；没有生成安装包或提交/推送Git。

## 上一轮云母着色子设置

- “启用 Windows 云母材质”开启后才显示“着色程度”，缩进40px并加圆角引导线。子内容以300ms、bounce0.2弹簧缩放弹出，6px高斯模糊在200ms内渐弱；占位高度平稳变化，快速反向切换从当前呈现继续，关闭立即移出键盘和辅助阅读，应用/系统减少动态即时落位。
- 连续滑块调节0–100%，数字与持久化值四舍五入；默认56%保持原有44%白色覆盖。拖动实时更新桌面端非继承CSS属性，不反复重设原生DWM；关闭父项保留着色，重启后恢复。通用SettingChildren及类型向插件共享，Windows云母逻辑和着色CSS仍仅属于桌面端。UI清单现为62个宿主组合、81个共享呈现组件、313个公共样式类。
- 类型检查、66项单测、19项相关浏览器用例经分轮回归通过；新增5项覆盖实际弹簧超调、模糊消退、中断、焦点、窄窗口/RTL和应用/系统减少动态。最终前端生产及Windows调试构建通过（Rust27.86秒），真实WebView2定向用例1项通过（18.1秒，`native-PP22go`）：真实拖动63.8298%预览并保存64%，关闭/重启/重开保留64%，DWM启用为4、关闭为1，减少透明仍生效。原生测试初次因inert布尔属性读法失败，改读DOM属性后通过。
- 已目检真实设置页与共享组件截图；证据为 `.test-runtime/mica-children-debug-final.log`、`mica-children-unit.log`、`mica-children-native-final.log`、`test-results/setting-children/spring-frames.json` 和 `test-results/native/mica-settings-real.png`。UI审计与格式检查通过；更新 `target/debug/islune.exe`，未生成安装包或提交/推送Git。

## 上一轮云母着色与副标题

- 名称为“启用 Windows 云母材质”，副标题改为“为标题栏和侧边栏添加柔和的壁纸色彩”；不支持的环境显示“仅 Windows 11 桌面版支持云母材质”。桌面端框架白色覆盖从32%提高到44%，进一步减弱壁纸着色。继续使用只取壁纸的Mica Alt，材质实现与CSS仍仅存在于桌面端。
- UI审计、前端生产与调试桌面构建通过；实际开关、减少透明及重启记忆复验1项通过，已目检新实机画面。日志为 `.test-runtime/mica-soft-caption-debug.log`、`mica-soft-caption-native.log`，截图为 `test-results/native/mica-settings-real.png`。未生成安装包或提交/推送Git。

## 上一轮壁纸云母与桌面端边界

- 按用户反馈将会采样后方窗口/图标的 Acrylic 换成 Mica Alt 壁纸云母，使用 Tauri `tabbedLight`（Windows DWM背景类型4）。框架仅保留壁纸的柔和色彩层次，不采用桌面图标或后方窗口作为透明来源。右侧白色内容面板补齐四角12px圆角，右侧与底部各留8px。
- 设置→外观新增“Windows 壁纸材质”，即时切换并保存 `ui.preferences.windowsBackdrop`；关闭后使用纯色框架，重启继续关闭。减少透明、高对比和系统实色偏好会停用原生材质。依据Edge平台版本提示判断Windows11，其他平台和浏览器禁用该开关并使用纯色背景。
- 原生材质逻辑和CSS移至桌面端 `shell/window-material.ts`、`styles/window-material.css`，不进入共享UI或SDK。共享标题栏仅保留通用呈现与回调；Toggle新增通用disabled能力。UI审计登记1个经独立hash复核的桌面原生样式例外，其余8个通用样式来源继续共享，新增边界测试防止Windows材质流入共享库。
- 66项单测、14项相关浏览器回归、类型检查、前端生产与调试桌面构建、UI审计通过。原生4项通过，实读DWM材质类型4，设置关闭及重启后为类型1，再开启恢复类型4；同时验证拖动、边缘缩放、自绘窗口按钮、托盘关闭和减少透明。当前Windows11实机通过，其他Windows版本不计为实测。
- 证据为 `.test-runtime/mica-shell-debug.log`、`mica-unit-final.log`、`mica-shell-native-final.log`；截图和原生状态为 `test-results/native/mica-shell-real.png/json`、`mica-settings-real.png`。未生成安装包或提交/推送Git。

## 上一轮亚克力窗口框架

- Windows 主窗口取消系统标题栏，采用36px共享自绘标题栏，提供原生拖动、双击最大化/还原、最小化、最大化/还原和关闭；关闭继续走原有托盘及保存退出流程。主窗口透明并使用 Tauri 的系统 acrylic 效果，顶部与64px左侧图标栏连为一体；右侧内容保留白底，左上/左下12px圆角。浏览器及无亚克力的平台使用浅灰框架，减少透明/高对比使用实色。
- `WindowTitleBar` 与 props 从共享 UI 和插件 SDK 导出，调用方提供窗口动作；主程序的 `WindowChrome` 只持有 Tauri 事件和生命周期。公开清单复核为62个宿主组合、80个共享呈现组件和309个样式类。无标题栏的现有 AppLayout 保留完整高度。
- 类型检查、65项单测、19项相关浏览器用例、生产前端与调试桌面构建及UI审计通过；涵盖780×600窗口、全部导航入口、设置分组、浮动按钮、键盘和实色降级。原生5项通过：系统DWM背景类型实读为3、物理指针拖动与边缘缩放、自绘按钮和双击、关闭到托盘、重启后的尺寸/居中和最大化恢复。仅在当前Windows实机验证，没有把其他平台或多显示器视作已实测。
- 实机截图与窗口状态为 `test-results/native/acrylic-shell-real.png/json`；日志为 `.test-runtime/acrylic-shell-native-final.log`、`acrylic-shell-placement.log` 和 `acrylic-shell-debug-final.log`。已目检实机和宽窄浏览器截图；原有白色侧栏断言更新为透明侧栏与实色框架降级检查。未生成安装包或提交/推送Git。

## 上一轮参考图乳白弹窗

- 按用户新参考图，白色覆盖从 28% 提高到 64%，弹窗背面柔化从 3px 提高到 12px。后方文字淡化为柔和色块，前景标题、说明和表单保持清晰；有色背景仍能透出颜色。主程序与插件共用 token，Dialog、确认框、顶部提示及白板弹窗同步使用乳白底色，弹窗背景柔化统一更新。
- 9 项相关浏览器用例、前端生产与调试桌面构建、UI 防遗漏审计通过；实际 WebView2 弹窗光学检查 1 项通过。已目检普通表单前后对照、有色背景中的确认框及原生截图。12px 柔化会抹平旧 24px 细棋盘的纹理，光学探针改用 72px 色块验证仍可分辨的边缘折射，各边、接缝及前景清晰断言通过。
- 证据为 `.test-runtime/dialog-milk-debug.log`、`dialog-milk-native.log`、`dialog-milk-native-optics.json`；预览为 `test-results/dialog-milk-form.png`、`dialog-milk-reference.png`，前后对照保存在 `.test-runtime/dialog-milk/`。设计规范与组件预览同步更新。未生成安装包或提交/推送 Git。

## 上一轮弹出框白色覆盖

- 共享 `--dialog-background` 的白色覆盖由 16% 提高到 28%，降低背景对前景文字的干扰；主程序与插件的 Dialog、确认框、顶部提示及白板弹窗使用同一 token。设计规范、token 文档和组件预览同步更新。
- 16 项相关浏览器回归、生产前端与调试桌面构建、UI 防遗漏审计通过。实际 WebView2 弹窗折射及正文清晰检查 1 项通过；已目检普通表单的宽/窄窗口截图和原生光学截图。证据为 `.test-runtime/dialog-white-debug.log`、`dialog-white-native.log` 和 `test-results/native/dialog-tiles-refraction-real.json`。未生成安装包或提交/推送 Git。

## 上一轮玻璃滑块边缘平滑

- 共享控件折射输出的最小柔化由 0.25px 调为与普通按钮相同的 0.65px，平滑按住放大时七波段采样产生的边缘像素跳变。玻璃透明度、折射强度、弹簧形变及静止白色实体沿用原值，主程序与插件共用同一实现。
- 已目检 100%、125%、150%、200% 缩放下的前后对照图和实际 Windows WebView2 按住截图。8 项相关浏览器交互、65 项单测、类型检查、生产前端及调试桌面构建、UI 审计通过；3 项原生用例通过，覆盖滑条拖动与重启保存、开关/滑条真实折射及减少动态效果。
- 原生像素检查起初因测试脚本默认滚动造成截图取样偏移而失败；改用 nearest 对齐后复验通过，未放宽像素断言。证据为 `.test-runtime/slider-edge-native-final.log`、`slider-edge-debug.log`、`.test-runtime/slider-edge/` 对照图及 `test-results/native/control-slider-held-clean-real.png`。未生成安装包或提交/推送 Git。

## 上一轮设置页连续滑动

- 背景柔和度采用 `step="any"`，滑块和填充连续移动；右侧 px 数字、辅助阅读值及保存值四舍五入为整数。同页保存回读保留拖动的小数位置，避免松手后跳到整数刻度。方向键仍每次调整 1px，Home/End 保留边界操作；共享 GlassSlider 原本已支持任意步长。
- 新增浏览器回归验证同一整数区间内的连续位置、跨半数后的显示、松手保存整数、保存回读不跳位及键盘提交。12 项相关浏览器用例、65 项单测、类型检查、生产构建与 UI 防遗漏审计通过。本轮未重跑原生 WebView2 整窗交互，未生成安装包或提交/推送 Git。

## 上一轮设置页功能分组

- 11 个设置菜单均采用组外标题、白底浅边框圆角区块和组内细分隔。通用分为语言与地区/启动与窗口，外观分为界面与材质/辅助功能，侧边栏分为入口显示/排列顺序，快捷键分为应用内/全局/编辑操作；通知、数据管理、插件设置、权限、隐私与关于均按自身功能分组。
- 备份同步沿用现有配置和恢复操作，呈现拆分为对象存储、访问凭据、自动任务、运行状态、恢复口令、恢复密钥、历史备份及冲突处理。分组支持表单、标题操作和组外说明，窄窗口保留可读标签与可达控件。
- 新增共享 SettingGroup 和 SettingGroupProps，主程序与插件共用；示例插件展示相同分组。公开清单更新为 79 个呈现组件、303 个样式类，复核了本次变化的 4 个宿主文件。DESIGN.md 与组件规范同步更新。
- 类型检查、65 项单测、18 项相关浏览器用例、生产构建和 UI 防遗漏检查通过；涵盖全部菜单、分组间距、780px 窄窗口、完整同步表单、快捷键弹窗、开关/滑块交互与插件中的共享分组。已目检 `test-results/settings-groups/general.png`、`appearance-compact.png` 和同步表单截图。本轮未重跑原生 WebView2 整窗交互，没有生成桌面安装包或提交/推送 Git。

## 上一轮插件共享 UI 开放

- 全项目复核覆盖 61 个宿主界面组合，现开放 78 个共享呈现组件、289 个样式类；8 个桌面 CSS 文件全部改为导入共享源。补齐设置行/开关、页面标题、查询状态、虚拟列表、图片预览、通知、原生表单、布局、筛选、统计、表格、卡片、日历与资源行等；主页展开逻辑仍由调用方持有。
- 图标、图表、富文本/扩展、白板和网格新增 SDK 按需入口，构建器根据 SDK exports 自动解析；全部入口实际打包通过。白板打包补充 production 条件和离线字体，现有 CSP 下实际渲染编辑器、图表、网格和白板通过。
- 新增逐项 `ui-inventory.md/json`、`pnpm audit:ui` 与覆盖契约测试。检查所有宿主 JSX 呈现结构、共享导出、桌面样式来源、289 个类名和第三方 UI 依赖；界面新增或未审查的呈现变化会失败。图片预览对空源显示错误态，避免破图。
- 全项目复核验证：65 项单测、54 项浏览器回归、类型检查、生产构建和独立 UI 审计通过。已目检插件视图库截图；本次新增验证覆盖通用组件实际交互和现有 CSP 下第三方视图库离线运行。原生 WebView2 整窗交互沿用之前记录，不计为这次重跑。
- 按最新补充，主页右下角圆形按钮抽为共享 `GlassIconButton`，插件 SDK 和声明式节点均可使用。56px 圆形、透明玻璃、折射、边缘光效与按压材质由同一组件/CSS 提供；主页自身保留展开、液桥及拖拽逻辑，插件自行决定按钮位置和菜单行为。
- 圆形按钮补充验证：61 项单测、相关 14 项浏览器回归、类型检查、生产构建及 3 项 Rust 组件校验通过；覆盖插件普通页面和声明式圆形按钮、主页展开/拖拽/键盘以及弹窗表单。示例新增同款按钮与第三方图标。
- `@workspace/plugin-sdk/ui` 直接完整导出宿主 `@islune/ui`，后续共享库新增导出会同步开放。独立页面使用 `PluginUIProvider` 挂载原有玻璃渲染器和确认弹窗；普通 CSS 入口复用原始设计变量与控件样式，无需插件配置 Tailwind。
- 声明式协议、React 渲染器与 Rust 校验同步支持 Field、Empty、GlassSurface、LiquidGlassGroup、LiquidButton、GlassSwitch、GlassSlider、Dialog、DialogFooter；开关、滑块和弹窗事件保留布尔或数值类型及现有权限边界。
- CLI 增加 `create --ui` 和 `src/ui.tsx` 浏览器构建，将官方组件、自定义 CSS、第三方依赖及资源离线打入插件包，统一 React 实例并附带玻璃实现的许可证与 NOTICE。普通 HTML 页面及 WASM 插件沿用原有方式。
- 新增 `plugins/examples/ui-components`，包含共享组件、自定义编辑器、窗口绑定桥接保存与声明式 Widget。实际编译、打包及 Rust 安装/调用/重启恢复验证通过；真实联调发现并补齐脚手架的 Extism Host Function 声明。
- 类型检查、前端生产构建及 53 项浏览器回归通过；Rust 组件校验 3 项与真实 WASM 集成 1 项通过。组件开放及混用、CSS 打包与桥接单测通过；新增 UI 开发指南。已目检独立插件页面，验证相同 CSP 下的玻璃初始化、控件键盘操作、自定义编辑器、弹窗取消与确认以及窄窗口溢出。
- 本轮修改源码并生成示例插件包；没有提交或推送 Git，没有重新生成桌面安装包。原生 WebView2 整窗交互未在本轮重跑，现有历史结果不计为本轮验证。

## 上一轮提示框可读性与启动窗口定位

- 提示框镜片背面加入独立3px轻微模糊，前景文字/表单保持原尺寸且不做filter；保留16%透明层、边缘折射/色散、水滴入场和无描边圆形提亮。减少透明、高对比和强制颜色关闭背面模糊。白板原生Modal共享镜片，较小ElementLink浮层沿用同一模糊token。
- 真实桌面验证查出生产CSS压缩会在“标准属性→WebKit前缀”的顺序下只保留前缀，导致WebView2计算结果为none，而开发浏览器预览正常。统一改为“前缀→标准属性”，构建后两种声明均保留；原生实际像素背面柔化均差17.27/255，边缘仍有15.22/255折射差、中心折射差0。正文未被模糊。浏览器棋盘像素柔化均差34.48/255，边缘接缝对连续参考均差0.071/255。
- 窗口状态插件原本在启动时用历史x/y覆盖center配置，且原生测试仅隔离Core目录，仍共用个人窗口位置文件。现只保留尺寸/最大化；冷启动恢复尺寸后显式在主显示器物理工作区居中，再恢复最大化，不复用旧坐标。绝对debug数据目录同时隔离`.window-state.json`，release继续使用正常应用配置；没有读取或清除个人状态文件。托盘重新显示已有窗口保留当前位置。
- TypeScript/前端生产构建及53项Vitest通过；相关浏览器12项通过，覆盖实际柔化/清晰正文、边缘接缝、水滴动画、长表单/窄视口、键盘/嵌套确认和实色降级。8项定向Rust测试、Clippy和fmt通过，涵盖负坐标主屏、工作区、高DPI物理几何、超尺寸、溢出与状态路径边界。
- 原生窗口2项通过（26秒）：启动真实HWND在1920×1032主屏工作区居中（外框1456×989，位置232,21），更改尺寸/位置后正常退出、换PID重启恢复尺寸并重新居中；最大化重启保留及正常尺寸恢复通过。状态文件实际写入测试隔离根。当前会话只枚举到单屏，双屏切换及不同实机DPI未实测，不以纯逻辑测试替代。
- 最终原生玻璃3项通过（14秒），实际CSP下3px模糊和四片折射像素均已验证。调试构建49.75秒通过；全新数据目录首次复杂表单的渲染等待仍有235ms样本，保留上一轮未解决记录，不宣称本轮修复。未生成安装包、未提交或推送Git。
- 最终原生业务5/5通过（49秒），实际SQLite保存/取消/软删、笔记/收藏、日程、白板帮助及重启绘图恢复均通过；已目检生产CSS的3px轻模糊表单截图，背景文字变柔和，前景标签清晰。加上窗口2项和玻璃3项，本轮10个不同原生用例通过。

证据：`.test-runtime/dialog-soften-browser.log`、`dialog-soften-unit.log`、`dialog-soften-debug-final.log`、`dialog-soften-native-glass-final.log`、`dialog-soften-native-business-final.log`、`window-placement-native-final.log`；原生光学和窗口位置为`test-results/native/dialog-tiles-refraction-real.json`、`window-placement-real.json/png`，表单为`subscriptions-glass-form.png`。首轮窗口脚本误把数据库文件的父目录当成应用根，修正为严格核验`root/data/workspace.db`后2项通过；没有放宽隔离目录或居中断言。

## 上一轮清透弹窗、水滴入场与圆形提亮

- 椭圆长按钮移除指针状态的描边和rim；按住光效改为透明圆形mask中的实际背景提亮，半径由小向外扩散并跟随指针，释放回落。`brightness(1.3)/saturate(1.06)`不叠加白色渐变，不随长按钮形状变为椭圆。键盘焦点和辅助功能对比边界保留。
- 对话框薄白覆盖由46%降为与圆按钮相同的16%，取消额外磨砂。空`.dialog-lens`承载光学，文字/表单在独立`.dialog-interior`，保持实际尺寸与唯一正文滚动区。18px深度、24位移量及RGB 0.90/1/1.10采样产生真实背景边缘折射与色散，中心保持清透。Excalidraw Modal添加独立空镜片，不移动其React管理的Island。
- 64px水滴从视口下方向中心上滑，接近中心立即四向展开为40px圆角提示框。位移/展开分别采用400ms、bounce0.2弹簧，速度产生轻微体积补偿；反向关闭沿原路径，保留当前值和速度。正文不跟着缩放，按下正文或非Esc键立即完成入场，Esc可随时退出，减少动态直接落位；停稳、隐藏及卸载停止帧调度。
- 弹窗折射限于四条边缘输出，中心不做SVG滤镜。各片从同一全局SDF网格裁图且不重叠，输入只保留位移所需范围；原始map缓存4项、裁图128项，采样尺寸量化4px、圆角2px，滤镜ID在展开中稳定。Canvas使用CPU backing，实测单次PNG编码由255.6ms降至约1ms，消除同步编码长任务。
- 浏览器逐片光学/接缝定向检查通过：四片像素均真实变化，边缘均差43.86/255、中心0.00089；接缝264像素对连续参考均差0.136/255、明显差1.52%。按住主按钮背景平均提亮14.49/255，红色通道增量占比约0.065%，没有白膜。
- 最终TypeScript、14文件53项Vitest及前端生产构建通过。Chromium完整51项首轮50通过，旧控件rest helper在压力刚低于0.001但未归零时读取CSS，导致`rgba(...,1)`与严格`rgb(...)`快照竞态；改为等待最终CSS后，整个控件文件7/7通过。共51个不同用例有通过证据，不把复验次数累加。覆盖真实圆滴像素、轨迹/反向、文字尺寸不变、四片折射/接缝、圆形实际提亮、无描边、表单关联、嵌套确认、780×600和偏好中断。
- Windows真实WebView2最终光学3/3通过（13秒），实际CSP下全部4张透镜图像可加载，边缘像素差19.17/255、中心0；按住/拖动及释放后即时原生点击通过。业务5/5通过（60秒，`native-Fugykh`），涵盖主页、笔记/收藏、日程、订阅取消与软删、白板帮助弹窗及SQLite保存/重启绘图恢复。两轮脚本曾分别在新收藏编辑框尚未展开时清空字段、付款历史尚未可见时读取文本，补齐入场等待后整份5项通过；没有削弱持久化或取消不修改数据的断言。
- 全新隔离WebView2数据目录首次显示复杂表单仍有约240–260ms渲染间隔；禁用折射、正文clip或焦点均不能消除，隐藏正文明显改善，进一步的OS/GPU归因尚未证明。CPU backing已消除同步PNG长任务，重复打开的rAF样本中位约5ms，但不宣称冷启动流畅或所有设备帧率通过。无GPU的headless预览也不能替代桌面GPU性能验收。
- 最终调试构建27.56秒通过，已更新`target/debug/islune.exe`；目检原生清透表单、确认框及真实光学截图。设计规范、tokens和组件预览已同步。本轮没有Git提交/推送，没有安装包或ZIP；Rust/MinIO等未受影响检查保留历史结果，不计为本轮重跑。

证据：`.test-runtime/droplet-check-final.log`、`droplet-debug-cpu.log`、`droplet-browser-final.log`、`droplet-browser-controls-final.log`、`droplet-native-glass-final.log`、`droplet-native-business-pass.log`；冷诊断为`droplet-native-{cold,cpu,diagonal,hidden,no-clip,no-focus,no-opacity}-profile.json/log`。像素与轨迹位于`.test-runtime/glass-dialogs-regression/motion/`，原生光学为`test-results/native/dialog-tiles-refraction-real.json`，业务截图为`subscriptions-glass-form.png`、`subscriptions-glass-delete-confirmation.png`、`whiteboard-glass-help-dialog.png`。诊断临时spec已删除，仅在忽略目录保留复现材料。

## 上一轮玻璃弹窗统一

- 所有共享Dialog改为40px圆角、46%薄白玻璃、白色光学边缘与真实背景折射；确认框宽420px、普通弹窗560px，均限制在视口内。入场220ms、退场140ms，保持减少动态、减少透明、高对比与强制颜色降级。
- DialogFooter将操作固定在正文外：48px高椭圆长条、清透取消、蓝底白字主操作和红底危险操作。Portal保留原表单ID关联，保存仍触发原生校验和onSubmit。长表单正文独立滚动，标题、关闭与底部动作始终可达。
- 全部11处window.confirm替换为全局DialogHost承载的异步confirmDialog，涵盖笔记、日程、想法、订阅、白板和备份恢复。默认聚焦取消，关闭/Esc返回false；并发请求排队，过期重复点击不能确认下一项，卸载取消所有未决请求。业务确认前固定目标ID、路径和版本。
- 顶部纯文本提示和Excalidraw自带Modal/ElementLinkDialog接入统一玻璃材质，白板底部动作同样使用椭圆玻璃按钮；不覆盖画布工具。原生检查修复白板样式优先级导致折射被普通blur覆盖的问题。
- 最终TypeScript、48项Vitest（14文件）、前端生产构建通过；新增2项覆盖确认队列与卸载取消。Chromium全47项通过（1.6分钟），确认框保留退场及长描述滚动后，相关5项再次通过（10.3秒）。覆盖40px圆角、透明/折射、蓝底白字对比、表单关联、固定底部、780×600布局、取消/嵌套Esc/焦点和辅助功能降级。
- Windows原生5个独立业务用例分轮通过：主页、笔记/收藏、日程与订阅4项在`native-m21jDF`通过；白板帮助玻璃材质、关闭后实际绘图、SQLite保存及重启1项定向通过（8.9秒，`native-TGKmgv`）。订阅确认先取消验证订阅/付款不变，再确认验证Tombstone与付款保留。两轮白板测试脚本先后误传未解析的WebDriver句柄及查找仅移动端存在的关闭按钮，修正为真实DOM句柄与原生Esc后通过，未放宽材质或绘图断言。
- 最终调试构建29.70秒通过，已更新`target/debug/islune.exe`；目检真实桌面表单、确认框和白板弹窗截图。设计规范、tokens与组件预览同步更新。本轮无Git提交/推送，无安装包或ZIP；Rust/MinIO等未受影响检查保留历史结果，不计为本轮重跑。

证据：`.test-runtime/glass-dialogs-check-final.log`、`glass-dialogs-browser-full.log`、`glass-dialogs-browser-confirmations-final.log`、`glass-dialogs-debug-final.log`、`glass-dialogs-native-business-final.log`、`glass-dialogs-native-whiteboard-final.log`；截图为`test-results/native/subscriptions-glass-form.png`、`subscriptions-glass-delete-confirmation.png`、`whiteboard-glass-help-dialog.png`。

## 上一轮按钮常驻清透材质修订

- 普通/主要按钮静止白色覆盖由72%/78%降为此前按住态相同的16%；危险按钮由不透明浅红改为16%语义浅红，ghost保留透明。移除通用按住规则对背景的替换，各按钮静止、悬停、按住及释放沿用自身底材质，浅红叉号仍保留原色。
- 按钮默认兼容路径只增饱和度，不再套用Dialog的0..20px模糊。增强路径仍保留同一SVG透镜及0.65px末端光学柔化，光晕/白边/按压形变仍只在按住时出现。Dialog模糊、控件闲置白色滑块及辅助功能实色降级保持原定义。
- 类型检查、前端构建及调试构建通过（49.86秒）。相关18项浏览器通过（35.6秒），增加静止16%背景和按住/释放背景相等的断言。初轮并行构建时17项通过、1项首次拖动测试启动已错过opening窗口；构建完成后2个worker复验18项通过，未放宽首次拖动断言。
- Windows原生2项通过（16秒，`native-c07Rx2`），实际背景在按住前后相同。保持几何与滤镜不变，以旧72%白膜作临时光学参考，实际像素中心差37.3904，确认白膜已去除；当前真实折射边缘差38.6479、中心0。可信点击在释放后0.10ms生效；已保存并目检无测试背景的原生闲置截图。
- 已更新设计tokens和组件预览。只更新调试程序，没有Git提交或推送、没有安装包或ZIP；其余验证沿用历史，不计为本轮重跑。

证据：`.test-runtime/clear-buttons-debug.log`、`clear-buttons-browser.log`、`clear-buttons-browser-final.log`、`clear-buttons-native-glass.log`，以及 `test-results/native/liquid-glass-clear-rest-real.png`。

## 上一轮圆形按钮描边与首次拖动修复

- 圆形操作保留1px透明占位边界，移除闲置、拖动和浅红叉号的深色描边，不改变按钮尺寸、柔和阴影或白色按住光晕；键盘焦点、高对比和强制颜色模式仍有明确边界。
- 先用真实鼠标在opening阶段复现：按钮已可见、原生pointerdown确实命中，但 `enabled={phase==='open'}` 拒绝首个拖动；opening→open还会清理并重绑监听，丢失正在按住的指针。现按菜单开闭启用工具、主按钮始终接住输入，并在useLayoutEffect绑定。动画阶段变化不再重置拖动，收起或禁用仍清理。
- 浏览器首次拖动回归连续8次通过（16.9秒）；随后相关18项全部通过（22秒），包含实际命中可见按钮、跨opening→open保持拖动、小幅位移、红底保持、无深色描边、反向展开和停止闲置帧。
- 调试构建通过（50.08秒，包含TypeScript/前端构建）。相关Windows原生4个唯一用例分轮通过：主页保存/重启1项，真实首次拖动1项，玻璃光学/按住2项。原生记录可信pointerdown处于opening，最终phase为open且仍保留capture和dragging，按钮局部位移3.5219px；已目检无描边原生闲置截图。
- 新原生用例先误用固定暂停作为动画完成条件，调整为保持按住并等待真实phase=open后通过；未放宽产品手势、位移或光学断言。用户退出后更新调试程序，测试进程已正常清理；未提交Git、未生成安装包或ZIP。其余用例沿用历史，不计为本轮重跑。

证据：`.test-runtime/first-drag-before-ready.log`、`first-drag-after-repeated.log`、`first-drag-browser-final.log`、`first-drag-debug.log`、`first-drag-native-circle.log`、`first-drag-native-capture-final.log`、`first-drag-native-glass.log`，以及 `test-results/native/first-opening-drag.json`、`circular-borderless-rest-real.png`。

## 上一轮按钮拖动收敛与红底修复

- 圆形操作从每轴48px的大幅跟随改为径向 `6*tanh(distance/48)`，斜向也限制在原位周围约6px；方向形变上限18%收至4.5%。普通按钮每轴位移上限8px收至3px，额外形变上限6%收至2.5%。保留阻力、可中断弹簧和拖动防误触。
- 按住光影改为固定表面内的渐变焦点随指针移动，不再平移整层高光；松手仍熄灭。按压形变和高光焦点分别调度，鼠标在按钮内部滑动时能看到光影移动。
- 红叉号消失的原因是通用按住样式的白色背景覆盖了语义材质。增加 `--glass-pressed-background`，叉号在按住、拖动、释放期间沿用原浅红底；强制颜色模式继续使用系统按钮底色。
- 浏览器相关17项通过（24秒），新增红底保持、内部光影移动及长距离斜向拉动的位移上界检查；退出编辑、快速反向、光学像素、减少动态与停止闲置帧等回归通过。
- 最终调试构建通过（50.49秒，包含TypeScript与前端构建）。相关Windows原生3项通过：主页编辑/红叉号拖动/保存重启1项（19秒，`native-5MynAK`），普通按钮光学/按住/拖动2项（9秒，`native-kkwi1Y`）；原生边缘差12.8736、中心0，释放后0.10ms触发可信点击。
- 用户保存并退出程序后完成更新；没有强停用户进程。已目检原生红色叉号按住截图。没有生成安装包或ZIP、没有Git提交或推送；其他用例沿用此前记录，不计为本轮重跑。

证据：`.test-runtime/drag-restraint-browser.log`、`drag-restraint-debug.log`、`drag-restraint-native-circle.log`、`drag-restraint-native-glass.log`、`test-results/native/circular-close-red-held-real.png`。

## 上一轮按压反馈与主页编辑修复

- 复现并确认实际配置中 `reduceMotion=true`。此前控件在减少动态分支把按住压力也清零，主页展开直接到终态；旧测试使用隔离数据并预设关闭该配置，遗漏了用户已保存偏好的路径。
- 根据用户明确选择，通过普通 Core `setting_get`/`setting_set` IPC 将当前用户 `reduceMotion` 从 true 改为 false，并回读核对其他偏好完全不变；没有直接修改个人 SQLite。只读复核透明度、对比度均保持 false、柔和度保持14px。
- 减少动态模式仍保留即时静态按压镜片/光晕，只关闭弹簧、位移和形变。实时切换偏好保留当前指针；取消、禁用、失焦及隐藏仍完整复位。减少动态释放时立即回白，无额外帧等待。
- 新增真实设置页回归进一步发现受控开关快按时，React暂时恢复旧checked会使位置条件提前判为到达，镜片压力峰仅0.073。现在释放同时等待实际可见压力和目标位置，继续监听迟到的目标更新，业务值立即生效；最终原生0ms快按开关压力峰0.9813、滑条0.3309，分别91/55个可见帧并回零。
- 移除普通及幽灵按钮的悬停变色、悬停高光与空闲指针跟随。白色光晕只由实际按住驱动，释放熄灭；保留键盘焦点。普通按钮增加有界阻力位移与方向伸缩，圆形按钮使用独立外层方向矩阵和弹簧，避免双重拖动。
- Dashboard 以动作菜单开闭作为唯一编辑状态。叉号、Escape、保存成功立即退出小组件拖动与缩放；当前未保存草稿及撤销记录保留，重开可继续编辑。按钮拖动不再仅移动位置，包含沿拉动方向拉伸、横向压缩、阻尼跟随和松手归位。
- TypeScript、前端构建、46项Vitest通过。40个独立Chromium用例经全量及定向复验通过，新增真实设置页、已开启减少动态、悬停不变/按住光晕、多帧分离、形变矩阵、关闭后实际拖不动及草稿保留检查。
- 调试构建通过（47.81秒），快按修复后的最终重建通过（34.56秒）。7个相关Windows原生用例分轮通过：主页/设置5项与按钮光学2项；最后真实设置镜片/快速点击定向复验通过（21秒，`native-OvE6BL`）。真实IPC及SQLite未Mock；白色中心像素超过98%、按住像素折射、方向形变、关闭后拖不动、实时减少动态及保存重启均验证。仅更新 `target/debug/islune.exe`，没有生成安装包或ZIP、没有Git提交或推送。

证据：`.test-runtime/press-feedback-check.log`、`press-feedback-debug-final.log`、`press-regression/`、`current-user-motion-restored.json`，以及 `.test-runtime/ui/action-halo-*.png/json`、`home-actions-exit-motion-regression.json`、`test-results/native/control-*-quick-real.json`。无测试背景注入的原生按住截图为 `control-*-held-clean-real.png`。其余原生业务、Rust、MinIO与安装验收保留历史结果，不计为本轮重跑。

## 上一轮纯白界面与按住玻璃交互重做

- 根据用户四张样张重新界定材质状态，实际打开WebGL演示并读取两仓库的Toggle/Slider/Button、手势及光学代码。扩展Android Apache-2.0版权/NOTICE；未移植AGPL项目代码或运行时。
- 页面、侧栏、内容表面统一纯白，移除旧渐变、整片内容磨砂、轨道装饰和蓝色悬停边圈。保留图标侧栏、无顶栏及独立圆操作；固定纯白外观，移除无效深色选择，保留中性键盘焦点。
- 滑块静止40×24px纯白无高光；仅抓取后展开约60×36px镜片。开关64×28px绿色轨道，滑条6px蓝色细轨。逆形变采样保持轨道屏幕尺寸，避免镜片变成整块绿色。
- 按压力连续驱动七波段位置色散、8→0.25px模糊、方向反光及独立压力/形状/速度弹簧。小镜片3倍纹理采样抑制台阶，每控件私有滤镜。普通按钮改为参考式按压膨胀1+4/高度，取代旧缩小反馈。
- 快速点击也保留可见玻璃反馈：开关随滑块到达目标后收镜片，滑条快速抓取保留有限压力再回白；业务值与提交不等待动画。轨道点击/键盘无假抓取，取消/失焦/隐藏/实时减少动态复位，静止停止rAF。
- 设置即时乐观反馈并串行写入配置，避免IPC等待闪回和快速操作互相覆盖，失败恢复最后确认值。功能蓝文字加深至#086ad8，白底对比5.168:1；滑条#0088ff与开关#29c64f保持样张色彩。
- TypeScript、前端生产构建和46项Vitest通过。37项独立Chromium经全量及定向复验通过，含实际按住像素、几何稳定、0ms点击、八页白底/无蓝圈、文字对比及宽窄布局。1440/780共18张截图无横向溢出。独立静态视觉审查为`ship`，不以此替代动态测试。
- Windows全量25/25通过（6spec、2分04秒，`native-g6PYmo`）。固定60×36px几何后控件4项再次通过（36秒，`native-7WXm3k`），浏览器对应2项通过。原生开关/滑条像素差5.0093/6.0154；快速点击压力峰0.9786/0.3061并回白。圆按钮边缘差12.8701、中心0，释放后0.10ms触发可信点击。
- 用户退出运行中的程序后，调试构建通过28.91秒；最后文字对比修正后重建33.36秒。最终调试程序的2项真实桌面玻璃烟测通过（14秒，`native-av3yvy`），边缘像素差12.8701、中心0，按压缩放1.09234，释放后0.20ms触发可信点击。构建曾因用户正在运行的EXE被Windows锁定而失败，未强停用户进程。
- 已写[Windows构建与打包说明](docs/build-and-package.md)。按用户最新要求，本轮不生成安装程序或ZIP；历史`dist`/`target/release`产物不代表当前纯白UI。没有Git提交或推送。

证据：`.test-runtime/white-press-*.log`、`.test-runtime/ui/press-glass-*.json/png`、`.test-runtime/ui/white-review-*.png`和`test-results/native/`。实际共享组件交互动图：`.test-runtime/ui/glass-controls-motion.gif`。

## 上一轮圆形操作、玻璃控件与弹窗修订

- 页面操作改为独立的56px圆形图标按钮，竖向间隔14px；工具栏不再绘制整片胶囊玻璃，每个按钮独立采样背景。
- 主页默认仅保留PencilLine书写入口，添加组件归入编辑菜单。点击后从原位置向上弹性展开五个圆按钮，原按钮变为浅红色叉号；短时Canvas只绘制分离颈部，停稳后停止调度。快速反向保留弹簧位置与速度。
- 展开停稳后可按住拖动，6px阈值与有界阻力区分点击/拖拽；松手保留速度并回弹，不触发本次业务点击。上下/Home/End导航、Esc回焦点与减少动态降级通过；收起保留未保存布局和历史。
- GlassSwitch/GlassSlider保留原生输入与键盘语义；滑块独立折射，按压放大、减轻磨砂并增强高光。接入引导、设置、插件启停和订阅续费。新增外观“背景柔和度”0–20px，默认10px，只在交互结束时持久化。
- 修复Dialog装饰层扩大滚动范围：高光inset归零，外层裁切且不滚动，标题/关闭固定，正文唯一纵向滚动。780×600明暗主题及空收藏/100条长收藏/长表单六场景，外层与正文scrollWidth均等于clientWidth；嵌套Esc/焦点复验通过。
- 真实桌面回归发现旧成功提示覆盖竖列，已移至顶部居中并关闭纯文本提示的指针拦截。1440/780视口中的实际命中与立即新建均通过。
- 严格类型检查、46项Vitest及生产构建通过；33项独立Chromium用例通过。并行浏览器运行曾竞争产物目录，改独立输出目录定向复验通过，不把重复执行累加。单圆折射边缘平均差11.458/255、中心0；四组开关/滑条像素探针边缘有差异、中心近零。
- Windows24项独立用例经分轮回归通过：完整6spec首轮21通过/3失败（1分51秒，`native-bAa0po`），修复2个提示遮挡和1个测试选择器后business5+circular3均通过（1分13秒，`native-dhHTYG`）。补齐运行中减少动态、失焦和页面隐藏立即复位后，最终debug构建31.17秒，控件3项再次通过（34秒，`native-soSLQE`）。真实IPC、SQLite和keyring均未Mock；按实际独立用例计24项。
- 玻璃控件实时生命周期的浏览器3项复验也通过（18.1秒），覆盖按住时应用class/系统media变化、失焦与原生键盘/拖动。另有共享组件定向探针6项通过，180ms静默区没有待执行rAF；其中windowblur/hidden采用事件投递模拟，不冒充操作系统真实遮蔽验收。
- 最终Release构建3分34秒、NSIS打包通过；安装包27.41MiB，SHA256为`73f29af1c357dd2bbf60529471de560165197b3d3d151a0696582b1800266829`。交付ZIP为29,757,674字节，SHA256为`ec9fbb2a2c3d279838ad6f8827b7822fd0f93280b6ca149da0a6e414787d5fba`；内含安装包、Focus示例、更新指南及两份开源许可，5份负载逐项SHA校验与ZIP完整性通过。修改文件Prettier与git diff --check通过。本轮未重复安装/卸载，历史安装证据单独保留。

证据：`.test-runtime/circular-*.log`、`.test-runtime/ui/controls-optics-pixels.json`、`.test-runtime/ui/dialog-*.png`和`test-results/native/`。本轮没有Git提交或推送。

## 上一轮玻璃光学与动效修订

- 研究用户指定的 AndroidLiquidGlass 与 liquid-glass-webgl 固定源码版本；改写 Android Apache-2.0 许可下的边缘透镜曲线，保留完整许可和版权。WebGL 项目用于视觉与交互参考，未复制其代码。设计来源文档已在 HeroUI 清理时移除；保留许可见 packages/ui/third-party/NOTICE.txt。
- 玻璃从透明底色/模糊升级为真实 DOM 背景折射：圆角 SDF 法线、边缘向内采样、R/G/B 三路轻微色散与独立方向高光；文字和图标不参与变形。浮岛、按钮、选中侧栏与弹窗采用局部透镜，大内容面保留清楚的磨砂层。
- 修复多通道合成在半透明祖先上重复叠加 alpha 导致镜片变灰的问题，明暗主题中性光度比较均为0差异。嵌套按钮避免重复背景采样。
- 指针按下采用保留速度的临界阻尼弹簧，目标缩放0.96；独立高光跟随细指针。单文档共享调度、静止零rAF，不通过React逐帧渲染。偏好变化、禁用、指针取消、失焦与页面隐藏立即复位。
- 位移图仅在几何变化时生成，最大512×256，PNG缓存32种几何；SVG滤镜按引用计数释放。无需截图DOM或全屏WebGL循环。其他浏览器内核保留磨砂降级，未标记为已验证完整折射。
- TypeScript/生产构建通过；46项Vitest通过。Chromium21项通过：四组主题/宽度真实像素折射、移动背景实时采样、半透明祖先光度、交互中断/取消、减少动态、闲置帧循环和React状态切换装饰层维护。
- Windows调试构建通过；原生21/21项通过（5文件、1分36秒），新增真实WebView2光学/CSP与指针动效2项。边缘像素差9.342/255、中心0；按下缩放0.96111，可信点击在释放后0.20ms触发。本轮隔离数据位于 `.test-runtime/native-YxKUj5`。Release构建（3分36秒）与NSIS打包通过，已附带licenses目录的完整许可/NOTICE；安装包27.39MiB，SHA256为 8f6f37f2fe3b786341101a1fc0ac6b5c524bce81fc0e96d4e8ca393b4b35d1dd 。本轮未复测安装/卸载；没有Git提交。

证据位于 `.test-runtime/liquid-*.log`、`.test-runtime/ui/liquid-*.json/png` 以及 `test-results/native/`。

## 上一轮外壳与布局修订

- 侧栏固定为 64px 图标轨道，移除品牌、搜索字段、页面文字和分组标题；图标保留可访问名称与悬停提示。低于 740px 高时压缩间距，在 780×600 窗口完整显示默认六个工具和底部入口。
- 删除顶部工具栏、面包屑和标签栏。右侧直接显示当前页面，搜索、快速新建、收藏和通知通过侧栏图标进入。
- 主页、笔记、日程、订阅、白板列表、插件的页面操作统一进入右下角玻璃浮岛；筛选、统计币种、想法输入、编辑器及单条记录的操作保持就近。
- 统一按钮、组件、弹窗、侧栏和浮岛的玻璃 Tokens：透明底、方向高光、明亮边缘、背景模糊与层级阴影；支持明暗主题及减少透明/动态、高对比降级。移除旧主页专用 SVG 材质与测量循环。
- 修复主页在测量前使用默认宽度导致的短暂溢出，以及嵌套收藏弹窗的自动聚焦、Esc 双重关闭和焦点恢复。
- 本轮 TypeScript、42项 Vitest 与前端生产构建通过；Chromium 全12项通过，嵌套弹窗专项连续10项通过。验证包含实际图标中心点击、导航裁切范围、浮岛定位/键盘、浅深色及降级截图。
- 修改文件的 Prettier 与差异检查通过。全仓格式检查发现用户新增 Skills 中23份文件的既有格式差异，未修改这些第三方技能文件。
- 本轮 Windows 调试构建通过，更新后的真实桌面程序19/19项原生测试通过（4个文件，1分19秒）。覆盖浮岛操作、收藏弹窗/重命名/移除及SQLite持久化、主页真实拖动缩放/重启、五官方工具、WASM权限与加密备份；数据隔离于 `.test-runtime/native-DnogWj`。最终 release 构建（3分35秒）及NSIS打包通过，安装包27.38MiB，SHA256为 c8890a950d3b2cd0a7a5c2ee236a389c287e1e400e083c9d93e451ab5e191fd3 。交付ZIP、说明和校验文件已更新；本轮未重复安装/卸载，历史结果单独保留。

本轮日志及截图位于忽略目录 `.test-runtime/ui-*.log` 与 `.test-runtime/ui/`，改动均保留在本地工作树，没有自动提交。

## 十二阶段

| 阶段             | 当前实现及证据                                                                                                                              | 尚需验证                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1 工程初始化     | Monorepo与Windows真实桌面启动/重启；NSIS发行安装、首启与卸载保留数据通过                                                                    | macOS/Linux实际构建未运行                           |
| 2 Core Database  | 单库/WAL/外键、结构化CRUD、所有权、事务、迁移、FTS5与中文短词、同事务日志；Rust测试已执行                                                   | 大型异构迁移和磁盘不足的扩展故障注入                |
| 3 Plugin Runtime | Extism受限WASI、安装/更新回滚、权限、SDK/CLI、贡献注册与独立WebView；真实Focus WASM测试2项、原生隔离/权限/生命周期8项通过                   | 不同平台WASI与签名发行链；更多内存耗尽/崩溃变体     |
| 4 Dashboard      | 组件增删复制配置、网格/断点/历史/占位；N实际指针拖动缩放、保存/重启一致通过                                                                 | 触控、多显示器和不同GPU的帧率                       |
| 5 Sync Core      | 加密S3日志/附件、离线/冲突、备份恢复与keyring；真实MinIO6项、Windows备份3项通过                                                             | AWS/七牛账号、强制进程崩溃、长超时和附件中断        |
| 6 Liquid UI      | 图标侧栏、无顶部导航、收藏、命令面板、独立圆形操作、玻璃控件与弹窗正文滚动；37项独立Chromium通过                                            | 不同WebView视觉、屏幕阅读器和完整键盘审核           |
| 7 Notes          | Tiptap编辑、自动保存/草稿、分类标签、附件、资源关联、历史/回收站、Markdown图片往返、最近访问、虚拟滚动；原生键入/重启/图片导入导出/收藏通过 | 文件对话框自动化、更多格式样本、大列表渲染指标      |
| 8 Calendar       | 日周月、事件/任务/子任务、分类、拖入日历事务、时区/RRULE、完成后续任务、提醒；原生表单/完成/重启及Rust次数/截止/例外边界通过                | 系统通知可见性、夏令时更多地区及真实拖动            |
| 9 Ideas          | 文字/链接/图片、分类标签/收藏归档、收集窗口、Resource转换；原生UI保存/重启和Core转换事务/幂等测试通过                                       | 系统级快捷键按键触发、图片大文件交互                |
| 10 Subscriptions | 订阅CRUD、付款/提醒/分类、实际/预计/月均/年报、独立币种；原生表单/付款/软删/重启通过                                                        | 系统通知、更多业务输入组合                          |
| 11 Whiteboard    | Excalidraw、自动保存/附件、资源卡片、导入导出、历史/恢复；原生画矩形并保存/重启场景一致                                                     | 大型画布内存/帧率与格式全覆盖                       |
| 12 整合交付      | Windows0.1.0验收版已生成；发行安装/首次启动/卸载保留数据和86项Core历史回归及25项独立原生用例通过                                            | CI未触发；跨平台及完整异常/辅助技术矩阵仍需专门验收 |

## 已执行验证

| 项目              | 实际结果与范围                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 环境检查          | Node24.21 / pnpm12.6 / Rust1.99.1 / VS Community2026 C++ / Windows SDK / WebView2 155；pnpm run doctor成功                |
| TypeScript / Vite | 类型检查和生产构建通过；Excalidraw相关chunk仍有体积提示                                                                   |
| Vitest            | 13个文件46项通过；包含光学、费用/日期、协议、SDK、ACL、收藏和CLI导出一致性                                                |
| Playwright        | 37项独立Chromium通过：圆按钮分离/拖动、原生控件、键盘、布局历史、实际折射、弹窗和降级                                     |
| Rust Core         | 最终全workspace86项常规测试通过，含FTS4项及GC12项；另9项ignored分别按Focus/MinIO/性能入口显式执行，不计为默认通过         |
| 插件              | CLI真实编译/打包成功；两项ignored Focus WASM集成通过，覆盖后台调度重启、撤权和恰好一次完成                                |
| MinIO             | 最终6项13.24秒通过，含1017对象分页、错误凭据/不可达端点保留队列及恢复、真实PUT成功回包丢失后的重试幂等                    |
| Windows桌面       | 25项独立用例、6spec全量及定向通过；含控件/圆按钮、GC主窗/窗口ACL、Dashboard真实drag/resize/重启，无Mock IPC/SQLite        |
| 备份与凭据        | 错口令/损坏拒绝、附件修复、安全快照往返、真实keyring同key；本轮PID172780→277480                                           |
| 性能              | 一万条中文笔记全部分页核对、10040条日志匹配、过期写入回滚、在线快照摘要一致；写入214.215s→23.352s，单次P95 39.744→2.470ms |
| 构建/静态检查     | cargo check及最终全目标Clippy -D warnings、rustfmt通过；release优化构建27m43s成功，NSIS27.41MiB已验证安装/首启/卸载       |

截图和进程证据位于本地忽略目录 test-results/native。恢复密钥只在WebView内存中处理，测试仅取指纹，日志/截图不含原始密钥。原生自动化从普通权限运行；管理员WebView2忽略驱动参数导致的首轮握手失败已定位，测试入口只降到Medium，不修改系统策略。

## 本轮修复与补齐

- 修复首次真实Rust编译遇到的Tauri feature和RwLock引用问题，完成严格Clippy清理。
- 重复任务严格排除已完成的当前次数，保留原始锚点，正确处理COUNT、UNTIL、EXDATE。
- 补齐Focus的三项WASM导出声明，修复start错调设置页面；CLI在编译前静态校验全部导出/Manifest一致性。
- 收集窗口改用受限capture_create，只可保存输入为想法/任务/笔记；数据库命令显式拒绝非主窗口。
- Markdown导入支持本地图片往返、引用式语法和中文空格文件名；cap-std限制文件夹权限，拒绝越界/junction/非法图片，验证完成再写入。
- 侧栏收藏支持具体资源、改名/移除及重启；命令面板增加最近访问和按来源分组。
- FTS增加派生rowid映射，避免每次写入扫描全索引；旧库和旧备份自动事务迁移，并验证失败后可重试。
- 补充系统快捷键后台串行注册、可复现WebDriver/MinIO测试脚本，以及Windows真实业务与安全测试。
- 保守孤立附件扫描/清理已完成：7天保护期、快照/墓碑保护、导入互斥、Windows reparse防护；12项完整Cargo回归和原生ACL均通过。

## 2026-10-28 笔记内容历史查看与还原

- 更多按钮左侧新增历史按钮。独立只读预览配右侧连续编辑时段及子事件列表，支持时间范围筛选、增删／格式／结构标注、变化导航、纯正文预览和 211 条连续记录跨页补全。
- 内容还原只更新当前文档正文及派生文本，保留标题、分组、标签、收藏、锁定及匹配块书签；生成带来源 ID 的新还原事件，段落修订不倒退。锁定、冲突、跨文档来源、删除文档和事务失败均拒绝覆盖。
- schema 4 为既有整篇快照增加修改后内容、操作、来源及摘要，兼容旧快照。新事件随现有备份／同步传递；正文、段落快照、历史和同步日志在同一事务提交。
- 动画覆盖阅读视图切换、时段及筛选展开、选中反馈；支持中途反向和减少动态。列表转换、表格行删除、代码变更等富文本差异已验证。
- 本轮执行：77 项 Vitest、109 项 Rust（10 项专用环境用例忽略）、20 项笔记浏览器回归及 1 项新增富文本历史用例、3 项 Windows 历史测试与 4 项编辑器回归；类型检查、Clippy、fmt、UI 审计和生产／调试构建通过。证据：`test-results/native/notes-history/`、`.test-runtime/notes-history-build.log`、`.test-runtime/notes-history-rust.log`。
- 未编造旧快照缺失的修改后数据；未实现独立段落历史筛选面板。本轮无安装包、Git 提交或推送。

## 2026-11-01：统一 WebGL 液态玻璃

- 按用户选择，将按钮、侧栏入口、开关、滑块、目录／大纲导航、GlassSurface、Dialog、FloatingMenu、Toast、白板弹窗与操作按钮、主页短液桥统一接入共享 WebGL 内核。一个 Document 只保留一个 GPU 上下文，原生 DOM 继续承载文字、编辑、焦点与命中测试。
- 七波段折射与色散、圆角透镜、背景柔化、边缘反射及按住光点均在 shader 中完成。导航保留阻尼跟随、速度拉伸、点击移动、落位提交及取消逻辑，输出分辨率补偿膨胀比例，停稳后停止绘制。修正居中网格背景的采样位置、浮层自身反馈、RTL 填充方向及边框坐标偏移。
- 真实 DOM 场景按内容、布局、滚动、字体和资源失效更新，抓取时复用缓存。捕获分段让出主线程，源纹理及输出分别有 2MP / 4MP 上限，GPU 预柔化和资源缓存有界；组件卸载释放资源，WebGL 丢失／恢复及减少透明、高对比均有可读降级。不依赖实验性 HTML-in-canvas，不放宽桌面 CSP。
- 许可记录更新：保留 AndroidLiquidGlass 的 Apache-2.0 光学数学归属，新增 modern-screenshot 4.7.0 的 MIT 许可。参考 AGPL 演示的场景和交互组织，没有引入其 renderer 或运行时源码。
- 验证：79 项 Vitest、全工作区类型检查、UI 审计、格式检查、生产前端及 Windows 调试构建通过。浏览器全量 134 项首跑 127 项通过，修正旧 SVG 断言、测试数据与异步采样等待，并移除抓取时的重复捕获后，31 项定向回归通过；新增 RTL 后的 11 项 GPU 专用回归通过，合计覆盖 135 个浏览器用例。
- Windows WebView2 156：真实背景／弹窗光学及按压 3 项、圆形操作和原生开关／滑块 6 项、笔记 4 项、Excalidraw 弹窗及保存重启 1 项通过。证据日志为 `.test-runtime/glass-migration-*.log`，像素产物位于 `test-results/native/` 与 `.test-runtime/navigation-reference-held.png`。调试程序为 `target/debug/islune.exe`。
- 背景使用按失效更新的缓存；持续变化的第三方 Canvas、视频及跨域不可读图片不计为逐帧镜像。未据此声称所有 GPU 达到固定帧率。实现与边界见 `docs/design-system/liquid-glass.md`。

## 交付边界

本机已运行的Windows证据不等同于macOS/Linux兼容通过；CI配置尚未触发。AWS与七牛未使用真实账号验证。没有远程插件商店或自动更新服务，首版仅展示真实本地插件来源与更新。

还需区分：进程重启已实测，强制杀进程/断电尚未覆盖；快照损坏和密文损坏已实测，完整网络中断/超时矩阵仍在扩充；开发构建的启动/内存观测不代表发行版冷启动或60FPS承诺。本轮Windows安装包和最终回归均已完成；剩余范围不标记为已验证。

## 2026-11-01：桌面基础组件迁移 HeroUI

- 桌面和共享 SDK 的基础交互改用 HeroUI 3.2.7，保留现有业务页面、白色内容区、图标轨道、Windows 云母框架和圆形页面动作。
- 桌面不再安装玻璃渲染器；Glass* 等旧入口作为 SDK 兼容名称保留。移除组件级背景采样、液态形变与液桥，以及外观设置中已无作用的背景柔和度。
- 独立插件 CLI 编译 HeroUI／Tailwind 为离线 CSS；组件与插件回调、表单关联、编辑器焦点和减少动态行为纳入迁移回归。
- 当前设计、API 映射及历史测试归档说明见 `docs/design-system/heroui.md`。本条记录迁移范围；最终验证结果由本轮测试记录补充，不沿用旧玻璃实现的通过结论。

- 本轮验证结果：79 项 Vitest、全工作区类型检查、UI 审计和生产前端构建通过；67 项 Chromium 浏览器回归串行全部通过，含控件回调、真实 FormData、键盘与焦点、插件 CSP、编辑器选区与颜色面板、历史记录、窗口框架和紧凑布局。完整浏览器日志为 `.test-runtime/heroui-e2e-complete.log`。
- 本次修改文件的 Prettier 检查和 `git diff --check` 通过。全仓 `format:check` 仍报告 27 个技能、Impeccable 配置／缓存、约定文档与示例生成 HTML 的格式项；未为本轮迁移改写这些文件。
- 本轮未运行 Windows 原生 WebView2 或安装包回归，不沿用历史玻璃实现的原生通过结论；未提交或推送 Git。

## 2026-11-02：HeroUI 布局与笔记菜单回归修复

- 共享按钮高度随内容增长，清除默认图标外边距；搜索结果显式左对齐，恢复标题／说明的行距和换行。文档树统一行高、左对齐和操作按钮占位，恢复父子层级缩进。
- 非模态菜单补上最上层外部指针关闭，保留菜单内部交互及编辑焦点；修正分隔线宽度叠加边距造成的横向溢出，菜单只在需要时纵向滚动。
- 段落标记按首行文字位置垂直居中，覆盖标题、多行正文、空段和代码块。文字工具栏检查原生选区并记录已关闭的范围，防止旧选区事件重复打开；主动拖选、键盘扩选和再次双击同词可正常唤起。进入／退出保持动画端点，避免退出后回闪。
- 验证：71 项 Chromium 浏览器回归全部通过，覆盖 1440／850px 菜单布局、无横向溢出、点击空白关闭、逐帧退出透明度、连续同词重选与保存／历史／导出后的选区。79 项 Vitest、全工作区类型检查、UI 审计、生产前端构建、修改文件格式及 `git diff --check` 通过。
- 证据：`.test-runtime/notes-ui-browser.log`、`.test-runtime/notes-ui-check.log`；截图为 `.test-runtime/notes-menu-layout.png`、`notes-menu-layout-narrow.png`、`ui/command-palette-layout.png`。独立复核确认本轮修复清单已解决；技术约定更新于 `docs/design-system/heroui.md`。
- 开发端口为 1421。本轮未运行原生 WebView2／安装包回归，未提交或推送 Git。

## 2026-11-02：色板动画与桌面格式检查

- 文字／背景色板不再逐帧动画高度和模糊，避免反复触发浮层尺寸观察与定位计算。色板保留八个固定按钮槽位，关闭时 hidden／inert；内容以 160ms transform／opacity 过渡，独立背景层使用 180ms WAAPI scaleY，从中断时的呈现位置反向，文字和控件保持原始比例。减少动态直接呈现终态。
- 同一 Chromium 笔记夹具、1440×1000 窗口及四倍 CPU 降速下，两种色板的展开布局次数分别由 9／8 降至 2／1，采样内逐帧高度变化由 5 降至 0。记录见 `.test-runtime/palette-profile-{before,current,comparison}.json`；该记录用于说明指定场景的布局工作量。
- 设置导航恢复 170px 固定宽度高亮及左对齐，中间增加 1px 分割线；不超过 800px 时为 120px 等宽横向入口，分割线置于导航下方。
- 修复大纲、段落书签及历史条目的对齐，历史时间筛选的实际控件宽度，小组件卡片的列宽与换行，日历日期／事件／小时标签／任务勾选的紧凑尺寸和任务元信息换行，以及收藏动作的 32px 方形尺寸。旧任务勾选 CSS 限定为原生 input，避免覆盖同名按钮和 HeroUI 控件。
- 编辑器保焦点菜单由共享层处理外部指针、Escape 和外部焦点关闭，不再接受 React Aria 的祖先滚动自动关闭。排除 body／html 作为原焦点范围，初始化同步已有选区；真实文档滚动、未聚焦编辑器便打开段落菜单及外部焦点关闭均已回归。
- 最终验证：77 项 Chromium 浏览器回归、79 项 Vitest、工作区类型检查、生产构建、UI 审计、修改文件格式及 `git diff --check` 全部通过。日志为 `.test-runtime/palette-layout-browser-final.log` 与 `.test-runtime/palette-layout-check-final.log`，布局机械扫描报告为 `.test-runtime/layout-scan-after.json`。独立复核确认本轮修复清单已解决。
- 实页截图包括 `.test-runtime/ui/settings-layout-current.png`、`calendar-layout-{1440,780}.png`、`widget-picker-layout.png`，以及 `.test-runtime/notes-outline-layout.png`、`notes-history-layout-{1440,780}.png`、`note-color-panel-{1440,540}.png`。技术约定更新于 `docs/design-system/heroui.md`；现行设计系统文件未因本轮修复改变。
- 本轮未运行原生 WebView2／安装包回归，未提交或推送 Git；开发端口 1421 的测试服务已退出。

## 2026-11-02：段落格式状态与圆角色板修复

- 稳定 NoteEditor 的扩展配置、初始内容和工作区传入引用，并隔离无关父级渲染。同一离线夹具中，无序列表转换及保存的额外 editor.setOptions 次数由旧版 2 次降为 0；两版 Editor 和根节点身份都保持一致，不将配置更新称为真正页面重载。退出浮层冻结最后坐标，避免格式转换移除原锚点后跳到页面原点。
- 段落格式高亮读取目标节点的最近列表和引用祖先。普通正文不再误亮；列表、任务、引用、代码等八项格式提供 menuitemcheckbox 状态。段落菜单打开时随编辑器事务刷新当前目标和属性。
- 色板背景改为三片：上下 14px 圆角端片保持尺寸，下端片平移，中间方矩形伸缩；整体 drop-shadow。收起目标不被 ResizeObserver 重置，相同目标不重启动画。逐帧记录确认圆角端片约 14px、半径 14、表面透明度 1、无重新进入状态，收起高度单调变化。
- 目录／大纲切换缩至 84px 并置于四个目录功能键左侧，同排显示；窄窗口保留侧栏收起键。设置滑条采用 320px 横排布局，滑条和百分比间隔 16px，读数占 38px；导航自身对齐起始位置，使分割线长度不受右侧内容影响。
- 最终验证：85 项 Chromium 浏览器回归、79 项 Vitest、工作区类型检查、生产构建、UI 审计、修改文件格式和 git diff --check 全部通过。初次并行打包时四项测试超时，随后错峰以单 worker 执行全部单测通过，未修改超时阈值。最终日志为 `.test-runtime/notes-round3-browser-final.log`、`.test-runtime/notes-round3-check-serial.log`；机械扫描为 `.test-runtime/notes-round3-layout-scan.json`。独立审查确认本轮修复清单通过。
- 数据证据：`.test-runtime/note-format-config-comparison.json`、`note-palette-close-round3.json`；截图为 `note-format-*-round3.png`、`notes-sidebar-compact-round3.png`、`note-palette-{open,closed}-round3.png`。`settings-slider-round3.png` 来自共享 SettingRow／Slider 浏览器夹具，用于几何和键盘验证，未视为原生云母设置整页验证。
- 技术约定同步到 `docs/design-system/heroui.md`；本轮没有原生 WebView2／安装包回归、Git 提交或推送。测试服务已退出，开发端口仍为 1421。

## 2026-11-02：实色圆形操作与旧玻璃代码清理

- 撤销／重做原本因禁用态整体 opacity:0.5 透出底层内容。IconButton 禁用时改为 opacity:1、实白底，仅弱化图标和阴影；强制颜色使用 Canvas／GrayText。共享圆钮保留 56px 尺寸及可中断展开动画。
- 现用 API 统一为 IconButton、Switch、Slider、SegmentedControl、Surface、ActionButton、ActionGroup，相关 props、文件名、CSS 类、SDK、声明式协议、Rust 校验、脚手架和插件示例同步。合并重复的 Surface／SegmentedControl 布局包装器；原纯容器可用 UiElement。旧插件需更新名字并重新打包，详情见 docs/design-system/heroui.md。
- 删除旧光学渲染链、专用 CSS、无调用的液桥绘制、空 GlassEffects、glassBlur 类型、旧光学浏览器／原生夹具及 9 项光学单测；移除 modern-screenshot 依赖和许可副本。保留实际使用的 FloatingSpring，Apache NOTICE 缩至其参考来源；插件 CLI 不再复制桌面专用动画许可。原生 Windows 云母保持独立。
- 验证：工作区类型检查、70 项 Vitest、生产构建、UI 审计（71 宿主组合／84 共享组件／397 类）、修改文件格式及 git diff --check 通过。Rust 插件模块 16 项通过、3 项默认忽略；重新 build／pack 共享 UI 示例后，另以 --ignored --exact 执行其真实 WASM／绑定窗口集成 1 项通过。Rust fmt 通过。
- Chromium 全量首跑 84／85 通过：540px 色板宽度用例在建立文字选区后未显示工具条；未修改相关代码，1440／540px 各连续 3 轮共 6 项复验全部通过。更新示例文案和停稳截图等待后，插件 CSP／声明式控件及主页回归 8 项全部通过。保留首跑失败记录，不将其表述为全量首跑全绿。
- 日志：.test-runtime/glass-cleanup-{check,browser,notes-repeat,browser-targeted,rust-plugin,rust-shared-ui}.log。稳定截图 .test-runtime/ui/dashboard-actions-opaque.png 已实际查看并经独立评审通过；图为明确标注的浏览器预览，无数据库权限状态不作为真实数据功能验收。
- 开发端口 1421 在验证后释放。本轮未复测原生 WebView2 窗口／安装包，未提交或推送 Git。
