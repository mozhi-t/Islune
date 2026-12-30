use super::{
    Database, configure_minio, create_note, minio_config, minio_pair, minio_request, note_record,
    runtime, sync_log_count, vault_prefix, workspace,
};
use serde_json::json;
use std::{
    collections::BTreeSet,
    io::{self, BufRead, BufReader, Read, Write},
    net::{Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

fn queued_operations(database: &Database) -> Vec<String> {
    database
        .pending_sync_changes()
        .unwrap()
        .into_iter()
        .map(|change| change.operation_id)
        .collect()
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_provider_lists_more_than_one_thousand_objects_without_loss() {
    runtime(async {
        let (_directory, _database, service) = workspace();
        let config = configure_minio(&service, minio_config(&service)).await;
        let provider = Arc::new(service.primary_provider(&config).await.unwrap());
        let prefix = format!("{}/pagination/", vault_prefix(&config));
        const OBJECTS: usize = 1_017;
        const CONCURRENT: usize = 16;
        let expected: BTreeSet<String> = (0..OBJECTS)
            .map(|index| format!("{prefix}object-{index:04}.bin"))
            .collect();
        // Bounded batches exercise real PUTs without creating 1,000 simultaneous requests.
        for batch_start in (0..OBJECTS).step_by(CONCURRENT) {
            let mut requests = tokio::task::JoinSet::new();
            for index in batch_start..(batch_start + CONCURRENT).min(OBJECTS) {
                let provider = provider.clone();
                let object = format!("{prefix}object-{index:04}.bin");
                requests.spawn(async move {
                    provider
                        .put(&object, format!("pagination-body-{index:04}").into_bytes())
                        .await
                        .unwrap();
                });
            }
            while let Some(request) = requests.join_next().await {
                request.unwrap();
            }
        }
        provider
            .put(
                &format!(
                    "{}/pagination-sibling/not-in-prefix.bin",
                    vault_prefix(&config)
                ),
                b"must not appear".to_vec(),
            )
            .await
            .unwrap();
        // MinIO's S3 ListObjectsV2 pages are capped at 1,000 keys. More than that must
        // reach S3Provider's continuation-token branch, not a mocked paginated result.
        let listed = provider.list(&prefix).await.unwrap();
        assert_eq!(listed.len(), OBJECTS);
        assert_eq!(listed.into_iter().collect::<BTreeSet<_>>(), expected);
        for index in [0, 999, 1_000, OBJECTS - 1] {
            let object = format!("{prefix}object-{index:04}.bin");
            assert_eq!(
                provider.get(&object, 1_024).await.unwrap(),
                format!("pagination-body-{index:04}").as_bytes()
            );
        }
    });
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_credentials_and_offline_endpoint_preserve_queue_until_reconnected() {
    runtime(async {
        let ((_one, a, service_a), (_two, b, service_b), config) = minio_pair().await;
        create_note(&a, "online baseline");
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        let last_sync_at = service_a.status().unwrap().last_sync_at;
        a.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n1"},"values":{"title":"queued before credential failure"}}),
        )
        .unwrap();
        let original_queue = queued_operations(&a);
        assert!(!original_queue.is_empty());
        let provider = service_b.primary_provider(&config).await.unwrap();
        let prefix = format!("{}/", vault_prefix(&config));
        let remote_before = provider.list(&prefix).await.unwrap();
        let wrong_access = format!("islune-invalid-{}", uuid::Uuid::new_v4());
        let wrong_secret = "invalid-local-test-secret-only";
        service_a
            .secrets
            .set(
                &format!("s3-credentials:{}", config.vault_id),
                &json!({"access_key": wrong_access, "secret_key": wrong_secret}).to_string(),
            )
            .unwrap();
        let failure = service_a.sync_now().await.unwrap_err();
        assert_eq!(failure.code, "S3_REQUEST_FAILED");
        let failed = service_a.status().unwrap();
        assert_eq!(failed.last_sync_at, last_sync_at);
        assert_eq!(failed.phase, "error");
        assert!(failed.error.is_some());
        assert!(!failure.message.contains(&wrong_access));
        assert!(!failure.message.contains(wrong_secret));
        assert_eq!(queued_operations(&a), original_queue);
        assert_eq!(provider.list(&prefix).await.unwrap(), remote_before);
        assert_eq!(
            note_record(&a, "n1")["title"],
            "queued before credential failure"
        );

        // Reserve an ephemeral loopback port, close the listener, and verify refusal before
        // using that endpoint. The real SDK receives a connection error; no server is killed.
        let reservation = TcpListener::bind("127.0.0.1:0").unwrap();
        let unavailable = reservation.local_addr().unwrap();
        drop(reservation);
        assert!(TcpStream::connect_timeout(&unavailable, Duration::from_millis(250)).is_err());
        let mut offline = config.clone();
        offline.s3_mut().endpoint = format!("http://{unavailable}");
        service_a.configure(minio_request(offline)).unwrap();
        let failure = service_a.test_connection().await.unwrap_err();
        assert_eq!(failure.code, "S3_REQUEST_FAILED");
        assert_eq!(queued_operations(&a), original_queue);
        assert_eq!(provider.list(&prefix).await.unwrap(), remote_before);
        a.dispatch(
            "org.example.library",
            "update",
            json!({"table":"documents","where":{"id":"n1"},"values":{"title":"latest local edit while offline"}}),
        )
        .unwrap();
        let extended_queue = queued_operations(&a);
        assert!(extended_queue.len() > original_queue.len());
        assert_eq!(&extended_queue[..original_queue.len()], original_queue);
        b.dispatch(
            "org.example.library",
            "insert",
            json!({"table":"documents","values":{"id":"device-b-online","title":"B remained online"}}),
        )
        .unwrap();
        service_b.sync_now().await.unwrap();
        assert_eq!(note_record(&b, "n1")["title"], "online baseline");

        configure_minio(&service_a, config).await;
        service_a.sync_now().await.unwrap();
        service_b.sync_now().await.unwrap();
        for database in [&a, &b] {
            assert_eq!(
                note_record(database, "n1")["title"],
                "latest local edit while offline"
            );
            assert_eq!(
                note_record(database, "device-b-online")["title"],
                "B remained online"
            );
            assert!(queued_operations(database).is_empty());
            assert!(
                database
                    .sync_conflicts()
                    .unwrap()
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
        }
        let counts = (sync_log_count(&a), sync_log_count(&b));
        assert_eq!(service_a.sync_now().await.unwrap().uploaded, 0);
        assert_eq!(service_b.sync_now().await.unwrap().uploaded, 0);
        assert_eq!((sync_log_count(&a), sync_log_count(&b)), counts);
    });
}

/// A narrow test-only TCP proxy for PUTs. It preserves request bytes and signatures, lets
/// MinIO acknowledge a successful upload, then discards exactly one success response.
/// Later attempts are forwarded normally. No production API or fault switch is involved.
struct DropPutAcknowledgement {
    address: SocketAddr,
    stop: Arc<AtomicBool>,
    attempts: Arc<AtomicUsize>,
    dropped: Arc<AtomicUsize>,
    listener: Option<JoinHandle<io::Result<()>>>,
}

impl DropPutAcknowledgement {
    fn start(upstream: SocketAddr) -> io::Result<Self> {
        if !upstream.ip().is_loopback() {
            return Err(io::Error::other("The test proxy only forwards to loopback"));
        }
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let address = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let stop = Arc::new(AtomicBool::new(false));
        let attempts = Arc::new(AtomicUsize::new(0));
        let dropped = Arc::new(AtomicUsize::new(0));
        let should_drop = Arc::new(AtomicBool::new(true));
        let thread_stop = stop.clone();
        let thread_attempts = attempts.clone();
        let thread_dropped = dropped.clone();
        let listener = thread::spawn(move || {
            let mut workers = Vec::new();
            let mut failure = None;
            while !thread_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((client, peer)) => {
                        if !peer.ip().is_loopback()
                            || thread_attempts.fetch_add(1, Ordering::SeqCst) >= 16
                        {
                            failure = Some(io::Error::other("Unexpected test-proxy connection"));
                            break;
                        }
                        let should_drop = should_drop.clone();
                        let dropped = thread_dropped.clone();
                        workers.push(thread::spawn(move || {
                            forward_put(client, upstream, &should_drop, &dropped)
                        }));
                    }
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => {
                        failure = Some(error);
                        break;
                    }
                }
            }
            for worker in workers {
                let result = worker
                    .join()
                    .map_err(|_| io::Error::other("The loopback PUT worker panicked"))?;
                if let Err(error) = result {
                    failure.get_or_insert(error);
                }
            }
            match failure {
                Some(error) => Err(error),
                None => Ok(()),
            }
        });
        Ok(Self {
            address,
            stop,
            attempts,
            dropped,
            listener: Some(listener),
        })
    }

    fn finish(&mut self) -> io::Result<(usize, usize)> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(listener) = self.listener.take() {
            listener
                .join()
                .map_err(|_| io::Error::other("The loopback PUT listener panicked"))??;
        }
        Ok((
            self.attempts.load(Ordering::SeqCst),
            self.dropped.load(Ordering::SeqCst),
        ))
    }
}

impl Drop for DropPutAcknowledgement {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

fn response_headers(reader: &mut impl BufRead) -> io::Result<Vec<u8>> {
    let mut headers = Vec::new();
    loop {
        let mut line = Vec::new();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "No MinIO response",
            ));
        }
        headers.extend_from_slice(&line);
        if headers.len() > 64 * 1024 {
            return Err(io::Error::other(
                "MinIO test response headers are too large",
            ));
        }
        if line == b"\r\n" {
            return Ok(headers);
        }
    }
}

fn forward_put(
    mut client: TcpStream,
    upstream_address: SocketAddr,
    should_drop: &AtomicBool,
    dropped: &AtomicUsize,
) -> io::Result<()> {
    let upstream = TcpStream::connect_timeout(&upstream_address, Duration::from_secs(5))?;
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    client.set_write_timeout(Some(Duration::from_secs(10)))?;
    upstream.set_read_timeout(Some(Duration::from_secs(10)))?;
    upstream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut input = client.try_clone()?;
    let mut outgoing = upstream.try_clone()?;
    let upload = thread::spawn(move || io::copy(&mut input, &mut outgoing));
    let result = (|| {
        let mut response = BufReader::new(upstream.try_clone()?);
        loop {
            let headers = response_headers(&mut response)?;
            let text = std::str::from_utf8(&headers)
                .map_err(|_| io::Error::other("MinIO response headers were not UTF-8"))?;
            let status = text
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .and_then(|status| status.parse::<u16>().ok())
                .ok_or_else(|| io::Error::other("Invalid MinIO response status"))?;
            if status == 100 {
                client.write_all(&headers)?;
                continue;
            }
            if (200..300).contains(&status) && should_drop.swap(false, Ordering::SeqCst) {
                dropped.fetch_add(1, Ordering::SeqCst);
                // The request was fully accepted by the real server. The client receives
                // EOF before any success header and must retry the same PUT.
                break;
            }
            let content_length = text.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<u64>().ok())
                    .flatten()
            });
            if text.lines().any(|line| {
                line.split_once(':').is_some_and(|(name, value)| {
                    name.eq_ignore_ascii_case("transfer-encoding")
                        && !value.trim().eq_ignore_ascii_case("identity")
                })
            }) {
                return Err(io::Error::other(
                    "This PUT-only proxy expects a fixed-length response",
                ));
            }
            client.write_all(&headers)?;
            let size = content_length.unwrap_or(0);
            if io::copy(&mut response.by_ref().take(size), &mut client)? != size {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Incomplete MinIO response",
                ));
            }
            client.flush()?;
            break;
        }
        Ok(())
    })();
    let _ = client.shutdown(Shutdown::Both);
    let _ = upstream.shutdown(Shutdown::Both);
    let _ = upload.join();
    result
}

#[test]
#[ignore = "Requires the isolated loopback MinIO test server and ISLUNE_TEST_S3_* variables"]
fn minio_dropped_successful_put_ack_is_retried_idempotently() {
    runtime(async {
        let (_directory, _database, service) = workspace();
        let direct_config = configure_minio(&service, minio_config(&service)).await;
        let direct = service.primary_provider(&direct_config).await.unwrap();
        let authority = direct_config
            .s3()
            .endpoint
            .strip_prefix("http://")
            .unwrap()
            .trim_end_matches('/');
        let addresses: Vec<SocketAddr> = authority.to_socket_addrs().unwrap().collect();
        assert!(!addresses.is_empty());
        assert!(addresses.iter().all(|address| address.ip().is_loopback()));
        let mut proxy = DropPutAcknowledgement::start(addresses[0]).unwrap();
        let mut proxy_config = direct_config.clone();
        proxy_config.s3_mut().endpoint = format!("http://{}", proxy.address);
        let via_proxy = service.primary_provider(&proxy_config).await.unwrap();
        let prefix = format!("{}/lost-ack/", vault_prefix(&direct_config));
        let object = format!("{prefix}same-operation.bin");
        let body =
            b"One operation accepted by MinIO before its success response is lost".repeat(128);
        via_proxy.put(&object, body.clone()).await.unwrap();
        assert_eq!(direct.get(&object, 32 * 1024).await.unwrap(), body);
        // Resend after the automatic transport retry too: there must still be one object
        // with identical bytes, not duplicate records from one intended operation.
        via_proxy.put(&object, body.clone()).await.unwrap();
        assert_eq!(direct.list(&prefix).await.unwrap(), vec![object.clone()]);
        assert_eq!(direct.get(&object, 32 * 1024).await.unwrap(), body);
        let (attempts, dropped) = proxy.finish().unwrap();
        assert_eq!(dropped, 1);
        // First attempt lost its success response, the SDK retried, then we resent once.
        assert!(attempts >= 3);
    });
}
