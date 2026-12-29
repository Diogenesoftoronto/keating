//! Files and folders of the workspace. These functions wait for the disk, so
//! they run on a thread of their own.

use std::{
    borrow::Cow,
    cmp::Ordering,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use super::{MAX_FILE_BYTES, MAX_REQUEST_BYTES, Payload, paths, text};
use crate::failure::{Failure, Result, told};

const MAX_ENTRIES: usize = 2_000;

fn refused(error: io::Error) -> Failure {
    Failure::file(&error)
}

pub fn list(root: &Path, payload: &Payload) -> Result<Value> {
    let folder = paths::resolve(root, payload.get("path"), true)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(&folder).map_err(refused)? {
        if entries.len() >= MAX_ENTRIES {
            return Err(told("Directory has too many entries; select a smaller directory."));
        }
        let path = entry.map_err(refused)?.path();
        paths::check(root, &path)?;
        let found = fs::metadata(&path).map_err(refused)?;
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let value = json!({
            "name": name,
            "path": paths::name(root, &path),
            "isDir": found.is_dir(),
            "size": found.len(),
        });
        entries.push((SortKey::new(&name), value));
    }
    entries.sort_by(|(one, _), (other, _)| one.cmp(other));
    Ok(entries.into_iter().map(|(_, entry)| entry).collect())
}

pub fn read(root: &Path, payload: &Payload) -> Result<Value> {
    let path = paths::resolve(root, payload.get("path"), false)?;
    let bytes = content(&path)?;
    let (content, encoding) =
        if is_base64(payload) { (BASE64.encode(bytes), "base64") } else { (decoded(bytes)?, "utf8") };
    Ok(json!({ "path": paths::name(root, &path), "content": content, "encoding": encoding }))
}

pub fn write(root: &Path, payload: &Payload) -> Result<Value> {
    let path = paths::resolve(root, payload.get("path"), false)?;
    let content = text(payload.get("content"), "File content", MAX_REQUEST_BYTES)?;
    let bytes = if is_base64(payload) { loose_base64(content).into() } else { Cow::Borrowed(content.as_bytes()) };
    save(root, &path, &bytes, payload.get("exclusive") == Some(&Value::Bool(true)))
}

pub fn edit(root: &Path, payload: &Payload) -> Result<Value> {
    let path = paths::resolve(root, payload.get("path"), false)?;
    let mut content = decoded(content(&path)?)?;
    let search = text(payload.get("search"), "Search", MAX_FILE_BYTES)?;
    let replacement = text(payload.get("replace"), "Replacement", MAX_FILE_BYTES)?;
    // Two places that overlap count as two, so the first must be the last as well.
    match content.find(search) {
        Some(at) if !search.is_empty() && content.rfind(search) == Some(at) => {
            content.replace_range(at..at + search.len(), replacement);
        }
        _ => return Err(told("Edit search must match exactly once.")),
    }
    save(root, &path, content.as_bytes(), false)
}

pub fn make_folder(root: &Path, payload: &Payload) -> Result<Value> {
    let path = paths::resolve(root, payload.get("path"), true)?;
    fs::create_dir_all(&path).map_err(refused)?;
    Ok(done(root, &path))
}

/// Removes the entry itself. Of a link it removes the link, never what it leads to.
pub fn delete(root: &Path, payload: &Payload) -> Result<Value> {
    let path = paths::resolve(root, payload.get("path"), false)?;
    let entry = fs::symlink_metadata(&path).map_err(refused)?;
    let removed = if !entry.is_dir() {
        remove_file(&path, &entry)
    } else if payload.get("recursive") == Some(&Value::Bool(true)) {
        fs::remove_dir_all(&path)
    } else {
        return Err(told("This is a folder. Delete it with everything in it, or choose a file."));
    };
    removed.map_err(refused)?;
    Ok(done(root, &path))
}

fn done(root: &Path, path: &Path) -> Value {
    json!({ "ok": true, "path": paths::name(root, path) })
}

#[cfg(not(windows))]
fn remove_file(path: &Path, _: &fs::Metadata) -> io::Result<()> {
    fs::remove_file(path)
}

/// Windows has links to files and links to folders, and removes each its own way.
#[cfg(windows)]
fn remove_file(path: &Path, entry: &fs::Metadata) -> io::Result<()> {
    use std::os::windows::fs::FileTypeExt;
    if entry.file_type().is_symlink_dir() { fs::remove_dir(path) } else { fs::remove_file(path) }
}

fn content(path: &Path) -> Result<Vec<u8>> {
    // Asked before the file is opened: opening a pipe would wait for a writer.
    let found = fs::metadata(path).map_err(refused)?;
    if !found.is_file() || found.len() > MAX_FILE_BYTES as u64 {
        return Err(told("Read requires a regular file at most 1 MiB."));
    }
    let mut bytes = Vec::with_capacity(found.len() as usize);
    let file = File::open(path).map_err(refused)?;
    file.take(MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(refused)?;
    if bytes.len() > MAX_FILE_BYTES { Err(told("File grew beyond the read limit.")) } else { Ok(bytes) }
}

fn decoded(bytes: Vec<u8>) -> Result<String> {
    let text = String::from_utf8(bytes).map_err(|_| told("The file is not text in UTF-8. Read it as base64."))?;
    // The mark at the start says how the file is encoded; it is not part of the text.
    Ok(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text))
}

fn save(root: &Path, path: &Path, content: &[u8], exclusive: bool) -> Result<Value> {
    if content.len() > MAX_FILE_BYTES {
        return Err(told("File exceeds 1 MiB write limit."));
    }
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(refused)?;
    }
    // Something may have changed on the way since the path was looked at.
    paths::check(root, path)?;
    if fs::metadata(path).is_ok_and(|found| !found.is_file() && !found.is_dir()) {
        return Err(told("This is a device or a pipe, not a file."));
    }
    let mut options = OpenOptions::new();
    options.write(true);
    if exclusive {
        options.create_new(true);
    } else {
        options.create(true).truncate(true);
    }
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path).and_then(|mut file| file.write_all(content)).map_err(refused)?;
    Ok(json!({ "ok": true, "path": paths::name(root, path), "bytes": content.len() }))
}

fn is_base64(payload: &Payload) -> bool {
    payload.get("encoding").and_then(Value::as_str) == Some("base64")
}

/// Base64 as Node reads it: letters of either alphabet, everything else skipped, the end at the first `=`.
fn loose_base64(text: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3 + 3);
    let (mut bits, mut waiting) = (0_u32, 0);
    for letter in text.bytes().take_while(|letter| *letter != b'=') {
        let value = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        bits = bits << 6 | u32::from(value);
        waiting += 6;
        if waiting >= 8 {
            waiting -= 8;
            bytes.push((bits >> waiting) as u8);
        }
    }
    bytes
}

/// Puts names in the order a person expects, which is the order of the Electron
/// app: signs, digits, then letters. An accent counts only between names that
/// are otherwise the same, and a capital only after that.
#[derive(Debug, PartialEq, Eq)]
struct SortKey {
    letters: Vec<(u8, u32)>,
    accents: Vec<u32>,
    capitals: Vec<bool>,
    name: String,
}

/// The signs of ASCII in the order of the Unicode collation (CLDR).
const SIGNS: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

impl SortKey {
    fn new(name: &str) -> Self {
        let mut key =
            Self { letters: Vec::new(), accents: Vec::new(), capitals: Vec::new(), name: name.to_owned() };
        for letter in name.nfd() {
            if is_combining_mark(letter) {
                key.accents.push(letter.into());
                continue;
            }
            key.accents.push(0);
            key.capitals.push(letter.is_uppercase());
            if let Some(place) = SIGNS.find(letter) {
                key.letters.push((0, place as u32));
            } else if letter.is_ascii_digit() {
                key.letters.push((2, letter.into()));
            } else if letter.is_alphanumeric() {
                key.letters.extend(letter.to_lowercase().map(|letter| (3, letter.into())));
            } else {
                key.letters.push((1, letter.into()));
            }
        }
        key
    }

    fn cmp(&self, other: &Self) -> Ordering {
        self.letters
            .cmp(&other.letters)
            .then_with(|| self.accents.cmp(&other.accents))
            .then_with(|| self.capitals.cmp(&other.capitals))
            .then_with(|| self.name.cmp(&other.name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_names_like_the_electron_app() {
        // The expected order is what Node 24 answers for `names.sort((a, b) => a.localeCompare(b))`.
        let expected = [
            "_a", "-a", ".a", "(a)", "@a", "#a", "+a", "$a", "1", "10", "9", "a", "A", "a b", "a_b", "a-b", "a.b",
            "a1", "ab", "Ab", "é", "ea", "éa", "eb", "ñ", "o", "Zebra", "zoo", "ж", "日",
        ];
        let mut names = expected.to_vec();
        names.reverse();
        names.sort_by(|one, other| SortKey::new(one).cmp(&SortKey::new(other)));
        assert_eq!(names, expected);
    }

    #[test]
    fn reads_base64_like_node() {
        for (text, bytes) in [
            ("", &b""[..]),
            ("aGk=", b"hi"),
            ("aGk", b"hi"),
            ("a G\nk", b"hi"),
            ("aGk=aGk=", b"hi"),
            ("_-A=", &[0xff, 0xe0]),
            ("a", b""),
        ] {
            assert_eq!(loose_base64(text), bytes, "{text}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn never_waits_for_a_pipe() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        rustix::fs::mknodat(
            rustix::fs::CWD,
            root.join("pipe"),
            rustix::fs::FileType::Fifo,
            rustix::fs::Mode::RUSR | rustix::fs::Mode::WUSR,
            0,
        )
        .unwrap();
        let request = |more: Value| {
            let mut payload = json!({ "path": "pipe" }).as_object().unwrap().clone();
            payload.extend(more.as_object().unwrap().clone());
            payload
        };
        assert_eq!(read(&root, &request(json!({}))), Err(told("Read requires a regular file at most 1 MiB.")));
        assert_eq!(
            write(&root, &request(json!({ "content": "x" }))),
            Err(told("This is a device or a pipe, not a file."))
        );
        assert_eq!(list(&root, &Payload::new()).unwrap()[0]["name"], "pipe");
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_belongs_to_the_learner_alone_and_an_old_one_keeps_its_rights() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        let payload = json!({ "path": "run.sh", "content": "true" }).as_object().unwrap().clone();
        let mode = || fs::metadata(root.join("run.sh")).unwrap().permissions().mode() & 0o777;
        write(&root, &payload).unwrap();
        assert_eq!(mode(), 0o600);
        fs::set_permissions(root.join("run.sh"), fs::Permissions::from_mode(0o700)).unwrap();
        write(&root, &payload).unwrap();
        assert_eq!(mode(), 0o700);
    }

    #[test]
    fn refuses_a_folder_with_too_many_entries() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        for index in 0..MAX_ENTRIES {
            fs::write(root.join(index.to_string()), "").unwrap();
        }
        assert_eq!(list(&root, &Payload::new()).unwrap().as_array().unwrap().len(), MAX_ENTRIES);
        fs::write(root.join("one more"), "").unwrap();
        assert!(list(&root, &Payload::new()).is_err());
    }
}
