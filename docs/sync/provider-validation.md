# Provider 兼容性与验证矩阵

记录日期：2026-10-24。下表严格区分“已写适配代码”“官方文档支持”与“本机实际执行”。未连接云账号，不声称已通过 AWS/七牛兼容性测试。

| 服务/能力                     | 适配代码                                                       | 资料核对                                           | 实际网络验证                                               |
| ----------------------------- | -------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| AWS S3 PUT/GET/LIST v2/DELETE | 已实现 AWS Rust SDK 1.x 调用、分页、超时、重试委托 SDK         | 已核对官方 SDK endpoint 与 checksum API            | 未执行，无账号凭据                                         |
| AWS S3 大备份 multipart       | 已实现 8 MiB 分片、完成和失败 abort                            | AWS SDK 对应 builder 已核对本地下载源码            | 未执行                                                     |
| MinIO path-style              | 已实现 loopback HTTP/自定义 endpoint/region                    | 使用 S3 基础 API，不依赖 AWS 专属版本控制          | 未启动本地 MinIO；真实集成测试已编写，默认 ignored         |
| 七牛 Kodo S3                  | 已实现自定义 endpoint、区域与 path/virtual-host 配置           | 已核对官方兼容 API、区域域名和 S3 空间名要求       | 未执行，无七牛测试账号                                     |
| 其他 S3 兼容服务              | 通用配置与基础调用已实现                                       | 未逐家核对，不能据此宣称均兼容                     | 未执行                                                     |
| 恢复口令 envelope 首次发布    | 已实现条件写探测、If-None-Match:*、已有身份校验、读回验证      | AWS SDK builder 提供该字段；七牛等服务不能假定支持 | 未执行；不支持时明确报错，不覆盖已有 envelope              |
| 错误凭据/网络中断             | 返回脱敏错误，上传状态延后确认，本地待同步数据保留             | 代码路径已审查                                     | 故障注入网络测试尚未执行                                   |
| 客户端加密/恢复密钥           | XChaCha20-Poly1305、Argon2id 与绑定 AAD 已实现；单元测试已编写 | RustCrypto 官方 API 已核对                         | Rust 测试尚未执行，缺少 MSVC link.exe                      |
| 系统 keyring                  | 按 Windows/macOS/Linux 配置原生安全存储后端                    | 使用 keyring 3 API，不提供明文降级                 | 当前未写入真实操作系统凭据，尚未运行验证                   |
| 本地 Online Backup 与恢复     | 已实现在线快照、分块加密归档、安全备份和设备重置；测试已编写   | rusqlite backup/SQLite 官方资料已核对              | Rust 测试尚未执行，缺少 MSVC link.exe                      |
| Core 静态 SQL                 | 从 sync/services 源码提取并在 SQLite 当前 Schema 上编译        | 60 条语句的列名/SQL/参数已核对                     | Python SQLite EXPLAIN 60/60 通过；这不是 Rust 集成测试通过 |

## 真实集成测试入口

先安装项目要求的 MSVC 工具链并启动本地 MinIO，创建专用测试 Bucket，再在当前终端配置：

```powershell
$env:ISLUNE_TEST_S3_ENDPOINT = "http://127.0.0.1:9000"
$env:ISLUNE_TEST_S3_BUCKET = "islune-tests"
$env:ISLUNE_TEST_S3_ACCESS_KEY = "<local-test-key>"
$env:ISLUNE_TEST_S3_SECRET_KEY = "<local-test-secret>"
cargo test -p islune minio_two_device_encrypted_sync_and_remote_backup_restore -- --ignored --nocapture
```

该测试使用独立临时数据库和唯一对象路径，运行 PUT/GET/LIST/DELETE 连接检查、双设备加密增量交换、原始恢复密钥导入、第三设备仅口令解锁、远端备份列举与恢复。测试没有自动删除整套远端测试 Vault；专用测试 Bucket 的清理由测试环境维护者执行。

发布前还必须执行：错误凭据、断网/超时、上传成功但确认前退出、LIST 暂时缺号、超过 1,000 对象分页、附件中断/损坏、并发冲突、旧设备恢复、错误密钥和备份损坏等故障注入场景。测试文件存在不代表这些场景已在当前机器验证。

官方来源：[AWS endpoint 配置](https://docs.aws.amazon.com/sdk-for-rust/latest/dg/endpoints.html)、[SDK checksum 配置](https://docs.rs/aws-sdk-s3/latest/aws_sdk_s3/config/struct.Builder.html)、[七牛兼容 API](https://developer.qiniu.com/kodo/4087/compatible-s3-api)、[七牛服务域名/S3 空间名](https://developer.qiniu.com/kodo/4088/s3-access-domainname)、[rusqlite 在线备份](https://docs.rs/rusqlite/latest/rusqlite/backup/index.html)。
