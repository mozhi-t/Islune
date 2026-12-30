use std::path::{Path, PathBuf};

pub(super) const PROGRAM: &str = "Islune.AppImage";
pub(super) const UNINSTALLER: &str = "islune-uninstall.AppImage";

fn quoted_path(path: &Path) -> String {
    // Exec quoting is decoded twice by desktop-entry implementations.
    path.to_string_lossy()
        .chars()
        .fold(String::new(), |mut exec, character| {
            match character {
                '\\' => exec.push_str("\\\\\\\\"),
                '"' | '`' | '$' => {
                    exec.push_str("\\\\");
                    exec.push(character);
                }
                '%' => exec.push_str("%%"),
                _ => exec.push(character),
            }
            exec
        })
}

pub(super) fn entries(install: &Path, applications: &Path) -> [(PathBuf, String); 2] {
    let icon = install.join("islune.png");
    let suffix = install
        .as_os_str()
        .as_encoded_bytes()
        .iter()
        .fold(0xcbf29ce484222325_u64, |hash, byte| {
            (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
        });
    [
        ("Islune", PROGRAM, "islune"),
        ("卸载 Islune", UNINSTALLER, "islune-uninstall"),
    ]
    .map(|(label, binary, id)| {
        let path = install.join(binary);
        let exec = quoted_path(&path);
        // Pass one URI as a separate argument. Never route links to the uninstaller.
        let (argument, handler) = if binary == PROGRAM {
            (" %u", "MimeType=x-scheme-handler/islune;\n")
        } else {
            ("", "")
        };
        (
            applications.join(format!("io.github.mozhi-t.{id}-{suffix:x}.desktop")),
            format!(
                "[Desktop Entry]\nType=Application\nName={label}\n\
                 Exec=\"{exec}\"{argument}\n{handler}Icon={}\n\
                 Terminal=false\nCategories=Utility;\n",
                icon.display(),
            ),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_main_launcher_accepts_one_islune_uri() {
        let [(_, main), (_, uninstall)] =
            entries(Path::new("/test/Islune 100%"), Path::new("/apps"));
        let exec = |text: &str| {
            text.lines()
                .find(|line| line.starts_with("Exec="))
                .unwrap()
                .to_owned()
        };
        assert!(exec(&main).contains("Islune 100%%"));
        assert!(exec(&main).ends_with("Islune.AppImage\" %u"));
        assert!(
            main.lines()
                .any(|line| line == "MimeType=x-scheme-handler/islune;")
        );
        assert!(exec(&uninstall).ends_with("islune-uninstall.AppImage\""));
        assert!(!uninstall.contains("MimeType="));
    }
}
