use super::{
    BTreeMap, BTreeSet, CoreResult, Entry, Sha256, Uuid, changed, conflict, encryption, files,
    plugin_data,
};
use serde::{Deserialize, Serialize};
use sha2::Digest;

pub(super) const CHUNK: usize = 4 * 1024 * 1024;
pub(super) const CATALOG_LIMIT: usize = 32 * 1024 * 1024;
pub(super) const DIRECTORY: &str = "directory";
pub(super) const DELETED: &str = "deleted";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Catalog {
    pub(super) version: u8,
    pub(super) plugin_id: String,
    pub(super) plugin_version: String,
    pub(super) name: String,
    pub(super) download_all: Option<bool>,
    pub(super) files: BTreeMap<String, Version>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Version {
    pub(super) kind: Kind,
    pub(super) revision: Uuid,
    pub(super) size: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(super) sha256: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    File,
    Directory,
    Deleted,
}

impl Version {
    pub(super) fn fingerprint(&self) -> &str {
        match self.kind {
            Kind::File => &self.sha256,
            Kind::Directory => DIRECTORY,
            Kind::Deleted => DELETED,
        }
    }

    pub(super) async fn from_local(item: Option<Entry>) -> CoreResult<Self> {
        let mut version = Self {
            kind: Kind::Deleted,
            revision: Uuid::new_v4(),
            size: 0,
            sha256: String::new(),
        };
        match item {
            None => {}
            Some(Entry::Directory) => version.kind = Kind::Directory,
            Some(Entry::File(mut file)) => {
                version.kind = Kind::File;
                version.size = file.metadata()?.len();
                if version.size > files::MAX_SIZE {
                    return Err(plugin_data::limit());
                }
                let size = version.size;
                let mut digest = move || {
                    let mut hash = Sha256::new();
                    if std::io::copy(&mut file, &mut hash)? != size {
                        return Err(changed());
                    }
                    Ok(hex::encode(hash.finalize()))
                };
                version.sha256 = if size >= CHUNK as u64 {
                    tokio::task::spawn_blocking(digest)
                        .await
                        .map_err(|_| changed())??
                } else {
                    digest()?
                };
            }
        }
        Ok(version)
    }
}

pub(super) fn catalog_name(id: &str) -> String {
    format!("{}.enc", hex::encode(Sha256::digest(id)))
}

impl Catalog {
    // Only an approved publisher with a newer package may update the default.
    // Older devices keep uploading their files without reverting the preset.
    pub(super) fn update_preset(&mut self, preset: super::state::Preset) -> CoreResult<bool> {
        let parse =
            |v: &str| semver::Version::parse(v).map_err(|_| encryption::authentication_error());
        if !parse(&preset.version)?
            .cmp_precedence(&parse(&self.plugin_version)?)
            .is_gt()
        {
            return Ok(false);
        }
        self.plugin_version = preset.version;
        self.name = preset.name;
        self.download_all = preset.download_all;
        Ok(true)
    }

    pub(super) fn validate(&self, name: &str) -> CoreResult<()> {
        files::validate_id(&self.plugin_id)?;
        if self.version != 1
            || catalog_name(&self.plugin_id) != name
            || self.plugin_version.len() > 64
            || semver::Version::parse(&self.plugin_version).is_err()
            || self.name.is_empty()
            || self.name.chars().count() > 100
            || self.files.len() > files::MAX_ENTRIES
        {
            return Err(encryption::authentication_error());
        }
        let mut paths = BTreeSet::new();
        for (path, version) in &self.files {
            files::validate(path)?;
            if version.kind != Kind::Deleted {
                if !paths.insert(path.to_lowercase()) {
                    return Err(conflict());
                }
                if let Some((parent, _)) = path.rsplit_once('/')
                    && !self
                        .files
                        .get(parent)
                        .is_some_and(|entry| entry.kind == Kind::Directory)
                {
                    return Err(encryption::authentication_error());
                }
            }
            let valid = match version.kind {
                Kind::File => {
                    version.size <= files::MAX_SIZE
                        && version.sha256.len() == 64
                        && version.sha256.bytes().all(|c| c.is_ascii_hexdigit())
                }
                _ => version.size == 0 && version.sha256.is_empty(),
            };
            if !valid {
                return Err(encryption::authentication_error());
            }
        }
        Ok(())
    }
}
