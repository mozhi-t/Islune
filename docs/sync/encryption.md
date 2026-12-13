# 加密与安全存储

桌面端启动时读取数据库对应的 Vault ID，再从系统 keyring 取得对应根密钥。SQLCipher 主库和附件暂存分别使用 HKDF-SHA256 派生的子密钥。数据目录中的 `vault.json` 保存 Vault ID、本地格式版本，以及明文模式下用于校验原 Vault 密钥的认证记录。桌面设置可切换活动数据库的本地格式，备份、附件暂存和同步继续使用原密钥。恢复文件或恢复口令在另一台设备上解包同一根密钥。

缺少密钥、系统凭据服务不可用或数据库验证失败时，应用打开「数据库已锁定」。该窗口只有状态、重试、初始化、恢复和退出五条应用命令。用户在全新数据目录显式初始化时直接创建 SQLCipher 数据库。

数据密钥是操作系统安全随机数生成的 32 字节，每个 Vault 独立。XChaCha20-Poly1305 使用每消息随机 24 字节 nonce；对象路径/身份作为 AAD，防止把有效密文移到别的对象路径。文件摘要用于完整性与内容去重，AEAD 标签负责认证。

Vault 密钥和 S3 凭据仅保存在系统 keyring：Windows Credential Manager、macOS Keychain、Linux 对应安全存储。S3 Access/Secret 作为单个凭据条目原子替换，不写入 SQLite、配置文件、日志或插件消息。没有安全存储可用时返回 `CREDENTIAL_STORE_UNAVAILABLE`。

恢复密钥导出为 `islune-recovery-v1` JSON。未提供口令时，文件含原始恢复密钥，应保存在用户控制的安全位置。提供至少 12 字符口令时，使用 Argon2id v19（19 MiB 内存、2 次迭代、并行度 1）与独立随机 16 字节盐派生包装密钥，再认证加密 Vault 数据密钥。KDF 参数固定，远端内容不能要求任意内存分配。

已绑定的本地库仅接受同一 Vault 的原密钥。新设备在首次初始化前可以选择恢复已有 Vault，并选用本地备份。每台设备单独配置 S3 凭据。内存里的密钥、口令和凭据尽可能通过 Zeroizing 清除。

## 两种独立的新设备恢复方式

1. 导入 `export_recovery_key(None)` 导出的随机恢复密钥，无需口令。
2. 通过 `set_recovery_passphrase` 设置口令。新设备填写同一对象存储配置与路径后，`unlock_with_passphrase` 从 `<prefix>/metadata/key-envelope.json` 获取 Argon2id 包装的 Vault 密钥，仅凭口令解锁，无需恢复密钥文件。

`set_recovery_passphrase` 返回 `availableLocally/availableRemotely`。未配置 S3 时仅保存本地加密 envelope，明确不能宣称已经支持云端口令恢复；连接配置后，手动同步、后台调度或 `publish_pending_recovery` 才尝试发布。首次发布探测并使用 `If-None-Match:*` 条件创建，防止两设备并发初始化覆盖另一 Vault。此特性若不受存储服务支持会明确失败，普通加密同步及独立随机恢复密钥仍可使用。

已存在的云端 envelope 必须匹配当前 Vault ID 和随机密钥指纹。不同 Vault/密钥永不覆盖。已有口令可用于再次确认与解锁，第一版不提供直接覆盖云端口令的更换操作。网络读回校验成功才返回 availableRemotely=true。

远端只允许 HTTPS，本机 loopback MinIO 支持 HTTP。错误返回不包含 SDK 底层签名头或完整请求，避免异常日志泄露凭据。
