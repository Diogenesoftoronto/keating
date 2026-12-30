//! What a learner says when they ask for help: which Keating this is, and on which computer it runs.

use std::{
    env::consts::{ARCH, OS},
    fs,
    sync::LazyLock,
};

use serde::Deserialize;

/// The version of this app. The package of the Electron app has it, and its installers are called after it.
pub fn version() -> &'static str {
    static VERSION: LazyLock<String> = LazyLock::new(|| {
        #[derive(Deserialize)]
        struct Package {
            version: String,
        }
        let package: Package =
            serde_json::from_str(include_str!("../../../../package.json")).expect("the package can be read");
        package.version
    });
    &VERSION
}

/// The system in words, such as `Fedora Linux 44, x86_64`.
pub fn system() -> String {
    let name = match OS {
        "macos" => "macOS".to_owned(),
        "windows" => "Windows".to_owned(),
        _ => {
            fs::read_to_string("/etc/os-release").ok().and_then(|text| name_in(&text)).unwrap_or_else(|| OS.to_owned())
        }
    };
    format!("{name}, {ARCH}")
}

fn name_in(release: &str) -> Option<String> {
    let name = release.lines().find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
    Some(name.trim().trim_matches('"').to_owned()).filter(|name| !name.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_and_a_system() {
        assert!(version().split('.').count() == 3, "{}", version());
        assert_eq!(name_in("ID=x\nPRETTY_NAME=\"Some Linux 1\"\n").as_deref(), Some("Some Linux 1"));
        assert!(system().ends_with(ARCH));
    }
}
