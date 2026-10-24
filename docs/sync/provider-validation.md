# Provider 兼容性与验证矩阵

记录日期：2026-10-24。下表严格区分“已写适配代码”“官方文档支持”与“本机实际执行”。未连接云账号，不声称已通过 AWS/七牛兼容性测试。

| 服务/能力                     | 适配代码                                                       | 资料核对                                                | 实际网络验证                                                                           |
| ----------------------------- | -------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| AWS S3 PUT/GET/LIST v2/DELETE | 已实现 AWS Rust SDK 1.x 调用、分页、超时、重试委托 SDK         | 已核对官方 SDK endpoint 与 checksum API                 | 未执行，无账号凭据                                                                     |
| AWS S3 大备份 multipart       | 已实现 8 MiB 分片、完成和失败 abort                            | AWS SDK 对应 builder 已核对本地下载源码                 | 未执行                                                                                 |
| MinIO path-style              | 已实现 loopback HTTP/自定义 endpoint/region                    | 使用固定官方源码及 S3 基础 API，不依赖 AWS 专属版本控制 | 本机源码构建、健康检查、建桶和进程生命周期通过；三项 Rust 真实集成全部通过（14.41 秒） |
| 七牛 Kodo S3                  | 已实现自定义 endpoint、区域与 path/virtual-host 配置           | 已核对官方兼容 API、区域域名和 S3 空间名要求            | 未执行，无七牛测试账号                                                                 |
| 其他 S3 兼容服务              | 通用配置与基础调用已实现                                       | 未逐家核对，不能据此宣称均兼容                          | 未执行                                                                                 |
| 恢复口令 envelope 首次发布    | 已实现条件写探测、If-None-Match:*、已有身份校验、读回验证      | AWS SDK builder 提供该字段；七牛等服务不能假定支持      | 本机 MinIO 条件写、首次发布和第三设备仅口令解锁同步通过；其他 Provider 未测            |
| 错误凭据/网络中断             | 返回脱敏错误，上传状态延后确认，本地待同步数据保留             | 代码路径已审查                                          | 故障注入网络测试尚未执行                                                               |
| 客户端加密/恢复密钥           | XChaCha20-Poly1305、Argon2id 与绑定 AAD 已实现；单元测试已编写 | RustCrypto 官方 API 已核对                              | 本机 MinIO 加密交换、恢复、损坏密文拒绝与错误密钥禁止上传通过                          |
| 系统 keyring                  | 按 Windows/macOS/Linux 配置原生安全存储后端                    | 使用 keyring 3 API，不提供明文降级                      | 当前未写入真实操作系统凭据，尚未运行验证                                               |
| 本地 Online Backup 与恢复     | 已实现在线快照、分块加密归档、安全备份和设备重置；测试已编写   | rusqlite backup/SQLite 官方资料已核对                   | MinIO 远端快照、安全备份、替换当前数据及重接后续云变更通过                             |
| Core 静态 SQL                 | 从 sync/services 源码提取并在 SQLite 当前 Schema 上编译        | 60 条语句的列名/SQL/参数已核对                          | Python SQLite EXPLAIN 60/60 通过；这不是 Rust 集成测试通过                             |

## 真实集成测试入口

Windows 提供隔离测试脚本，在已安装 MSVC、Windows SDK 和 Python 的开发终端执行：

```powershell
# 下载并校验工具、构建固定 MinIO 源码、启动、创建 Bucket、运行 Rust 集成测试，最后停止服务。
.\scripts\test-sync.ps1

# 也可以分开执行，便于复用服务与检查日志。
.\scripts\test-sync.ps1 -Action Prepare
.\scripts\test-sync.ps1 -Action Start
.\scripts\test-sync.ps1 -Action Stop
```

脚本从 [Go 官方下载元数据](https://go.dev/dl/?mode=json&include=all) 获取并验证 `go1.24.2.windows-amd64.zip` 的 SHA-256（`29c553aabee0743e2ffa3e9fa0cda00ef3b3cc4ff0bc92007f31f80fd69892e1`），从 [MinIO 官方仓库固定提交](https://github.com/minio/minio/tree/0d7408fc9969caf07de6a8c3a84f9fbb10a6739e) 构建服务；Go 的依赖使用该提交的 `go.mod` / `go.sum`。便携工具、Go 缓存与 Python 虚拟环境只写入 `.tools`，不修改系统 PATH 或系统 Python。首次构建需要网络和较长时间。

MinIO 仅监听 loopback 的 `127.0.0.1:9000` / `127.0.0.1:9001`（MinIO 还可能监听 `::1:9000`），使用公开的专用测试凭据 `islune-test-access` / `islune-test-secret-only` 和 Bucket `islune-test`。数据、日志与进程记录位于 `.test-runtime/minio`，这两个目录均由 `.gitignore` 排除。启动前检查端口；停止前核对进程路径与启动时间，不终止端口上已有的其他服务，也不删除测试数据。脚本结束后恢复当前进程原有环境变量。

若复用已启动的测试服务，在当前终端配置：

```powershell
$env:ISLUNE_TEST_S3_ENDPOINT = "http://127.0.0.1:9000"
$env:ISLUNE_TEST_S3_BUCKET = "islune-test"
$env:ISLUNE_TEST_S3_ACCESS_KEY = "islune-test-access"
$env:ISLUNE_TEST_S3_SECRET_KEY = "islune-test-secret-only"
cargo test -p islune minio_ --locked -- --ignored --nocapture
```

这三项测试使用独立临时数据库、内存凭据存储和随机对象前缀。它们不验证操作系统 keyring，也不接触应用的当前用户数据库。

| 测试函数                                                       | 覆盖场景                                                                                                                                                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minio_two_device_encrypted_sync_and_remote_backup_restore`    | PUT/GET/LIST/DELETE 连接检查；A→B 加密同步；原始恢复密钥导入；第三设备仅口令解锁；远端备份列举；恢复前安全快照；恢复旧快照后重新接收后续云端变更                                                                                      |
| `minio_offline_conflicts_deletion_and_replay_are_lossless`     | 双向数据传递；离线同记录并发保留双方版本和冲突；用户选择后跨设备传播；清空接收游标后的幂等重放；重复同步；删除与更新并发不静默复活，显式选择删除后收敛                                                                                |
| `minio_real_attachments_tampering_and_wrong_key_preserve_data` | 通过 CoreServices 导入、双向传输和读取实际附件；跨 4 MiB 分块与 SHA-256；相同内容的多个附件 ID 共用文件；损坏远端密文不覆盖本地有效文件；新设备拒绝损坏密文且不提交附件；修复后重试；同 Vault ID 的错误恢复密钥不能上传或消耗本地队列 |

2026-10-24 本机已验证官方固定源码构建、HTTP 健康检查、AWS Python SDK 建桶、重复启动复用、停止和重启，以及端口已有监听时拒绝启动。随后运行 `.\scripts\test-sync.ps1 -KeepRunning`，Windows x86_64 的 Rust test profile 三项真实集成全部通过：`3 passed; 0 failed; 0 ignored; 72 filtered out; finished in 14.41s`。src/main.rs 目标无匹配测试，正常返回成功。测试没有自动删除整套远端测试 Vault；专用测试 Bucket 的清理由测试环境维护者执行。

发布前还必须执行：错误 S3 凭据、断网/超时、上传成功但确认前退出、真实进程崩溃、LIST 暂时缺号、超过 1,000 对象分页、附件网络中断、旧克隆设备继续写入等故障注入场景。游标重放测试模拟接收检查点丢失，不等同于实际杀进程验收；密文损坏测试不等同于网络中断验收。备份损坏/错误密钥的本地单元测试与实际云服务验证也分别记录。

官方来源：[AWS endpoint 配置](https://docs.aws.amazon.com/sdk-for-rust/latest/dg/endpoints.html)、[SDK checksum 配置](https://docs.rs/aws-sdk-s3/latest/aws_sdk_s3/config/struct.Builder.html)、[七牛兼容 API](https://developer.qiniu.com/kodo/4087/compatible-s3-api)、[七牛服务域名/S3 空间名](https://developer.qiniu.com/kodo/4088/s3-access-domainname)、[rusqlite 在线备份](https://docs.rs/rusqlite/latest/rusqlite/backup/index.html)。
