//! The files that a learner adds to their work. A copy of each lies in the
//! folder `submissions` beside the store, under a name that Keating gave it. What
//! the file is called and what it holds is an entry of `keating-submissions/files`.
//!
//! The web app has both in the database of its page, see
//! `web/src/submissions/local-store.ts`. Here a file can be larger than what the
//! store takes as one entry.

use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use keating_contracts::{activity::Attachment, text};
use keating_core::{
    failure::{Failure, Result, told},
    folders::DataFolder,
};
use serde_json::json;
use tokio::task::spawn_blocking;

use crate::{
    new_id, now_millis,
    tasks::{Entry, OUTBOX, TASKS},
    writer::{Change, Saving, Writer},
};

pub(crate) const FILES: &str = "keating-submissions/files";
const WRONG_SIZE: &str = "Choose a file that is not empty and has at most 25 MB.";
const NOT_HERE: &str = "This file is not on this device. Open it where it was added.";
const UNKNOWN: &str = "application/octet-stream";

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Files {
    /// It is made when the first file comes.
    folder: PathBuf,
    writer: Writer,
}

impl Files {
    pub(crate) fn new(data: &DataFolder, writer: Writer) -> Self {
        Self { folder: data.path().join("submissions"), writer }
    }

    /// Copies a file that the learner chose. The copy is on the disk when this
    /// is done. A task takes ten of them.
    pub async fn add(&self, file: &Path) -> Result<Attachment> {
        let id = format!("attachment_{}", new_id().replace('-', ""));
        let size_bytes = self.copy(file, &id).await?;
        let (from, copy) = (file.to_owned(), self.folder.join(&id));
        let mime_type = spawn_blocking(move || type_of(&from, &copy)).await.map_err(Failure::hidden)?.to_owned();
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        let name = text::cut(&name, Attachment::MAX_NAME).to_owned();
        let attachment = Attachment { id, name, mime_type, size_bytes };
        drop(self.keep(&attachment, now_millis())?);
        Ok(attachment)
    }

    /// Where a file lies, to show it. Nothing when it is not on this device.
    pub fn place(&self, id: &str) -> Option<PathBuf> {
        // Names come from saved lessons, and those can come from strangers. No such name leads out of the folder.
        let place = Attachment::is_id(id).then(|| self.folder.join(id))?;
        place.is_file().then_some(place)
    }

    /// Writes a copy to where the learner wants it. A file that is there already is replaced.
    pub async fn save_as(&self, id: &str, to: &Path) -> Result<()> {
        let (from, to) = (self.place(id).ok_or_else(|| told(NOT_HERE))?, to.to_owned());
        spawn_blocking(move || copy(&from, &to)).await.map_err(Failure::hidden)?.map(drop)
    }

    /// Forgets a file that the learner took out of their work again. One that they handed in stays.
    pub async fn remove(&self, id: &str) -> Result<()> {
        let Some(place) = self.place(id) else { return Ok(()) };
        let (mut work, waiting): (Vec<Entry>, Vec<Entry>) =
            tokio::try_join!(self.writer.read_all(TASKS), self.writer.read_all(OUTBOX))?;
        work.retain(|entry| entry.value.get("intent").is_some());
        if work.iter().chain(&waiting).any(|entry| entry.value.to_string().contains(id)) {
            return Ok(());
        }
        fs::remove_file(place).map_err(|error| Failure::file(&error))?;
        self.writer.write(vec![Change::remove(FILES, id)]).await
    }

    /// Takes over a file from the page of the Electron app. True when it was not here.
    pub(crate) async fn take(&self, attachment: &Attachment, from: &Path, at: i64) -> Result<bool> {
        let is_new = self.place(&attachment.id).is_none();
        if is_new {
            self.copy(from, &attachment.id).await?;
            self.keep(attachment, at)?.await?;
        }
        Ok(is_new)
    }

    fn keep(&self, attachment: &Attachment, at: i64) -> Result<Saving> {
        let entry = Entry { id: attachment.id.clone(), value: json!(attachment), changed_at: at };
        Ok(self.writer.write(vec![entry.put(FILES)?]))
    }

    async fn copy(&self, from: &Path, id: &str) -> Result<u64> {
        let (folder, from, to) = (self.folder.clone(), from.to_owned(), self.folder.join(id));
        let copying = spawn_blocking(move || {
            // Like the folder around it, only the learner can open it.
            DataFolder::open(&folder)?;
            copy(&from, &to)
        });
        copying.await.map_err(Failure::hidden)?
    }
}

/// Copies a file and tells its size. The copy is there as a whole, or not at all.
fn copy(from: &Path, to: &Path) -> Result<u64> {
    let failed = |error: io::Error| Failure::file(&error);
    let fits = |size: u64| (1..=Attachment::MAX_SIZE).contains(&size);
    let details = fs::metadata(from).map_err(failed)?;
    if details.is_dir() {
        return Err(failed(io::ErrorKind::IsADirectory.into()));
    }
    // To open something that is not a file can take for ever.
    if !details.is_file() || !fits(details.len()) {
        return Err(told(WRONG_SIZE));
    }
    let folder = to.parent().filter(|folder| !folder.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut copy = tempfile::Builder::new().prefix(".keating-").tempfile_in(folder).map_err(failed)?;
    // Another program may still be writing it.
    let mut content = File::open(from).map_err(failed)?.take(Attachment::MAX_SIZE + 1);
    let size = io::copy(&mut content, copy.as_file_mut()).map_err(failed)?;
    if !fits(size) {
        return Err(told(WRONG_SIZE));
    }
    // Only after it has its name, so that the name is on the disk too.
    copy.persist(to).map_err(|error| failed(error.error))?.sync_all().map_err(failed)?;
    Ok(size)
}

/// The type of a file by the ending of its name, as in a browser. That one does
/// not know many programs, and takes those in TypeScript for films.
fn type_of(file: &Path, copy: &Path) -> &'static str {
    let by_name = mime_guess::from_path(file).first_raw().unwrap_or(UNKNOWN);
    let is_odd = by_name == UNKNOWN || by_name.starts_with("video/");
    if is_odd && fs::read_to_string(copy).is_ok_and(|text| !text.contains('\0')) { "text/plain" } else { by_name }
}
