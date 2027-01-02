use serde_json::Value;

#[derive(Debug, PartialEq)]
pub(crate) struct UiEntry<'a> {
    /// Relative to the package root, for the runtime's validated asset lookup.
    pub package_path: &'a str,
    /// Relative to the WebView's root, which already points at the ui directory.
    pub web_path: &'a str,
}

pub(crate) fn resolve<'a>(page: &'a Value, entrypoints: &'a Value) -> Option<UiEntry<'a>> {
    let package_path = page["mobilePath"]
        .as_str()
        .or_else(|| entrypoints["mobileUi"].as_str())
        .or_else(|| page["path"].as_str().filter(|path| path.starts_with("ui/")))
        .or_else(|| entrypoints["ui"].as_str())?;
    Some(UiEntry {
        package_path,
        web_path: package_path.strip_prefix("ui/")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn page_then_mobile_then_shared_entries_preserve_subdirectories() {
        let mut page = json!({"mobilePath":"ui/ui/phone.html","path":"ui/pages/records.html"});
        let mut entries = json!({"mobileUi":"ui/phone.html", "ui":"ui/index.html"});
        assert_eq!(
            resolve(&page, &entries),
            Some(UiEntry {
                package_path: "ui/ui/phone.html",
                web_path: "ui/phone.html",
            })
        );
        page["mobilePath"] = Value::Null;
        assert_eq!(resolve(&page, &entries).unwrap().web_path, "phone.html");
        entries["mobileUi"] = Value::Null;
        assert_eq!(
            resolve(&page, &entries).unwrap().web_path,
            "pages/records.html"
        );
        page["path"] = json!("records");
        assert_eq!(resolve(&page, &entries).unwrap().web_path, "index.html");
    }

    #[test]
    fn widgets_use_the_package_ui_and_missing_or_external_entries_are_not_loaded() {
        let entries = json!({"mobileUi":"ui/widgets.html","ui":"ui/index.html"});
        assert_eq!(
            resolve(&Value::Null, &entries).unwrap().web_path,
            "widgets.html"
        );
        assert_eq!(resolve(&Value::Null, &json!({})), None);
        assert_eq!(
            resolve(&json!({"mobilePath":"other/records.html"}), &entries),
            None
        );
    }
}
