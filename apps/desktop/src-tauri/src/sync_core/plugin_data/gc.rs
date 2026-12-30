//! Journal candidate chunks before sending them. A failed request may have
//! reached the server, so only a different, authenticated catalog ETag can
//! confirm which immutable revisions are safe to reclaim.
use super::{BTreeSet, Catalog, CoreResult, Folder, Uuid, changed, params};

impl Folder<'_> {
    pub(super) fn track_chunks(&self, revision: Uuid, blocks: u64) -> CoreResult<()> {
        if blocks == 0 {
            return Ok(());
        }
        let db = self.service.db.lock()?;
        self.check(&db)?;
        db.execute(
            "INSERT INTO core_plugin_data_gc(plugin_id,revision,blocks,guard_etag)
             VALUES(?1,?2,?3,?4) ON CONFLICT(plugin_id,revision) DO UPDATE SET
             blocks=excluded.blocks,guard_etag=excluded.guard_etag",
            params![
                self.id,
                revision.to_string(),
                u32::try_from(blocks).map_err(|_| changed())?,
                self.etag.unwrap_or_default()
            ],
        )?;
        Ok(())
    }

    pub(super) async fn reclaim(&self, catalog: &Catalog, current: &str) -> CoreResult<()> {
        let candidates = {
            let db = self.service.db.lock()?;
            self.check(&db)?;
            db.prepare(
                "SELECT revision,blocks FROM core_plugin_data_gc
                 WHERE plugin_id=?1 AND guard_etag<>?2 ORDER BY rowid LIMIT 128",
            )?
            .query_map(params![self.id, current], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
        };
        if candidates.is_empty() {
            return Ok(());
        }
        let live: BTreeSet<_> = catalog.files.values().map(|v| v.revision).collect();
        // Bound network work in one sync round. Delete from the tail so a
        // retry needs only the number of outstanding blocks.
        let mut budget = 128;
        for (revision, mut count) in candidates {
            let id = Uuid::parse_str(&revision).map_err(|_| changed())?;
            if !live.contains(&id) {
                while count != 0 && budget != 0 {
                    self.check(&*self.service.db.lock()?)?;
                    self.provider
                        .delete(&self.object(id, u64::from(count - 1)))
                        .await?;
                    count -= 1;
                    budget -= 1;
                }
                if count != 0 {
                    self.service.db.lock()?.execute(
                        "UPDATE core_plugin_data_gc SET blocks=?3 WHERE plugin_id=?1 AND revision=?2",
                        params![self.id,revision,count],
                    )?;
                    break;
                }
            }
            self.service.db.lock()?.execute(
                "DELETE FROM core_plugin_data_gc WHERE plugin_id=?1 AND revision=?2",
                params![self.id, revision],
            )?;
        }
        Ok(())
    }
}
