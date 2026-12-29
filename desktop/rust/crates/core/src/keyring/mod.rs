//! The key that encrypts sign-ins, from the place where Electron keeps it on
//! this system. When Electron has made none yet, this makes one that Electron
//! will find, so a learner can change between the two apps.

use std::path::PathBuf;

use tokio::sync::Mutex;

use crate::{credentials::Keyring, safe_storage::Key};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac_os;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux::read;
#[cfg(target_os = "macos")]
use mac_os::read;
#[cfg(windows)]
use windows::read;

/// Where to look. Electron names its entry after the app.
pub(crate) struct Place {
    #[cfg_attr(windows, expect(dead_code, reason = "Windows finds the key by its folder"))]
    pub app: String,
    #[cfg_attr(not(windows), expect(dead_code, reason = "only Windows keeps the key in a file"))]
    pub data: PathBuf,
}

enum State {
    /// Not asked yet.
    New,
    Open(Key),
    /// There is no keyring, or the learner did not unlock it.
    Closed,
}

pub struct SystemKeyring {
    place: Place,
    state: Mutex<State>,
}

impl SystemKeyring {
    /// `app` is the name under which Electron keeps its entry, `data` the data folder.
    pub fn new(app: impl Into<String>, data: PathBuf) -> Self {
        Self { place: Place { app: app.into(), data }, state: Mutex::new(State::New) }
    }
}

impl Keyring for SystemKeyring {
    async fn key(&self) -> Option<Key> {
        let mut state = self.state.lock().await;
        // The system may ask the learner to unlock the keyring. It asks once: a
        // learner who said no would otherwise get the same question for every sign-in.
        let may_ask = match &*state {
            State::Open(key) => return Some(key.clone()),
            State::New => true,
            State::Closed => false,
        };
        match read(&self.place, may_ask).await {
            Ok(Some(key)) => {
                *state = State::Open(key.clone());
                Some(key)
            }
            Ok(None) => {
                *state = State::Closed;
                None
            }
            Err(cause) => {
                if may_ask {
                    eprintln!("keating: sign-ins stay in memory, because there is no keyring: {cause}");
                }
                *state = State::Closed;
                None
            }
        }
    }
}

/// A password as Chromium makes one: the text of 16 random bytes in base64.
#[cfg(not(windows))]
fn new_password() -> String {
    use base64::{Engine, engine::general_purpose::STANDARD};
    STANDARD.encode(crate::random::bytes::<16>())
}
