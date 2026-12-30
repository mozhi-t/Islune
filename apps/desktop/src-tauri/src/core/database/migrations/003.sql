-- Private recovery data, never part of a plugin's queryable namespace.
CREATE TABLE core_retired_data(
    plugin_id TEXT NOT NULL, table_name TEXT NOT NULL, record_id TEXT NOT NULL,
    source_version INTEGER NOT NULL, retired_version INTEGER NOT NULL, payload TEXT NOT NULL,
    revision TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(plugin_id,table_name,record_id,retired_version,revision)
);
CREATE TABLE core_plugin_aliases(
    physical_name TEXT PRIMARY KEY, plugin_id TEXT NOT NULL REFERENCES core_plugins(id),
    logical_name TEXT, retired_version INTEGER NOT NULL
);
CREATE INDEX idx_plugin_aliases_owner ON core_plugin_aliases(plugin_id);
CREATE INDEX idx_sync_inbox_stream ON core_sync_inbox(
    json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.device_id'),
    json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.sequence')
);

CREATE INDEX idx_sync_inbox_record ON core_sync_inbox(
    json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.record_id')
);

-- Some intermediate builds had already removed this cache. Transfer the beta
-- revisions into private recovery storage before retiring the physical table.
CREATE TABLE IF NOT EXISTS core_note_block_versions(
    document_id TEXT NOT NULL,block_id TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(document_id,block_id)
);
INSERT INTO core_retired_data(plugin_id,table_name,record_id,source_version,retired_version,payload)
    SELECT 'official.notes','core_note_block_versions',json_array(document_id,block_id),1,3,
           json_object('document_id',document_id,'block_id',block_id,'revision',revision)
    FROM core_note_block_versions;
DROP TABLE core_note_block_versions;
