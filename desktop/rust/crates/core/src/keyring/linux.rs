//! On Linux the password lies in the Secret Service (GNOME Keyring, KeePassXC
//! and others), or in KWallet when the desktop is KDE's.

use std::{collections::HashMap, error::Error};

use secret_service::{EncryptionType, SecretService};
use zbus::{Connection, Proxy};

use super::{Place, new_password};
use crate::safe_storage::Key;

/// Chromium's names (components/os_crypt/sync). Electron only changes the application.
const LABEL: &str = "Chromium Safe Storage";
const SCHEMA: &str = "chrome_libsecret_os_crypt_password_v2";
const KWALLET_FOLDER: &str = "Chromium Keys";

type Outcome<T> = Result<T, Box<dyn Error + Send + Sync>>;

/// Nothing when a keyring is there but stays locked.
pub(super) async fn read(place: &Place, may_ask: bool) -> Outcome<Option<Key>> {
    let password = match kwallet_service() {
        // Electron takes KWallet on KDE and nothing else, so its password decides there.
        Some(service) => match kwallet(&service, &place.app, may_ask).await {
            Ok(password) => password,
            Err(_) => secret_service(&place.app, may_ask).await?,
        },
        None => secret_service(&place.app, may_ask).await?,
    };
    Ok(password.filter(|password| !password.is_empty()).map(|password| Key::linux(&password)))
}

async fn secret_service(app: &str, may_ask: bool) -> Outcome<Option<Vec<u8>>> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let attributes = HashMap::from([("application", app), ("xdg:schema", SCHEMA)]);
    let found = service.search_items(attributes.clone()).await?;
    if let Some(item) = found.unlocked.first() {
        return Ok(Some(item.get_secret().await?));
    }
    if let Some(item) = found.locked.first() {
        if !may_ask || !unlocked(item.unlock().await)? {
            return Ok(None);
        }
        return Ok(Some(item.get_secret().await?));
    }
    let collection = service.get_default_collection().await?;
    if collection.is_locked().await? && (!may_ask || !unlocked(collection.unlock().await)?) {
        return Ok(None);
    }
    let password = new_password();
    collection.create_item(LABEL, attributes, password.as_bytes(), true, "text/plain").await?;
    Ok(Some(password.into_bytes()))
}

/// Closing the system's question is an answer, not a failure.
fn unlocked(outcome: Result<(), secret_service::Error>) -> Outcome<bool> {
    match outcome {
        Ok(()) => Ok(true),
        Err(secret_service::Error::Prompt) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// The version of KWallet that belongs to a running KDE desktop.
fn kwallet_service() -> Option<String> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").ok()?;
    let version = std::env::var("KDE_SESSION_VERSION").ok()?;
    (desktop.split(':').any(|name| name == "KDE") && ["5", "6"].contains(&version.as_str()))
        .then(|| format!("kwalletd{version}"))
}

async fn kwallet(service: &str, app: &str, may_ask: bool) -> Outcome<Option<Vec<u8>>> {
    let connection = Connection::session().await?;
    let wallet = Proxy::new(
        &connection,
        format!("org.kde.{service}"),
        format!("/modules/{service}"),
        "org.kde.KWallet",
    )
    .await?;
    if !wallet.call::<_, _, bool>("isEnabled", &()).await? {
        return Err("KWallet is turned off.".into());
    }
    let name: String = wallet.call("networkWallet", &()).await?;
    if !may_ask && !wallet.call::<_, _, bool>("isOpen", &(name.as_str(),)).await? {
        return Ok(None);
    }
    let handle: i32 = wallet.call("open", &(name.as_str(), 0_i64, app)).await?;
    if handle < 0 {
        return Ok(None);
    }
    if !wallet.call::<_, _, bool>("hasFolder", &(handle, KWALLET_FOLDER, app)).await?
        && !wallet.call::<_, _, bool>("createFolder", &(handle, KWALLET_FOLDER, app)).await?
    {
        return Err("KWallet did not make a folder.".into());
    }
    let password: String = wallet.call("readPassword", &(handle, KWALLET_FOLDER, LABEL, app)).await?;
    if !password.is_empty() {
        return Ok(Some(password.into_bytes()));
    }
    let password = new_password();
    let written: i32 =
        wallet.call("writePassword", &(handle, KWALLET_FOLDER, LABEL, password.as_str(), app)).await?;
    if written != 0 {
        return Err("KWallet did not keep the password.".into());
    }
    Ok(Some(password.into_bytes()))
}
