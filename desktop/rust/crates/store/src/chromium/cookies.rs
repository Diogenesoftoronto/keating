//! The cookies of the Electron app. It keeps them as plain values.

use std::{collections::BTreeMap, fs, path::Path};

use super::{Result, Sense, sqlite::Database};

/// The cookies of a host by their names. One that Chromium encrypted is left out.
pub fn read(profile: &Path, host: &str) -> Result<BTreeMap<String, String>> {
    let file = fs::read(profile.join("Network/Cookies")).or_else(|_| fs::read(profile.join("Cookies")))?;
    let mut cookies = BTreeMap::new();
    let database = Database::open(&file).or_damaged("the file with the cookies")?;
    database
        .each("cookies", |row| {
            let text = |column: &str| row.get(column).text().unwrap_or_default();
            if text("host_key") == host && !text("value").is_empty() {
                cookies.insert(text("name").to_owned(), text("value").to_owned());
            }
        })
        .or_damaged("the list of cookies")?;
    Ok(cookies)
}
