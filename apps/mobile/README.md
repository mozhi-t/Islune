# Islune Android 开发与联调

Android 应用使用本目录的 Tauri 宿主和 React 外壳。主页读取插件的小组件贡献，手机横竖屏的仪表盘分别保存。测试插件和桌面客户端使用同一份插件包。

## Windows 模拟器

使用 JDK 21、项目根目录指定的 Node、pnpm 和 Rust。Android Studio SDK Manager 需要安装 Android SDK Platform 36 和 37、Build-Tools、Platform-Tools、Android Emulator、Intel x86_64 模拟器镜像和 NDK (Side by side) `30.0.16248370`。Windows 交叉编译 OpenSSL 需要 POSIX Perl。可以在 [MSYS2](https://www.msys2.org/) 的 MSYS 终端运行 `pacman -S perl`，再使用下方的 PowerShell 命令。以下路径以 `D:\Android\Sdk` 和现有设备 `Medium_Phone_API_37.0` 为例。

### 从 Android Studio 直接运行

首次使用时，在仓库根目录安装前端依赖和 Rust 目标。确认 Android Studio 能从 Windows 的 `Path` 找到 Node、pnpm、Cargo 和 Git。刚更新环境变量时，重启 Android Studio。

```powershell
pnpm install --frozen-lockfile
rustup target add x86_64-linux-android aarch64-linux-android
```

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
$env:CFLAGS_x86_64_linux_android = '--target=x86_64-linux-android29'
$env:CC_aarch64_linux_android = "$NdkClang/clang.exe"
$env:AR_aarch64_linux_android = "$NdkClang/llvm-ar.exe"
$env:CFLAGS_aarch64_linux_android = '--target=aarch64-linux-android29'

perl -MIPC::Cmd -MExtUtils::MakeMaker -e 'print qq(Perl ready)'
adb devices
adb reverse tcp:43122 tcp:43122
pnpm --filter @islune/mobile exec tauri android dev --host 127.0.0.1
```

`adb devices` 中的设备状态应为 `device`。连接了多个设备时，使用 `adb -s <序列号> reverse tcp:43122 tcp:43122`，并在 Tauri 命令末尾加设备名称。保持开发命令所在的 PowerShell 窗口运行。应用首次打开时选择「创建数据库」。首次编译会构建 SQLCipher 和 Wasmtime，耗时较长。

## 安装并验证组件测试插件

在仓库根目录另开一个 PowerShell。插件构建使用现有 Extism JS 工具链，安装方法见[插件开发指南](../../docs/plugin-development/getting-started.md)。

```powershell
pnpm --filter com.example.mobileui build
pnpm --filter com.example.mobileui run pack
$Sample = 'plugins/examples/mobile-ui/dist/com.example.mobileui-1.0.0.islune-plugin'
& 'D:\Android\Sdk\platform-tools\adb.exe' push $Sample /sdcard/Download/
```

1. 打开「设置 → 插件管理」，启用第三方插件，选择「安装插件」。在 Android 文件选择器的下载目录点击示例包的文件名，授权「保存自己的数据」并确认本地开发包的来源。
2. 点击底栏「应用」，修改组件名称、强度或配色，点击「保存」。再次点击底栏当前应用入口可打开切换菜单。可另外打包安装 `plugins/examples/ui-components` 来测试两个独立页面互换图标与名称。
3. 回到「主页」，打开编辑仪表盘，添加「已保存的组件值」。可拖动、缩放、复制或配置组件。保存布局后重启应用，检查布局及插件页面入口是否恢复。
4. 进入「设置 → 数据管理」运行完整性检查，随后导出加密备份和恢复密钥。改动测试数据后恢复刚导出的备份，检查布局和插件值。恢复到新设备时，在首次启动界面选择「恢复备份」并使用对应恢复密钥。备份包含插件数据库中的数据和结构，不含专属数据文件夹中的文件。测试插件的安装包可单独保存并在新设备上重新安装。
5. 在同一插件包上验证桌面宽屏布局，从桌面插件管理安装包并打开「组件测试」。

Android 调试构建用于本阶段联调，正式安装包在功能验收后生成。

## 本地验证记录

- Android 17 x86_64 模拟器通过调试安装、数据库冷启动与重启解锁、双插件切换、系统返回、停用回退、独立 WebView 触控与 WASM 写入、插件撤权，以及主页组件读取插件数据。
- 仪表盘通过添加、复制、配置、撤销重做、触控拖动与缩放、横竖屏分别保存和重启恢复。数据管理通过完整性检查、缓存清理、附件扫描、加密备份导出恢复、损坏备份拒绝和恢复密钥导出。
- 同一插件包通过 Windows Rust 宿主的安装、界面资源检查、WASM 读写、组件渲染和撤权测试。arm64 真机触控和动效帧率尚需实测。

如果 Windows 默认临时目录拒绝插件编译器写入，可将当前 PowerShell 的 `TEMP` 和 `TMP` 指向仓库内的 `.tools/windows-build/temp` 后重试插件构建。
