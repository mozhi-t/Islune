# Windows 构建与打包说明

本说明用于在功能验收后自行生成 Islune - 星序安装包。本轮只更新源码、调试程序和测试，不重新生成安装包；仓库 `dist`、`target/release` 中此前的文件不代表最新界面。

## 1. 准备环境

在项目根目录打开 PowerShell：

```powershell
Set-Location 'E:\Program\code\Islune'
pnpm install --frozen-lockfile
pnpm run doctor
```

需要 Node.js 24+、仓库指定的 pnpm、稳定 Rust、Visual Studio 的“使用 C++ 的桌面开发”、Windows SDK 和 WebView2。依赖版本以 `package.json`、`pnpm-lock.yaml`、`Cargo.lock` 为准。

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

人工验收时使用 `pnpm dev`，核对主页、五个工具、设置、插件、备份和重启恢复。开始前关闭自己之前启动的 Vite 预览，避免端口占用或复用旧缓存。测试范围与尚未验证事项见 [PROGRESS.md](../PROGRESS.md) 和 [验收矩阵](acceptance.md)；不能把未运行的用例算作通过。

## 3. 生成发行程序或安装包

确认当前源码通过所需验收、应用已完全退出后，选择一种构建方式：

```powershell
# 仅生成 release EXE，不生成安装程序
pnpm build:desktop --no-bundle

# 生成 release EXE 和 Windows NSIS 安装包
pnpm build:desktop
```

两条命令均会先构建最新前端，再编译 Rust；不需要另外运行 `pnpm build`。输出位置：

- 调试程序：`target/debug/islune.exe`
- 发行程序：`target/release/islune.exe`
- 安装程序：`target/release/bundle/nsis/Islune - 星序_0.1.0_x64-setup.exe`

安装文件名会随应用版本变化。版本配置位于 `apps/desktop/src-tauri/tauri.conf.json`，发行时应同步维护根 `package.json`、Rust 包及相关锁文件。

`pnpm bundle:desktop` 仅打包已经构建的 release 程序。修改源码或前端后，应重新执行 `pnpm build:desktop`；单独重新打包旧 EXE 不会包含新界面。

## 4. 检查并分发

```powershell
Get-FileHash -LiteralPath 'target/release/bundle/nsis/Islune - 星序_0.1.0_x64-setup.exe' -Algorithm SHA256
```

在独立安装目录验证安装、首次启动、实际数据操作和卸载保留数据，再分发对应安装包及其 SHA-256。当前工程没有配置发行代码签名；校验和只能用于核对文件完整性。

桌面浮动操作仍引用弹簧动画行为，Tauri 随包附带 `licenses/AndroidLiquidGlass-LICENSE.txt` 和 `licenses/NOTICE.txt`。旧光学引擎已删除，插件 UI 不再附带该桌面动画许可。需要同时提供示例插件时，附上 `pnpm plugin pack` 生成的 `.workspace-plugin` 包及插件使用说明。

不要将个人数据库、附件、备份、恢复密钥、云凭据或签名私钥放入交付包。根 `.gitignore` 已排除构建输出和本地运行数据；打包命令不会自动提交或推送 Git。

## 常见问题

- **`link.exe` 或 SDK 缺失**：检查 Visual Studio Installer 中的 C++ 桌面开发组件，重新打开 PowerShell 后执行 `pnpm run doctor`。
- **`aws-lc-sys` 报 `LNK1104`，路径指向系统 Temp 中的 `lnk*.tmp`**。在仓库根目录执行 `pnpm run doctor`，再用 `pnpm dev` 或 `pnpm build:desktop` 走项目构建入口。
- **找不到 pnpm / Cargo**：修复本机工具链 PATH；仓库 `scripts/native.mjs` 会为 Tauri 补充当前用户的 Cargo 路径。
- **程序文件拒绝访问**：保存内容后，通过托盘完全退出 Islune，再重试构建。
- **前端成功但没有安装包**：`pnpm build` 只构建前端；使用 `pnpm build:desktop` 才生成安装程序。
- **安装后界面仍旧**：核对安装包生成时间与 SHA-256，确认使用修改源码后重新编译的产物，并完全退出旧进程后再启动。

本说明针对 Windows x64。其他平台的实际构建和安装验收须另行记录。
