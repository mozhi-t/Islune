-- Both pre-release and development builds used version 1. Normalize their column
-- order and constraints, including settings_json appended by the old upgrader.
ALTER TABLE core_settings RENAME TO core_settings_v1;
CREATE TABLE core_settings(scope TEXT NOT NULL CHECK(scope IN ('app','plugin')),owner_id TEXT NOT NULL,key TEXT NOT NULL,section TEXT NOT NULL DEFAULT '',value TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),updated_at TEXT NOT NULL,PRIMARY KEY(scope,owner_id,section,key));

CREATE TABLE core_plugins_v2(id TEXT PRIMARY KEY,name TEXT NOT NULL,version TEXT NOT NULL,api_version TEXT NOT NULL,db_namespace TEXT NOT NULL UNIQUE,manifest TEXT NOT NULL,settings_json TEXT,schema_json TEXT NOT NULL,schema_version INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,installed INTEGER NOT NULL DEFAULT 1,official INTEGER NOT NULL DEFAULT 0,installed_at TEXT NOT NULL,updated_at TEXT NOT NULL);
INSERT INTO core_plugins_v2
    SELECT id,name,version,api_version,db_namespace,manifest,settings_json,schema_json,
           schema_version,enabled,installed,official,installed_at,updated_at FROM core_plugins;
DROP TABLE core_plugins;
ALTER TABLE core_plugins_v2 RENAME TO core_plugins;

CREATE TABLE IF NOT EXISTS core_plugin_data(
    plugin_id TEXT PRIMARY KEY, name TEXT NOT NULL, notice INTEGER NOT NULL DEFAULT 0,
    sync TEXT NOT NULL DEFAULT 'local' CHECK(sync IN ('local','pending','enabled','denied','paused')),
    remote INTEGER NOT NULL DEFAULT 0, download_all INTEGER, etag TEXT, preset INTEGER, preset_version TEXT,
    remote_count INTEGER NOT NULL DEFAULT 0, remote_bytes INTEGER NOT NULL DEFAULT 0,
    token TEXT NOT NULL DEFAULT (hex(randomblob(16))), purge_pending INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS core_plugin_data_files(
    plugin_id TEXT NOT NULL REFERENCES core_plugin_data(plugin_id) ON DELETE CASCADE,
    path TEXT NOT NULL, remote TEXT, base TEXT, stamp TEXT, requested INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(plugin_id,path)
);
CREATE INDEX IF NOT EXISTS idx_plugin_data_removed ON core_plugin_data_files(plugin_id) WHERE removed=1;
CREATE INDEX IF NOT EXISTS idx_plugin_data_requested ON core_plugin_data_files(plugin_id) WHERE requested=1;
CREATE TABLE IF NOT EXISTS core_plugin_data_gc(
    plugin_id TEXT NOT NULL REFERENCES core_plugin_data(plugin_id) ON DELETE CASCADE,
    revision TEXT NOT NULL, blocks INTEGER NOT NULL, guard_etag TEXT NOT NULL,
    PRIMARY KEY(plugin_id,revision)
);

CREATE TABLE IF NOT EXISTS core_plugin_jobs(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,job_id TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'scheduler',entrypoint TEXT NOT NULL,payload TEXT NOT NULL,available_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,claimed_at TEXT,completed_at TEXT,UNIQUE(plugin_id,job_id));
CREATE INDEX IF NOT EXISTS idx_plugin_jobs_due ON core_plugin_jobs(status,available_at);
CREATE TABLE IF NOT EXISTS core_event_subscriptions(plugin_id TEXT NOT NULL,topic TEXT NOT NULL,entrypoint TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(plugin_id,topic,entrypoint));
CREATE TABLE IF NOT EXISTS core_events(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,topic TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
