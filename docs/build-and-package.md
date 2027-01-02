# 桌面端构建与打包说明

## 1. 准备环境

在项目根目录打开 PowerShell：

```powershell
Set-Location 'E:\Program\code\Islune'
pnpm install --frozen-lockfile
pnpm run doctor
```

需要 Node.js 24+、仓库指定的 pnpm、rustup、Visual Studio 的“使用 C++ 的桌面开发”、Windows SDK 和 WebView2。Rust 和 Cargo 版本由根目录的 [`rust-toolchain.toml`](../rust-toolchain.toml) 固定，与 Windows 发布流程使用的版本一致。在仓库内运行 `cargo --version` 时，rustup 会按需安装指定工具链。依赖版本以 `package.json`、`pnpm-lock.yaml`、`Cargo.lock` 为准。

Windows 原生构建还需要 NASM 和 Windows 原生 Perl。可将工具加入 PATH，或将 `nasm.exe` 放在 `.tools/windows-build/nasm/`，将便携版 Strawberry Perl 解压到 `.tools/windows-build/perl/`。普通 PowerShell 中运行项目命令时，脚本会加载已安装的 MSVC，并为子进程使用 `.tools/windows-build/temp`。[NASM 下载](https://www.nasm.us/) · [Strawberry Perl 下载](https://strawberryperl.com/) · [OpenSSL Windows 构建说明](https://github.com/openssl/openssl/blob/master/NOTES-WINDOWS.md)

构建前保存数据并完全退出正在运行的 Islune，包括托盘中的进程。Windows 会锁住运行中的 EXE；遇到 `failed to remove ...islune.exe` / `os error 5`，先正常退出应用再重试，不必删除数据库或依赖。

## 2. 验证功能

```powershell
pnpm check
pnpm test:rust
pnpm lint:rust
pnpm format:rust
pnpm test:e2e
```

`pnpm check` 包含 TypeScript、Vitest 和前端生产构建。浏览器测试只能证明前端交互，真实数据功能还需桌面验证：

```powershell
# 首次配置原生测试工具时运行
./scripts/setup-native-driver.ps1

# 准备原生插件用例所需的真实示例包
pnpm plugin pack plugins/examples/focus-timer

# 构建调试程序，不生成安装包
pnpm build:desktop --debug --no-bundle
pnpm test:desktop:windows
```

插件编译工具的首次准备见 [插件工具安装脚本](plugin-development/install-tools.ps1)。原生测试使用 `.test-runtime/native-*` 隔离数据，先核验 `data_info` 才执行写入；不要把测试指向个人数据目录。普通发行程序不使用测试数据目录覆盖。

运行 `pnpm dev`，检查主页、设置、插件、备份和重启恢复。启动前先关闭已有的 Vite 预览服务，避免端口冲突。

## 3. 生成发行程序或安装包

桌面构建无需下载任何插件。退出应用后，按需选择构建命令。需要插件时，在安装应用后单独导入发布者提供的安装包。

```powershell
# 仅生成 release EXE，不生成安装程序
pnpm build:desktop --no-bundle

# 生成 release EXE 和 Windows NSIS 安装包
pnpm build:desktop
```

两条命令均会先构建最新前端，再编译 Rust；不需要另外运行 `pnpm build`。输出位置：

- 调试程序：`target/debug/islune.exe`
- 发行程序：`target/release/islune.exe`
- 安装程序：仓库根目录的 `dist/Islune_0.1.0_x64-setup.exe`

桌面端、Android 和桌面安装器共用 `apps/desktop/src-tauri/tauri.conf.json` 的 `version` 字段。正式版使用 `X.Y.Z`，测试版使用 `X.Y.Z-beta.N`。更新版本时同样修改仓库根目录、`apps/desktop` 和 `apps/mobile` 的 `package.json` 及根 `Cargo.toml` 的工作区版本，更新 `Cargo.lock` 后运行 `pnpm test` 检查一致性。

`pnpm bundle:desktop` 仅打包已经构建的 release 程序。修改源码或前端后，应重新执行 `pnpm build:desktop`。两条打包命令都会将本次生成的安装程序发布到仓库根目录的 `dist/`。

Windows 安装后，`islune.exe` 加载应用核心 `islune_core.dll`。SQLCipher 和 OpenSSL 的数据库加密运行库以独立 DLL 随包安装，界面和字体位于 `app/`。发布者显示为 Islune。请保留这些运行文件的相对路径。

Android 的两种架构、开发调试和应用更新清单见 [Android 构建与更新说明](../apps/mobile/README.md#android-安装包与更新清单)。

## 4. 检查并分发

```powershell
Get-FileHash -LiteralPath 'dist/Islune_0.1.0_x64-setup.exe' -Algorithm SHA256
```

在独立安装目录验证安装、首次启动、实际数据操作和卸载保留数据，再分发对应安装包及其 SHA-256。GitHub 草稿的安装包签名与应用更新验证见 [桌面发行流程](../releases/README.md)。

桌面浮动操作仍引用弹簧动画行为，Tauri 随包附带 `licenses/AndroidLiquidGlass-LICENSE.txt` 和 `licenses/NOTICE.txt`。旧光学引擎已删除，插件 UI 不再附带该桌面动画许可。需要同时提供示例插件时，附上 `pnpm plugin pack` 生成的 `.islune-plugin` 包及插件使用说明。

不要将个人数据库、附件、备份、根秘钥、保护口令、云凭据或签名私钥放入交付包。根 `.gitignore` 已排除构建输出和本地运行数据；打包命令不会自动提交或推送 Git。

## 常见问题

- **`link.exe` 或 SDK 缺失**：检查 Visual Studio Installer 中的 C++ 桌面开发组件，重新打开 PowerShell 后执行 `pnpm run doctor`。
- **`aws-lc-sys` 报 `LNK1104`，路径指向系统 Temp 中的 `lnk*.tmp`**。在仓库根目录执行 `pnpm run doctor`，再用 `pnpm dev` 或 `pnpm build:desktop` 走项目构建入口。
- **找不到 pnpm / Cargo**：修复本机工具链 PATH；仓库 `scripts/native.mjs` 会为 Tauri 补充当前用户的 Cargo 路径。
- **程序文件拒绝访问**：保存内容后，通过托盘完全退出 Islune，再重试构建。
- **前端成功但没有安装包**：`pnpm build` 只构建前端；使用 `pnpm build:desktop` 才生成安装程序。
- **安装后界面仍旧**：核对安装包生成时间与 SHA-256，确认使用修改源码后重新编译的产物，并完全退出旧进程后再启动。

## macOS 与 Linux

在目标平台安装 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/)，运行 `pnpm install --frozen-lockfile`，然后使用相同的 `pnpm build:desktop` 命令。

| 平台    | 发行产物                | 默认安装目录与卸载入口                                                                                  |
| ------- | ----------------------- | ------------------------------------------------------------------------------------------------------- |
| Windows | `dist/*-setup.exe`      | 优先选择非系统本地磁盘的 `Program Files\Islune`。卸载可从系统设置或安装目录的 `uninstall.exe` 启动。    |
| macOS   | `dist/*.dmg`            | 打开磁盘镜像中的 **Islune Setup**。默认安装到 `~/Applications/Islune`，其中包含应用及 **卸载 Islune**。 |
| Linux   | `dist/*-setup.AppImage` | 为安装包赋予执行权限后打开，默认安装到 `~/.local/opt/Islune`，卸载入口会加入应用菜单。                  |

Linux 建议使用项目支持的最旧发行版构建，以匹配系统库和 WebKitGTK 版本。AppImage 使用 FUSE，安装包和卸载程序也可通过 AppImage 的解压运行模式启动。macOS 对外分发使用正常的签名和公证流程。 [AppImage 打包](https://v2.tauri.app/distribute/appimage/) · [macOS 磁盘镜像](https://v2.tauri.app/distribute/dmg/)

三端安装器共用同一界面，可自定义安装目录和数据目录。安装时会建立顶层数据目录，首次打开 Islune 后可在「设置数据库」中创建或恢复数据库。卸载会保留用户数据和数据目录设置。修改安装器界面后运行正常打包命令即可更新安装包。

双击同一个安装包也可升级。检测到已有安装时，安装器会显示现有程序目录和实际生效的数据目录，供核对。升级沿用这两个目录，只替换程序文件。升级前请完全退出 Islune。
