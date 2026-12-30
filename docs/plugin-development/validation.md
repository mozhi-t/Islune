# 构建和验证插件

按[开发入门](getting-started.md)准备编译工具后，在仓库根目录运行以下命令，验证示例插件从源码到安装包的完整流程。

```powershell
pnpm plugin check-schema plugins/examples/focus-timer
pnpm plugin build plugins/examples/focus-timer
pnpm plugin validate plugins/examples/focus-timer
pnpm plugin pack plugins/examples/focus-timer
```

修改数据库时先准备[上一版结构与迁移规则](migrations.md)。`check-schema` 会自动查找 `database/schema.previous.json`。用 `--previous-schema <路径>` 检查跨版本升级。

在 Islune 中开启第三方安装，导入 `plugins/examples/focus-timer/dist/` 下的 `.islune-plugin` 文件。使用测试数据完成以下检查。

1. 核对插件名称、版本和请求的权限。仅授予存储权限，确认能够手动计时。
2. 授予通知和后台调度权限，检查计时结束后的提醒。撤销权限后，确认插件仍能手动计时。
3. 重启应用，检查记录是否保留。选择保留数据后卸载，再次安装并核对记录。

## 宿主集成测试

先完成上面的示例构建，再运行以下命令。第二条命令显式运行依赖 WASM 编译工具的集成测试。

```powershell
node scripts/rust.mjs test -p islune core::plugin --locked
node scripts/rust.mjs test -p islune compiled_focus_timer_ --locked -- --ignored --test-threads=1
```

重点检查安装包路径与签名、清单校验、权限撤销、升级回滚和异常恢复。
