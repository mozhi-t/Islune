# Manifest 与插件安装包

`.islune-plugin` 是 ZIP（宿主也可导入旧版 `.workspace-plugin`），根目录必须包含 `manifest.json` 和逻辑入口 WASM。可包含 `database/schema.json`、`ui/`、图标和 README。共享契约在 `@workspace/plugin-protocol`，原生宿主使用同包 JSON Schema 再检查路径、命名空间及扩展引用。

Manifest 必填：`id`（反向域名）、`name`、`version`（SemVer）、`apiVersion: "1.x"`、`dbNamespace`、`entrypoints.wasm`、`permissions`、`contributes`。扩展组包括 pages、sidebar、widgets、commands、settings、search、resources、events。可执行扩展声明 WASM 导出的 `entrypoint`。主页组件在插件根目录通过 [widgets.json](widgets.md) 声明，由 CLI 写入打包后的 widgets 扩展组。

宿主拒绝绝对路径、`..`、反斜杠、Windows 保留名称、ADS、符号链接、重复或大小写冲突文件、超限 ZIP。压缩包上限 64 MiB，解压 128 MiB，最多 4096 项。数据库 Schema 限制为声明式表和列，禁止 SQL；Core 管理 id、版本、时间和软删除。

安装先在同盘暂存目录检查包、WASM 和签名，再写持久恢复日志、切换文件目录，最后在数据库事务内迁移并授予用户选定权限。数据库失败则恢复旧文件；进程在中途退出时，启动根据数据库已提交版本恢复或完成清理。成功升级要求版本严格递增，避免同版本恢复歧义。

## 插件设置项

在插件根目录提供 `settings.json`。文件包含 `schemaVersion: 1` 和 `groups`。每组声明 `id`、`title` 和 `options`。每个选项提供唯一的 `key`、`label`、`type` 和 `default`，可补充 `description`。类型支持 `boolean`、`text`、`number` 和 `select`。数字可设置 `min`、`max` 和 `integer`。单选声明 `choices`，每项包含 `value` 和 `label`，默认值须在候选中。

宿主在「设置 → 插件管理」按分类显示选项。安装时写入默认值，插件用 SDK 的 `settings.get(key)` 和 `settings.set(key, value)` 访问自己的设置。已有插件可以继续使用清单里的 `settingsOptions`，也可以迁移到独立文件。旧的 `contributes.settings` 仍可提供自定义设置界面。

## 签名

CLI 支持 `pack --sign-key publisher.pem --key-id publisher`，使用 Ed25519 对按 UTF-8 字节序排序的 `{包内路径: SHA256}` JSON 签名。`signature.json` 包含 algorithm、keyId、files 和 signature。宿主仅接受用户预先信任的公钥，拒绝未知签名者或任何文件不匹配；公钥不从安装包获取。未签名包必须明确确认来源。
