//! Small independent packages for storage, search, permissions and sync contract tests.
use super::{CoreResult, Database};
use serde_json::json;

impl Database {
    pub(crate) fn seed_test_packages(&self) -> CoreResult<()> {
        self.register_plugin(
            &json!({"id":"org.example.library","name":"Library","version":"1.0.0","apiVersion":"1.x","dbNamespace":"library",
                "permissions":["storage.own","resources.read","resources.write"],
                "contributes":{"resources":[{"type":"documents","table":"documents","actions":["read","create"]}]}}),
            &json!({"schemaVersion":1,"tables":[
                {"name":"documents","columns":[
                    {"name":"title","type":"TEXT","default":""},{"name":"content","type":"JSON","default":{}},
                    {"name":"plain_text","type":"TEXT","default":""},{"name":"purged_at","type":"TEXT"},
                    {"name":"trash_expires_at","type":"TEXT"}
                ],"search":{"title":"title","fields":["plain_text","content"]},"retention":{"days":30,"tombstone":true}},
                {"name":"revisions","columns":[{"name":"title","type":"TEXT"}]}
            ]})
        )?;
        self.register_plugin(
            &json!({"id":"org.example.store","name":"Store","version":"1.0.0","apiVersion":"1.x","dbNamespace":"store","permissions":["storage.own"]}),
            &json!({"schemaVersion":1,"tables":[{"name":"services","columns":[{"name":"name","type":"TEXT"},{"name":"price_minor","type":"INTEGER"}]}]})
        )
    }
}
