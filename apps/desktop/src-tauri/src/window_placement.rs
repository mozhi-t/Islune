use std::{ffi::OsString, path::Path, path::PathBuf};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};
use tauri_plugin_window_state::{StateFlags, WindowExt};

// Core data and window state must use the same debug-only isolation boundary.
// Otherwise a native test with an isolated database still overwrites the user's
// app_config_dir/.window-state.json when the window-state plugin exits.
pub(super) fn data_directory_override() -> Option<PathBuf> {
    absolute_data_directory(std::env::var_os("ISLUNE_DATA_DIR"), cfg!(debug_assertions))
}

fn absolute_data_directory(candidate: Option<OsString>, debug: bool) -> Option<PathBuf> {
    candidate
        .map(PathBuf::from)
        .filter(|path| debug && path.is_absolute())
}

fn retained_state_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::MAXIMIZED
}

fn state_filename(isolated_data_dir: Option<&Path>) -> String {
    isolated_data_dir
        .map(|dir| dir.join(tauri_plugin_window_state::DEFAULT_FILENAME))
        .unwrap_or_else(|| PathBuf::from(tauri_plugin_window_state::DEFAULT_FILENAME))
        .to_string_lossy()
        .into_owned()
}

pub(super) fn state_plugin<R: Runtime>(
    isolated_data_dir: Option<&Path>,
) -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_window_state::Builder::default()
        .with_state_flags(retained_state_flags())
        // The plugin joins this with app_config_dir; an absolute debug path
        // deliberately replaces that base rather than sharing personal state.
        .with_filename(state_filename(isolated_data_dir))
        // Restore main manually: size -> primary monitor center -> maximized.
        // Restoring a previous position first can maximize on a stale monitor.
        .skip_initial_state("main")
        .build()
}

pub(super) fn restore_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Err(error) = window.restore_state(StateFlags::SIZE) {
        log::warn!("Could not restore main window size: {error}");
    }
    if let Err(error) = center_on_primary(&window) {
        log::warn!("Could not center main window on the primary monitor: {error}");
    }
    if let Err(error) = window.restore_state(StateFlags::MAXIMIZED) {
        log::warn!("Could not restore main window maximization: {error}");
    }
}

fn center_on_primary<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else {
        // Some window managers do not expose a primary monitor. Use their
        // built-in centering without ever restoring a historical coordinate.
        return window.center();
    };
    let work_area = monitor.work_area();
    let before_move = window.outer_size()?;
    window.set_position(centered_position(
        work_area.position,
        work_area.size,
        before_move,
    ))?;
    // Moving between monitors can change the frame's physical size under DPI
    // scaling. Recenter using the resulting size, never mixing logical units.
    let after_move = window.outer_size()?;
    if after_move != before_move {
        window.set_position(centered_position(
            work_area.position,
            work_area.size,
            after_move,
        ))?;
    }
    Ok(())
}

fn centered_position(
    work_origin: PhysicalPosition<i32>,
    work_size: PhysicalSize<u32>,
    window_size: PhysicalSize<u32>,
) -> PhysicalPosition<i32> {
    fn axis(origin: i32, available: u32, extent: u32) -> i32 {
        // Keep oversized windows' title bars inside the work area while
        // preserving the user's saved size. i64 avoids negative-origin overflow.
        let offset = i64::from(available.saturating_sub(extent)) / 2;
        (i64::from(origin) + offset).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    }
    PhysicalPosition::new(
        axis(work_origin.x, work_size.width, window_size.width),
        axis(work_origin.y, work_size.height, window_size.height),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_on_primary_work_area_without_left_monitor_coordinates() {
        assert_eq!(
            centered_position(
                PhysicalPosition::new(0, 0),
                PhysicalSize::new(1920, 1032),
                PhysicalSize::new(1440, 950),
            ),
            PhysicalPosition::new(240, 41),
        );
    }

    #[test]
    fn centers_on_a_primary_monitor_with_a_negative_origin() {
        assert_eq!(
            centered_position(
                PhysicalPosition::new(-2560, -1440),
                PhysicalSize::new(2560, 1392),
                PhysicalSize::new(1440, 950),
            ),
            PhysicalPosition::new(-2000, -1219),
        );
    }

    #[test]
    fn uses_physical_pixels_for_scaled_monitors_and_taskbar_offsets() {
        assert_eq!(
            centered_position(
                PhysicalPosition::new(96, 60),
                PhysicalSize::new(3744, 2040),
                PhysicalSize::new(2160, 1425),
            ),
            PhysicalPosition::new(888, 367),
        );
    }

    #[test]
    fn oversized_window_keeps_top_left_inside_work_area_without_resizing() {
        assert_eq!(
            centered_position(
                PhysicalPosition::new(0, 40),
                PhysicalSize::new(1280, 680),
                PhysicalSize::new(1440, 950),
            ),
            PhysicalPosition::new(0, 40),
        );
    }

    #[test]
    fn coordinates_do_not_overflow_at_extreme_monitor_origins() {
        assert_eq!(
            centered_position(
                PhysicalPosition::new(i32::MAX - 10, i32::MIN),
                PhysicalSize::new(u32::MAX, u32::MAX),
                PhysicalSize::new(1, 1),
            ),
            PhysicalPosition::new(i32::MAX, -1),
        );
    }

    #[test]
    fn retains_size_and_maximization_without_saved_positions_or_visibility() {
        let flags = retained_state_flags();
        assert!(flags.contains(StateFlags::SIZE | StateFlags::MAXIMIZED));
        assert!(!flags.intersects(
            StateFlags::POSITION
                | StateFlags::VISIBLE
                | StateFlags::FULLSCREEN
                | StateFlags::DECORATIONS
        ));
    }

    #[test]
    fn debug_absolute_data_directory_overrides_the_plugin_config_base() {
        let isolated = std::env::temp_dir().join("islune-window-state-test");
        let resolved = absolute_data_directory(Some(isolated.clone().into_os_string()), true);
        let filename = state_filename(resolved.as_deref());
        let config_base = std::env::temp_dir().join("unrelated-personal-config");
        assert_eq!(
            config_base.join(filename),
            isolated.join(tauri_plugin_window_state::DEFAULT_FILENAME),
        );
    }

    #[test]
    fn relative_or_release_data_overrides_do_not_redirect_state() {
        assert!(absolute_data_directory(Some("relative-data".into()), true).is_none());
        let absolute = std::env::temp_dir().join("islune-release-override");
        assert!(absolute_data_directory(Some(absolute.into_os_string()), false).is_none());
        assert!(absolute_data_directory(None, true).is_none());
        assert_eq!(
            state_filename(None),
            tauri_plugin_window_state::DEFAULT_FILENAME
        );
    }
}
