pub(crate) struct Pane {
    pub(crate) id: String,
    pub(crate) plugin_id: String,
    pub(crate) label: String,
    pub(crate) token: String,
    pub(crate) embedded: bool,
    pub(crate) widget: bool,
    pub(crate) active: bool,
}

// Frontend expiry normally closes a page first. Enforce the same bound if a
// close races a new open. The last active page is at the end, ignoring widgets.
const MAX_PLUGIN_PAGES: usize = 5;

pub(crate) fn replacement(views: &[Pane], plugin_id: &str) -> Option<usize> {
    if let Some(index) = views
        .iter()
        .position(|v| !v.widget && v.plugin_id == plugin_id)
    {
        return Some(index);
    }
    let mut pages = views.iter().enumerate().filter(|(_, pane)| !pane.widget);
    let (oldest, _) = pages.next()?;
    (pages.count() >= MAX_PLUGIN_PAGES - 1).then_some(oldest)
}

pub(crate) fn present(views: &mut Vec<Pane>, index: usize, active: bool) {
    if views[index].widget {
        return;
    }
    if active {
        for pane in views.iter_mut().filter(|pane| !pane.widget) {
            pane.active = false;
        }
        let mut pane = views.remove(index);
        pane.active = true;
        views.push(pane);
    } else {
        views[index].active = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(id: &str, widget: bool) -> Pane {
        Pane {
            id: id.into(),
            plugin_id: id.into(),
            label: format!("plugin-{id}"),
            token: id.into(),
            embedded: true,
            widget,
            active: widget,
        }
    }

    #[test]
    fn activation_preserves_bindings_and_never_evicts_a_dashboard_widget() {
        let mut views = vec![
            pane("notes", true),
            pane("notes", false),
            pane("tasks", false),
        ];
        present(&mut views, 1, true);
        assert!(views[0].active);
        assert!(!views[1].active);
        assert!(views[2].active);
        assert!(views[2].embedded);
        assert_eq!(views[2].label, "plugin-notes");
        assert_eq!(views[2].token, "notes");
        assert_eq!(replacement(&views, "notes"), Some(2));
        assert_eq!(replacement(&views, "other"), None);
        views.extend(["a", "b", "c"].map(|id| pane(id, false)));
        assert_eq!(replacement(&views, "other"), Some(1));
        present(&mut views, 1, true);
        assert_eq!(views.last().unwrap().id, "tasks");
        assert!(!views[1].active);
        assert_eq!(views[replacement(&views, "other").unwrap()].id, "notes");
        present(&mut views, 5, false);
        assert!(!views.iter().any(|v| !v.widget && v.active));
        assert!(views[0].active);
    }
}
