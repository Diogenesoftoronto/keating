//! Profiles that Electron 44 wrote (Chromium 152), packed in `tests/files`.

use std::{fs, path::Path};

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
