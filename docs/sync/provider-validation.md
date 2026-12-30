# Provider 兼容性与验证矩阵

下表记录适配范围和实测环境。桌面端的厂商预设仅用于填写连接参数，公有云服务尚未使用真实账户进行同步实测。

| 服务/能力                     | 适配代码                                                       | 资料核对                                                                      | 实际网络验证                                                                        |
| ----------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| AWS S3 PUT/GET/LIST v2/DELETE | 已实现 AWS Rust SDK 1.x 调用、分页、超时、重试委托 SDK         | 已核对官方 SDK endpoint 与 checksum API                                       | 未执行，无账号凭据                                                                  |
| AWS S3 大备份 multipart       | 已实现 8 MiB 分片、完成和失败 abort                            | AWS SDK 对应 builder 已核对本地下载源码                                       | 未执行                                                                              |
| MinIO path-style              | 已实现 loopback HTTP/自定义 endpoint/region                    | 固定版本的 MinIO 支持 ListObjectsV2 的 delimiter、StartAfter 和 ETag 条件 GET | 31 项 Rust 集成测试通过，含主源切换、凭据隔离和云端秘钥备份                         |
| 七牛 Kodo S3                  | 已实现自定义 endpoint、区域与 path/virtual-host 配置           | 已核对官方兼容 API、区域域名和 S3 空间名要求                                  | 未执行，无七牛测试账号                                                              |
| 其他 S3 兼容服务              | 通用配置与基础调用已实现                                       | 厂商预设的连接参数见下表，具体 API 兼容性需单独验证                           | 未执行                                                                              |
| 加密根秘钥首次备份            | 已实现条件写探测、If-None-Match:*、已有身份校验、读回验证      | AWS SDK builder 提供该字段；七牛等服务不能假定支持                            | 本机 MinIO 条件写、首次发布和第三设备使用保护口令解锁同步通过；其他 Provider 未测   |
| 错误凭据/网络中断             | 返回脱敏错误，上传状态延后确认，本地待同步数据保留             | 代码路径已审查                                                                | MinIO 错误凭据脱敏拒绝、不可达端点队列保留及重连、PUT 成功回包丢失后的 SDK 重试通过 |
| 客户端加密/根秘钥             | XChaCha20-Poly1305、Argon2id 与绑定 AAD 已实现；单元测试已编写 | RustCrypto 官方 API 已核对                                                    | 本机 MinIO 加密交换、恢复、损坏密文拒绝与错误密钥禁止上传通过                       |
| 系统 keyring                  | 按 Windows/macOS/Linux 配置原生安全存储后端                    | 使用 keyring 3 API，不提供明文降级                                            | 本文件 MinIO 测试使用内存 Store；系统 keyring 的桌面验收结果见 PROGRESS.md          |
| 本地 Online Backup 与恢复     | 已实现在线快照、分块加密归档、安全备份和设备重置；测试已编写   | rusqlite backup/SQLite 官方资料已核对                                         | MinIO 远端快照、安全备份、替换当前数据及重接后续云变更通过                          |
| Core 静态 SQL                 | 此前从同步与服务源码提取并在当时的 SQLite Schema 上编译        | 60 条语句的列名/SQL/参数已核对                                                | Python SQLite EXPLAIN 60/60 通过；这不是 Rust 集成测试通过                          |

## 桌面端厂商预设

[预设表](../../apps/desktop/src/pages/settings/storage-providers.ts) 使用公网 S3 API 端点。下表的 `{region}` 指存储桶所在区域，默认采用虚拟主机式寻址。新增区域时请核对厂商的 S3 专用域名、HTTPS 支持和签名区域。首次同步和保护口令功能仍需通过客户端验证。

| 厂商与官方资料                                                                                                                                                         | 连接参数                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [缤纷云 S4](https://docs.bitiful.com/developer/s3/compatibility)                                                                                                       | `s3.bitiful.net`，固定区域 `cn-east-1`，使用子账户密钥                                        |
| [七牛云 Kodo](https://developer.qiniu.com/products/kodo/development-guidelines/aws-s3-compatible/0-s3-access-domainname)                                               | `s3.{region}.qiniucs.com`，使用 S3 空间名                                                     |
| [阿里云 OSS](https://help.aliyun.com/zh/oss/developer-reference/use-aws-sdks-to-access-oss) · [地域](https://help.aliyun.com/zh/oss/user-guide/regions-and-endpoints)  | `s3.oss-{region}.aliyuncs.com`                                                                |
| [腾讯云 COS](https://cloud.tencent.com/document/product/436/41284) · [地域](https://cloud.tencent.com/document/product/436/6224)                                       | `cos.{region}.myqcloud.com`，桶名包含 APPID                                                   |
| [火山引擎 TOS](https://docs.volcengine.com/docs/torch-object-storage/regions-and-endpoints?lang=zh)                                                                    | `tos-s3-{region}.volces.com`                                                                  |
| [百度智能云 BOS](https://cloud.baidu.com/doc/BOS/s/xjwvyq9l4)                                                                                                          | `s3.{region}.bcebos.com`，仅列出支持 HTTPS 的区域                                             |
| [Amazon S3](https://docs.aws.amazon.com/general/latest/gr/s3.html)                                                                                                     | 不覆盖 SDK 根据区域选择的端点                                                                 |
| [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/) · [辖区端点](https://developers.cloudflare.com/r2/reference/data-location/)                          | `{accountId}.r2.cloudflarestorage.com`，区域 `auto`，路径式寻址。受辖区限制的桶使用自定义配置 |
| [Backblaze B2](https://www.backblaze.com/docs/cloud-storage-call-the-s3-compatible-api)                                                                                | `s3.{region}.backblazeb2.com`，使用 keyID 和 applicationKey                                   |
| [Wasabi](https://docs.wasabi.com/docs/service-urls-for-wasabis-storage-regions)                                                                                        | `s3.{region}.wasabisys.com`                                                                   |
| [DigitalOcean Spaces](https://docs.digitalocean.com/products/spaces/reference/aws-sdks/) · [地域](https://docs.digitalocean.com/products/spaces/details/availability/) | `{datacenter}.digitaloceanspaces.com`，签名区域设为 `us-east-1`                               |
| [MinIO](https://docs.min.io/aistor/administration/objects-and-versioning/) 及自定义 S3                                                                                 | 端点由用户指定，默认 `us-east-1` 和路径式寻址，可修改                                         |

## 真实集成测试入口

Windows 提供隔离测试脚本，在已安装 MSVC、Windows SDK 和 Python 的开发终端执行：

```powershell
# 下载并校验工具、构建固定 MinIO 源码、启动、创建 Bucket、运行 Rust 集成测试，最后停止服务。
.\scripts\test-sync.ps1

# Windows 保留了默认端口时，可改用其他相邻的两个空闲端口。
.\scripts\test-sync.ps1 -Port 13111

# 已按 DEVELOPMENT.md 配置原生驱动时，可直接测试主程序到 MinIO 的完整调用。
pnpm build:desktop --debug --no-bundle
.\scripts\test-sync.ps1 -Action Native -Port 13111

# 也可以分开执行，便于复用服务与检查日志。
.\scripts\test-sync.ps1 -Action Prepare
.\scripts\test-sync.ps1 -Action Start
.\scripts\test-sync.ps1 -Action Stop
```

脚本从 [Go 官方下载元数据](https://go.dev/dl/?mode=json&include=all) 获取并验证 `go1.24.2.windows-amd64.zip` 的 SHA-256（`29c553aabee0743e2ffa3e9fa0cda00ef3b3cc4ff0bc92007f31f80fd69892e1`），从 [MinIO 官方仓库固定提交](https://github.com/minio/minio/tree/0d7408fc9969caf07de6a8c3a84f9fbb10a6739e) 构建服务；Go 的依赖使用该提交的 `go.mod` / `go.sum`。便携工具、Go 缓存与 Python 虚拟环境只写入 `.tools`，不修改系统 PATH 或系统 Python。首次构建需要网络和较长时间。

MinIO 仅监听 loopback 的 `127.0.0.1:9000` / `127.0.0.1:9001`（MinIO 还可能监听 `::1:9000`），使用公开的专用测试凭据 `islune-test-access` / `islune-test-secret-only` 和 Bucket `islune-test`。数据、日志与进程记录位于 `.test-runtime/minio`，这两个目录均由 `.gitignore` 排除。启动前检查端口；停止前核对进程路径与启动时间，不终止端口上已有的其他服务，也不删除测试数据。脚本结束后恢复当前进程原有环境变量。

指定 `-Port N` 后，API 监听本机端口 N，控制台使用 N+1，测试目录为 `.test-runtime/minio-N`。启动和停止同一实例时请传入相同的端口。

`-Action Native` 为每次测试创建独立的空桶，运行 [Windows 原生命令用例](../../tests/e2e/native/sync-core.e2e.mjs)。用例使用私有测试工作区，验证旧配置、协议分派、冲突处理、首次同步、根秘钥导入导出、云端秘钥备份开关、保护口令验证、修改、删除、备份与恢复，以及系统链接唤起、二维码展示、双端核对码和一次性授权。测试结束时移除测试工作区的主源凭据。默认的 `Run` 操作只运行 Rust 集成测试。

若复用默认端口已启动的测试服务，在当前终端配置：

```powershell
$env:ISLUNE_TEST_S3_ENDPOINT = "http://127.0.0.1:9000"
$env:ISLUNE_TEST_S3_BUCKET = "islune-test"
$env:ISLUNE_TEST_S3_ACCESS_KEY = "islune-test-access"
$env:ISLUNE_TEST_S3_SECRET_KEY = "islune-test-secret-only"
cargo test -p islune minio_ --locked -- --ignored --nocapture
```

这些测试使用独立临时数据库、内存凭据和随机对象前缀。桌面端使用系统凭据库的手测步骤见 [同步用户指南](../user-guide/sync.md#在-windows-本地验证对象存储)。

| 测试函数                                                                         | 覆盖场景                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minio_pairing_authorizes_one_device_and_bootstraps_a_fresh_workspace`           | 私有桶一次性配对，拒绝替换接收者，公开链接不能直接获得凭据。新库使用源设备根秘钥，保留独立的设备身份，重启后走首次同步                                                                                                              |
| `minio_pairing_revocation_errors_and_retries_never_replace_local_data`           | 双向取消，远端根秘钥校验失败后沿用当前会话重试，只清理过期配对对象                                                                                                                                                                  |
| `minio_pairing_migrates_only_after_the_local_choice_and_retains_both_originals`  | 已有数据时等待用户选择，验证合并和舍弃路径，模拟迁移中断并从保留的原库重试                                                                                                                                                          |
| `minio_pairing_flushes_enabled_changes_and_refuses_a_changed_source`             | 源设备只在启用自动同步时发布待传改动，主源变化后旧邀请不能授权                                                                                                                                                                      |
| `minio_only_the_selected_source_receives_sync_and_backups`                       | 切换主源后不沿用旧凭据，仅向新主源写入同步日志和云备份，原主源对象集合不变                                                                                                                                                          |
| `minio_root_key_backup_switch_controls_manual_scheduled_and_verification_writes` | 验证时设置保护口令、手动同步和定时任务遵守云端秘钥备份开关，关闭后数据库备份仍正常。重新开启时校验加密副本，不覆盖其他保护口令生成的备份                                                                                            |
| `minio_passphrase_change_and_removal_reject_stale_devices_and_keep_the_root`     | 验证口令修改与删除使用版本条件写入。旧验证结果不能删除新副本，旧设备不会自动重新上传。重新设置口令后，其他设备可以获取同一根秘钥。                                                                                                  |
| `minio_two_device_encrypted_sync_and_remote_backup_restore`                      | PUT/GET/LIST/DELETE 连接检查；A→B 加密同步；根秘钥导入；第三设备使用保护口令解锁；远端备份列举；恢复前安全快照；恢复旧快照后重新接收后续云端变更                                                                                    |
| `minio_offline_conflicts_deletion_and_replay_are_lossless`                       | 双向数据传递；离线同记录并发保留双方版本和冲突；用户选择后跨设备传播；清空接收游标后的幂等重放；重复同步；删除与更新并发不静默复活，显式选择删除后收敛                                                                              |
| `minio_real_attachments_tampering_and_wrong_key_preserve_data`                   | 通过 CoreServices 导入、双向传输和读取实际附件；跨 4 MiB 分块与 SHA-256；相同内容的多个附件 ID 共用文件；损坏远端密文不覆盖本地有效文件；新设备拒绝损坏密文且不提交附件；修复后重试；同 Vault ID 的错误根秘钥不能上传或消耗本地队列 |
| `minio_provider_lists_more_than_one_thousand_objects_without_loss`               | 16 并发批次真实写入 1,017 个对象；实际 S3 ListObjectsV2 跨越 1,000 项分页；完整集合无丢失或重复；分页边界对象内容正确；同级其他前缀对象不混入                                                                                       |
| `minio_credentials_and_offline_endpoint_preserve_queue_until_reconnected`        | 错误 S3 凭据被拒绝且错误脱敏；本地队列操作 ID 和远端对象集合保持不变；真实不可达 loopback 端点下继续本地修改；恢复原端点和凭据后双设备收敛；重复同步不增加日志                                                                      |
| `minio_dropped_successful_put_ack_is_retried_idempotently`                       | 受控 loopback TCP 代理原样转发签名请求，在真实 MinIO 已接受 PUT 并返回成功后丢弃第一次成功响应；SDK 自动重试及再次重发后，远端仍只有一个对象且字节一致                                                                              |
| `minio_archived_changes_reconstruct_a_fresh_device`                              | 32 个连续散件替换为单个加密归档，旧本地日志舍弃过期行快照，新设备从归档和散件补齐数据，重复同步没有新增下载                                                                                                                         |
| `minio_corrupt_change_does_not_block_the_next_record`                            | 变更密文损坏时同设备之后的独立记录仍能应用，修复对象后补齐游标                                                                                                                                                                      |
| `minio_deleted_attachment_reclaims_only_the_last_owner_bytes`                    | 部分所有者删除时保留共享文件，最后一个删除后回收设备文件和远端分块，新设备不会重新下载已删除附件                                                                                                                                    |
| `minio_legacy_attachment_migrates_and_later_reclaims_its_chunks`                 | 读取旧版清单和分块，将删除发布到新版目录，回收旧版分块                                                                                                                                                                              |

运行 `scripts/test-sync.ps1`，31 项通过，脚本自动停止隔离 MinIO。新增协议路径已在该环境验证，实际云端供应商仍待分别验证。

早期测试覆盖了官方固定源码构建、HTTP 健康检查、AWS Python SDK 建桶、重复启动复用、停止和重启，以及端口已有监听时拒绝启动。随后运行 `.\scripts\test-sync.ps1 -KeepRunning`，Windows x86_64 的 Rust test profile 三项真实集成全部通过：`3 passed; 0 failed; 0 ignored; 72 filtered out; finished in 14.41s`。src/main.rs 目标无匹配测试，正常返回成功。测试没有自动删除整套远端测试 Vault；专用测试 Bucket 的清理由测试环境维护者执行。

同日，在 FTS rowid 优化及后续 Core 集成之后，运行 `.\scripts\test-sync.ps1` 验证当前代码的全部六项：`6 passed; 0 failed; 0 ignored; 89 filtered out; finished in 13.24s`。三个新用例和原三个用例均实际通过，main 目标无匹配测试正常返回。脚本自动停止隔离 MinIO，测试 TCP 代理的线程和临时监听也已结束。新增用例没有增加生产故障开关或修改 Provider 接口。

PUT 确认丢失测试针对真实 Provider/SDK 网络重试：代理仅监听临时 loopback 端口并仅转发到 loopback，保留签名请求原字节，丢弃一次已经成功的服务器回包。它没有终止 Core 进程。不可达端点测试使用关闭的临时本机端口，覆盖连接拒绝和重连；它没有覆盖持续黑洞连接的长时间超时。

仍需分别执行：长时间网络超时、上传成功但 Core 确认落盘前被终止、真实进程崩溃、LIST 暂时缺号、附件传输中途断网、旧克隆设备继续写入等场景。游标重放测试模拟接收检查点丢失，密文损坏测试验证认证拒绝，两者均不能替代真实杀进程或附件传输中断验收。真实 AWS、七牛及其他云端服务的验证仍需各自测试账号和结果记录。

官方来源：[AWS endpoint 配置](https://docs.aws.amazon.com/sdk-for-rust/latest/dg/endpoints.html)、[SDK checksum 配置](https://docs.rs/aws-sdk-s3/latest/aws_sdk_s3/config/struct.Builder.html)、[七牛兼容 API](https://developer.qiniu.com/kodo/4087/compatible-s3-api)、[七牛服务域名/S3 空间名](https://developer.qiniu.com/kodo/4088/s3-access-domainname)、[rusqlite 在线备份](https://docs.rs/rusqlite/latest/rusqlite/backup/index.html)。
