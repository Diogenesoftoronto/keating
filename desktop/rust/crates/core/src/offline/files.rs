//! The files of a tutor, from their download to their removal.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use reqwest::Client;
use tokio_util::sync::CancellationToken;

use super::{
    catalogue::Asset,
    computer,
    download::{fetch, hash, partial, remove_file, size},
    size_in_words,
};
use crate::{
    failure::{Failure, Result, told},
    vault::private_folder,
};

/// So much stays free: a full disk would also stop the learner's other programs.
const RESERVE: u64 = 500_000_000;

pub struct Files {
    pub folder: PathBuf,
    assets: Vec<Asset>,
    client: Client,
    /// Whether the content of a file was right when it was read in this run of the app.
    read: Mutex<HashMap<PathBuf, bool>>,
}

impl Files {
    pub fn new(folder: PathBuf, assets: Vec<Asset>, client: Client) -> Self {
        Self { folder, assets, client, read: Mutex::default() }
    }

    fn read(&self) -> MutexGuard<'_, HashMap<PathBuf, bool>> {
        self.read.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn path(&self, asset: &Asset) -> PathBuf {
        self.folder.join(&asset.file)
    }

    pub fn is_known_as_damaged(&self, path: &Path) -> bool {
        self.read().get(path) == Some(&false)
    }

    pub fn is_new(&self, path: PathBuf) {
        self.read().insert(path, true);
    }

    /// Goes by the size: to read many gigabytes only for a list would take too long.
    pub async fn has(&self, path: &Path, asset: &Asset) -> Result<bool> {
        Ok(!self.is_known_as_damaged(path) && size(path).await? == asset.bytes)
    }

    /// Reads a file completely before it is used for the first time in this run.
    pub async fn is_right(&self, path: &Path, sha256: &str, cancel: &CancellationToken) -> Result<bool> {
        let known = self.read().get(path).copied();
        if let Some(known) = known {
            return Ok(known);
        }
        let is_right = hash(path, cancel).await? == sha256;
        self.read().insert(path.to_owned(), is_right);
        Ok(is_right)
    }

    /// How many bytes are here, and how many there will be.
    pub async fn sizes(&self) -> Result<(u64, u64)> {
        let (mut here, mut all) = (0, 0);
        for asset in &self.assets {
            let path = self.path(asset);
            let is_here = self.has(&path, asset).await?;
            here += if is_here { asset.bytes } else { size(&partial(&path)).await?.min(asset.bytes) };
            all += asset.bytes;
        }
        Ok((here, all))
    }

    /// Downloads what is not here yet.
    pub async fn complete(&self, cancel: &CancellationToken) -> Result<()> {
        private_folder(&self.folder).map_err(|error| Failure::file(&error))?;
        let (here, all) = self.sizes().await?;
        let missing = all - here;
        if missing > 0 && computer::free_space(&self.folder).is_some_and(|free| free < missing.saturating_add(RESERVE))
        {
            return Err(told(format!(
                "There is not enough space on this disk. The download needs {} and some room to spare.",
                size_in_words(missing)
            )));
        }
        for asset in &self.assets {
            let path = self.path(asset);
            if self.has(&path, asset).await? && self.is_right(&path, &asset.sha256, cancel).await? {
                continue;
            }
            // A damaged file makes room for the new one.
            remove_file(&path).await?;
            fetch(&self.client, asset, &path, cancel).await?;
            self.is_new(path);
        }
        Ok(())
    }

    pub async fn remove(&self) -> Result<()> {
        for asset in &self.assets {
            let path = self.path(asset);
            remove_file(&path).await?;
            remove_file(&partial(&path)).await?;
        }
        self.read().clear();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::offline::download::local_client;

    #[tokio::test]
    async fn a_download_begins_only_when_there_is_room_for_it() {
        let folder = tempfile::tempdir().unwrap();
        let url = "http://127.0.0.1:1/model".to_owned();
        let asset = Asset { file: "model".into(), url, bytes: 1 << 60, sha256: String::new() };
        let files = Files::new(folder.path().to_owned(), vec![asset], local_client().unwrap());
        let refusal = files.complete(&CancellationToken::new()).await.unwrap_err().to_string();
        assert!(refusal.starts_with("There is not enough space on this disk."), "{refusal}");
    }
}
