# Resource 与 Attachment 服务

`CoreServices::request(caller, operation, payload)` 只接受宿主已经验证的 caller 身份。主 Tauri IPC 必须限制主窗口，WASM host 必须把调用者绑定到自身插件，不能转发原始主窗口 IPC。第三方 host 仅开放资源 query/create、按自身身份读取附件和有界字节导入，不开放 `attachments.import` 本地路径、通知中心或全局数据诊断。

资源 query/create 使用数据库已有声明式 Resource API，校验源/目标插件状态、用户授权、导出的资源动作及允许字段。插件不获得连接或物理表名。

想法转换调用 `resources.convert`：

```json
{
  "source": { "pluginId": "official.ideas", "resourceType": "items", "resourceId": "idea-id" },
  "target": "note"
}
```

`target` 支持 `note/task/whiteboard`；白板可传 `targetId` 添加到现有白板。Core 在一个 SQLite 事务内检查权限、创建目标资源、写资源引用、标记源想法 converted，并写全部业务同步日志。`converted_to` 按目标类型记录引用，重复转换相同目标返回既有引用。

附件导入上限 256 MiB，流式 SHA256 后按 `<hash前两位>/<hash>` 不可变存储；每个插件拥有独立附件元数据，重复内容共享文件。导入临时文件存入 cache，避免同步/备份扫描到未完成内容。读取限制 20 MiB data URL，校验所有者、插件权限、真实路径与摘要。MIME 由文件头识别，HTML/SVG 等内容以 application/octet-stream 返回。删除仅标记元数据，不提前回收可能被同步历史或备份引用的内容。

`data.info` 返回数据库位置、大小、附件数量与空间，`data.integrity` 执行 SQLite integrity_check 与 foreign_key_check。此诊断能力仅供主应用设置页。
