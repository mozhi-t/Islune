use super::{
    super::error::{CoreError, CoreResult},
    CoreServices,
    database::{self, query},
    unavailable,
};
use rusqlite::params;
use serde_json::{Value, json};

impl CoreServices {
    pub(super) fn convert_idea(&self, caller: &str, payload: Value) -> CoreResult<Value> {
        let source = &payload["source"];
        if caller != "official.fragments"
            || source["pluginId"] != "official.fragments"
            || source["resourceType"] != "items"
        {
            return Err(CoreError::new(
                "PERMISSION_DENIED",
                "只有想法插件可以转换自己的想法",
            ));
        }
        let id = source["resourceId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| CoreError::new("INVALID_ARGUMENT", "缺少想法 ID"))?;
        let target = payload["target"].as_str().unwrap_or_default();
        if !["note", "task", "whiteboard"].contains(&target) {
            return Err(CoreError::new("INVALID_ARGUMENT", "不支持此转换目标"));
        }
        let mut connection = self.db.connection.lock().map_err(|_| unavailable())?;
        let transaction =
            connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        database::ensure_active(&transaction, caller)?;
        database::require_permission(&transaction, caller, "storage.own")?;
        let rows = query::resource_query(
            &transaction,
            caller,
            &json!({"provider":"official.fragments","resource":"items","action":"read","where":{"id":id},"limit":1}),
        )?;
        let idea = rows
            .as_array()
            .and_then(|rows| rows.first())
            .cloned()
            .ok_or_else(|| CoreError::new("RESOURCE_NOT_FOUND", "想法不存在或已删除"))?;
        let mut conversions = idea
            .get("converted_to")
            .filter(|value| value.is_object())
            .cloned()
            .unwrap_or(json!({}));
        if let Some(reference) = conversions.get(target).filter(|value| !value.is_null()) {
            return Ok(json!({"reference":reference,"alreadyConverted":true}));
        }
        let content = idea["content"].as_str().unwrap_or_default();
        let title = idea["title"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                content
                    .lines()
                    .next()
                    .unwrap_or("未命名想法")
                    .chars()
                    .take(80)
                    .collect()
            });
        let time = chrono::Utc::now().to_rfc3339();
        let (provider, resource, result) = match target {
            "note" => {
                let mut paragraphs = content
                    .lines()
                    .map(|line| {
                        if line.is_empty() {
                            json!({"type":"paragraph"})
                        } else {
                            json!({"type":"paragraph","content":[{"type":"text","text":line}]})
                        }
                    })
                    .collect::<Vec<_>>();
                if paragraphs.is_empty() {
                    paragraphs.push(json!({"type":"paragraph"}));
                }
                let result = query::resource_create(
                    &transaction,
                    caller,
                    &json!({"provider":"official.notes","resource":"documents","values":{"title":title,"content":{"type":"doc","content":paragraphs},"plain_text":content,"tags":idea["tags"]}}),
                )?;
                ("official.notes", "documents", result)
            }
            "task" => {
                let result = query::resource_create(
                    &transaction,
                    caller,
                    &json!({"provider":"official.task-list","resource":"tasks","values":{"title":title,"description":content,"tags":idea["tags"]}}),
                )?;
                ("official.task-list", "tasks", result)
            }
            _ => {
                let element = idea_element(content, &time);
                let result = if let Some(board_id) =
                    payload["targetId"].as_str().filter(|s| !s.is_empty())
                {
                    // This narrowly scoped Core conversion is explicitly authorized by resources.write;
                    // callers never choose the provider table or arbitrary fields to mutate.
                    database::require_permission(&transaction, caller, "resources.write")?;
                    let boards = query::resource_query(
                        &transaction,
                        caller,
                        &json!({"provider":"official.whiteboard","resource":"boards","where":{"id":board_id},"limit":1}),
                    )?;
                    let board = boards
                        .as_array()
                        .and_then(|values| values.first())
                        .ok_or_else(|| CoreError::new("RESOURCE_NOT_FOUND", "目标白板不存在"))?;
                    let mut elements = board["elements"].as_array().cloned().unwrap_or_default();
                    elements.push(element);
                    query::mutate(
                        &transaction,
                        "official.whiteboard",
                        "update",
                        json!({"table":"boards","where":{"id":board_id},"values":{"elements":elements}}),
                        false,
                    )?
                } else {
                    query::resource_create(
                        &transaction,
                        caller,
                        &json!({"provider":"official.whiteboard","resource":"boards","values":{"title":title,"elements":[element]}}),
                    )?
                };
                ("official.whiteboard", "boards", result)
            }
        };
        let target_id = result["id"]
            .as_str()
            .ok_or_else(|| CoreError::new("INVALID_RESOURCE", "目标资源缺少 ID"))?;
        let reference = json!({"pluginId":provider,"resourceType":resource,"resourceId":target_id});
        conversions[target] = reference.clone();
        query::mutate(
            &transaction,
            caller,
            "update",
            json!({"table":"items","where":{"id":id},"values":{"status":"converted","converted_to":conversions}}),
            false,
        )?;
        transaction.execute("INSERT INTO core_resource_links(id,source_plugin_id,source_type,source_id,target_plugin_id,target_type,target_id,created_at) VALUES(?1,?2,'items',?3,?4,?5,?6,?7)",params![uuid::Uuid::new_v4().to_string(),caller,id,provider,resource,target_id,time])?;
        transaction.commit()?;
        Ok(json!({"reference":reference,"resource":result,"alreadyConverted":false}))
    }
}

fn idea_element(content: &str, _time: &str) -> Value {
    let text = if content.is_empty() {
        "新想法"
    } else {
        content
    };
    json!({"id":uuid::Uuid::new_v4().to_string(),"type":"text","x":120,"y":120,"width":400,"height":(text.lines().count().max(1)*30),"angle":0,"strokeColor":"#1e1e1e","backgroundColor":"transparent","fillStyle":"solid","strokeWidth":1,"strokeStyle":"solid","roughness":0,"opacity":100,"groupIds":[],"frameId":null,"roundness":null,"seed":1,"version":1,"versionNonce":1,"isDeleted":false,"boundElements":null,"updated":chrono::Utc::now().timestamp_millis(),"link":null,"locked":false,"text":text,"fontSize":20,"fontFamily":1,"textAlign":"left","verticalAlign":"top","containerId":null,"originalText":text,"autoResize":true,"lineHeight":1.25})
}
