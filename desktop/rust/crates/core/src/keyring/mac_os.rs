//! On macOS the password lies in the learner's keychain, in the entry that
//! Electron names after the app.

use std::error::Error;

use security_framework::{
    base::Error as KeychainError,
    passwords::{get_generic_password, set_generic_password},
};

use super::{Place, new_password};
use crate::safe_storage::Key;

/// errSecItemNotFound
const NOT_FOUND: i32 = -25300;
/// errSecUserCanceled and errSecAuthFailed: the learner did not allow it.
const REFUSED: [i32; 2] = [-128, -25293];

pub(super) async fn read(place: &Place, may_ask: bool) -> Result<Option<Key>, Box<dyn Error + Send + Sync>> {
    // The keychain asks by itself, and there is no way to look without asking.
    if !may_ask {
        return Ok(None);
    }
    let app = place.app.clone();
    let password = tokio::task::spawn_blocking(move || password(&app)).await??;
    Ok(password.map(|password| Key::mac_os(&password)))
}

fn password(app: &str) -> Result<Option<Vec<u8>>, KeychainError> {
    let service = format!("{app} Safe Storage");
    match get_generic_password(&service, app) {
        Ok(password) => Ok(Some(password)),
        Err(error) if error.code() == NOT_FOUND => {
            let password = new_password();
            set_generic_password(&service, app, password.as_bytes())?;
            Ok(Some(password.into_bytes()))
        }
        Err(error) if REFUSED.contains(&error.code()) => Ok(None),
        Err(error) => Err(error),
    }
}
