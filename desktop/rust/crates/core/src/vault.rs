//! The file that keeps the encrypted sign-ins, in the format of the Electron
//! app: `credentials.v1.json` in the data folder.

use std::{
    fs, io,
    io::Write,
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::{
    failure::{Failure, Result, told},
    json::units,
    random, safe_storage,
};

const VERSION: f64 = 1.0;
pub const MAX_ENTRIES: usize = 512;
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
pub const MAX_VALUE_BYTES: usize = 128 * 1024;
const MAX_ID_UNITS: usize = 128;
const MAX_ENTRY_LETTERS: usize = MAX_VALUE_BYTES * 2;

const CORRUPT: Failure = Failure::Told(std::borrow::Cow::Borrowed("Credential vault is corrupt."));
const UNSAFE: Failure = Failure::Told(std::borrow::Cow::Borrowed("Credential vault is unsafe."));

/// Names are safe as a part of a path and as a field of a JavaScript object.
pub fn check_id(id: &str) -> Result<()> {
    let letter = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let valid = units(id) <= MAX_ID_UNITS
        && id.bytes().next().is_some_and(letter)
        && id.bytes().all(|byte| letter(byte) || b"._:-".contains(&byte));
    if valid { Ok(()) } else { Err(told("Credential id is invalid.")) }
}

pub fn check_value(value: &str) -> Result<()> {
    if value.len() <= MAX_VALUE_BYTES { Ok(()) } else { Err(told("Credential value is invalid.")) }
}

/// The encrypted entries, by name.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Document(Vec<(String, String)>);

#[derive(Serialize)]
struct Written<'a> {
    version: u8,
    #[serde(serialize_with = "as_fields")]
    entries: &'a [(String, String)],
}

fn as_fields<S: serde::Serializer>(entries: &&[(String, String)], writer: S) -> Result<S::Ok, S::Error> {
    writer.collect_map(entries.iter().map(|(id, sealed)| (id, sealed)))
}

impl Document {
    /// Reads the content of the file. A file that is not exactly right is refused, never repaired.
    pub fn read(content: &[u8]) -> Result<Self> {
        if content.len() > MAX_FILE_BYTES {
            return Err(CORRUPT);
        }
        let document: Map<String, Value> = serde_json::from_slice(content).map_err(|_| CORRUPT)?;
        let (Some(version), Some(entries), 2) = (document.get("version"), document.get("entries"), document.len())
        else {
            return Err(CORRUPT);
        };
        if version.as_f64() != Some(VERSION) {
            return Err(told("Credential vault version is not supported."));
        }
        let entries = entries.as_object().filter(|entries| entries.len() <= MAX_ENTRIES).ok_or(CORRUPT)?;
        let entries = entries.iter().map(|(id, sealed)| {
            check_id(id)?;
            let sealed = sealed.as_str().filter(|sealed| is_sealed(sealed)).ok_or(CORRUPT)?;
            Ok((id.clone(), sealed.to_owned()))
        });
        Ok(Self(entries.collect::<Result<_>>()?))
    }

    pub fn write(&self) -> Vec<u8> {
        serde_json::to_vec(&Written { version: 1, entries: &self.0 }).expect("a vault is JSON")
    }

    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(id, _)| id.as_str())
    }

    fn get(&self, id: &str) -> Option<&str> {
        self.0.iter().find(|(known, _)| known == id).map(|(_, sealed)| sealed.as_str())
    }

    fn set(&mut self, id: &str, sealed: String) {
        match self.0.iter_mut().find(|(known, _)| known == id) {
            Some((_, old)) => *old = sealed,
            None => self.0.push((id.to_owned(), sealed)),
        }
    }
}

/// Base64 in its one correct spelling, with at least one byte in it.
fn is_sealed(sealed: &str) -> bool {
    !sealed.is_empty() && sealed.len() <= MAX_ENTRY_LETTERS && BASE64.decode(sealed).is_ok()
}

/// The file itself. It holds no key: whoever reads a credential brings one.
pub struct Vault {
    path: PathBuf,
}

impl Vault {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn ids(&self) -> Result<Vec<String>> {
        Ok(self.load()?.ids().map(str::to_owned).collect())
    }

    /// The encrypted form of a credential, if there is one. It needs no key, so
    /// it can be asked before the keyring is opened.
    pub fn sealed(&self, id: &str) -> Result<Option<Vec<u8>>> {
        check_id(id)?;
        self.load()?.get(id).map(|sealed| BASE64.decode(sealed).map_err(|_| CORRUPT)).transpose()
    }

    pub fn open(sealed: &[u8], key: &safe_storage::Key) -> Result<String> {
        let value = key.decrypt(sealed).map_err(|_| told("Credential vault could not be decrypted."))?;
        check_value(&value)?;
        Ok(value)
    }

    pub fn set(&self, id: &str, value: &str, key: &safe_storage::Key) -> Result<()> {
        check_id(id)?;
        check_value(value)?;
        let mut document = self.load()?;
        if document.get(id).is_none() && document.0.len() >= MAX_ENTRIES {
            return Err(told("Credential vault has too many entries."));
        }
        let sealed = key.encrypt(value);
        if sealed.len() > MAX_VALUE_BYTES {
            return Err(told("Credential vault could not encrypt the credential."));
        }
        document.set(id, BASE64.encode(sealed));
        self.save(&document)
    }

    /// Works without a key, so signing out never waits for the keyring.
    pub fn delete(&self, id: &str) -> Result<()> {
        check_id(id)?;
        let mut document = self.load()?;
        let count = document.0.len();
        document.0.retain(|(known, _)| known != id);
        if document.0.len() == count { Ok(()) } else { self.save(&document) }
    }

    pub fn clear(&self) -> Result<()> {
        if self.load()?.0.is_empty() { Ok(()) } else { self.save(&Document::default()) }
    }

    /// Refuses a vault that is damaged or that others can read.
    pub fn check(&self) -> Result<()> {
        self.load().map(drop)
    }

    fn load(&self) -> Result<Document> {
        self.check_file()?;
        match fs::read(&self.path) {
            Ok(content) => Document::read(&content),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Document::default()),
            Err(_) => Err(told("Credential vault could not be read.")),
        }
    }

    fn check_file(&self) -> Result<()> {
        let entry = match fs::symlink_metadata(&self.path) {
            Ok(entry) => entry,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(UNSAFE),
        };
        if !entry.is_file() {
            return Err(UNSAFE);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if entry.mode() & 0o077 != 0 {
                return Err(told("Credential vault permissions are unsafe."));
            }
            if entry.uid() != rustix::process::getuid().as_raw() {
                return Err(told("Credential vault ownership is unsafe."));
            }
        }
        Ok(())
    }

    /// Writes a new file beside the old one and then puts it in its place, so
    /// that the old one stays whole until the new one is safe on the disk.
    fn save(&self, document: &Document) -> Result<()> {
        let content = document.write();
        if content.len() > MAX_FILE_BYTES {
            return Err(told("Credential vault is too large."));
        }
        let folder = self.path.parent().unwrap_or(Path::new("."));
        let name = self.path.file_name().unwrap_or_default().to_string_lossy();
        let temporary = folder.join(format!(".{name}.{}.tmp", random::hex::<16>()));
        let written = private_folder(folder).map_err(not_written).and_then(|()| {
            // Someone may have put another file there since it was read.
            self.check_file()?;
            write_private(&temporary, &content).map_err(not_written)?;
            self.check_file()?;
            fs::rename(&temporary, &self.path).map_err(not_written)
        });
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
        } else {
            // Makes the new name last through a power cut, where a folder can be synced.
            let _ = fs::File::open(folder).and_then(|folder| folder.sync_all());
        }
        written
    }
}

fn not_written(_: io::Error) -> Failure {
    told("Credential vault could not be written.")
}

/// Makes a folder that only its owner can open. One that exists stays as it is.
pub(crate) fn private_folder(folder: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)
}

/// Writes a new file that only its owner can read, and waits until it is on the disk.
pub(crate) fn write_private(path: &Path, content: &[u8]) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(content)?;
    file.sync_all()
}
