//! Validation and notification center payload shared by the desktop and Android hosts.
use crate::core::error::{CoreError, CoreResult};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    title: String,
    body: String,
    pub(crate) temporary: bool,
    kind: Option<String>,
    priority: Option<u8>,
    delay: Option<u64>,
}

impl Message {
    fn validate(&self, from_plugin: bool) -> CoreResult<u64> {
        let delay = self.delay.unwrap_or_default();
        if self.title.trim().is_empty()
            || self.title.len() > 1024
            || self.body.len() > 8192
            || (from_plugin && delay > 0)
            || delay > 86400
            || self.priority.is_some_and(|p| p > 9)
        {
            return Err(CoreError::new(
                "INVALID_NOTIFICATION",
                "请检查通知标题、正文、优先级和延迟时间",
            ));
        }
        Ok(delay)
    }

    pub(crate) async fn wait_for_delivery(&self, from_plugin: bool) -> CoreResult<()> {
        let delay = self.validate(from_plugin)?;
        if delay > 0 {
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
        Ok(())
    }

    pub(crate) fn into_notice(self, plugin_id: Option<String>) -> Value {
        json!({
            "id": uuid::Uuid::new_v4(),
            "title": self.title,
            "body": self.body,
            "pluginId": plugin_id,
            "kind": self.kind,
            "priority": self.priority,
            "temporary": self.temporary
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message() -> Message {
        serde_json::from_value(json!({
            "title": "导入完成", "body": "2 条记录", "temporary": false,
            "priority": 7, "kind": "info"
        }))
        .unwrap()
    }

    #[test]
    fn plugin_notifications_use_immediate_delivery_and_preserve_metadata() {
        let mut input = message();
        assert_eq!(input.validate(true).unwrap(), 0);
        input.delay = Some(60);
        assert!(input.validate(true).is_err());
        assert_eq!(input.validate(false).unwrap(), 60);
        let notice = message().into_notice(Some("test.library".to_string()));
        assert_eq!(notice["pluginId"], "test.library");
        assert_eq!(notice["priority"], 7);
        assert_eq!(notice["kind"], "info");
        assert_eq!(notice["temporary"], false);
        assert_ne!(notice["id"], message().into_notice(None)["id"]);
    }

    #[test]
    fn rejects_invalid_content_priority_and_delay() {
        for invalid in [
            Message {
                title: " ".into(),
                ..message()
            },
            Message {
                title: "x".repeat(1025),
                ..message()
            },
            Message {
                body: "x".repeat(8193),
                ..message()
            },
            Message {
                priority: Some(10),
                ..message()
            },
            Message {
                delay: Some(86401),
                ..message()
            },
        ] {
            assert_eq!(
                invalid.validate(false).unwrap_err().code,
                "INVALID_NOTIFICATION"
            );
        }
    }
}
