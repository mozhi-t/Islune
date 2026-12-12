use super::{Database, cipher};
use crate::core::{sync::encryption, vault::VaultKey};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, sync::Arc, time::Instant};

const NOTE_COUNT: usize = 10_000;
const PAGE_SIZE: usize = 1_000;
const UPDATE_COUNT: usize = 20;
const SEARCH_COUNT: usize = 25;

fn note_id(index: usize) -> String {
    format!("perf-{index:05}")
}

fn note_text(index: usize) -> String {
    let mut text = format!(
        "第 {index} 条 Islune 性能基线笔记。{}",
        "这是一份独立临时数据库中的中文测试内容，用于检查笔记分页、全文搜索、事务日志和一致性备份。".repeat(6)
    );
    if index == NOTE_COUNT - 1 {
        text.push_str("青云碧落山河");
    }
    text
}

fn milliseconds(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1_000.0
}

fn percentile(samples: &[f64], percentile: f64) -> f64 {
    let mut sorted = samples.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted[((sorted.len() - 1) as f64 * percentile).round() as usize]
}

fn file_size(path: &Path) -> u64 {
    match fs::metadata(path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => panic!("Cannot measure baseline file size: {}", error.kind()),
    }
}

fn snapshot_digest(connection: &Connection) -> (usize, String) {
    let mut statement = connection
        .prepare("SELECT id,title,content,plain_text,version FROM notes_documents ORDER BY id")
        .unwrap();
    let records = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .unwrap();
    let mut hash = Sha256::new();
    let mut count = 0;
    for record in records {
        hash.update(serde_json::to_vec(&record.unwrap()).unwrap());
        count += 1;
    }
    (count, hex::encode(hash.finalize()))
}

#[test]
#[ignore = "Explicit 10,000-note Core performance baseline; creates only an isolated temporary database"]
fn core_database_ten_thousand_chinese_notes_baseline() {
    let directory = tempfile::tempdir().unwrap();
    let database_path = directory.path().join("data/current.db");
    let vault = std::env::var_os("ISLUNE_PERF_SQLCIPHER").map(|_| {
        Arc::new(VaultKey::new(uuid::Uuid::new_v4().to_string(), encryption::random_key()).unwrap())
    });
    let started = Instant::now();
    let database = match &vault {
        Some(vault) => Database::initialize_keyed(&database_path, vault.clone()).unwrap(),
        None => Database::open(&database_path).unwrap(),
    };
    database.seed_official_plugins().unwrap();
    let initialization_ms = milliseconds(started);

    let mut insert_samples = Vec::with_capacity(NOTE_COUNT);
    let mut payload_bytes = 0;
    let mut plain_text_bytes = 0;
    let started = Instant::now();
    for index in 0..NOTE_COUNT {
        let text = note_text(index);
        plain_text_bytes += text.len();
        let values = json!({
            "id":note_id(index),
            "title":format!("Islune 性能基线笔记 {index:05}"),
            "plain_text":text,
            "content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}
        });
        payload_bytes += serde_json::to_vec(&values).unwrap().len();
        let one_insert = Instant::now();
        let inserted = database
            .dispatch(
                "official.notes",
                "insert",
                json!({"table":"documents","values":values}),
            )
            .unwrap();
        insert_samples.push(milliseconds(one_insert));
        assert_eq!(inserted["id"], note_id(index));
        assert_eq!(inserted["version"], 1);
    }
    let insert_total_ms = milliseconds(started);
    assert_eq!(
        database
            .dispatch("official.notes", "count", json!({"table":"documents"}))
            .unwrap()["count"],
        NOTE_COUNT
    );

    let started = Instant::now();
    let mut read_count = 0;
    let mut page_samples = Vec::with_capacity(NOTE_COUNT / PAGE_SIZE);
    for offset in (0..NOTE_COUNT).step_by(PAGE_SIZE) {
        let started = Instant::now();
        let page = database.dispatch(
            "official.notes",
            "select",
            json!({"table":"documents","orderBy":"id","descending":false,"limit":PAGE_SIZE,"offset":offset}),
        ).unwrap();
        page_samples.push(milliseconds(started));
        let records = page.as_array().unwrap();
        assert_eq!(records.len(), PAGE_SIZE);
        for (in_page, record) in records.iter().enumerate() {
            let index = offset + in_page;
            assert_eq!(record["id"], note_id(index));
            assert_eq!(record["plain_text"], note_text(index));
            assert_eq!(
                record["content"]["blocks"][0]["inlines"][0]["text"],
                note_text(index)
            );
            assert_eq!(record["version"], 1);
        }
        read_count += records.len();
    }
    assert_eq!(read_count, NOTE_COUNT);
    assert!(
        database
            .dispatch(
                "official.notes",
                "select",
                json!({"table":"documents","orderBy":"id","limit":PAGE_SIZE,"offset":NOTE_COUNT})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
    let paginated_read_verify_ms = milliseconds(started);

    let mut search_samples = Vec::with_capacity(SEARCH_COUNT);
    for _ in 0..SEARCH_COUNT {
        let started = Instant::now();
        // This two-character term occurs inside a longer Chinese phrase, exercising substring
        // fallback rather than relying on whitespace tokenization or a title prefix.
        let results = database.search("碧落").unwrap();
        search_samples.push(milliseconds(started));
        let records = results.as_array().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["id"], note_id(NOTE_COUNT - 1));
        assert_eq!(records[0]["pluginId"], "official.notes");
    }
    let broad_search = database.search("序").unwrap();
    assert_eq!(broad_search.as_array().unwrap().len(), 50);

    let started = Instant::now();
    let mut update_samples = Vec::with_capacity(UPDATE_COUNT);
    for index in 0..UPDATE_COUNT {
        let started = Instant::now();
        let changed = database.dispatch(
            "official.notes", "update",
            json!({"table":"documents","where":{"id":note_id(index)},"expectedVersion":1,"values":{"title":format!("Islune 修改后性能笔记 {index:05}")}}),
        ).unwrap();
        update_samples.push(milliseconds(started));
        assert_eq!(changed["version"], 2);
    }
    let update_with_revision_total_ms = milliseconds(started);

    let started = Instant::now();
    let expected_log_count = (3 * NOTE_COUNT + 2 * UPDATE_COUNT) as i64;
    let (document_logs, revision_logs, block_logs, unlogged_records, log_count, live_digest) = {
        let connection = database.connection.lock().unwrap();
        let document_logs: i64 = connection
            .query_row(
                "SELECT count(*) FROM core_sync_changes WHERE table_name='notes_documents'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let revision_logs: i64 = connection
            .query_row(
                "SELECT count(*) FROM core_sync_changes WHERE table_name='notes_revisions'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let block_logs: i64 = connection
            .query_row(
                "SELECT count(*) FROM core_sync_changes WHERE table_name='notes_block_revisions'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let unlogged_records: i64 = connection.query_row(
            "SELECT count(*) FROM notes_documents d LEFT JOIN core_record_heads h ON h.table_name='notes_documents' AND h.record_id=d.id LEFT JOIN core_sync_changes c ON c.new_revision=h.revision WHERE h.revision IS NULL OR c.operation_id IS NULL OR c.record_id<>d.id OR c.version<>d.version OR json_extract(c.payload,'$.title')<>d.title OR json_extract(c.payload,'$.plain_text')<>d.plain_text", [], |row| row.get(0)
        ).unwrap();
        let log_count: i64 = connection
            .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
                row.get(0)
            })
            .unwrap();
        let sequence: String = connection
            .query_row(
                "SELECT value FROM core_meta WHERE key='sync_sequence'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sequence.parse::<i64>().unwrap(), expected_log_count);
        (
            document_logs,
            revision_logs,
            block_logs,
            unlogged_records,
            log_count,
            snapshot_digest(&connection),
        )
    };
    assert_eq!(document_logs, (NOTE_COUNT + UPDATE_COUNT) as i64);
    assert_eq!(revision_logs, (NOTE_COUNT + UPDATE_COUNT) as i64);
    assert_eq!(block_logs, NOTE_COUNT as i64);
    assert_eq!(unlogged_records, 0);
    assert_eq!(log_count, expected_log_count);
    assert_eq!(live_digest.0, NOTE_COUNT);
    // A stale update must not add business rows, history or change-log entries at this scale.
    assert_eq!(database.dispatch(
        "official.notes", "update",
        json!({"table":"documents","where":{"id":note_id(0)},"expectedVersion":1,"values":{"title":"must roll back"}})
    ).unwrap_err().code, "VERSION_CONFLICT");
    let unchanged_log_count: i64 = database
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(unchanged_log_count, expected_log_count);
    let log_integrity_verify_ms = milliseconds(started);

    let database_bytes = file_size(&database_path);
    assert!(database_bytes > 0);
    let wal_bytes = file_size(&database_path.with_file_name("current.db-wal"));
    let shm_bytes = file_size(&database_path.with_file_name("current.db-shm"));
    let backup_path = directory.path().join("snapshot.db");
    let started = Instant::now();
    database.create_backup(&backup_path).unwrap();
    let online_backup_ms = milliseconds(started);
    let started = Instant::now();
    let backup_connection = match &vault {
        Some(vault) => {
            cipher::open_keyed(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY, vault).unwrap()
        }
        None => {
            Connection::open_with_flags(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
        }
    };
    assert_eq!(snapshot_digest(&backup_connection), live_digest);
    let backup_log_count: i64 = backup_connection
        .query_row("SELECT count(*) FROM core_sync_changes", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(backup_log_count, expected_log_count);
    let integrity: String = backup_connection
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
    let backup_verify_ms = milliseconds(started);

    let report: Value = json!({
        "os":std::env::consts::OS,"arch":std::env::consts::ARCH,"debugAssertions":cfg!(debug_assertions),
        "sqlcipher":vault.is_some(),
        "notes":NOTE_COUNT,"pageSize":PAGE_SIZE,"rowsReadAndVerified":read_count,
        "updates":UPDATE_COUNT,"documentLogRows":document_logs,"historyLogRows":revision_logs,"blockHistoryLogRows":block_logs,
        "totalLogRows":log_count,"unloggedRecords":unlogged_records,
        "searchIterations":SEARCH_COUNT,"shortChineseSearchMatches":1,"broadSearchResultLimit":50,
        "plainTextUtf8Bytes":plain_text_bytes,"insertValuesJsonBytes":payload_bytes,
        "databaseBytes":database_bytes,"walBytes":wal_bytes,"shmBytes":shm_bytes,
        "liveStorageBytes":database_bytes+wal_bytes+shm_bytes,"backupBytes":file_size(&backup_path),
        "initializationMs":initialization_ms,"insertTotalMs":insert_total_ms,
        "insertP50Ms":percentile(&insert_samples,0.5),"insertP95Ms":percentile(&insert_samples,0.95),
        "paginatedReadAndVerifyMs":paginated_read_verify_ms,
        "pageP95Ms":percentile(&page_samples,0.95),
        "shortChineseSearchP50Ms":percentile(&search_samples,0.5),"shortChineseSearchP95Ms":percentile(&search_samples,0.95),
        "updatesWithHistoryTotalMs":update_with_revision_total_ms,
        "updateP95Ms":percentile(&update_samples,0.95),
        "logIntegrityVerifyMs":log_integrity_verify_ms,"onlineBackupMs":online_backup_ms,"backupVerifyMs":backup_verify_ms
    });
    println!("ISLUNE_CORE_PERFORMANCE_BASELINE={report}");
}
