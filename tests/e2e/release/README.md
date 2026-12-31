# Windows Release 安装验收

Release NSIS 包生成后，在仓库根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests/e2e/release/run-installer.ps1
```

脚本默认查找 `dist/` 中的安装包。存在多个安装包时用 `-InstallerPath dist/<名称>-setup.exe` 指定当前包。`-SkipLaunch` 只验证安装结构和卸载。启动验证需要已经准备的 tauri-driver 和匹配的 msedgedriver。高权限终端还需要经 `tests/e2e/native/run-windows.ps1 -WdioArgs --help` 校验的便携 gsudo 2.6.1，整条链将降至普通权限。

脚本发现现有产品卸载项、安装位置记忆项、默认安装目录或快捷方式时立即停止。安装目录固定为本仓库 `.test-runtime/installer-<UUID>/app`；静默安装 `/D` 位于最后，`/NS` 禁止创建测试快捷方式。核对卸载项只指向本次目录，记录安装前后 EXE 的原始 SHA256。Tauri 2.12.4 官方打包器会将唯一 `__TAURI_BUNDLE_TYPE_VAR_UNK` 改成 `__TAURI_BUNDLE_TYPE_VAR_NSS`，完成打包后还原源 EXE；验证只允许这一处确切的三字节变化，要求其他所有字节完全一致，并记录标记归一化后的两个全量 SHA256。没有笼统忽略 PE 区段或签名差异。[官方实现](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle.rs)

仅当默认数据尚未使用且没有其他 Islune 进程时，独立 WebDriver 配置才启动 Release。测试保留默认选项并选择仅创建本地数据库，在预装插件页停止。建库后只调用正常的 `data_info`、`data_integrity` 和读取 DOM，检查首启数据库为空，不安装插件或完成引导。测试不指定调试数据目录。已有默认数据时保留数据并跳过启动。LocalAppData 只有调试日志不视为个人业务数据。

静默卸载须保留本次 UUID appData 标记文件；测试完成后只手工移除这一确切文件。若默认安装位置记忆值原本不存在，且卸载后仍精确指向本次验证过的测试目录，脚本只清除本次创建的这一默认注册表值，避免影响用户下次安装路径；记录前后状态，不删除键或其他值。归属不明确时停止清理并报告。首次启动产生的数据、报告及测试目录均保留，不手工清理用户数据。

本目录与默认 `native/**/*.e2e.mjs` 写入测试隔离。证据保存到本次 `.test-runtime/installer-<UUID>`，包括安装与卸载报告、只读 IPC 报告和真实首屏截图。
