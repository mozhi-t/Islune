use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::storage::metadata;

use super::{
    database::{Database, cipher},
    error::{CoreError, CoreResult},
    sync::encryption,
};

const MAX_CHUNK: usize = 4 * 1024 * 1024;

pub(crate) struct StagedAttachment {
    file: tempfile::NamedTempFile,
    id: Uuid,
    index: u64,
    key: Zeroizing<[u8; 32]>,
}

#[derive(Serialize, Deserialize)]
struct Publication {
    path: PathBuf,
    size: u64,
    hash: String,
}

fn staging_directory(root: &Path) -> CoreResult<PathBuf> {
    let directory = root.join(".vault-staging");
    if metadata(&directory)?.is_none() {
        fs::create_dir_all(&directory)?;
    }
    if !metadata(&directory)?.is_some_and(|metadata| metadata.is_dir()) {
        return Err(io::Error::other("附件暂存路径不是目录").into());
    }
    Ok(directory)
}

impl StagedAttachment {
    pub fn new(root: &Path, db: &Database) -> CoreResult<Self> {
        let key = db
            .vault
            .as_ref()
            .map(|vault| vault.staging.clone())
            .unwrap_or_else(encryption::random_key);
        Self::with_key(root, key)
    }

    pub fn with_key(root: &Path, key: Zeroizing<[u8; 32]>) -> CoreResult<Self> {
        let directory = staging_directory(root)?;
        let file = tempfile::Builder::new()
            .prefix("chunk-")
            .tempfile_in(directory)?;
        Ok(Self {
            file,
            id: Uuid::new_v4(),
            index: 0,
            key,
        })
    }

    pub fn append(&mut self, bytes: &[u8]) -> CoreResult<()> {
        if bytes.is_empty() || bytes.len() > MAX_CHUNK {
            return Err(encryption::authentication_error());
        }
        let aad = format!("islune/staging/v1:{}:{}", self.id, self.index);
        let sealed = encryption::seal(&self.key, bytes, aad.as_bytes())?;
        self.file.write_all(&(sealed.len() as u32).to_le_bytes())?;
        self.file.write_all(&sealed)?;
        self.index += 1;
        Ok(())
    }

    // Callers serialize publication with attachment reads, metadata commits and scans.
    pub fn publish(
        mut self,
        root: &Path,
        relative: &Path,
        size: u64,
        hash: &str,
    ) -> CoreResult<bool> {
        let target = attachment_path(root, relative, true)?;
        if metadata(&target)?.is_some() {
            if verified(&target, size, hash)? {
                return Ok(false);
            }
            return Err(CoreError::new(
                "ATTACHMENT_CONFLICT",
                "同路径附件内容不同，已保留现有文件",
            ));
        }
        self.write_verified(&mut io::sink(), size, hash)?;
        let directory = staging_directory(root)?;
        let name = format!("publish-{}", self.id);
        let marker = directory.join(&name);
        let publication = Publication {
            path: relative.to_owned(),
            size,
            hash: hash.into(),
        };
        let mut pending = tempfile::Builder::new()
            .prefix("chunk-")
            .tempfile_in(directory)?;
        pending.write_all(&encryption::seal(
            &self.key,
            &serde_json::to_vec(&publication)?,
            name.as_bytes(),
        )?)?;
        pending.as_file().sync_all()?;
        cipher::publish(pending, &marker, false)?;

        let mut output = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(file) => file,
            Err(error) => {
                fs::remove_file(marker)?;
                return Err(error.into());
            }
        };
        let result = self
            .write_verified(&mut output, size, hash)
            .and_then(|()| Ok(output.sync_all()?));
        drop(output);
        if let Err(error) = result {
            fs::remove_file(&target)?;
            fs::remove_file(&marker)?;
            return Err(error);
        }
        cipher::sync_parent(&target)?;
        fs::remove_file(&marker)?;
        cipher::sync_parent(&marker)?;
        Ok(true)
    }

    fn write_verified(&mut self, output: &mut impl Write, size: u64, hash: &str) -> CoreResult<()> {
        self.file.seek(SeekFrom::Start(0))?;
        let mut remaining = size;
        let mut digest = Sha256::new();
        for index in 0..self.index {
            let mut length = [0; 4];
            self.file.read_exact(&mut length)?;
            let length = u32::from_le_bytes(length) as usize;
            if !(41..=MAX_CHUNK + 40).contains(&length) || (length - 40) as u64 > remaining {
                return Err(encryption::authentication_error());
            }
            let mut sealed = vec![0; length];
            self.file.read_exact(&mut sealed)?;
            let aad = format!("islune/staging/v1:{}:{index}", self.id);
            let bytes = Zeroizing::new(encryption::open(&self.key, &sealed, aad.as_bytes())?);
            remaining -= bytes.len() as u64;
            digest.update(&*bytes);
            output.write_all(&bytes)?;
        }
        if remaining != 0
            || hex::encode(digest.finalize()) != hash
            || self.file.read(&mut [0])? != 0
        {
            return Err(encryption::authentication_error());
        }
        Ok(())
    }
}

pub(crate) fn resume_publications(root: &Path, key: &[u8; 32]) -> CoreResult<()> {
    let directory = root.join(".vault-staging");
    if metadata(&directory)?.is_none() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let filename = entry.file_name();
        let name = filename.to_string_lossy();
        let path = entry.path();
        let kind = metadata(&path)?.ok_or_else(encryption::authentication_error)?;
        if !kind.is_file() {
            return Err(encryption::authentication_error());
        }
        if name
            .strip_prefix("publish-")
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
        {
            if kind.len() > 32 * 1024 {
                return Err(encryption::authentication_error());
            }
            let publication: Publication = serde_json::from_slice(&encryption::open(
                key,
                &fs::read(&path)?,
                name.as_bytes(),
            )?)?;
            let target = attachment_path(root, &publication.path, false)?;
            if metadata(&target)?.is_some()
                && !verified(&target, publication.size, &publication.hash)?
            {
                fs::remove_file(&target)?;
                cipher::sync_parent(&target)?;
            }
        } else if !name.starts_with("chunk-") {
            return Err(encryption::authentication_error());
        }
        fs::remove_file(&path)?;
        cipher::sync_parent(&path)?;
    }
    Ok(())
}

fn attachment_path(root: &Path, relative: &Path, create: bool) -> CoreResult<PathBuf> {
    let mut target = root.join("attachments");
    let mut parts = relative.components().peekable();
    if parts.peek().is_none() {
        return Err(encryption::authentication_error());
    }
    while let Some(component) = parts.next() {
        let Component::Normal(part) = component else {
            return Err(encryption::authentication_error());
        };
        let part = part.to_str().ok_or_else(encryption::authentication_error)?;
        if part.ends_with(['.', ' ']) || part.contains(':') {
            return Err(encryption::authentication_error());
        }
        if metadata(&target)?.is_none() && create {
            match fs::create_dir(&target) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        if metadata(&target)?.is_some_and(|metadata| !metadata.is_dir()) {
            return Err(encryption::authentication_error());
        }
        target.push(part);
    }
    Ok(target)
}

fn verified(path: &Path, size: u64, hash: &str) -> CoreResult<bool> {
    let Some(metadata) = metadata(path)? else {
        return Ok(false);
    };
    if !metadata.is_file() || metadata.len() != size {
        return Ok(false);
    }
    let mut digest = Sha256::new();
    let mut input = File::open(path)?;
    let mut buffer = Zeroizing::new(vec![0; 1024 * 1024]);
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(hex::encode(digest.finalize()) == hash)
}

#[cfg(test)]
#[test]
fn encrypted_attachment_staging_and_interrupted_publication_recovery() {
    let root = tempfile::tempdir().unwrap();
    let key = encryption::random_key();
    let plaintext = b"unique attachment test sentinel";
    let mut staged = StagedAttachment::with_key(root.path(), key.clone()).unwrap();
    staged.append(plaintext).unwrap();
    let sealed = fs::read(staged.file.path()).unwrap();
    assert!(
        !sealed
            .windows(plaintext.len())
            .any(|window| window == plaintext)
    );
    let hash = hex::encode(Sha256::digest(plaintext));
    let relative = Path::new("test.txt");
    assert!(
        staged
            .publish(root.path(), relative, plaintext.len() as u64, &hash)
            .unwrap()
    );
    let target = root.path().join("attachments").join(relative);
    let marker = format!("publish-{}", Uuid::new_v4());
    let marker_path = root.path().join(".vault-staging").join(&marker);
    let record = serde_json::to_vec(&Publication {
        path: relative.to_owned(),
        size: plaintext.len() as u64,
        hash,
    })
    .unwrap();
    let encrypted = encryption::seal(&key, &record, marker.as_bytes()).unwrap();
    fs::write(&marker_path, &encrypted).unwrap();
    resume_publications(root.path(), &key).unwrap();
    assert_eq!(fs::read(&target).unwrap(), plaintext);
    fs::write(&target, &plaintext[..4]).unwrap();
    fs::write(&marker_path, &encrypted).unwrap();
    resume_publications(root.path(), &key).unwrap();
    assert!(!target.exists());
    assert!(!marker_path.exists());
}
