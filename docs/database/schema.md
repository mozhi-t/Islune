# SQLite schema

Islune uses one `workspace.db`. `Database::open` enables WAL, foreign keys, a five-second busy timeout, SQLite length limits, and Core migrations. Each package registers its schema at installation. A fresh workspace starts without plugin tables. The [migration runner](migrations.md) applies the same ordered Core migrations to fresh and upgraded workspaces. Restore migrates a staged copy and reconciles it with local package declarations before replacing the active database.

All business tables have `id TEXT PRIMARY KEY`, `created_at`, `updated_at`, nullable `deleted_at`, and integer `version`. JSON fields are physically TEXT and decoded by DatabaseAPI; amounts use integer minor units. Each package owns its [definitions, indexes, policies and sync compatibility floor](../plugin-development/data.md) in `database/schema.json`. The host validates the declarations and applies them under the plugin namespace.

- Notes: documents, revisions, block_revisions, folders, tags, document_tags, links.
- Task list: events, tasks, series, subtasks, categories, reminders, recurrence.
- Fragments: items, tags, item_tags. Versioned rich documents and derived tag projections use the `fragments` namespace; see [fragment storage and identity migration](../architecture/fragments.md).
- Subscriptions: services, payments, categories, reminders. `price_minor` and `amount_minor` are INTEGER; currency totals must remain separate unless a dated exchange rate is provided.
- Whiteboard: boards, revisions, resources.

Core owns plugin metadata, ownership, grants and migrations; settings and scoped plugin key/value storage; dashboards and widgets; links and attachments; notifications and reminder jobs; sync operations, cursors, heads, deferred inbox, conflicts and resolutions; backup records; and an FTS5 search index.

DatabaseAPI supports select/insert/update/delete/restore, `includeDeleted` and `deletedOnly` filters. Normal deletes create versioned tombstones. `purge_record` is a Core-only operation requiring UI confirmation; it removes the current row while retaining synchronization tombstones/history for offline devices. This is not a forensic secure-erase guarantee. Notes and board updates save previous content in their revisions table in the same transaction.

Select requests accept `limit` (1–1000 per request, default 200) and optional `offset` (integer 0–1000000, default 0), including authorized Resource API queries. Invalid types, negative values and larger offsets return `INVALID_ARGUMENT`; validated integers are used in LIMIT/OFFSET. Sorting uses the requested column followed by `id` in the same ascending/descending direction; sorting by `id` uses it only once. This makes tied sort values deterministic across pages when data is unchanged. Offset paging does not create a snapshot across separate requests: concurrent inserts, deletes or edits to the sort column can move rows between pages, so consumers deduplicate IDs and invalidate/refetch when data changes. Consumers requiring complete statistics must read all pages or use a Core aggregate rather than treating one page as the full dataset.

Updates may include a positive integer `expectedVersion` alongside `table`, `where` and `values`. Inside the same IMMEDIATE transaction, Core compares it with every selected row before writing business data, revision history or sync operations. A mismatch returns `VERSION_CONFLICT` and commits no changes. The token is optional for trusted Core transactions; editors keep the version of the scene they opened rather than adopting an incoming query result. Whiteboard preserves conflicted scenes in local `draft.whiteboard.<id>` settings with attachment references and offers a separate copy and version comparison.

Core Dashboard layouts use `load_dashboard` / `save_dashboard`; the latter writes `core_dashboards` and the sync log atomically. Other generic settings remain local unless explicitly added to a future synchronization policy.

`core_search` contains Core-derived plain text and supports FTS queries plus a parameterized substring fallback for Chinese text. Disabled or uninstalled plugins are excluded from global results.
