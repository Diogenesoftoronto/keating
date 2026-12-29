//! How Electron encrypts a text with `safeStorage`, so that either app can read
//! what the other wrote. The formats are Chromium's (`components/os_crypt`).

use aes::{
    Aes128,
    cipher::{BlockModeDecrypt, BlockModeEncrypt, KeyIvInit, block_padding::Pkcs7},
};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
use sha1::Sha1;

use crate::random;

const SALT: &[u8] = b"saltysalt";
const SPACES: [u8; 16] = [b' '; 16];
const NONCE_BYTES: usize = 12;

/// The key behind one computer's sign-ins, with the format its system uses.
/// There is none for Chromium's built-in password ("v10" on Linux): anyone can
/// read what it encrypts, so Keating neither writes nor accepts it.
#[derive(Clone, PartialEq, Eq)]
pub enum Key {
    Linux([u8; 16]),
    MacOs([u8; 16]),
    Windows([u8; 32]),
}

/// The text cannot be read with this key.
#[derive(Debug, PartialEq, Eq)]
pub struct Unreadable;

impl Key {
    /// From the password in the Secret Service or KWallet.
    pub fn linux(password: &[u8]) -> Self {
        Self::Linux(derive(password, 1))
    }

    /// From the password in the keychain.
    pub fn mac_os(password: &[u8]) -> Self {
        Self::MacOs(derive(password, 1_003))
    }

    fn prefix(&self) -> &'static [u8] {
        match self {
            Self::Linux(_) => b"v11",
            Self::MacOs(_) | Self::Windows(_) => b"v10",
        }
    }

    pub fn encrypt(&self, text: &str) -> Vec<u8> {
        let mut encrypted = self.prefix().to_vec();
        match self {
            Self::Linux(key) | Self::MacOs(key) => encrypted.extend(
                cbc::Encryptor::<Aes128>::new(key.into(), &SPACES.into()).encrypt_padded_vec::<Pkcs7>(text.as_bytes()),
            ),
            Self::Windows(key) => {
                let nonce = random::bytes::<NONCE_BYTES>();
                let sealed = Aes256Gcm::new(key.into())
                    .encrypt(&Nonce::from(nonce), text.as_bytes())
                    .expect("a short text can be encrypted");
                encrypted.extend(nonce);
                encrypted.extend(sealed);
            }
        }
        encrypted
    }

    pub fn decrypt(&self, encrypted: &[u8]) -> Result<String, Unreadable> {
        let sealed = encrypted.strip_prefix(self.prefix()).ok_or(Unreadable)?;
        let bytes = match self {
            Self::Linux(key) | Self::MacOs(key) => cbc::Decryptor::<Aes128>::new(key.into(), &SPACES.into())
                .decrypt_padded_vec::<Pkcs7>(sealed)
                .map_err(|_| Unreadable)?,
            Self::Windows(key) => {
                let (nonce, sealed) = sealed.split_first_chunk::<NONCE_BYTES>().ok_or(Unreadable)?;
                Aes256Gcm::new(key.into()).decrypt(&Nonce::from(*nonce), sealed).map_err(|_| Unreadable)?
            }
        };
        String::from_utf8(bytes).map_err(|_| Unreadable)
    }
}

fn derive(password: &[u8], rounds: u32) -> [u8; 16] {
    pbkdf2::pbkdf2_hmac_array::<Sha1, 16>(password, SALT, rounds)
}
