//! IndexedDB: the databases of one origin, in a LevelDB of their own.

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
};

use super::{
    Result, Sense,
    bytes::{Bytes, utf16},
    leveldb, local_storage,
    v8::{self, Js},
};

/// The key of an entry.
#[derive(Debug, Clone, PartialEq)]
pub enum Key {
    Text(String),
    Number(f64),
    Date(f64),
    Bytes(Vec<u8>),
    List(Vec<Key>),
}

impl Key {
    pub fn text(&self) -> Option<&str> {
        if let Self::Text(text) = self { Some(text) } else { None }
    }
}

/// A file that is kept beside a value.
#[derive(Debug, Clone, PartialEq)]
pub struct File {
    pub mime: String,
    /// Nothing for a Blob without a name.
    pub name: Option<String>,
    /// In milliseconds since 1970.
    pub modified_at: Option<i64>,
    path: PathBuf,
}

impl File {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn read(&self) -> std::io::Result<Vec<u8>> {
        fs::read(&self.path)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: Key,
    pub value: Js,
    /// What `Js::File` counts.
    pub files: Vec<File>,
}

/// The entries of a store in a database. What could not be read is counted.
#[derive(Debug, Default, PartialEq)]
pub struct Contents {
    pub entries: Vec<Entry>,
    pub unreadable: usize,
}

/// Contents by the name of the database and of the store in it.
pub type Databases = BTreeMap<(String, String), Contents>;

/// Everything of one origin in the stores that are wanted. `origin` is its
/// name on the disk, for example `http_127.0.0.1_43117`.
pub fn read(profile: &Path, origin: &str, is_wanted: impl Fn(&str, &str) -> bool) -> Result<Databases> {
    let folder = profile.join("IndexedDB");
    let level = folder.join(format!("{origin}.indexeddb.leveldb"));
    let blobs = folder.join(format!("{origin}.indexeddb.blob"));
    let names = names(&leveldb::read(&level, |key| {
        Prefix::read(&mut Bytes(key)).is_some_and(|prefix| prefix.store == 0 && prefix.index == 0)
    })?)
    .or_damaged("the list of databases")?;
    let wanted: HashMap<(u64, u64), (String, String)> =
        names.into_iter().filter(|(_, (database, store))| is_wanted(database, store)).collect();

    let mut values = HashMap::new();
    let mut files: HashMap<(u64, u64, Vec<u8>), Vec<File>> = HashMap::new();
    let entries = leveldb::read(&level, |key| {
        let prefix = Prefix::read(&mut Bytes(key));
        prefix.is_some_and(|prefix| {
            matches!(prefix.index, VALUES | FILES) && wanted.contains_key(&(prefix.database, prefix.store))
        })
    })?;
    for (key, value) in entries {
        let mut key = Bytes(&key);
        let prefix = Prefix::read(&mut key).or_damaged("a key")?;
        let place = (prefix.database, prefix.store, key.0.to_vec());
        if prefix.index == VALUES {
            values.insert(place, value);
        } else {
            let folder = blobs.join(format!("{:x}", prefix.database));
            files.insert(place, read_files(Bytes(&value), &folder).unwrap_or_default());
        }
    }
    let mut databases = Databases::new();
    for (place, value) in values {
        let (database, store) = &wanted[&(place.0, place.1)];
        let contents = databases.entry((database.clone(), store.clone())).or_default();
        let files = files.remove(&place).unwrap_or_default();
        let entry = || {
            let mut value = Bytes(&value);
            // How often this place was written.
            value.varint()?;
            let blob = |index: usize| files.get(index)?.read().ok();
            Some((read_key(&mut Bytes(&place.2), 0)?, v8::read(value.0, blob)?))
        };
        match entry() {
            Some((key, value)) => contents.entries.push(Entry { key, value, files }),
            None => contents.unreadable += 1,
        }
    }
    Ok(databases)
}

/// The origins that have databases in this profile, by their names on the disk.
pub fn origins(profile: &Path) -> Vec<String> {
    let folders = fs::read_dir(profile.join("IndexedDB")).into_iter().flatten().flatten();
    let names = folders.filter_map(|folder| folder.file_name().into_string().ok());
    let mut origins: Vec<_> =
        names.filter_map(|name| Some(name.strip_suffix(".indexeddb.leveldb")?.to_owned())).collect();
    origins.sort();
    origins
}

/// The entries themselves.
const VALUES: u64 = 1;
/// The files that belong to them.
const FILES: u64 = 3;

/// Every key begins with the numbers of its database, its store and its index.
struct Prefix {
    database: u64,
    store: u64,
    index: u64,
}

impl Prefix {
    fn read(key: &mut Bytes) -> Option<Self> {
        let lengths = key.byte()?;
        let mut number = |length: u8| {
            let bytes = key.take(usize::from(length) + 1)?;
            Some(bytes.iter().rev().fold(0, |number, byte| number << 8 | u64::from(*byte)))
        };
        Some(Self { database: number(lengths >> 5)?, store: number(lengths >> 2 & 7)?, index: number(lengths & 3)? })
    }
}

/// Which numbers stand for which database and store.
fn names(entries: &HashMap<Vec<u8>, Vec<u8>>) -> Option<BTreeMap<(u64, u64), (String, String)>> {
    const DATABASE_NAME: u8 = 201;
    const STORE: u8 = 50;
    const NAME: u8 = 0;
    let mut databases = HashMap::new();
    let mut stores = Vec::new();
    for (key, value) in entries {
        let mut key = Bytes(key);
        let prefix = Prefix::read(&mut key)?;
        match (prefix.database, key.byte()) {
            (0, Some(DATABASE_NAME)) => {
                let _origin = read_text(&mut key)?;
                let number = value.iter().take(8).rev().fold(0, |number, byte| number << 8 | u64::from(*byte));
                databases.insert(number, read_text(&mut key)?);
            }
            (database, Some(STORE)) if database > 0 => {
                let store = key.varint()?;
                if key.byte()? == NAME {
                    stores.push(((database, store), utf16(value, u16::from_be_bytes)));
                }
            }
            _ => {}
        }
    }
    // The stores of a database that was removed can still be there for a while.
    let named = |((database, store), name)| Some(((database, store), (databases.get(&database)?.clone(), name)));
    Some(stores.into_iter().filter_map(named).collect())
}

/// Text after the number of its units.
fn read_text(bytes: &mut Bytes) -> Option<String> {
    let units = bytes.length()?;
    Some(utf16(bytes.take(units.checked_mul(2)?)?, u16::from_be_bytes))
}

fn read_key(bytes: &mut Bytes, depth: usize) -> Option<Key> {
    let double = |bytes: &mut Bytes| bytes.array().map(f64::from_le_bytes);
    Some(match bytes.byte()? {
        1 => Key::Text(read_text(bytes)?),
        2 => Key::Date(double(bytes)?),
        3 => Key::Number(double(bytes)?),
        4 if depth < 50 => {
            let length = bytes.length()?;
            let mut keys = Vec::new();
            for _ in 0..length {
                keys.push(read_key(bytes, depth + 1)?);
            }
            Key::List(keys)
        }
        6 => Key::Bytes(bytes.sized()?.to_vec()),
        _ => return None,
    })
}

fn read_files(mut list: Bytes, folder: &Path) -> Option<Vec<File>> {
    let mut files = Vec::new();
    while !list.is_empty() {
        let kind = list.byte()?;
        if kind > 1 {
            // The permission to use a file elsewhere on the computer. It means nothing outside the browser.
            return None;
        }
        let number = list.varint()?;
        let mime = read_text(&mut list)?;
        let _size = list.varint()?;
        let (name, modified_at) = match kind {
            1 => (Some(read_text(&mut list)?), Some(local_storage::from_1601(list.varint()?))),
            _ => (None, None),
        };
        let path = folder.join(format!("{:02x}", number >> 8 & 0xff)).join(format!("{number:x}"));
        files.push(File { mime, name, modified_at, path });
    }
    Some(files)
}
