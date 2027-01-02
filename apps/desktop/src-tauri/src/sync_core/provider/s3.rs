use super::{CoreError, CoreResult, StorageProvider};
use async_trait::async_trait;
use aws_sdk_s3::error::ProvideErrorMetadata;
use aws_sdk_s3::{
    Client,
    config::{Credentials, Region, RequestChecksumCalculation, ResponseChecksumValidation},
    operation::get_object::GetObjectOutput,
    primitives::ByteStream,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

pub(super) struct S3Provider {
    client: Client,
    bucket: String,
    bitiful: bool,
}

fn remote_error() -> CoreError {
    // Provider errors may echo signed URLs/headers. Never log their Debug output.
    CoreError::new(
        "S3_REQUEST_FAILED",
        "对象存储请求失败，请检查网络、端点、区域、空间名及凭据权限",
    )
}

async fn read_limited(mut output: GetObjectOutput, max_size: usize) -> CoreResult<Vec<u8>> {
    let too_large = || CoreError::new("OBJECT_TOO_LARGE", "远端对象超出大小限制");
    if output
        .content_length()
        .is_some_and(|size| size > max_size as i64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = output.body.try_next().await.map_err(|_| remote_error())? {
        if bytes.len().saturating_add(chunk.len()) > max_size {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct S3Config {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub path_style: bool,
}

impl Default for S3Config {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            region: "us-east-1".into(),
            bucket: String::new(),
            path_style: true,
        }
    }
}

impl S3Config {
    pub(super) fn validate(&self) -> CoreResult<()> {
        if self.region.is_empty() {
            return Err(CoreError::new("INVALID_SYNC_CONFIG", "请填写对象存储区域"));
        }
        if !self.endpoint.is_empty()
            && !(self.endpoint.starts_with("https://")
                || self.endpoint.starts_with("http://localhost:")
                || self.endpoint.starts_with("http://127.0.0.1:")
                || self.endpoint.starts_with("http://[::1]:"))
        {
            return Err(CoreError::new(
                "INSECURE_ENDPOINT",
                "远端存储必须使用 HTTPS，本机 MinIO 可使用 HTTP",
            ));
        }
        if self.endpoint.contains('@') || self.endpoint.contains('?') || self.endpoint.contains('#')
        {
            return Err(CoreError::new(
                "INVALID_ENDPOINT",
                "Endpoint 中不能包含凭据、查询参数或片段",
            ));
        }
        Ok(())
    }
}

impl S3Provider {
    #[cfg(test)]
    pub(super) async fn create_test_bucket(&self) -> CoreResult<()> {
        self.client
            .create_bucket()
            .bucket(&self.bucket)
            .send()
            .await
            .map_err(|_| remote_error())?;
        Ok(())
    }

    pub(super) async fn new(
        config: &S3Config,
        access_key: &str,
        secret_key: &str,
    ) -> CoreResult<Self> {
        let defaults = aws_config::defaults(aws_config::BehaviorVersion::latest());
        #[cfg(target_os = "android")]
        let defaults = {
            use aws_smithy_http_client::{
                Builder,
                tls::{Provider, rustls_provider::CryptoMode},
            };
            let http = Builder::new()
                .tls_provider(Provider::Rustls(CryptoMode::AwsLc))
                .tls_context(crate::android::network::tls()?)
                .build_https();
            defaults.http_client(http)
        };
        let shared = defaults
            .region(Region::new(config.region.clone()))
            .credentials_provider(Credentials::new(
                access_key,
                secret_key,
                None,
                None,
                "islune-system-keyring",
            ))
            .timeout_config(
                aws_config::timeout::TimeoutConfig::builder()
                    .connect_timeout(std::time::Duration::from_secs(10))
                    .read_timeout(std::time::Duration::from_secs(30))
                    .operation_timeout(std::time::Duration::from_secs(120))
                    .build(),
            )
            .load()
            .await;
        let mut builder = aws_sdk_s3::config::Builder::from(&shared)
            .force_path_style(config.path_style)
            .request_checksum_calculation(RequestChecksumCalculation::WhenRequired)
            .response_checksum_validation(ResponseChecksumValidation::WhenRequired);
        if !config.endpoint.is_empty() {
            builder = builder.endpoint_url(&config.endpoint);
        }
        Ok(Self {
            client: Client::from_conf(builder.build()),
            bucket: config.bucket.clone(),
            bitiful: config.endpoint.trim_end_matches('/') == "https://s3.bitiful.net",
        })
    }

    async fn list_keys(
        &self,
        prefix: &str,
        start: Option<&str>,
        delimiter: Option<&str>,
        limit: Option<i32>,
    ) -> CoreResult<Vec<String>> {
        let mut token: Option<String> = None;
        let mut keys = Vec::new();
        loop {
            let output = tokio::time::timeout(
                std::time::Duration::from_secs(60),
                self.client
                    .list_objects_v2()
                    .bucket(&self.bucket)
                    .prefix(prefix)
                    .set_start_after(
                        start
                            .filter(|start| !start.is_empty() && token.is_none())
                            .map(str::to_owned),
                    )
                    .set_delimiter(delimiter.map(str::to_owned))
                    .set_max_keys(limit)
                    .set_continuation_token(token.clone())
                    .send(),
            )
            .await
            .map_err(|_| remote_error())?
            .map_err(|_| remote_error())?;
            for object in output.contents() {
                if let Some(key) = object.key() {
                    keys.push(key.to_owned());
                }
            }
            keys.extend(
                output
                    .common_prefixes()
                    .iter()
                    .filter_map(|entry| entry.prefix().map(str::to_owned)),
            );
            if limit.is_some() || output.is_truncated() != Some(true) {
                break;
            }
            let next = output
                .next_continuation_token()
                .map(str::to_owned)
                .ok_or_else(remote_error)?;
            if token.as_ref() == Some(&next) {
                return Err(remote_error());
            }
            token = Some(next);
            if keys.len() > 2_000_000 {
                return Err(CoreError::new(
                    "VAULT_TOO_LARGE",
                    "同步对象数量过大，请导出备份后联系开发者",
                ));
            }
        }
        Ok(keys)
    }

    async fn upload_file(&self, key: &str, path: &Path, if_absent: bool) -> CoreResult<bool> {
        const PART_SIZE: usize = 8 * 1024 * 1024;
        let size = std::fs::metadata(path)?.len();
        if size <= PART_SIZE as u64 {
            let bytes = std::fs::read(path)?;
            return if if_absent {
                self.put_if_absent(key, bytes).await
            } else {
                self.put(key, bytes).await.map(|()| true)
            };
        }
        let created = self
            .client
            .create_multipart_upload()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|_| remote_error())?;
        let upload_id = created.upload_id().ok_or_else(remote_error)?.to_owned();
        let upload_result = async {
            let mut file = File::open(path)?;
            let mut parts = Vec::new();
            let mut part_number = 1;
            loop {
                let mut data = vec![0u8; PART_SIZE];
                let mut count = 0;
                while count < PART_SIZE {
                    let read = file.read(&mut data[count..])?;
                    if read == 0 {
                        break;
                    }
                    count += read;
                }
                if count == 0 {
                    break;
                }
                if part_number > 10_000 {
                    return Err(CoreError::new(
                        "ATTACHMENT_TOO_LARGE",
                        "附件超出单对象分片上限",
                    ));
                }
                data.truncate(count);
                let uploaded = self
                    .client
                    .upload_part()
                    .bucket(&self.bucket)
                    .key(key)
                    .upload_id(&upload_id)
                    .part_number(part_number)
                    .body(ByteStream::from(data))
                    .send()
                    .await
                    .map_err(|_| remote_error())?;
                parts.push(
                    aws_sdk_s3::types::CompletedPart::builder()
                        .part_number(part_number)
                        .e_tag(uploaded.e_tag().ok_or_else(remote_error)?)
                        .build(),
                );
                part_number += 1;
            }
            let completed = aws_sdk_s3::types::CompletedMultipartUpload::builder()
                .set_parts(Some(parts))
                .build();
            match self
                .client
                .complete_multipart_upload()
                .bucket(&self.bucket)
                .key(key)
                .upload_id(&upload_id)
                .multipart_upload(completed)
                .set_if_none_match(if_absent.then(|| "*".into()))
                .send()
                .await
            {
                Ok(_) => Ok(true),
                Err(error)
                    if if_absent
                        && error.as_service_error().is_some_and(|error| {
                            matches!(
                                error.code(),
                                Some("PreconditionFailed" | "ConditionalRequestConflict")
                            )
                        }) =>
                {
                    Ok(false)
                }
                Err(_) => Err(remote_error()),
            }
        }
        .await;
        if !matches!(upload_result, Ok(true)) {
            let _ = self
                .client
                .abort_multipart_upload()
                .bucket(&self.bucket)
                .key(key)
                .upload_id(&upload_id)
                .send()
                .await;
        }
        upload_result
    }
}

#[async_trait]
impl StorageProvider for S3Provider {
    async fn pairing_urls(
        &self,
        offer: &str,
        reply: &str,
        size: usize,
        ttl: std::time::Duration,
    ) -> CoreResult<(String, String)> {
        use aws_sdk_s3::presigning::PresigningConfig;
        let lifetime = || PresigningConfig::expires_in(ttl).map_err(|_| remote_error());
        let get = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(offer)
            .presigned(lifetime()?)
            .await
            .map_err(|_| remote_error())?;
        let bitiful = self.bitiful;
        let put = self
            .client
            .put_object()
            .bucket(&self.bucket)
            .key(reply)
            .content_length(size as i64)
            .customize()
            .map_request(move |mut request| {
                // S4 counts successful PUTs. Leave room for an ambiguous network
                // failure and a cancellation. GET polling must remain retryable.
                if bitiful {
                    let uri = request.uri();
                    let separator = if uri.contains('?') { '&' } else { '?' };
                    request
                        .set_uri(format!("{uri}{separator}x-bitiful-max-requests=4"))
                        .map_err(|_| std::io::Error::other("invalid pairing URI"))?;
                }
                Ok::<_, std::io::Error>(request)
            })
            .presigned(lifetime()?)
            .await
            .map_err(|_| remote_error())?;
        Ok((get.uri().to_owned(), put.uri().to_owned()))
    }

    async fn get_if_changed(
        &self,
        key: &str,
        etag: Option<String>,
        max_size: usize,
    ) -> CoreResult<Option<(String, Vec<u8>)>> {
        let output = match self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .set_if_none_match(etag)
            .send()
            .await
        {
            Ok(output) => output,
            Err(error)
                if error
                    .raw_response()
                    .is_some_and(|r| r.status().as_u16() == 304) =>
            {
                return Ok(None);
            }
            Err(_) => return Err(remote_error()),
        };
        let etag = output.e_tag().ok_or_else(remote_error)?.to_owned();
        let bytes = read_limited(output, max_size).await?;
        Ok(Some((etag, bytes)))
    }

    async fn get_optional(&self, key: &str, max_size: usize) -> CoreResult<Option<Vec<u8>>> {
        let response = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await;
        let output = match response {
            Ok(value) => value,
            Err(error)
                if error.as_service_error().is_some_and(|e| {
                    e.code() == Some("NoSuchKey") || e.code() == Some("NotFound")
                }) =>
            {
                return Ok(None);
            }
            Err(_) => return Err(remote_error()),
        };
        read_limited(output, max_size).await.map(Some)
    }

    async fn put_if_version(
        &self,
        key: &str,
        expected: Option<&str>,
        bytes: Vec<u8>,
    ) -> CoreResult<Option<String>> {
        let put = self
            .client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .body(ByteStream::from(bytes));
        let put = match expected {
            Some(etag) => put.if_match(etag),
            None => put.if_none_match("*"),
        };
        match put.send().await {
            Ok(output) => output
                .e_tag()
                .map(str::to_owned)
                .map(Some)
                .ok_or_else(remote_error),
            Err(error)
                if error
                    .raw_response()
                    .is_some_and(|r| matches!(r.status().as_u16(), 409 | 412)) =>
            {
                Ok(None)
            }
            Err(_) => Err(remote_error()),
        }
    }

    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> CoreResult<bool> {
        match self
            .client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .if_none_match("*")
            .body(ByteStream::from(bytes))
            .send()
            .await
        {
            Ok(_) => Ok(true),
            Err(error)
                if error.as_service_error().is_some_and(|e| {
                    e.code() == Some("PreconditionFailed")
                        || e.code() == Some("ConditionalRequestConflict")
                }) =>
            {
                Ok(false)
            }
            Err(_) => Err(CoreError::new(
                "CONDITIONAL_CREATE_UNAVAILABLE",
                "存储服务无法完成条件创建，请检查权限或使用支持条件写入的存储服务",
            )),
        }
    }

    async fn put(&self, key: &str, bytes: Vec<u8>) -> CoreResult<()> {
        tokio::time::timeout(
            std::time::Duration::from_secs(90),
            self.client
                .put_object()
                .bucket(&self.bucket)
                .key(key)
                .body(ByteStream::from(bytes))
                .send(),
        )
        .await
        .map_err(|_| remote_error())?
        .map_err(|_| remote_error())?;
        Ok(())
    }

    async fn get(&self, key: &str, max_size: usize) -> CoreResult<Vec<u8>> {
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(90),
            self.client
                .get_object()
                .bucket(&self.bucket)
                .key(key)
                .send(),
        )
        .await
        .map_err(|_| remote_error())?
        .map_err(|_| remote_error())?;
        read_limited(output, max_size).await
    }

    async fn list(&self, prefix: &str) -> CoreResult<Vec<String>> {
        self.list_keys(prefix, None, None, None).await
    }

    async fn list_after(&self, prefix: &str, start: &str) -> CoreResult<Vec<String>> {
        self.list_keys(prefix, Some(start), None, None).await
    }

    async fn directories(&self, prefix: &str) -> CoreResult<Vec<String>> {
        self.list_keys(prefix, None, Some("/"), None).await
    }

    async fn list_range(&self, prefix: &str, start: &str, limit: i32) -> CoreResult<Vec<String>> {
        self.list_keys(prefix, Some(start), None, Some(limit)).await
    }

    async fn delete(&self, key: &str) -> CoreResult<()> {
        self.client
            .delete_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|_| remote_error())?;
        Ok(())
    }

    async fn put_file(&self, key: &str, path: &Path) -> CoreResult<()> {
        self.upload_file(key, path, false).await.map(|_| ())
    }

    async fn put_file_if_absent(&self, key: &str, path: &Path) -> CoreResult<bool> {
        self.upload_file(key, path, true).await
    }

    async fn last_modified(&self, key: &str) -> CoreResult<i64> {
        let object = self
            .client
            .head_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|_| remote_error())?;
        Ok(object.last_modified().ok_or_else(remote_error)?.secs())
    }

    async fn get_file(&self, key: &str, path: &Path) -> CoreResult<()> {
        let mut output = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|_| remote_error())?;
        let mut file = File::create(path)?;
        let mut size = 0u64;
        while let Some(chunk) = output.body.try_next().await.map_err(|_| remote_error())? {
            size += chunk.len() as u64;
            if size > 80 * 1024 * 1024 * 1024u64 {
                return Err(CoreError::new("OBJECT_TOO_LARGE", "远端备份超出允许大小"));
            }
            file.write_all(&chunk)?;
        }
        file.sync_all()?;
        Ok(())
    }
}
