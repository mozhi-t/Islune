# UI 自动化

## 浏览器预览

```powershell
pnpm exec playwright install chromium
pnpm test:e2e
```

6项Chromium测试启动真实Vite前端，验证导航、命令面板、快速收集表单、Dashboard编辑历史、插件本地来源、暗色与减少动态效果、五官方页和设置路由。没有Mock SQLite/IPC；浏览器不执行数据库写入，结果不代表桌面持久化。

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

当前19项真实用例全部运行通过（2026-10-24，Windows11，WebView2 155）：

| 用例文件        | 覆盖                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| persistence     | 首次引导、UI保存想法、真实进程重启读取、插件停用/启用保留数据                                                                                                |
| business        | Dashboard复制保存/重启/禁用占位；Tiptap键入自动保存/图片Markdown往返/具体资源收藏；日程任务表单与重复任务完成；订阅付款/软删；Excalidraw鼠标画矩形并重启恢复 |
| native-security | 伪造官方ID/跨表拒绝、乐观并发、受限收集窗口、快捷键实际注册、真实第三方包安装、独立插件WebView及桥令牌、撤权/禁用/卸载/重装                                  |
| backup          | 错口令拒绝、加密备份损坏拒绝、安全快照、缺失附件恢复、真实PID改变后的SQLite和系统keyring持久化                                                               |

截图、启动/内存观测及进程证据保存在 test-results/native。恢复密钥只留在WebView内存中，自动化取得其SHA-256指纹，原始密钥不进入日志/截图/明文夹具。性能记录包含调度观测开销，debug工作集会重复计算共享页，不能当作发行版冷启动或独占物理内存。

## Linux与macOS

Linux可使用同一WDIO配置与WebKitWebDriver，必须提供能工作的桌面会话和Secret Service；手动tauri-driver不支持macOS。pnpm test:desktop为直接入口，CI保留三个平台的Rust编译检查。本轮实际执行的是Windows，未把Linux/macOS或尚未触发的GitHub Actions算作通过。

参考：[Tauri手动WebDriver配置](https://v2.tauri.app/develop/tests/webdriver/manual-setup/)、[Microsoft高权限WebView2限制](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags)。
