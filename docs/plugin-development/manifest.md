# Manifest 与插件安装包

桌面与 Android 的界面选择、清单字段和构建示例见[手机适配指南](mobile.md)。

`.islune-plugin` 是 ZIP，根目录必须包含 `manifest.json` 和逻辑入口 WASM。可包含 `database/schema.json`、`ui/`、图标和 README。共享契约在 `@islune/plugin-protocol`，原生宿主使用同包 JSON Schema 再检查路径、命名空间及扩展引用。

Manifest 必填：`id`（反向域名）、`name`、`version`（SemVer）、`systemVersion: "1.1"`、`apiVersion: "1.x"`、`dbNamespace`、`entrypoints.wasm`、`permissions`、`contributes`。扩展组包括 pages、sidebar、widgets、commands、settings、search、resources、events。可执行扩展声明 WASM 导出的 `entrypoint`。主页组件在插件根目录通过 [widgets.json](widgets.md) 声明，由 CLI 写入打包后的 widgets 扩展组。

宿主拒绝绝对路径、`..`、反斜杠、Windows 保留名称、ADS、符号链接、重复或大小写冲突文件、超限 ZIP。压缩包上限 64 MiB，解压 128 MiB，最多 4096 项。数据库 Schema 限制为声明式表和列，禁止 SQL；Core 管理 id、版本、时间和软删除。

安装先在同盘暂存目录检查包、WASM 和签名，再写持久恢复日志、切换文件目录，最后在数据库事务内迁移并授予用户选定权限。数据库失败则恢复旧文件；进程在中途退出时，启动根据数据库已提交版本恢复或完成清理。成功升级要求版本严格递增，避免同版本恢复歧义。

## 专属数据文件夹

可选字段 `pluginData.downloadAll` 控制其他设备首次接收这个插件的文件夹时如何下载。设为 `true` 自动下载全部文件，设为 `false` 只创建文件夹、同步清单，由插件[按需下载](data.md#申请同步和按需下载)。省略该字段时主程序询问用户。下例适合网盘类插件。

```json
{
  "permissions": ["storage.own"],
  "pluginData": { "downloadAll": false }
}
```

本机已保存的选择优先，其次使用本机已安装插件的预设，再使用加密清单中的预设。已获上传授权的设备升级插件后，会在下一轮同步更新云端预设。旧版本不能覆盖较新版本的预设，已有设备的下载选择保持不变。该字段不会申请同步，也不会授权上传。旧版宿主可能拒绝包含新字段的安装包。

## 插件设置项

在插件根目录提供 `settings.json`。文件包含 `schemaVersion: 1` 和 `groups`。每组声明 `id`、`title` 和 `options`。每个选项提供唯一的 `key`、`label`、`type` 和 `default`，可补充 `description`。类型支持 `boolean`、`text`、`number` 和 `select`。数字可设置 `min`、`max` 和 `integer`。单选声明 `choices`，每项包含 `value` 和 `label`，默认值须在候选中。

宿主在「设置 → 插件管理」按分类显示选项。安装时写入默认值，插件用 SDK 的 `settings.get(key)` 和 `settings.set(key, value)` 访问自己的设置。通过 contributes.settings 可提供自定义设置界面。

## 签名

CLI 支持 `pack --sign-key publisher.pem --key-id publisher`，使用 Ed25519 对按 UTF-8 字节序排序的 `{包内路径: SHA256}` JSON 签名。`signature.json` 包含 algorithm、keyId、files 和 signature。宿主仅接受用户预先信任的公钥，拒绝未知签名者或任何文件不匹配；公钥不从安装包获取。未签名包必须明确确认来源。

### 官方插件的本地开发签名

桌面端和 Android 端默认只接受官方正式签名。在「设置 → 关于 → 开发者选项」开启「开发者模式」后，官方插件包和官方发布清单也可用团队开发密钥签名。正式签名始终有效。第三方更新源、应用更新和正式发布流程的验签规则保持不变。

团队成员将 Ed25519 开发私钥保存在仓库外，仅通过内部渠道分发。用 PowerShell 将 `$plugin` 设为已构建的官方插件目录，`$key` 设为开发私钥的 PEM 文件路径，然后从主程序仓库根目录运行以下命令。

```powershell
pnpm plugin pack "$plugin" --sign-key "$key" --key-id islune-official-dev-public-key
```

在「设置 → 插件管理」导入生成的 `.islune-plugin`。Android 端导入已通过验签的官方包无需打开「允许安装本地插件包」。从正式版切换到开发版或切回正式版时，升级仍要求版本号递增。关闭开发者模式会停用开发签名插件并保留数据。重新开启后，可在插件管理中手动启用。离线重装也会按当前模式重新验签。
