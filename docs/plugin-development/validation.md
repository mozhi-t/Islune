# 插件阶段验证记录

2026-10-24 在 Windows 本机执行：

| 检查                                                                     | 结果                                                                                    |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| plugin-protocol、plugin-sdk、plugin-cli、focus-timer TypeScript 类型检查 | 通过                                                                                    |
| 协议与 SDK Vitest                                                        | 2 个测试文件，6 项测试通过                                                              |
| Focus Timer esbuild → Extism JS PDK 编译                                 | 通过，生成真实 2,492,617 字节 WASM                                                      |
| CLI validate、pack                                                       | 通过，输出 `plugins/examples/focus-timer/dist/com.example.focus-1.0.0.workspace-plugin` |
| CLI create → build → validate → pack                                     | 在隔离测试目录通过；重复 create 拒绝覆盖已有目录                                        |
| Playwright 浏览器 UI                                                     | 5 项通过，含真实前端 Dashboard 删除/撤销/重做；没有模拟数据库                           |
| Rustfmt 对插件模块语法检查与格式化                                       | 通过                                                                                    |
| Cargo check / Rust 安装与运行测试                                        | 当时缺少 MSVC `link.exe`，尚未通过；需要在工具链齐全后执行下列命令                      |

```powershell
cargo test -p islune core::plugin
pnpm plugin build plugins/examples/focus-timer
pnpm plugin pack plugins/examples/focus-timer
cargo test -p islune compiled_focus_timer_runs_without_recompiling_host -- --ignored
```

原生测试包括不安全 ZIP、符号链接、Windows 路径别名、签名信任与篡改、Schema 校验、UI 注入及属性类型、WASM 无限循环、安装启禁卸载、数据保留、升级回滚、崩溃恢复、身份伪造、权限撤销、窗口令牌。实际动态插件测试单独显式执行，避免在缺少 JS PDK 的环境将其错误地记为通过。

这是插件子系统的阶段记录；最终整体验证以根目录 `PROGRESS.md` 和 CI 结果为准。
