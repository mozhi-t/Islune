# UI 自动化

## 浏览器预览

```powershell
pnpm exec playwright install chromium
pnpm exec playwright test --config tests/e2e/playwright.config.ts
```

这些测试启动真实 Vite 前端，验证导航、命令面板、快速收集表单、Dashboard 编辑、插件本地来源、暗色模式及原生能力提示。没有 Mock SQLite 或 Mock IPC；浏览器中不执行数据库写入，测试结果不代表原生持久化已通过。

## 原生桌面

```powershell
cargo install tauri-driver --locked
pnpm --filter @islune/desktop tauri build --debug --no-bundle
pnpm exec wdio run tests/e2e/wdio.conf.mjs
```

Windows 需要与 Edge/WebView2 版本匹配的 `msedgedriver`，放入 PATH 或设置 `TAURI_NATIVE_DRIVER`。Linux 需要 WebKitWebDriver，CI 使用 Xvfb。可通过 `TAURI_DRIVER` 和 `ISLUNE_E2E_BINARY` 指定工具路径。

配置自动为每轮测试创建 `.test-runtime/native-*`，通过仅 debug 构建支持的 `ISLUNE_DATA_DIR` 隔离数据，保留以便排查失败。Native 用例通过正常 UI 首次引导、创建想法，重启应用再读取，并验证插件停用和启用不会删除数据。

测试运行普通应用二进制，不增加专用 IPC 或 capability；发行构建忽略测试数据目录覆盖。首次本机执行受 MSVC 工具链限制，结果必须据实际运行单独记录。
