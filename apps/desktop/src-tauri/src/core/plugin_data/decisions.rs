use super::{active, may_receive};
use crate::core::{
    database::Database,
    error::{CoreError, CoreResult},
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Decision {
    Acknowledge,
    Approve,
    Deny,
    Pause,
    DownloadAll,
    OnDemand,
}

impl Database {
    // These methods are only registered for the trusted main window. They
    // cannot be dispatched by a plugin, even via the generic service bridge.
    pub(crate) fn plugin_data_folders(&self) -> CoreResult<Value> {
        let db = self.lock()?;
        let mut folders = Vec::new();
        let mut statement = db.prepare(
            "SELECT d.plugin_id, coalesce(p.name,d.name), d.notice, d.sync, d.remote,
                    d.download_all, d.token, d.remote_count, d.remote_bytes
             FROM core_plugin_data d LEFT JOIN core_plugins p ON d.plugin_id=p.id ORDER BY d.plugin_id"
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if may_receive(&db, &id)? {
                folders.push(json!({
                    "id":id, "name":row.get::<_,String>(1)?, "notice":row.get::<_,bool>(2)?,
                    "sync":row.get::<_,String>(3)?, "remote":row.get::<_,bool>(4)?,
                    "downloadAll":row.get::<_,Option<bool>>(5)?, "token":row.get::<_,String>(6)?,
                    "remoteCount":row.get::<_,i64>(7)?, "remoteBytes":row.get::<_,i64>(8)?
                }));
            }
        }
        Ok(Value::Array(folders))
    }

    pub(crate) fn decide_plugin_data(
        &self,
        id: &str,
        token: &str,
        decision: Decision,
    ) -> CoreResult<()> {
        let db = self.lock()?;
        let changed = match decision {
            Decision::Acknowledge => db.execute(
                "UPDATE core_plugin_data SET notice=0 WHERE plugin_id=?1 AND token=?2 AND notice=1",
                params![id, token],
            )?,
            Decision::Approve | Decision::Deny | Decision::Pause => {
                let next = match decision {
                    Decision::Approve => {
                        active(&db, id)?;
                        "enabled"
                    }
                    Decision::Deny => "denied",
                    _ => "paused",
                };
                db.execute(
                    "UPDATE core_plugin_data SET sync=?3,token=hex(randomblob(16))
                     WHERE plugin_id=?1 AND token=?2 AND (sync!='local' OR remote=1)
                       AND (?3!='denied' OR sync='pending')",
                    params![id, token, next],
                )?
            }
            Decision::DownloadAll | Decision::OnDemand => db.execute(
                "UPDATE core_plugin_data SET download_all=?3,token=hex(randomblob(16))
                 WHERE plugin_id=?1 AND token=?2 AND remote=1 AND sync NOT IN ('denied','paused')",
                params![id, token, matches!(decision, Decision::DownloadAll)],
            )?,
        };
        if changed != 1 {
            return Err(CoreError::new(
                "PLUGIN_DATA_CHANGED",
                "插件文件夹状态已更改，请重新确认",
            ));
        }
        drop(db);
        self.plugin_data.notify();
        Ok(())
    }
}
