# 增量协议 v1

根路径是 `<prefix>/<vault-id>/`：

```text
changes/<device-id>/<20位序号>-<operation-id>.enc
attachments/chunks/<attachment-upload-id>/<8位块号>.enc
attachments/manifests/<attachment-upload-id>.enc
backups/<backup-id>.islune-backup
backups/<backup-id>.metadata.enc
```

每个操作带全局 UUID、持久设备 UUID、事务内分配的单调序号、插件与表身份、记录 ID、操作类型、父/新 Revision、Schema 版本、完整行快照及审计时间。冲突解决额外携带 `resolved_revisions`，普通操作为空；时间不参与覆盖决策。

本地业务写入与 `core_sync_changes` 同事务提交。上传前先将密文写入持久 outbox，成功后才更新上传状态。上传成功但本地确认前退出可安全重发，Operation ID 防止重复应用。

接收时完整分页列举、按设备排序。只推进连续设备序号；缺号会保留游标等待下轮重新列举。变更经过对象身份绑定的认证解密、协议校验、表所有权/Schema 校验、去重和事务应用。接收游标更新前退出会重放已经幂等应用的操作。远端应用不产生新的本地操作。

上传之前先认证 `metadata/key-checks/` 中的现有密钥校验对象；旧 Vault 没有校验对象时先认证已有变更、附件清单或备份 metadata。新设备使用错误密钥会在发布本地日志之前停止，避免把不同密钥的数据混入已有 Vault。首次空 Vault 的多个设备必须通过恢复密钥或口令共享同一数据密钥。

未知插件或不匹配 Schema 的变更先进入 `core_sync_inbox`，保存完整认证数据后才能推进接收游标；后续重试重放。不会根据云端内容运行任意 SQL 或自动安装插件。

附件先分块上传，再发布加密清单，业务操作在附件上传之后发布。下载只写临时文件，全部块的认证标签、总大小和 SHA256 验证成功后才原子落盘。同名不同内容不覆盖有效本地文件。

附件清单保存同一内容的全部插件所有者元数据，避免内容去重后遗漏另一插件的附件 ID。同步状态签名同时包含内容摘要和元数据摘要，软删除也会上传新清单；接收删除标记采用单调保留，旧清单不会把已删除附件重新激活。

设备数据目录不得直接克隆后并行运行。恢复产生新 Device ID 并重置本地序号。发现相同设备相同序号的两个不同 Operation ID 时停止同步，避免隐式丢弃数据。
