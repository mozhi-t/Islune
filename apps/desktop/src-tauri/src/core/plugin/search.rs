use super::manager::PluginManager;
use crate::core::error::{CoreError, CoreResult};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

const PROVIDER_LIMIT: usize = 16;
const HIT_LIMIT: usize = 10;
const SEARCH_BUDGET: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderHit {
    id: String,
    title: String,
    #[serde(default)]
    excerpt: Option<String>,
    page_id: String,
    #[serde(default)]
    payload: Value,
}

fn invalid() -> CoreError {
    CoreError::new("INVALID_SEARCH_RESULTS", "搜索提供者返回了无效结果")
}

fn normalize(
    output: Value,
    plugin: &str,
    provider: &str,
    pages: &[Value],
) -> CoreResult<Vec<Value>> {
    let hits: Vec<ProviderHit> = serde_json::from_value(output).map_err(|_| invalid())?;
    if hits.len() > HIT_LIMIT {
        return Err(invalid());
    }
    let mut seen = HashSet::new();
    hits.into_iter().map(|hit| {
        let declared_page = pages.iter().any(|page| page["pluginId"] == plugin && page["id"] == hit.page_id);
        if hit.id.is_empty() || hit.id.chars().count() > 256 || hit.title.trim().is_empty()
            || hit.title.chars().count() > 200 || hit.excerpt.as_ref().is_some_and(|text| text.chars().count() > 500)
            || !declared_page || serde_json::to_vec(&hit.payload)?.len() > 8192
            || !seen.insert(hit.id.clone()) { return Err(invalid()); }
        Ok(json!({"id":hit.id,"title":hit.title,"excerpt":hit.excerpt,"pluginId":plugin,"providerId":provider,"pageId":hit.page_id,"payload":hit.payload}))
    }).collect()
}

/// Every invocation uses the ordinary identity-bound host and its timeout/fuel limits.
/// A slow or broken provider cannot discard results from other providers.
pub fn search(manager: &PluginManager, query: &str) -> CoreResult<Value> {
    let Ok(_guard) = manager.search_gate.try_lock() else {
        return Ok(
            json!({"results":[],"failures":[{"pluginId":"core","providerId":"search","code":"SEARCH_BUSY","message":"上一次插件搜索仍在运行，请稍后重试"}]}),
        );
    };
    let registry = manager.contributions()?;
    let pages = registry["pages"].as_array().cloned().unwrap_or_default();
    let mut providers = registry["search"].as_array().cloned().unwrap_or_default();
    providers.retain(|provider| {
        !provider["pluginId"]
            .as_str()
            .unwrap_or("")
            .starts_with("official.")
    });
    providers.sort_by_key(|provider| {
        (
            provider["pluginId"].as_str().unwrap_or("").to_owned(),
            provider["id"].as_str().unwrap_or("").to_owned(),
        )
    });
    let mut results = Vec::new();
    let mut failures = Vec::new();
    let started = Instant::now();
    for (index, provider) in providers.iter().enumerate() {
        let plugin = provider["pluginId"].as_str().unwrap_or("");
        let id = provider["id"].as_str().unwrap_or("");
        let entrypoint = provider["entrypoint"].as_str().unwrap_or("");
        let result = if index >= PROVIDER_LIMIT || started.elapsed() >= SEARCH_BUDGET {
            Err(CoreError::new(
                "SEARCH_BUDGET_EXCEEDED",
                "搜索提供者较多或响应较慢，请缩小关键词后重试",
            ))
        } else {
            manager
                .invoke(plugin, entrypoint, json!({"query":query,"limit":HIT_LIMIT}))
                .and_then(|output| normalize(output, plugin, id, &pages))
        };
        match result {
            Ok(hits) => results.extend(hits),
            Err(error) => failures.push(json!({"pluginId":plugin,"providerId":id,"code":error.code,"message":error.message})),
        }
    }
    Ok(json!({"results":results,"failures":failures}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pages() -> Vec<Value> {
        vec![json!({"pluginId":"com.example.focus","id":"history"})]
    }
    #[test]
    fn search_binds_identity_and_only_opens_own_declared_pages() {
        let hit =
            json!({"id":"one","title":"Focus","pageId":"history","payload":{"resourceId":"one"}});
        let result = normalize(json!([hit]), "com.example.focus", "sessions", &pages()).unwrap();
        assert_eq!(result[0]["pluginId"], "com.example.focus");
        assert_eq!(result[0]["providerId"], "sessions");
        for malicious in [
            json!({"id":"one","title":"Focus","pageId":"history","pluginId":"official.notes"}),
            json!({"id":"one","title":"Focus","pageId":"https://example.com"}),
            json!({"id":"one","title":"Focus","pageId":"undeclared"}),
        ] {
            assert!(
                normalize(
                    json!([malicious]),
                    "com.example.focus",
                    "sessions",
                    &pages()
                )
                .is_err()
            );
        }
    }
    #[test]
    fn rejects_duplicate_ids_excessive_hits_and_oversized_payloads() {
        let hit = json!({"id":"one","title":"Focus","pageId":"history"});
        assert!(
            normalize(
                json!([hit.clone(), hit.clone()]),
                "com.example.focus",
                "sessions",
                &pages()
            )
            .is_err()
        );
        assert!(
            normalize(
                json!(vec![hit; HIT_LIMIT + 1]),
                "com.example.focus",
                "sessions",
                &pages()
            )
            .is_err()
        );
        assert!(
            normalize(
                json!([{"id":"one","title":"Focus","pageId":"history","payload":"a".repeat(9000)}]),
                "com.example.focus",
                "sessions",
                &pages()
            )
            .is_err()
        );
    }
}
