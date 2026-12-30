# Plugin data ownership

Plugins receive no SQLite path or connection. The Rust service resolves a logical table against `(plugin_id, logical_name)` in `core_plugin_tables`; naming prefixes alone never grant access. Core derives the plugin identity from its execution context.

Queries validate registered column names, values, sort keys and limits, then bind SQL parameters. No raw SQL, expressions, ATTACH, PRAGMA, triggers, views or arbitrary JOIN interface exists. Each plugin statement additionally runs under a table-specific SQLite authorizer and a two-second progress deadline; statements are prepared without a cache and finalized before the authorization context changes. The owning mutex covers each transaction.

`storage.own` is checked on every CRUD or key/value call. Disabled and uninstalled plugins are rejected. Grant revocation takes effect immediately. `register_plugin_with_grants` applies installation grants in the same transaction as schema preparation. Ordinary upgrades preserve revoked grants and do not silently grant newly requested permissions.

Cross-plugin requests go through ResourceAPI. Providers declare `contributes.resources` entries with a resource `type`, logical `table`, allowed `actions`, and optionally public `fields`. Consumers require `resources.read` / `resources.write` or a specific `resources.<provider>.<type>.<action>` grant. Providers must be installed and enabled. Exports can expose less than the underlying row.

Uninstall retains ownership, schema and user data by default, permitting a later reinstall. Explicit data purging emits tombstones. An uninstalled plugin cannot use the service, and incoming changes for it remain in the deferred inbox.

The host validates [declarative migrations](../plugin-development/migrations.md) against the stored schema and ownership registry. Old physical names remain reserved for routing signed historical records. A retired table or column is removed from plugin access after its data is archived in Core. Reinstallation must match the retained namespace and migration history. Missing code and revoked storage grants prevent execution of migration callbacks.
