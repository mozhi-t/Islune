use std::{
    borrow::Cow,
    env, fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};

use tauri::{
    App, Assets, Manager, Runtime,
    utils::assets::{AssetKey, AssetsIter, CspHash},
};

// Both processes load the same external frontend. A second, default
// generate_context! would embed dist and relink the DLL after every Vite build.
pub(super) fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!(assets = FrontendAssets::default())
}

#[derive(Default)]
struct FrontendAssets(OnceLock<FrontendDirectory>);

struct FrontendDirectory {
    root: PathBuf,
    keys: Vec<String>,
}

impl FrontendDirectory {
    fn open(root: &Path) -> Option<Self> {
        let root = root.canonicalize().ok()?;
        let mut keys = Vec::new();
        let mut directories = vec![root.clone()];
        while let Some(directory) = directories.pop() {
            for entry in fs::read_dir(directory).ok()?.flatten() {
                let path = entry.path();
                let kind = entry.file_type().ok()?;
                if kind.is_dir() {
                    directories.push(path);
                } else if kind.is_file() {
                    let relative = path.strip_prefix(&root).ok()?.to_str()?;
                    keys.push(format!("/{}", relative.replace('\\', "/")));
                }
            }
        }
        keys.sort_unstable();
        keys.binary_search_by(|key| key.as_str().cmp("/index.html"))
            .ok()?;
        Some(Self { root, keys })
    }

    fn read(&self, key: &str) -> Option<Vec<u8>> {
        self.keys
            .binary_search_by(|known| known.as_str().cmp(key))
            .ok()?;
        let path = self.root.join(key.strip_prefix('/')?).canonicalize().ok()?;
        if !path.starts_with(&self.root) {
            return None;
        }
        fs::read(path).ok()
    }
}

impl<R: Runtime> Assets<R> for FrontendAssets {
    fn setup(&self, app: &App<R>) {
        let bundled = app
            .path()
            .resource_dir()
            .ok()
            .and_then(|path| FrontendDirectory::open(&path.join("app")));
        let directory = bundled.or_else(|| {
            // Preserve direct launches from Cargo's output directory during development.
            let profile = Path::new(env!("OUT_DIR")).ancestors().nth(3)?;
            let executable = env::current_exe().ok()?;
            if executable.parent()?.canonicalize().ok()? != profile.canonicalize().ok()? {
                return None;
            }
            FrontendDirectory::open(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist"))
        });
        if let Some(directory) = directory {
            let _ = self.0.set(directory);
        }
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        self.0.get()?.read(key.as_ref()).map(Cow::Owned)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(self.0.get().into_iter().flat_map(|directory| {
            directory.keys.iter().filter_map(|key| {
                Some((
                    Cow::Borrowed(key.as_str()),
                    Cow::Owned(directory.read(key)?),
                ))
            })
        }))
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        // Vite's entry uses external scripts and styles served on Tauri's application origin.
        Box::new(std::iter::empty())
    }
}
