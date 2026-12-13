use super::{
    super::error::{CoreError, CoreResult},
    CoreServices, database, required, unavailable,
};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

fn bounded_identifier(value: &str) -> CoreResult<()> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-' | b':'))
    {
        return Err(CoreError::new("INVALID_ARGUMENT", "标识符格式无效"));
    }
    Ok(())
}

impl CoreServices {
    pub(super) fn initialize_plugin_jobs(&self) -> CoreResult<()> {
        self.db.connection.lock().map_err(|_|unavailable())?.execute_batch("CREATE TABLE IF NOT EXISTS core_plugin_jobs(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,job_id TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'scheduler',entrypoint TEXT NOT NULL,payload TEXT NOT NULL,available_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,claimed_at TEXT,completed_at TEXT,UNIQUE(plugin_id,job_id)); CREATE INDEX IF NOT EXISTS idx_plugin_jobs_due ON core_plugin_jobs(status,available_at); CREATE TABLE IF NOT EXISTS core_event_subscriptions(plugin_id TEXT NOT NULL,topic TEXT NOT NULL,entrypoint TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(plugin_id,topic,entrypoint)); CREATE TABLE IF NOT EXISTS core_events(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,topic TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL); UPDATE core_plugin_jobs SET status='pending' WHERE status='running';")?;
        Ok(())
    }

    pub(super) fn schedule_plugin_job(&self, caller: &str, payload: &Value) -> CoreResult<Value> {
        let id = required(payload, "id")?;
        bounded_identifier(id)?;
        let entrypoint = required(payload, "entrypoint")?;
        bounded_identifier(entrypoint)?;
        let at = DateTime::parse_from_rfc3339(required(payload, "at")?)
            .map_err(|_| CoreError::new("INVALID_ARGUMENT", "计划时间必须是带时区的 ISO 时间"))?
            .with_timezone(&Utc);
        if at > Utc::now() + Duration::days(3660) {
            return Err(CoreError::new("INVALID_ARGUMENT", "计划时间最多为未来十年"));
        }
        let encoded = serde_json::to_string(&payload["payload"])?;
        if encoded.len() > 64 * 1024 {
            return Err(CoreError::new(
                "PAYLOAD_TOO_LARGE",
                "计划任务数据最多 64 KiB",
            ));
        }
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        database::ensure_active(&tx, caller)?;
        database::require_permission(&tx, caller, "scheduler.own")?;
        let count:i64=tx.query_row("SELECT count(*) FROM core_plugin_jobs WHERE plugin_id=?1 AND status IN ('pending','running')",[caller],|row|row.get(0))?;
        if count >= 1000 {
            return Err(CoreError::new(
                "SCHEDULER_QUOTA_EXCEEDED",
                "每个插件最多有一千个待执行任务",
            ));
        }
        let queue = uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO core_plugin_jobs(id,plugin_id,job_id,kind,entrypoint,payload,available_at) VALUES(?1,?2,?3,'scheduler',?4,?5,?6) ON CONFLICT(plugin_id,job_id) DO UPDATE SET entrypoint=excluded.entrypoint,payload=excluded.payload,available_at=excluded.available_at,status='pending',attempts=0,claimed_at=NULL,completed_at=NULL",params![queue,caller,id,entrypoint,encoded,at.to_rfc3339()])?;
        let queue_id: String = tx.query_row(
            "SELECT id FROM core_plugin_jobs WHERE plugin_id=?1 AND job_id=?2",
            params![caller, id],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok(json!({"id":id,"queueId":queue_id,"scheduledAt":at.to_rfc3339()}))
    }

    pub(super) fn cancel_plugin_job(&self, caller: &str, payload: &Value) -> CoreResult<Value> {
        let id = required(payload, "id")?;
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        database::ensure_active(&connection, caller)?;
        database::require_permission(&connection, caller, "scheduler.own")?;
        let count=connection.execute("UPDATE core_plugin_jobs SET status='cancelled' WHERE plugin_id=?1 AND job_id=?2 AND kind='scheduler' AND status IN ('pending','running')",params![caller,id])?;
        Ok(json!({"cancelled":count>0}))
    }

    pub(super) fn subscribe_event(&self, caller: &str, payload: &Value) -> CoreResult<Value> {
        let topic = required(payload, "topic")?;
        bounded_identifier(topic)?;
        let entrypoint = required(payload, "entrypoint")?;
        bounded_identifier(entrypoint)?;
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        database::ensure_active(&connection, caller)?;
        database::require_permission(&connection, caller, "events.subscribe")?;
        let count: i64 = connection.query_row(
            "SELECT count(*) FROM core_event_subscriptions WHERE plugin_id=?1",
            [caller],
            |row| row.get(0),
        )?;
        if count >= 100 {
            return Err(CoreError::new(
                "EVENT_QUOTA_EXCEEDED",
                "每个插件最多注册一百个事件订阅",
            ));
        }
        connection.execute("INSERT OR IGNORE INTO core_event_subscriptions(plugin_id,topic,entrypoint,created_at) VALUES(?1,?2,?3,?4)",params![caller,topic,entrypoint,Utc::now().to_rfc3339()])?;
        Ok(json!({"subscribed":true,"topic":topic}))
    }

    pub(super) fn publish_event(&self, caller: &str, payload: &Value) -> CoreResult<Value> {
        let topic = required(payload, "topic")?;
        bounded_identifier(topic)?;
        if topic.starts_with("core.") {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "插件不能发布 Core 保留事件",
            ));
        }
        let encoded = serde_json::to_string(&payload["data"])?;
        if encoded.len() > 64 * 1024 {
            return Err(CoreError::new("PAYLOAD_TOO_LARGE", "事件数据最多 64 KiB"));
        }
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        database::ensure_active(&tx, caller)?;
        database::require_permission(&tx, caller, "events.publish")?;
        let recent: i64 = tx.query_row(
            "SELECT count(*) FROM core_events WHERE plugin_id=?1 AND created_at>=?2",
            params![caller, (Utc::now() - Duration::minutes(1)).to_rfc3339()],
            |row| row.get(0),
        )?;
        if recent >= 120 {
            return Err(CoreError::new(
                "EVENT_RATE_LIMIT",
                "插件事件发布过于频繁，请稍后重试",
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let time = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO core_events(id,plugin_id,topic,payload,created_at) VALUES(?1,?2,?3,?4,?5)",
            params![id, caller, topic, encoded, time],
        )?;
        let subscribers = {
            let mut statement=tx.prepare("SELECT s.plugin_id,s.entrypoint FROM core_event_subscriptions s JOIN core_plugins p ON p.id=s.plugin_id JOIN core_plugin_permissions g ON g.plugin_id=p.id AND g.permission='events.subscribe' AND g.granted=1 WHERE s.topic=?1 AND p.installed=1 AND p.enabled=1")?;
            statement
                .query_map([topic], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        for (plugin, entrypoint) in &subscribers {
            let pending:i64=tx.query_row("SELECT count(*) FROM core_plugin_jobs WHERE plugin_id=?1 AND status IN ('pending','running')",[plugin],|row|row.get(0))?;
            if pending >= 1000 {
                return Err(CoreError::new(
                    "EVENT_QUEUE_FULL",
                    "事件接收者队列已满，请稍后重试",
                ));
            }
            let event = json!({"id":id,"topic":topic,"publisher":caller,"data":payload["data"],"createdAt":time});
            tx.execute("INSERT INTO core_plugin_jobs(id,plugin_id,job_id,kind,entrypoint,payload,available_at) VALUES(?1,?2,?3,'event',?4,?5,?6)",params![uuid::Uuid::new_v4().to_string(),plugin,format!("event/{id}/{entrypoint}"),entrypoint,serde_json::to_string(&event)?,time])?;
        }
        tx.commit()?;
        Ok(json!({"id":id,"queuedDeliveries":subscribers.len()}))
    }

    pub fn due_plugin_jobs(&self) -> CoreResult<Vec<Value>> {
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction()?;
        let jobs = {
            let mut statement=tx.prepare("SELECT j.id,j.plugin_id,j.entrypoint,j.payload,j.kind FROM core_plugin_jobs j JOIN core_plugins p ON p.id=j.plugin_id WHERE j.status='pending' AND j.available_at<=?1 AND p.installed=1 AND p.enabled=1 AND EXISTS(SELECT 1 FROM core_plugin_permissions g WHERE g.plugin_id=p.id AND g.granted=1 AND ((j.kind='scheduler' AND g.permission='scheduler.own') OR (j.kind='event' AND g.permission='events.subscribe'))) ORDER BY j.available_at LIMIT 32")?;
            statement
                .query_map([Utc::now().to_rfc3339()], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut result = Vec::new();
        for (id, plugin, entrypoint, payload, kind) in jobs {
            tx.execute("UPDATE core_plugin_jobs SET status='running',claimed_at=?2 WHERE id=?1 AND status='pending'",params![id,Utc::now().to_rfc3339()])?;
            result.push(json!({"id":id,"pluginId":plugin,"entrypoint":entrypoint,"payload":serde_json::from_str::<Value>(&payload)?,"kind":kind}));
        }
        tx.commit()?;
        Ok(result)
    }

    pub fn mark_plugin_job(&self, id: &str, success: bool) -> CoreResult<()> {
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        if success {
            connection.execute("UPDATE core_plugin_jobs SET status='delivered',completed_at=?2 WHERE id=?1 AND status='running'",params![id,Utc::now().to_rfc3339()])?;
        } else {
            let attempts: Option<i64> = connection
                .query_row(
                    "SELECT attempts FROM core_plugin_jobs WHERE id=?1 AND status='running'",
                    [id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(attempts) = attempts {
                let retry =
                    Utc::now() + Duration::seconds(30i64.saturating_mul(1i64 << attempts.min(5)));
                connection.execute("UPDATE core_plugin_jobs SET attempts=attempts+1,status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,available_at=?2 WHERE id=?1 AND status='running'",params![id,retry.to_rfc3339()])?;
            }
        }
        Ok(())
    }

    pub(super) fn enqueue_notification(&self, caller: &str, payload: &Value) -> CoreResult<Value> {
        let title = required(payload, "title")?;
        let body = payload["body"].as_str().unwrap_or_default();
        if title.len() > 512 || body.len() > 8192 {
            return Err(CoreError::new("PAYLOAD_TOO_LARGE", "通知标题或正文过长"));
        }
        let connection = self.db.connection.lock().map_err(|_| unavailable())?;
        database::ensure_active(&connection, caller)?;
        database::require_permission(&connection, caller, "notifications.send")?;
        let id = format!("manual:{}", uuid::Uuid::new_v4());
        if payload["resourceRef"].is_object() && payload["resourceRef"]["pluginId"] != caller {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "通知只能关联自己的资源",
            ));
        }
        let data = json!({"title":title,"body":body,"temporary":payload["temporary"]==true,"priority":payload["priority"].as_u64().filter(|p|*p<=9),"resourceRef":payload["resourceRef"],"persistentInApp":payload["persistentInApp"].as_bool().unwrap_or(false)});
        connection.execute("INSERT INTO core_notification_jobs(id,plugin_id,resource_id,scheduled_at,payload,status) VALUES(?1,?2,'manual',?3,?4,'pending')",params![id,caller,Utc::now().to_rfc3339(),serde_json::to_string(&data)?])?;
        Ok(json!({"id":id,"queued":true}))
    }
}
