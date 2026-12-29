//! On Windows the key itself lies in the data folder, in Chromium's file `Local
//! State`, protected by Windows for this user (DPAPI).

use std::{error::Error, fs, io, path::Path, ptr};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Map, Value, json};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};

use super::Place;
use crate::{random, safe_storage::Key};

type Outcome<T> = Result<T, Box<dyn Error + Send + Sync>>;

const FILE: &str = "Local State";
/// What Chromium puts before a key that Windows protects.
const MARK: &[u8] = b"DPAPI";

pub(super) async fn read(place: &Place, _may_ask: bool) -> Outcome<Option<Key>> {
    let data = place.data.clone();
    let key = tokio::task::spawn_blocking(move || key(&data)).await??;
    Ok(Some(Key::Windows(key)))
}

fn key(data: &Path) -> Outcome<[u8; 32]> {
    let path = data.join(FILE);
    let mut state: Map<String, Value> = match fs::read(&path) {
        Ok(content) => serde_json::from_slice(&content)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Map::new(),
        Err(error) => return Err(error.into()),
    };
    if let Some(encrypted) = state.get("os_crypt").and_then(|section| section.get("encrypted_key")) {
        let encrypted = BASE64.decode(encrypted.as_str().ok_or("The key is not a text.")?)?;
        let protected = encrypted.strip_prefix(MARK).ok_or("The key has an unknown form.")?;
        return Ok(convert(protected, Direction::Open)?.as_slice().try_into()?);
    }
    let key = random::bytes::<32>();
    let encrypted = [MARK, &convert(&key, Direction::Protect)?].concat();
    let section = state.entry("os_crypt").or_insert_with(|| json!({}));
    section
        .as_object_mut()
        .ok_or("Local State has an unknown form.")?
        .insert("encrypted_key".into(), BASE64.encode(encrypted).into());
    // The old file stays whole until the new one is written.
    let temporary = data.join(format!(".{FILE}.{}.tmp", random::hex::<16>()));
    fs::create_dir_all(data)?;
    fs::write(&temporary, serde_json::to_vec(&state)?)?;
    fs::rename(&temporary, &path)?;
    Ok(key)
}

enum Direction {
    Open,
    Protect,
}

fn convert(bytes: &[u8], direction: Direction) -> io::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
    // SAFETY: the input is read for as many bytes as it says, the optional
    // arguments are null, and Windows fills in the output when it returns true.
    let done = unsafe {
        match direction {
            Direction::Open => CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            ),
            Direction::Protect => CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            ),
        }
    };
    if done == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: Windows allocated the output, says how long it is, and leaves freeing it to the caller.
    unsafe {
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(bytes)
    }
}
