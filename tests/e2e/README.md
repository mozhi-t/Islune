# UI 自动化

## 浏览器预览

```powershell
pnpm exec playwright install chromium
pnpm test:e2e
```

42项Chromium测试启动真实Vite前端，验证图标侧栏、独立圆形页面操作与键盘导航、命令面板、快速收集表单、Dashboard编辑历史、插件本地来源、五官方页和设置路由。没有Mock SQLite/IPC；浏览器不执行数据库写入，结果不代表桌面持久化。

界面固定纯白背景；浅色和深色系统偏好下均检查这一行为，不恢复旧深色外观。1440与780像素视口下验证白色画布、无页面横向溢出、鼠标悬停时按钮周围没有蓝色边框；蓝框回归检查实际截图周边像素。主操作小号文字在白底的对比度至少4.5，保留减少透明度及高对比降级。

光学用例在真实圆按钮背后临时加入高对比条纹，对比启用与归零SVG位移后的截图像素，并移动背景确认实时采样；边缘有折射差异，中心保持不变。另以单通道中性滤镜为参考，检查圆按钮中RGB通道合成不会使玻璃变灰。测试背景与滤镜参考只存在于该次浏览器测试，不进入产品代码。

动效用例使用真实鼠标验证按压、释放、取消与连续快速操作，并统计`requestAnimationFrame`请求：弹簧停稳后连续250毫秒没有回调。普通及浮岛按钮悬停时背景、边框、阴影与闲置态完全相同，且光晕不亮；按住后光晕出现并随指针移动，释放后即使仍悬停也会熄灭。普通按钮拖动产生非等比形变与小于拉距的阻尼位移。减少动态效果时不产生按压变形或持续调度，保留即时静态光晕；运行中开启该偏好停止形变，但不会吞掉尚在按住的反馈。React按钮忙碌、失败与重新挂载后仍只保留一层高光和边缘。截图与像素差JSON保存在`.test-runtime/ui`，详细失败轨迹保存在`test-results/browser`或指定的独立产物目录。

圆形操作用例检查默认仅有书写按钮、展开后的56像素独立圆按钮及至少10像素间距，捕获分离过程真实Canvas液桥像素，并确认展开期多个真实帧中工具按钮的分离距离变化超过20像素。验证快速反向、按住拖动时方向形变与阻尼、释放后回到原形且不误触。点击关闭后，网格退出editing、不再提供拖动/缩放句柄，实拖组件标题也不会位移；重开后保留未保存编辑并可撤销。另覆盖方向键、Home/End/Escape和减少动态效果。

开关与滑条保留原生输入。闲置滑块为纯白色、无高光、无折射；只有指针按住滑块才出现独立7波段镜片、放大及速度形变。除订阅表单外，还从真实侧栏进入设置，在通用页按住开关、经分类导航进入外观页按住滑块。滑轨点击和键盘输入改变数值而不触发玻璃。测试包含空格、拖动只激活一次、范围步进、极值、最终值提交、实色降级及运行中切换动态偏好。减少动态效果下，按住仍即时显示镜片，尺寸保持40×24像素，松手立即回白。实际按住截图与7个位移归零后的参考图比较像素，检查真实轨道弯曲；拖动帧存在像素变化，释放后滑块恢复原尺寸、中心超过98%像素为白色。快速原生down/up在有限帧内仍有可见反馈，压力峰值大于0.15且至少2帧处于玻璃状态，随后归零。

弹窗覆盖780×600下两种系统主题的收藏空态、100条长标题书签与订阅长表单，检查标题和关闭按钮不随内容滚走，且内外层均无水平溢出；收藏布局夹具只注入当前浏览器的Query缓存。Toast回归调用真实AppStore通知接口，检查1440和780像素视口下不会遮住圆按钮，并通过实际点击继续打开任务表单。另有18张人工复核截图位于`.test-runtime/ui/white-review-*.png`，使用浏览器内Query缓存中的样例数据，不替代桌面数据库验证。

2026-10-24本轮交互回归覆盖40项唯一用例。交互及光学3个文件先运行23项，其中22项通过；最后一个Escape断言因撤销按钮变为disabled而失去键盘焦点，修正测试为先聚焦关闭按钮后，连同新加严的两类按钮拖动断言复验3项全部通过（9.9秒）。其余4个文件17项全部通过（38.7秒）。修复真实设置开关的快速点击后，整个glass-controls文件7项再次全部通过（22.9秒）。快速点击采样从可信pointerdown开始，避免驱动往返时间提前耗尽采样窗口。独立产物目录为`.test-runtime/press-regression/browser`、`browser-targeted`、`browser-shell`及`browser-controls-final`。光学A/B采样仍等待独立形变弹簧稳定，断言前后尺寸差小于0.1像素；按住与7个位移归零参考图必须满足实际像素差门槛，没有把位移或缩放误差算作折射。

并行验证时为每个Playwright命令指定独立产物目录，避免runner互相清理轨迹文件：

```powershell
pnpm test:e2e --output=.test-runtime/browser-personal-run --reporter=list
```

最新按钮幅度收敛验证：圆形动作与光学两个文件17项全部通过（24秒），新用例检查长斜向拉动仍在约6px半径内、叉号按住/拖动/释放的红底一致，以及固定表面内高光焦点随指针移动。相关原生3项通过（主页19秒、普通按钮光学9秒），包含原生红叉号材质保持与小幅位移。证据为`.test-runtime/drag-restraint-*.log`和`test-results/native/circular-close-red-held-real.png`；本轮未重跑其余用例。

最新首次拖动与描边修复验证：新增用例在按钮实际可命中的opening阶段按下并跨越动画完成，确认拖动、捕获和防误触持续有效。该用例连续8次通过，相关两个浏览器文件18项全部通过（22秒）；无深色描边也有静止态断言。相关原生4个唯一用例分轮通过，真实首次拖动记录为`test-results/native/first-opening-drag.json`，无描边截图为`circular-borderless-rest-real.png`。日志为`.test-runtime/first-drag-*.log`。其余用例未在本轮重跑。

最新清透材质验证：相关两个浏览器文件18项通过（35.6秒），默认按钮和浮岛静止即为16%薄白层，按住/释放的背景保持相同。原生玻璃2项通过（16秒，`native-c07Rx2`），用相同几何和滤镜下的旧72%白膜作临时像素参考，中心差37.3904；真实边缘折射差38.6479、中心0。无测试背景的原生闲置截图为`test-results/native/liquid-glass-clear-rest-real.png`，日志为`.test-runtime/clear-buttons-*.log`。Dialog和静止白色滑块未改动，其他用例未在本轮重跑。

## Windows真实桌面

```powershell
./scripts/setup-native-driver.ps1
pnpm plugin pack plugins/examples/focus-timer
pnpm build:desktop --debug --no-bundle
pnpm test:desktop:windows
```

插件编译工具首次安装见 docs/plugin-development/install-tools.ps1。驱动脚本固定tauri-driver2.1.0，自动匹配本机WebView2并验证Microsoft Edge Driver签名；工具只放.tools。自定义驱动/程序可设置 TAURI_DRIVER、TAURI_NATIVE_DRIVER、ISLUNE_E2E_BINARY。

WebView2 150+忽略高权限宿主的环境调试参数，因此Windows入口在普通权限下直接运行；在管理员终端中仅用校验过的便携gsudo2.6.1降到Medium，不改变系统策略/注册表。没有提权路径。可以只选一个文件：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests/e2e/native/run-windows.ps1 -Spec tests/e2e/native/backup.e2e.mjs
```

每轮自动创建 .test-runtime/native-*，通过仅debug支持的ISLUNE_DATA_DIR隔离数据。测试首先用真实data_info确认数据库位于该目录，才写入数据；普通发行构建忽略目录覆盖，不能拿这些写入测试直接指向个人发行数据。运行普通应用，不增加测试命令/权限，不替换数据库。

当前6个文件包含26项真实用例；上一轮25项经全量与加严后定向复验通过，本轮增加减少动态设置反馈并定向重跑相关文件（2026-10-24，Windows11，WebView2 155.0.4283.62）：

| 用例文件          | 覆盖                                                                                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| persistence       | 首次引导、UI保存想法、真实进程重启读取、插件停用/启用保留数据                                                                                                                                               |
| business          | Dashboard复制保存/重启/禁用占位；Tiptap键入自动保存/图片Markdown往返/具体资源收藏；日程任务表单与重复任务完成；订阅付款/软删；Excalidraw鼠标画矩形并重启恢复                                                |
| native-security   | 伪造官方ID/跨表拒绝、乐观并发、受限收集窗口、快捷键实际注册、真实第三方包安装、独立插件WebView及桥令牌、撤权/禁用/卸载/重装                                                                                 |
| backup            | 错口令拒绝、加密备份损坏拒绝、安全快照、缺失附件恢复、真实PID改变后的SQLite和系统keyring持久化                                                                                                              |
| glass             | 真实WebView2圆按钮SVG背景折射、CSP图片加载、中心不失真及可信指针点击不等待回弹；悬停不改材质且不点亮光晕，按住移动光晕及方向形变，松手熄灭                                                                  |
| circular-controls | 圆按钮真实多帧分离及液桥像素、拖动方向形变与阻尼、弹回不误触；收起停用组件拖动/缩放、保留草稿、保存重启；滑条键盘/拖动极值与开关单次激活持久化；真实设置页按住7波段折射、回白、快速点击及减少动态时静态反馈 |

本轮定向执行上述glass与circular-controls共7项唯一用例，全部通过；其余19项业务/安全用例沿用上一轮结果，未声称本轮再次全量执行。圆形操作与控件的4项通过于`.test-runtime/native-ySvYkI`，日志为`.test-runtime/press-regression/native-circular-final.log`；同轮第5项发现了真实设置开关快速点击的压力提前释放问题。修复后仅定向复验该项，`.test-runtime/native-OvE6BL`通过，耗时12.2秒，日志为`.test-runtime/press-regression/native-optics-fixed.log`。glass的2项通过于`.test-runtime/native-mBRxKV`，耗时6.2秒，日志为`.test-runtime/press-regression/native-glass-final.log`。

真实设置的受控开关在乐观缓存更新到React前会短暂还原旧checked值；原实现因此把“已到旧目标”误判为应当立即释放镜片。快速点击峰值实测仅0.073。修复把镜片释放交接到有限的可见压力阶段，并继续等待实际位置就绪；业务点击不等待动效。本轮最终开关/滑条快速点击压力峰值为0.981314/0.330943，分别91/55帧处于玻璃状态，随后归零。可信pointerdown/up、click/change、lostpointercapture、checked、pressed和压力时序保存在`test-results/native/control-{switch,slider}-quick-events-real.json`与`control-{switch,slider}-quick-real.json`，断言前即写入证据，失败时也可检查。

上一轮全量运行使用`.test-runtime/native-g6PYmo`，25项全部通过，耗时2分04秒，日志为`.test-runtime/white-press-native-final.log`。加严光学采样后，4项圆形与控件定向复验使用`.test-runtime/native-7WXm3k`，全部通过，耗时36秒，日志为`.test-runtime/white-press-native-stable-optics.log`。记录按独立用例计算，未把重复复验累加为新的用例。

上一轮最终蓝字对比度修复重新构建后，仅烟测2项glass用例，`.test-runtime/native-av3yvy`全部通过，耗时14秒，日志为`.test-runtime/white-press-native-contrast-smoke.log`；没有再次全量重复业务测试。

真实桌面控件证据保存在`test-results/native/control-press-real.json`及`control-{switch,slider}-{idle,held,dragging,released}-real.png`；包含每帧快速点击压力、7个位移路径、固定几何的光学像素差和最终白色状态。真实设置页闲置与释放滑块中心白像素占比均为100%（断言要求>98%）；开关/滑条按住光学A/B平均像素差分别5.21/5.99，明显变化的像素分别占14.06%/21.88%。CSS的`rgb(255, 255, 255)`与`rgba(255, 255, 255, 1)`按完全相同的白色处理，几何、压力与像素门槛不变。

`control-{switch,slider}-held-clean-real.png`为未注入测试条纹的实际设置界面按住截图；带条纹的held图只用于光学测试。`circular-actions-held-real.png`与`circular-actions-closed-real.png`分别记录首页真实拖动形变与收起后无编辑句柄。普通圆按钮边缘光学差为12.87（0—255）、中心差为0；本轮可信点击在指针释放后0.10毫秒发生，未等待回弹结束。本轮仅更新debug构建和测试，不生成新的发行安装包。

截图、启动/内存观测及进程证据保存在 test-results/native。恢复密钥只留在WebView内存中，自动化取得其SHA-256指纹，原始密钥不进入日志/截图/明文夹具。性能记录包含调度观测开销，debug工作集会重复计算共享页，不能当作发行版冷启动或独占物理内存。

## Linux与macOS

Linux可使用同一WDIO配置与WebKitWebDriver，必须提供能工作的桌面会话和Secret Service；手动tauri-driver不支持macOS。pnpm test:desktop为直接入口，CI保留三个平台的Rust编译检查。本轮实际执行的是Windows，未把Linux/macOS或尚未触发的GitHub Actions算作通过。

参考：[Tauri手动WebDriver配置](https://v2.tauri.app/develop/tests/webdriver/manual-setup/)、[Microsoft高权限WebView2限制](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags)。
