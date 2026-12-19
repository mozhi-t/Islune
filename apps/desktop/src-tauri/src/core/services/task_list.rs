use super::{
    CoreServices,
    database::{
        self, query,
        task_list::{self, PLUGIN},
    },
    notifications::{parse_datetime, recurrence_set},
    required, unavailable,
};
use crate::core::error::{CoreError, CoreResult};
use chrono::{Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn get(c: &Connection, table: &str, id: &str) -> CoreResult<Value> {
    query::read_rows(
        c,
        &query::access(c, PLUGIN, table)?,
        &json!({"where":{"id":id},"limit":1}),
        true,
        1,
    )?
    .into_iter()
    .next()
    .ok_or_else(|| CoreError::new("RESOURCE_NOT_FOUND", "任务不存在或已被永久删除"))
}
fn check_version(row: &Value, p: &Value) -> CoreResult<()> {
    if p["expectedVersion"]
        .as_i64()
        .is_some_and(|v| row["version"].as_i64() != Some(v))
    {
        return Err(CoreError::new(
            "VERSION_CONFLICT",
            "任务已在其他位置修改，请重新打开后再操作",
        ));
    }
    Ok(())
}
fn update(c: &Connection, table: &str, id: &str, values: Value) -> CoreResult<Value> {
    query::mutate(
        c,
        PLUGIN,
        "update",
        json!({"table":table,"where":{"id":id},"values":values,"includeDeleted":true}),
        false,
    )
}

pub(crate) fn normalize(values: &mut Value, old: Option<&Value>) -> CoreResult<()> {
    let mut row = old.cloned().unwrap_or_else(
        || json!({"title":"","timezone":"Asia/Shanghai","notify_enabled":0,"reminder_offsets":[0]}),
    );
    let supplied = values
        .as_object()
        .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "任务内容无效"))?;
    for (k, v) in supplied {
        row[k] = v.clone();
    }
    if row["title"].as_str().unwrap_or_default().trim().is_empty()
        || row["title"].as_str().unwrap_or_default().chars().count() > 300
    {
        return Err(CoreError::new(
            "INVALID_ARGUMENT",
            "请填写不超过300字的任务描述",
        ));
    }
    let zone = row["timezone"]
        .as_str()
        .unwrap_or("Asia/Shanghai")
        .parse::<chrono_tz::Tz>()
        .map_err(|_| CoreError::new("INVALID_ARGUMENT", "任务时区无效"))?;
    let date = row["due_date"].as_str().filter(|s| !s.is_empty());
    let enabled = row["notify_enabled"].as_i64().unwrap_or(0) != 0;
    let due = if let Some(date) = date {
        let date = NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| CoreError::new("INVALID_ARGUMENT", "请选择有效日期"))?;
        let time = NaiveTime::parse_from_str(
            row["due_time"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("23:59"),
            "%H:%M",
        )
        .map_err(|_| CoreError::new("INVALID_ARGUMENT", "请选择有效时间"))?;
        Some(
            zone.from_local_datetime(&date.and_time(time))
                .earliest()
                .ok_or_else(|| {
                    CoreError::new(
                        "INVALID_ARGUMENT",
                        "该时间在任务时区不存在，请调整夏令时切换时间",
                    )
                })?
                .with_timezone(&Utc)
                .to_rfc3339(),
        )
    } else {
        if enabled {
            return Err(CoreError::new("INVALID_ARGUMENT", "开启通知前请先设置日期"));
        }
        None
    };
    if enabled
        && (row["reminder_offsets"].as_array().is_none_or(|a| {
            a.is_empty()
                || a.len() > 16
                || a.iter()
                    .any(|v| v.as_i64().is_none_or(|v| !(0..=525600).contains(&v)))
        }))
    {
        return Err(CoreError::new(
            "INVALID_ARGUMENT",
            "请选择有效的提醒提前时间",
        ));
    }
    if row["priority"]
        .as_i64()
        .is_some_and(|n| !(0..=3).contains(&n))
    {
        return Err(CoreError::new("INVALID_ARGUMENT", "优先级无效"));
    }
    values["title"] = json!(row["title"].as_str().unwrap().trim());
    values["due_at"] = json!(due);
    values["timezone"] = json!(zone.name());
    values["reminder_minutes"] = json!(if enabled {
        row["reminder_offsets"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_i64)
            .unwrap_or(0)
    } else {
        -1
    });
    if date.is_none() {
        values["due_date"] = Value::Null;
        values["due_time"] = Value::Null;
    }
    Ok(())
}

impl CoreServices {
    pub(super) fn task_list_request(&self, caller: &str, op: &str, p: Value) -> CoreResult<Value> {
        if caller != PLUGIN {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "只能管理自己的任务清单",
            ));
        }
        if op == "taskList.list" {
            self.materialize_tasks()?;
        }
        let mut c = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if op == "taskList.completedCount" {
            database::settings::definition(&tx, caller)?;
            return Ok(json!({"count": completed_count(&tx)?}));
        }
        database::ensure_active(&tx, caller)?;
        database::require_permission(&tx, caller, "storage.own")?;
        let result = match op {
            "taskList.list" => {
                json!({"tasks":task_list::rows(&tx,"tasks",true)?.into_iter().filter(|r|r["purged_at"].is_null()).collect::<Vec<_>>(),"categories":task_list::rows(&tx,"categories",false)?,"series":task_list::rows(&tx,"series",false)?,"subtasks":task_list::rows(&tx,"subtasks",false)?,"trashRetentionDays":database::trash::days(&tx, PLUGIN)?})
            }
            "taskList.deleteCategory" => {
                let id = required(&p, "id")?;
                get(&tx, "categories", id)?;
                for row in task_list::rows(&tx, "tasks", true)? {
                    if row["project_id"] == id {
                        update(
                            &tx,
                            "tasks",
                            row["id"].as_str().unwrap(),
                            json!({"project_id":null}),
                        )?;
                    }
                }
                for row in task_list::rows(&tx, "series", false)? {
                    if row["template"]["project_id"] == id {
                        let mut template = row["template"].clone();
                        template["project_id"] = Value::Null;
                        update(
                            &tx,
                            "series",
                            row["id"].as_str().unwrap(),
                            json!({"template":template}),
                        )?;
                    }
                }
                query::mutate(
                    &tx,
                    PLUGIN,
                    "delete",
                    json!({"table":"categories","where":{"id":id}}),
                    false,
                )?
            }
            "taskList.save" => {
                let id = p["id"].as_str();
                let old = id.map(|id| get(&tx, "tasks", id)).transpose()?;
                if let Some(old) = &old {
                    check_version(old, &p)?;
                    if !old["deleted_at"].is_null() {
                        return Err(CoreError::new(
                            "RESOURCE_NOT_FOUND",
                            "请先还原回收站中的任务",
                        ));
                    }
                }
                let mut values = p["values"].clone();
                if let Some(map) = values.as_object_mut() {
                    for k in [
                        "purged_at",
                        "series_id",
                        "occurrence_at",
                        "overridden",
                        "completed",
                        "completed_at",
                        "event_id",
                        "recurrence",
                    ] {
                        map.remove(k);
                    }
                }
                normalize(&mut values, old.as_ref())?;
                if old.as_ref().is_some_and(|r| r["series_id"].is_string()) {
                    values["overridden"] = json!(1);
                }
                let mut task = if let Some(id) = id {
                    update(&tx, "tasks", id, values)?
                } else {
                    query::mutate(
                        &tx,
                        PLUGIN,
                        "insert",
                        json!({"table":"tasks","values":values}),
                        false,
                    )?
                };
                if let Some(rule) = p["repeatRule"].as_str().filter(|s| !s.is_empty()) {
                    let at = task["due_at"].as_str().ok_or_else(|| {
                        CoreError::new("INVALID_ARGUMENT", "重复任务必须设置日期")
                    })?;
                    let zone = task["timezone"]
                        .as_str()
                        .unwrap()
                        .parse::<chrono_tz::Tz>()
                        .unwrap();
                    let rec = json!({"rrule":rule});
                    recurrence_set(
                        &json!({"recurrence":rec}),
                        parse_datetime(at, zone).unwrap(),
                        zone,
                    )?
                    .ok_or_else(|| CoreError::new("INVALID_RECURRENCE", "重复规则无效"))?;
                    if !task["series_id"].is_string() {
                        let series = query::mutate(
                            &tx,
                            PLUGIN,
                            "insert",
                            json!({"table":"series","values":{"template":task,"recurrence":rec,"anchor":at,"timezone":zone.name()}}),
                            false,
                        )?;
                        task = update(
                            &tx,
                            "tasks",
                            task["id"].as_str().unwrap(),
                            json!({"series_id":series["id"],"occurrence_at":at,"recurrence":{}}),
                        )?;
                    }
                }
                task
            }
            "taskList.complete" | "taskList.trash" | "taskList.restore" | "taskList.undo" => {
                let id = required(&p, "id")?;
                let row = get(&tx, "tasks", id)?;
                check_version(&row, &p)?;
                if !row["purged_at"].is_null() {
                    return Err(CoreError::new("RESOURCE_NOT_FOUND", "任务已永久删除"));
                }
                if matches!(op, "taskList.restore" | "taskList.undo")
                    && row["deleted_at"]
                        .as_str()
                        .and_then(|deleted| database::trash::expiry(deleted, row["trash_expires_at"].as_str()))
                        .is_some_and(|at| at <= Utc::now())
                {
                    return Err(CoreError::new(
                        "RESOURCE_NOT_FOUND",
                        "任务已超过回收站保留期限",
                    ));
                }
                match op {
                    "taskList.complete" => {
                        if !row["deleted_at"].is_null() {
                            return Err(CoreError::new("RESOURCE_NOT_FOUND", "任务已删除"));
                        }
                        let done = p["completed"].as_bool().unwrap_or(true);
                        update(
                            &tx,
                            "tasks",
                            id,
                            json!({"completed":i64::from(done),"completed_at":if done{json!(Utc::now().to_rfc3339())}else{Value::Null}}),
                        )?
                    }
                    "taskList.trash" => query::mutate(
                        &tx,
                        PLUGIN,
                        "delete",
                        json!({"table":"tasks","where":{"id":id}}),
                        false,
                    )?,
                    "taskList.restore" => query::mutate(
                        &tx,
                        PLUGIN,
                        "restore",
                        json!({"table":"tasks","where":{"id":id}}),
                        false,
                    )?,
                    _ => {
                        if p["kind"] == "delete" {
                            query::mutate(
                                &tx,
                                PLUGIN,
                                "restore",
                                json!({"table":"tasks","where":{"id":id}}),
                                false,
                            )?
                        } else if p["kind"] == "complete" {
                            update(
                                &tx,
                                "tasks",
                                id,
                                json!({"completed":p["previous"]["completed"],"completed_at":p["previous"]["completed_at"]}),
                            )?
                        } else {
                            return Err(CoreError::new("INVALID_ARGUMENT", "撤回操作无效"));
                        }
                    }
                }
            }
            "taskList.updateSeries" | "taskList.stopSeries" => {
                let id = required(&p, "id")?;
                let series = get(&tx, "series", id)?;
                check_version(&series, &p)?;
                let after = p["after"].as_str().unwrap_or_default();
                if op == "taskList.stopSeries" {
                    update(&tx, "series", id, json!({"enabled":0}))?;
                    for row in task_list::rows(&tx, "tasks", false)? {
                        if row["series_id"] == id
                            && row["occurrence_at"].as_str().unwrap_or_default() > after
                            && row["completed"] == 0
                            && row["overridden"] == 0
                        {
                            query::mutate(
                                &tx,
                                PLUGIN,
                                "delete",
                                json!({"table":"tasks","where":{"id":row["id"]}}),
                                false,
                            )?;
                        }
                    }
                    json!({"stopped":true})
                } else {
                    let mut template = p["values"].clone();
                    normalize(&mut template, Some(&series["template"]))?;
                    let mut merged = series["template"].clone();
                    for (k, v) in template.as_object().unwrap() {
                        merged[k] = v.clone();
                    }
                    let rec = json!({"rrule":required(&p,"repeatRule")?});
                    let zone = series["timezone"]
                        .as_str()
                        .unwrap_or("Asia/Shanghai")
                        .parse::<chrono_tz::Tz>()
                        .unwrap();
                    recurrence_set(
                        &json!({"recurrence":rec}),
                        parse_datetime(series["anchor"].as_str().unwrap(), zone).unwrap(),
                        zone,
                    )?;
                    // Retain the old series and its exceptions; start a new revision after this occurrence.
                    update(&tx, "series", id, json!({"enabled":0}))?;
                    let anchor = merged["due_at"].as_str().ok_or_else(|| {
                        CoreError::new("INVALID_ARGUMENT", "重复任务必须设置日期")
                    })?;
                    let next = query::mutate(
                        &tx,
                        PLUGIN,
                        "insert",
                        json!({"table":"series","values":{"template":merged,"recurrence":rec,"anchor":anchor,"timezone":zone.name(),"generated_until":after}}),
                        false,
                    )?;
                    for row in task_list::rows(&tx, "tasks", false)? {
                        if row["series_id"] == id
                            && row["occurrence_at"].as_str().unwrap_or_default() > after
                            && row["completed"] == 0
                            && row["overridden"] == 0
                        {
                            query::mutate(
                                &tx,
                                PLUGIN,
                                "delete",
                                json!({"table":"tasks","where":{"id":row["id"]}}),
                                false,
                            )?;
                        }
                    }
                    next
                }
            }
            _ => return Err(CoreError::new("UNKNOWN_OPERATION", "任务操作不存在")),
        };
        tx.commit()?;
        Ok(result)
    }

    pub fn materialize_tasks(&self) -> CoreResult<usize> {
        let mut c = self.db.connection.lock().map_err(|_| unavailable())?;
        if database::ensure_active(&c, PLUGIN).is_err()
            || database::require_permission(&c, PLUGIN, "storage.own").is_err()
        {
            return Ok(0);
        }
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        task_list::reconcile_legacy_tasks(&tx)?;
        let mut count = 0;
        for series in task_list::rows(&tx, "series", false)? {
            if series["enabled"] != 1 {
                continue;
            }
            let zone = series["timezone"]
                .as_str()
                .and_then(|s| s.parse::<chrono_tz::Tz>().ok())
                .unwrap_or(chrono_tz::Asia::Shanghai);
            let Some(anchor) = parse_datetime(series["anchor"].as_str().unwrap_or_default(), zone)
            else {
                continue;
            };
            let Some(set) =
                recurrence_set(&json!({"recurrence":series["recurrence"]}), anchor, zone)?
            else {
                continue;
            };
            let from = series["generated_until"]
                .as_str()
                .and_then(|s| parse_datetime(s, zone))
                .unwrap_or(anchor - Duration::seconds(1));
            let horizon = (Utc::now().with_timezone(&zone).date_naive() + Duration::days(6))
                .and_hms_opt(23, 59, 59)
                .unwrap();
            let until = zone
                .from_local_datetime(&horizon)
                .earliest()
                .unwrap()
                .with_timezone(&Utc)
                .max(anchor);
            let dates = set
                .after((from + Duration::seconds(1)).with_timezone(&rrule::Tz::UTC))
                .before(until.with_timezone(&rrule::Tz::UTC))
                .all(256)
                .dates;
            let mut last = from;
            for date in dates {
                let at = date.with_timezone(&Utc);
                last = at;
                let key = at.to_rfc3339();
                let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM task_list_tasks WHERE series_id=?1 AND occurrence_at=?2)",params![series["id"].as_str(),key],|r|r.get(0))?;
                if exists {
                    continue;
                }
                let local = at.with_timezone(&zone);
                let mut v = series["template"].clone();
                let allowed = [
                    "title",
                    "description",
                    "priority",
                    "project_id",
                    "tags",
                    "pinned",
                    "notify_enabled",
                    "reminder_offsets",
                    "due_time",
                    "timezone",
                ];
                v.as_object_mut()
                    .unwrap()
                    .retain(|k, _| allowed.contains(&k.as_str()));
                v["due_date"] = json!(local.format("%Y-%m-%d").to_string());
                if v["due_time"].is_string() {
                    v["due_time"] = json!(local.format("%H:%M").to_string());
                }
                normalize(&mut v, None)?;
                v["id"] = json!(format!(
                    "occ-{}",
                    hex::encode(Sha256::digest(
                        format!("{}:{key}", series["id"].as_str().unwrap()).as_bytes()
                    ))
                ));
                v["series_id"] = series["id"].clone();
                v["occurrence_at"] = json!(key);
                query::mutate(
                    &tx,
                    PLUGIN,
                    "insert",
                    json!({"table":"tasks","values":v}),
                    false,
                )?;
                count += 1;
            }
            if last > from {
                update(
                    &tx,
                    "series",
                    series["id"].as_str().unwrap(),
                    json!({"generated_until":last.to_rfc3339()}),
                )?;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn cleanup_completed_tasks(&self, at: chrono::DateTime<Utc>) -> CoreResult<usize> {
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let enabled: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM core_plugins WHERE id=?1 AND installed=1 AND enabled=1)",
            [PLUGIN], |row| row.get(0),
        )?;
        if !enabled || database::settings::plugin_value(&tx, PLUGIN, "completedCleanup")? != true {
            return Ok(0);
        }
        let limit = database::settings::plugin_value(&tx, PLUGIN, "completedLimit")?
            .as_f64().map(|value| value as i64).filter(|limit| (1..=100000).contains(limit)).unwrap_or(1000);
        let excess = (completed_count(&tx)? - limit).clamp(0, 100);
        if excess == 0 {
            return Ok(0);
        }
        let permanent = database::settings::plugin_value(&tx, PLUGIN, "completedOverflow")? == "purge";
        let ids = {
            let mut select = tx.prepare(
                "WITH completed AS (
                    SELECT id, max(COALESCE(julianday(completed_cleanup_at),0),
                                   COALESCE(julianday(completed_at),julianday(created_at),0)) AS rank
                    FROM task_list_tasks WHERE completed=1 AND deleted_at IS NULL AND purged_at IS NULL
                 )
                 SELECT id FROM completed WHERE rank <= julianday(?1) ORDER BY rank,id LIMIT ?2",
            )?;
            select.query_map(params![(at - Duration::minutes(1)).to_rfc3339(), excess], |row| row.get::<_,String>(0))?
                .collect::<Result<Vec<_>,_>>()?
        };
        for id in &ids {
            query::mutate(&tx, PLUGIN, "delete", json!({"table":"tasks","where":{"id":id}}), false)?;
            if permanent {
                let time = at.to_rfc3339();
                let table = query::access(&tx, PLUGIN, "subtasks")?;
                loop {
                    let rows = query::read_rows(&tx, &table, &json!({"where":{"task_id":id},"limit":100}), true, 100)?;
                    if rows.is_empty() { break; }
                    for row in rows {
                        database::records::purge_row(&tx, PLUGIN, &table, &row, &time)?;
                    }
                }
                database::records::purge_in_transaction(&tx, PLUGIN, "tasks", id, &time)?;
            }
        }
        tx.commit()?;
        Ok(ids.len())
    }

    pub fn purge_expired_tasks(&self, at: chrono::DateTime<Utc>) -> CoreResult<usize> {
        let mut c = self.db.connection.lock().map_err(|_| unavailable())?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if !database::has_column(&tx, PLUGIN, "tasks", "purged_at")? {
            return Ok(0);
        }
        let mut count = 0;
        for row in task_list::rows(&tx, "tasks", true)? {
            if !row["purged_at"].is_null() {
                continue;
            }
            if row["deleted_at"]
                .as_str()
                .and_then(|deleted| database::trash::expiry(deleted, row["trash_expires_at"].as_str()))
                .is_some_and(|expiry| expiry <= at)
            {
                database::records::purge_in_transaction(
                    &tx,
                    PLUGIN,
                    "tasks",
                    row["id"].as_str().unwrap(),
                    &at.to_rfc3339(),
                )?;
                count += 1;
                if count >= 100 {
                    break;
                }
            }
        }
        tx.commit()?;
        Ok(count)
    }
}

fn completed_count(connection: &Connection) -> CoreResult<i64> {
    Ok(connection.query_row(
        "SELECT count(*) FROM task_list_tasks WHERE completed=1 AND deleted_at IS NULL AND purged_at IS NULL",
        [], |row| row.get(0),
    )?)
}
