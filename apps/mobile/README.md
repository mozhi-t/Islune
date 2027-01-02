# Islune Android 开发与联调

Android 应用使用本目录的 Tauri 宿主和 React 界面。数据库、同步、备份、提醒、插件协议和大部分设置与桌面端共享逻辑。文件选择、通知权限、相机、屏幕保护和返回手势由 Android 处理。

## 使用与数据

- 首次设置依次选择语言、外观、通知权限、存储方式和插件。可先仅在本机使用，稍后在「设置 → 同步与备份」接入存储源。已有备份时，使用对应的根密钥恢复。更换设备前请先导出密钥并单独保管。
- 选择浅色或深色后，等待数据库打开和输入隐私密码时会沿用所选颜色。打开工作区前，应用使用本机保存的明暗设置和开屏动效选项。在 Android 12 及以上系统，应用也会通知系统调整下次启动画面的颜色。「跟随系统」会移除应用专属设置，明暗模式随设备变化。
- 从底栏进入应用，再点一次当前应用可切换插件。在「设置 → 通用」修改启动页。在「设置 → 关于 → 开发者选项 → 新手教程」重新观看引导。「设置 → 首页与导航」可调整应用顺序或隐藏入口。隐藏的应用仍可通过搜索和关联链接打开。开启「移除主页」后，底栏第一项变成搜索，搜索面板中提供快速新建和通知入口。启动时默认回到上次使用的应用，也可指定插件或设置页。重新开启主页会显示原有布局。系统返回先关闭弹窗或退出编辑，再回上一级。
- 从全局搜索点「快速新建」，或通过系统菜单向 Islune 分享纯文本。选择目标插件并确认后才会保存。已有草稿时可以选择追加或忽略。连续分享时最多有 8 条内容按顺序等待确认，每条不超过 128 KB。待确认的内容和草稿只保留在当前会话中。
- 主页的「搜索与命令」和「通知中心」与桌面端共用界面，列表在弹窗内滚动。打开全局搜索先显示最近内容和快捷操作，点输入框后再唤起键盘。铃铛右上角的红点表示有未读消息。可以按全部、已读或未读筛选，点双勾直接把全部通知标为已读，点清空则先确认是否删除当前分类。在设置页直接输入关键词即可搜索，选中结果会跳转并高亮对应设置。通过笔记中的关联链接打开其他插件后，可用系统返回键回到原笔记。
- 主页的桌面布局与手机布局分开保存。手机竖屏 4 列，横屏 8 列。未编辑过的方向按另一方向的组件顺序自动排布，编辑保存后独立保留。生成或重置默认布局时，若有尺寸匹配的插件组件，会用它替换「每日一句」。安装新插件不会改变已保存的排列。旧版的 2 列和 4 列布局会按比例扩展，主动清空的布局也会保留。插件记录和附件与布局分开管理。
- 长按任一主页组件可进入编辑。按住组件本身拖动可换位，按住右下角再拖动可调整大小。快速上下滑动或使用鼠标滚轮可滚动主页。每张卡片最多 4 行，宽度不超过当前网格，插件可声明更小的上限。工具栏可以撤销、重做、添加组件和保存。添加后，主页会滚动到新组件所在的位置。遇到被占用的位置，先在附近换位或重新排列受影响的组件。
- 在「设置 → 插件管理」可以按名称、标识、作者或说明查找已安装的插件。点「浏览」在插件市场中搜索和安装官方插件，也可以用上传按钮选择本地安装包。点「管理」可查看权限，底部提供卸载、插件设置（若有）和完成操作。首次安装时预选插件申请的全部权限，在确认前可逐项关闭。更新或保留数据后重装时，会沿用之前的选择，新增权限需手动开启。卸载默认保留数据和设置。若取消勾选，将清除本机业务数据、设置和专属文件夹。云端文件和已有备份会保留。有本机缓存的插件可离线重装，仍然需要通过安装凭据、签名和隐私密码检查。重装第三方插件前需开启「允许安装本地插件包」。
- 自动检查目录插件更新失败时，如果通知中心已有六小时内的相同记录，重启后不会重复提醒。手动点击「检查更新」仍会显示本次结果。
- 笔记通过系统文件选择器导入和导出 Markdown。导出的图片会嵌入同一个文件，导回时会复用重复图片。选择单个文件不会授权读取同目录的其他文件，引用这些图片时会保留原路径并提示单独添加。文档正文最多 256 KiB，含图文件最多 32 MiB，最多 100 张不同图片，单张不超过 20 MiB。
- 「设置 → 通知」可以授予系统通知和准时提醒权限。没有准时提醒权限时仍可接收通知，送达时间可能延后。系统接管的后台提醒只显示通用提示，点击后在应用内查看详情。同步与自动备份依赖应用进程，系统终止进程期间不会继续执行。
- 在「设置 → 数据管理」中，重置入口只会打开 Android 的应用信息。若需重置，请先将加密备份和恢复密钥分别保存到应用以外的位置。清除应用存储需要在 Android 中确认，会删除本机的数据库、密钥、附件、插件和应用内备份。
- 设置搜索可按存储厂商、自动勿扰时段、备份间隔或依赖项目名定位。项目主页、作者和开源许可收录在「关于」中。开发者选项在「关于 → 高级」下。
- 笔记、任务清单、碎片笔记和订阅管理各自提供手机页面，使用相同的桌面数据格式。笔记底部的段落、文字、颜色和插入工具可作用于光标或选区。笔记目录、任务分类和碎片笔记标签从侧边滑入。四个插件的设置面板也各自使用手机布局。笔记的历史快照可在手机设置面板中按文档选择和管理。白板目前只在桌面提供。
- 阅读[插件手机适配指南](../../docs/plugin-development/mobile.md)，了解共享组件、局部切换和独立入口。安装包、签名和权限检查沿用桌面规则。独立插件页面需要系统 WebView 支持文档初始化脚本和消息监听，如遇升级提示请先更新 Android System WebView。官方插件目录会按设备与系统兼容性筛选，未发布适用版本时可先跳过。

## 设置与导航

两端共用[设置分类](../desktop/src/services/settings-sections.ts)和排序。桌面端的「快捷键」在手机上显示为「快捷手势」，原有链接仍可使用。点分类后，标题和内容一起向左滑入。点左上角箭头或使用系统返回，页面向右滑回之前的位置。底部导航栏和滑动高亮保留胶囊形，普通操作按钮沿用桌面圆角。开启系统减少动画或「设置 → 外观 → 减少动态效果」后，切换会跳过这两种位移。

- 主题色和明暗模式使用[共享外观设置](../../packages/ui/src/appearance.ts)。浅色默认蓝色为 `#086AD8`，深色会调整对比度。已选择的颜色会保留。在「外观 → 主题色」选择「蓝色」可恢复默认色。
- 在底部导航栏上单指左滑进入下一页，右滑返回上一页，上滑打开全局搜索。只识别从应用底栏开始的滑动。进入「快捷手势」可改成快速收集、通知中心等操作，也能关闭或重置。手势和「外接键盘」配置分别保存在本机，输入文字和操作弹窗时不会触发外接键盘快捷键。
- 「外观 → 开屏动画样式」提供桌面端的「绚丽」与「粒子」两种转场。在「关于 → 开发者选项 → 预览开屏动画」中查看效果，按系统返回可提前退出预览。工作区数据仍在通过隐私验证后读取。减少动态效果会跳过开屏转场和移除组件、删除通知时的粒子效果。
- 「通用 → 性能 → 插件页面缓存」默认开启，已手动关闭的设置会保留。切换插件时会暂存页面，返回时可从上次的位置继续操作。前后台合计最多保留 5 个插件页面。切换离开前会保存编辑，10 分钟未再打开会释放缓存页。系统结束应用进程后，页面需重新加载。
- 保存、预览、删除等操作使用线框按钮，主要操作和危险操作保留各自的文字颜色。底栏、设置分类、返回箭头、搜索结果和菜单项保留原来的无边框样式。
- 「通知」中分别设置「系统通知」与「准时提醒」。前者允许发送通知，后者打开系统的闹钟和提醒权限。防截屏和文件操作使用系统入口。桌面专用的窗口材质、托盘和全局热键在手机上不显示。
- 窄屏下「关于」的图标位于产品名上方，卡片空间足够时回到横向排列。

## Windows 模拟器

使用 JDK 21、项目根目录指定的 Node、pnpm 和 Rust。Android Studio SDK Manager 需要安装 Android SDK Platform 36 和 37、Build-Tools、Platform-Tools、Android Emulator、Intel x86_64 模拟器镜像和 NDK (Side by side) `30.0.16248370`。Windows 交叉编译 OpenSSL 需要 POSIX Perl。可以在 [MSYS2](https://www.msys2.org/) 的 MSYS 终端运行 `pacman -S perl`，再使用下方的 PowerShell 命令。以下路径以 `D:\Android\Sdk` 和现有设备 `Medium_Phone_API_37.0` 为例。

### 从主仓库启动

首次使用时，在仓库根目录安装前端依赖和 Rust 目标。确认 Android Studio 能从 Windows 的 `Path` 找到 Node、pnpm、Cargo 和 Git。刚更新环境变量时，重启 Android Studio。

```powershell
pnpm install --frozen-lockfile
rustup target add x86_64-linux-android aarch64-linux-android
```

确保 `ANDROID_HOME` 指向 Android SDK，已在 Android Studio 的 Device Manager 创建模拟器。日常开发在主仓库根目录运行一条命令。

```powershell
pnpm dev:android
```

命令优先复用已运行的模拟器。未启动时会打开已配置的唯一模拟器，或名称以 Islune 开头的唯一项目设备。Gradle 按目标架构编译当前前端、Rust 和 Android 代码，生成 `io.github.mozhit.islune.mobile` 的调试包。启动前会核对设备中的 APK 和构建产物的 SHA-256。即便版本号相同，只要内容改变也会覆盖安装，保留已有应用数据。签名不兼容时停止，不会卸载原应用。

覆盖安装后，如果 Android 已经恢复了主界面，启动脚本会直接复用它。脚本确认主界面停留在前台后才会提示「已启动 Islune」。如果更新过程中应用进程退出，脚本会再尝试启动一次。

修改代码后重新运行即可。调试包内含前端资源，可以在关闭终端后使用。需要即时刷新时见下文的 Tauri 热更新步骤。

| 需求                         | 根目录命令                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| 指定模拟器                   | `pnpm dev:android --avd Medium_Phone_API_37.0`，用 `emulator -list-avds` 查看名称   |
| 指定已连接的真机或模拟器     | `pnpm dev:android --device <序列号>`，用 `adb devices` 查看序列号。真机必须显式选择 |
| 仅核对设备和上次构建的安装包 | `pnpm dev:android --check`，不会编译、安装或打开应用                                |
| 显卡驱动不兼容               | 关闭模拟器后运行 `pnpm dev:android --software`                                      |

### 从 Android Studio 直接运行

1. 从开始菜单打开 Android Studio，选择 **Open**，打开 `apps/mobile/src-tauri/gen/android`。已有项目时可以直接从 **Recent Projects** 进入。
2. 等待 Gradle Sync 完成。在 **Build Variants** 中把 `:app` 设为 `x86_64Debug`，连接 ARM64 真机时选 `arm64Debug`。
3. 在顶部选择 `app` 和 `Medium_Phone_API_37.0`，点击 **Run ▶**。Gradle 会构建前端和 Rust，并安装调试版本。

Run 会把前端资源打包进应用。修改 React 或 CSS 后再次点击 Run 即可看到更新。需要保存即刷新的 Vite 热更新时，使用下面的命令行方式。

如果 Windows 保留了模拟器默认使用的端口，Device Manager 可能报 `too many emulator instances`。可先用下面的命令为模拟器指定一个可用端口，再回到 Android Studio 点击 Run。

```powershell
& 'D:\Android\Sdk\emulator\emulator.exe' -avd 'Medium_Phone_API_37.0' -gpu swiftshader -feature -Vulkan -port 5650
```

### 通过 Tauri 命令行使用热更新

在第一个 PowerShell 窗口启动模拟器。也可以在 Android Studio 的 Device Manager 中启动同一设备。

```powershell
& 'D:\Android\Sdk\emulator\emulator.exe' -list-avds
& 'D:\Android\Sdk\emulator\emulator.exe' -avd 'Medium_Phone_API_37.0' -gpu swiftshader -feature -Vulkan
```

模拟器开机后，在仓库根目录的另一个 PowerShell 窗口运行。

```powershell
pnpm install --frozen-lockfile
rustup target add x86_64-linux-android aarch64-linux-android

$env:ANDROID_HOME = 'D:\Android\Sdk'
$env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk\30.0.16248370'
$env:ANDROID_NDK_HOME = $env:NDK_HOME
$NdkTools = Join-Path $env:NDK_HOME 'prebuilt\windows-x86_64\bin'
$NdkClang = (Join-Path $env:NDK_HOME 'toolchains\llvm\prebuilt\windows-x86_64\bin').Replace('\', '/')
$MsysTools = 'C:\msys64\usr\bin'
if (Test-Path '.tools/msys-perl/usr/bin/perl.exe') {
  $MsysTools = (Resolve-Path '.tools/msys-perl/usr/bin').Path
}
$GitRoot = Split-Path -Parent (Split-Path -Parent (Get-Command git.exe).Source)
$GitTools = Join-Path $GitRoot 'usr\bin'
$env:Path = "$NdkTools;$NdkClang;$MsysTools;$GitTools;$env:ANDROID_HOME\platform-tools;$env:Path"
$env:CC_x86_64_linux_android = "$NdkClang/clang.exe"
$env:AR_x86_64_linux_android = "$NdkClang/llvm-ar.exe"
$env:RANLIB_x86_64_linux_android = "$NdkClang/llvm-ranlib.exe"
$env:CFLAGS_x86_64_linux_android = '--target=x86_64-linux-android29'
$env:CC_aarch64_linux_android = "$NdkClang/clang.exe"
$env:AR_aarch64_linux_android = "$NdkClang/llvm-ar.exe"
$env:RANLIB_aarch64_linux_android = "$NdkClang/llvm-ranlib.exe"
$env:CFLAGS_aarch64_linux_android = '--target=aarch64-linux-android29'

perl -MIPC::Cmd -MExtUtils::MakeMaker -e 'print qq(Perl ready)'
adb devices
adb reverse tcp:43122 tcp:43122
pnpm --filter @islune/mobile exec tauri android dev --host 127.0.0.1
```

`adb devices` 中的设备状态应为 `device`。连接了多个设备时，使用 `adb -s <序列号> reverse tcp:43122 tcp:43122`，并在 Tauri 命令末尾加设备名称。保持开发命令所在的 PowerShell 窗口运行。调试请使用独立的模拟器和测试数据。初次启动可选择「仅在本机使用」。首次编译会构建 SQLCipher 和 Wasmtime，耗时较长。

## 联调官方插件

官方插件从 [Islune-plugins](https://github.com/mozhi-t/Islune-plugins) 构建。主程序升级会保留已安装的插件，插件自身的界面更新需要重新打包并导入。

1. 在插件仓库按其开发说明构建插件。使用团队开发密钥时，按[官方插件的本地开发签名](../../docs/plugin-development/manifest.md#官方插件的本地开发签名)执行打包。包沿用清单中的标识、版本和数据命名空间。版本号由开发者决定。
2. 在「Islune → 设置 → 关于 → 开发者选项」开启「开发者模式」，导入带开发签名的官方包。这个开关会持久保存。正式签名的官方包可直接导入。
3. 在「设置 → 插件管理 → 已安装插件」点击导入，选择插件仓库生成的 `.islune-plugin`，核对标识、签名和权限。带有效签名的官方包可以在「允许安装本地插件包」关闭时导入。桌面和手机共用同一份插件包，手机优先加载 `entrypoints.mobileUi`。

同一标识升级要求新版本更高。标识不同的插件独立存储数据。切换前请先确认需要保留的内容，停用插件可保留原有数据。

## 可选的 SDK 组件验证

在仓库根目录另开一个 PowerShell。插件构建使用现有 Extism JS 工具链，安装方法见[插件开发指南](../../docs/plugin-development/getting-started.md)。

```powershell
pnpm --filter com.example.mobileui build
pnpm --filter com.example.mobileui run pack
$Sample = 'plugins/examples/mobile-ui/dist/com.example.mobileui-1.0.0.islune-plugin'
& 'D:\Android\Sdk\platform-tools\adb.exe' push $Sample /sdcard/Download/
```

1. 打开「设置 → 插件管理」，开启「允许安装本地插件包」，点「已安装插件」右侧的导入图标。在 Android 文件选择器的下载目录点击示例包的文件名，授权「保存自己的数据」并确认本地开发包的来源。
2. 点击底栏「应用」，修改组件名称、强度或配色，点击「保存到主页」。再次点击底栏当前应用入口可打开切换菜单。可另外打包安装 `plugins/examples/ui-components` 来测试两个独立页面互换图标与名称。
3. 回到「主页」，点击「编辑主页」，添加「已保存的组件值」。可拖动、缩放、复制或配置组件。保存布局后重启应用，检查布局及插件页面入口是否恢复。
4. 进入「设置 → 数据管理」运行完整性检查，随后导出加密备份和恢复密钥。改动测试数据后恢复刚导出的备份，检查布局和插件值。恢复到新设备时，在首次设置的存储步骤恢复备份并使用对应恢复密钥。备份包含插件数据库中的数据和结构，不含专属数据文件夹中的文件。测试插件的安装包可单独保存并在新设备上重新安装。
5. 在同一插件包上验证桌面宽屏布局，从桌面插件管理安装包并打开「组件测试」。

## 自动化检查

设置分类、标题和通用控件由桌面端与 Android 共用。调整设置时，优先修改[设置组件](../desktop/src/pages/settings)或[插件管理组件](../desktop/src/pages/plugins/PluginManagementSections.tsx)，在 Android 端保留系统权限、文件选择、返回手势等平台操作。手机端的窄屏布局集中在 [phone.css](src/phone.css)。

运行 `pnpm test:e2e:mobile settings.spec.ts panel-layout.spec.ts home-tools.spec.ts` 可单独检查各分类的窄屏布局、弹窗底部操作、通知提示和插件加载状态。测试使用隔离数据，模拟器里无需创建通知或卸载插件。

在仓库根目录运行。Gradle 会分别为模拟器和 ARM64 手机构建调试安装包并运行原生单元测试。APK 在 `apps/mobile/src-tauri/gen/android/app/build/outputs/apk` 下。

```powershell
Push-Location apps/mobile/src-tauri/gen/android
try {
  .\gradlew.bat :app:assembleX86_64Debug :app:testX86_64DebugUnitTest :app:assembleArm64Debug :app:testArm64DebugUnitTest
} finally {
  Pop-Location
}
```

数据库测试只允许使用独立模拟器。`core` 同时测试插件平台声明、目录筛选、手机入口解析和带图 Markdown 的读写。先执行上文命令行开发示例中的 SDK、NDK、Perl 和编译器环境设置，完成一次调试构建。下面的变量适用于 Windows 上的 x86_64 模拟器。请将 `emulator-5650` 换成实际序列号，最后一项还需要对应的官方插件源码和已构建的插件。

```powershell
$env:CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER = "$NdkClang/x86_64-linux-android29-clang.cmd"
$env:CARGO_TARGET_X86_64_LINUX_ANDROID_RUSTFLAGS = '-Clink-arg=-landroid -Clink-arg=-llog -Clink-arg=-lOpenSLES'
$env:TAURI_ANDROID_PROJECT_PATH = (Resolve-Path 'apps/mobile/src-tauri/gen/android').Path
$env:WRY_ANDROID_PACKAGE = 'io.github.mozhit.islune.mobile'
$env:WRY_ANDROID_LIBRARY = 'islune_mobile_lib'
$env:WRY_ANDROID_KOTLIN_FILES_OUT_DIR = Join-Path $env:TAURI_ANDROID_PROJECT_PATH 'app/src/main/java/io/github/mozhit/islune/mobile/generated'

pnpm test:e2e:mobile
pnpm test:database:android emulator-5650 core
pnpm test:database:beta emulator-5650
pnpm test:database:plugins ../IsluneOther/Islune-plugins emulator-5650
```

需要评估大量中文笔记时，可在独立模拟器运行加密数据库基准。它会创建临时数据库，写入一万条样本，并检查分页、搜索和一致性备份。模拟器耗时不能代表真机性能。

```powershell
$env:ISLUNE_PERF_SQLCIPHER = '1'
pnpm test:database:android emulator-5650 performance
Remove-Item Env:ISLUNE_PERF_SQLCIPHER
```

浏览器测试模拟宿主接口。需要在 Android 设备上单独验证系统授权、文件选择、通知跳转、锁屏、软键盘和插件 WebView 的触摸与滚动。

## Android 安装包与更新清单

「设置 → 关于」显示当前安装包的实际版本号。「设置 → 软件更新」可按本机架构检查 GitHub Releases。若测试包使用独立包名，发布版将单独安装，两个版本的本地数据互相隔离。启动时默认自动检查正式版更新，可选择同时接收 beta 版，也可关闭「启动时检查更新」。已手动关闭的设置会保留。检查、下载和保存是三项独立操作。下载时可取消，取消文件选择后可以再次保存。应用不会静默安装程序，也不申请安装其他应用的权限。

移动端复用桌面更新清单、版本排序、更新说明和 Ed25519 公钥。下载前校验发布标签、清单签名和匹配的 APK，下载后验证文件大小、SHA-256 和签名。保存时再次校验文件。只有桌面安装包的版本会被跳过。应用重启后会清理上次未保存的安装包。

### 维护者合并发布

[桌面发行流程](../../releases/README.md)默认只生成桌面安装包。若同一版本要同时分发 Android，请在受信任的发布环境中准备两个由同一正式 Android 证书签名的 release APK，并将它们加入同一份清单。正式包名为 `io.github.mozhit.islune.mobile`。Android 与桌面端共用 `apps/desktop/src-tauri/tauri.conf.json` 的版本号，`versionName` 与标签去掉 `v` 后的值一致，包括 beta 后缀。Gradle 只在 `tauri.properties` 与当前版本一致时读取其中的 `versionCode`。同一目标版本发布多个 Beta 或转为正式版时，请确保每次发布的 `versionCode` 递增。

| 产物目录      | APK 内的 ABI | 清单中的 arch |
| ------------- | ------------ | ------------- |
| android-arm64 | arm64-v8a    | arm64         |
| android-x64   | x86_64       | x64           |

在仓库根目录运行。下方假设桌面安装包已收集到 `release-artifacts`，两个 APK 在 `signed`，并已准备空的输出目录。使用 JDK 21 和 `ANDROID_HOME` 中的 Build-Tools 36.0.0。将 `ISLUNE_ANDROID_CERT_SHA256` 设为受信任的发行证书 SHA-256 指纹。请从发行证书记录获取指纹，避免直接信任待验证文件。签名阶段使用现有的 `ISLUNE_RELEASE_SIGNING_KEY` 和 `GITHUB_REPOSITORY`，只在受保护的签名步骤注入密钥。

```powershell
$Tag = 'vX.Y.Z'
$Script = '.github/scripts/desktop-release.mjs'
node $Script collect $Tag android-arm64 release-artifacts/android-arm64 signed/arm64.apk
node $Script collect $Tag android-x64 release-artifacts/android-x64 signed/x86_64.apk
node $Script sign $Tag release-artifacts release-assets release-notes.md --android
node $Script verify $Tag release-assets --android
```

每步成功后再继续。`collect`、`sign` 和 `verify` 都会核对包名、版本、架构、签名证书和 ZIP 页对齐。两个 APK 必须同时提供。使用 `--android` 时，发布清单及中英文更新说明会增加这两个平台。上述命令仅在本地收集、签名和校验文件，不会创建或发布 GitHub Release。常规桌面 CI 保持原有行为。应用的 Android 证书与清单签名密钥各自独立，均不应写入仓库。

## 本地验证记录

- 在隔离的 Android 用户资料间通过本地测试存储源验证配对、首次同步、后装插件的数据回放和图片读取。桌面和手机可先离线编辑同一组件，再交换布局变更，两个设备的排版互不覆盖。
- 在专用模拟器验证系统分享的逐条确认、通知跳转、系统文件选择器导入和导出带图笔记。原生测试覆盖同名副本、无效图片、内嵌代码、重复附件和文档大小上限。
- Android 17 x86_64 模拟器通过调试安装、数据库冷启动与重启解锁、双插件切换、系统返回、停用回退、独立 WebView 触控与 WASM 写入、插件撤权，以及主页组件读取插件数据。
- 仪表盘通过添加、复制、配置、撤销重做、触控拖动与缩放、横竖屏分别保存和重启恢复。数据管理通过完整性检查、缓存清理、附件扫描、加密备份导出恢复、损坏备份拒绝和恢复密钥导出。
- 同一插件包通过 Windows Rust 宿主的安装、界面资源检查、WASM 读写、组件渲染和撤权测试。arm64 真机触控和动效帧率尚需实测。

如果 Windows 默认临时目录拒绝插件编译器写入，可将当前 PowerShell 的 `TEMP` 和 `TMP` 指向仓库内的 `.tools/windows-build/temp` 后重试插件构建。
