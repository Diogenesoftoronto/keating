//! Profiles that Electron 44 wrote (Chromium 152), packed in `tests/files`.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

/// Unpacks a folder of a pack: after its length each file has its path and its content.
pub fn unpack(pack: &str, part: &str, to: &Path) {
    let pack = fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/files").join(pack)).unwrap();
    let pack = snap::raw::Decoder::new().decompress_vec(&pack).unwrap();
    let mut rest = pack.as_slice();
    let mut next = || {
        let (length, after) = rest.split_first_chunk::<4>()?;
        let (bytes, after) = after.split_at(u32::from_le_bytes(*length) as usize);
        rest = after;
        Some(bytes)
    };
    while let (Some(path), Some(content)) = (next(), next()) {
        let Ok(path) = Path::new(str::from_utf8(path).unwrap()).strip_prefix(part) else { continue };
        fs::create_dir_all(to.join(path).parent().unwrap()).unwrap();
        fs::write(to.join(path), content).unwrap();
    }
}

/// Every file in a folder and in the folders inside it, by its path from there.
pub fn files(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut folders = vec![folder.to_owned()];
    while let Some(next) = folders.pop() {
        for entry in fs::read_dir(next).unwrap().map(|entry| entry.unwrap().path()) {
            if entry.is_dir() {
                folders.push(entry);
            } else {
                files.insert(entry.strip_prefix(folder).unwrap().to_owned(), fs::read(entry).unwrap());
            }
        }
    }
    files
}
