//! What this computer shows Not Organic. The tokens of a sign-in belong to a key
//! that is made here, and every request is signed with it (DPoP, RFC 9449), so
//! that a copied token alone opens nothing.

use base64::{Engine as _, prelude::BASE64_URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, SigningKey, signature::Signer as _};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use crate::clock;

fn letters(bytes: impl AsRef<[u8]>) -> String {
    BASE64_URL_SAFE_NO_PAD.encode(bytes)
}

fn random<const COUNT: usize>() -> [u8; COUNT] {
    let mut bytes = [0; COUNT];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    bytes
}

/// A text that nobody can guess.
pub fn secret() -> String {
    letters(random::<32>())
}

/// A name for something new, like `crypto.randomUUID()`.
pub fn new_id() -> String {
    let mut bytes = random::<16>();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let digits: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    [&digits[..8], &digits[8..12], &digits[12..16], &digits[16..20], &digits[20..]].join("-")
}

pub fn hash(text: &str) -> String {
    letters(Sha256::digest(text))
}

pub struct DeviceKey(SigningKey);

impl DeviceKey {
    pub fn new() -> Self {
        // Nearly every number of this size is a key.
        loop {
            if let Ok(key) = SigningKey::from_slice(&random::<32>()) {
                return Self(key);
            }
        }
    }

    pub fn read(saved: &str) -> Option<Self> {
        SigningKey::from_slice(&BASE64_URL_SAFE_NO_PAD.decode(saved).ok()?).ok().map(Self)
    }

    /// The key itself. It goes nowhere but into the safe.
    pub fn saved(&self) -> String {
        letters(self.0.to_bytes())
    }

    /// The half of the key that others may know.
    pub fn public(&self) -> Value {
        let point = self.0.verifying_key().to_sec1_point(false);
        let (x, y) = point.as_bytes()[1..].split_at(32);
        json!({ "kty": "EC", "crv": "P-256", "x": letters(x), "y": letters(y) })
    }

    /// Shows that this computer itself makes a request with this token, now.
    pub fn proof(&self, method: &str, url: &str, token: &str) -> String {
        let words = self.words(method, url, token, clock::now() / 1000, &new_id());
        let signature: Signature = self.0.sign(words.as_bytes());
        format!("{words}.{}", letters(signature.to_bytes()))
    }

    pub(super) fn words(&self, method: &str, url: &str, token: &str, seconds: i64, id: &str) -> String {
        let head = json!({ "typ": "dpop+jwt", "alg": "ES256", "jwk": self.public() });
        let claims = json!({ "htm": method, "htu": url, "iat": seconds, "jti": id, "ath": hash(token) });
        [head, claims].map(|part| letters(part.to_string())).join(".")
    }
}
