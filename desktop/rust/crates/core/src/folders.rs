//! Where the app finds its own files, and where it keeps the learner's.

use std::{
    ffi::OsStr,
    fs, io,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    offline::catalogue::CATALOGUE,
    random,
    vault::{private_folder, write_private},
};

/// The folder with the files that come with the app.
#[derive(Debug, Clone)]
pub struct Resources(PathBuf);

impl Resources {
    pub fn new(folder: PathBuf) -> Self {
        Self(folder)
    }

    /// The Node program that runs the host.
    pub fn node(&self) -> PathBuf {
        let node = self.0.join(program("node"));
        // While Keating is developed, the one that is installed will do.
        if cfg!(debug_assertions) && !node.exists() { "node".into() } else { node }
    }

    pub fn host(&self) -> PathBuf {
        self.0.join("host/host.js")
    }

    /// The program that reads codebases and papers.
    pub fn reader(&self) -> PathBuf {
        self.0.join("reader/reader.js")
    }

    /// The public repositories that Keating has already read.
    pub fn codebases(&self) -> PathBuf {
        let folder = self.0.join("codebases");
        // While Keating is developed, those of the web app will do.
        let of_web = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../web/public/codebases");
        if cfg!(debug_assertions) && !folder.exists() { of_web.into() } else { folder }
    }

    pub fn server(&self) -> PathBuf {
        self.0.join("nitro/server/index.mjs")
    }

    pub fn offline_runner(&self) -> PathBuf {
        self.0.join("offline").join(program("keating-offline"))
    }

    /// Only the offline edition has this file.
    pub fn bundled_tutor(&self) -> PathBuf {
        self.0.join("offline").join(&CATALOGUE.lite_rt[&CATALOGUE.tutors[0]].asset.file)
    }

    /// Only the offline edition has this folder.
    pub fn bundled_julia(&self) -> PathBuf {
        self.0.join("offline/julia-1")
    }
}

fn program(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// The learner's data, in the folder of the Electron app and with its names, so
/// that a learner can change between the two apps.
#[derive(Debug, Clone)]
pub struct DataFolder(PathBuf);

impl DataFolder {
    pub fn open(folder: &Path) -> Result<Self> {
        private_folder(folder).map_err(Failure::hidden)?;
        Ok(Self(dunce::canonicalize(folder).map_err(Failure::hidden)?))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn store(&self) -> PathBuf {
        self.0.join("p2p")
    }

    pub fn credentials(&self) -> PathBuf {
        self.0.join("credentials.v1.json")
    }

    /// The files of the papers that the learner opened. What they did with them is in the store.
    pub fn papers(&self) -> PathBuf {
        self.0.join("papers")
    }

    pub fn workspace(&self) -> PathBuf {
        self.0.join("workspace")
    }

    pub fn offline(&self) -> PathBuf {
        self.0.join("offline-tutor")
    }

    /// The 32 bytes that name the learner's store, as hexadecimal letters. Made
    /// on the first start; whoever has them can read the lessons.
    pub fn secret(&self, environment: &Environment) -> Result<String> {
        let given = environment.get(OsStr::new("KEATING_USER_SECRET")).map(|secret| secret.to_string_lossy());
        if let Some(given) = given.as_deref().map(str::trim).filter(|given| !given.is_empty()) {
            let is_right = given.len() == 64 && given.bytes().all(|letter| letter.is_ascii_hexdigit());
            let problem = "KEATING_USER_SECRET must be 32 bytes, written as 64 hexadecimal letters.";
            return if is_right { Ok(given.to_ascii_lowercase()) } else { Err(told(problem)) };
        }
        let path = self.0.join("keating-user-secret.bin");
        match fs::read(&path) {
            Ok(secret) if secret.len() == 32 => {
                #[cfg(unix)]
                fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o600))
                    .map_err(Failure::hidden)?;
                Ok(random::to_hex(&secret))
            }
            // Never replaced: with another secret the lessons on this computer could not be opened.
            Ok(_) => Err(told("The file keating-user-secret.bin is damaged. Restore it from a backup.")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let secret = random::bytes::<32>();
                write_private(&path, &secret).map_err(Failure::hidden)?;
                Ok(random::to_hex(&secret))
            }
            Err(error) => Err(Failure::hidden(error)),
        }
    }

    fn memory(&self) -> PathBuf {
        self.0.join("desktop.json")
    }

    /// What the last run left for this one. A damaged file only means a fresh start.
    pub fn recall(&self) -> Remembered {
        fs::read(self.memory()).ok().and_then(|content| serde_json::from_slice(&content).ok()).unwrap_or_default()
    }

    pub fn remember(&self, remembered: &Remembered) -> Result<()> {
        let temporary = self.0.join(format!(".desktop.json.{}.tmp", random::hex::<8>()));
        let content = serde_json::to_vec(remembered).expect("the memory is JSON");
        let kept = write_private(&temporary, &content).and_then(|()| fs::rename(&temporary, self.memory()));
        if kept.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        kept.map_err(Failure::hidden)
    }
}

/// Small things that make the next start like the last one.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Remembered {
    pub port: Option<u16>,
    pub window: Option<Bounds>,
    /// Whether the system was dark. Some systems say it only after the window is open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_dark: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// A port for the local server: the one of the last start, or a free one below
/// those that systems give to outgoing connections.
pub fn choose_port(last: Option<u16>) -> Result<u16> {
    let is_free = |port: &u16| TcpListener::bind((Ipv4Addr::LOCALHOST, *port)).is_ok();
    let others = (0..64).map(|_| 21_000 + u16::from_le_bytes(random::bytes()) % 11_000);
    last.into_iter().chain(others).find(is_free).ok_or_else(|| told("Keating found no free port on this computer."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn environment(secret: Option<&str>) -> Environment {
        secret.map(|secret| ("KEATING_USER_SECRET".into(), secret.into())).into_iter().collect()
    }

    #[test]
    fn the_secret_stays_the_same() {
        let folder = tempfile::tempdir().unwrap();
        let data = DataFolder::open(&folder.path().join("a/b")).unwrap();
        let first = data.secret(&environment(None)).unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(data.secret(&environment(Some("  "))).unwrap(), first);
        let file = data.path().join("keating-user-secret.bin");
        assert_eq!(random::to_hex(&fs::read(&file).unwrap()), first);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
            data.secret(&environment(None)).unwrap();
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&file, "short").unwrap();
        assert!(data.secret(&environment(None)).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"short", "a damaged secret is never replaced");

        let given = "AB".repeat(32);
        assert_eq!(data.secret(&environment(Some(&format!(" {given} ")))), Ok(given.to_lowercase()));
        for wrong in ["AB", &"G".repeat(64)] {
            assert!(data.secret(&environment(Some(wrong))).is_err());
        }
    }

    #[test]
    fn remembers_from_one_start_to_the_next() {
        let folder = tempfile::tempdir().unwrap();
        let data = DataFolder::open(folder.path()).unwrap();
        assert_eq!(data.recall(), Remembered::default());
        let window = Bounds { x: -5, y: 7, width: 1200, height: 800, maximized: true };
        let remembered = Remembered { port: Some(23_456), window: Some(window), is_dark: Some(true) };
        data.remember(&remembered).unwrap();
        assert_eq!(data.recall(), remembered);
        fs::write(data.memory(), r#"{"port":1,"later":true}"#).unwrap();
        assert_eq!(data.recall(), Remembered { port: Some(1), ..Remembered::default() });
        fs::write(data.memory(), "{").unwrap();
        assert_eq!(data.recall(), Remembered::default());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn takes_the_last_port_unless_another_program_has_it() {
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        let other = choose_port(Some(port)).unwrap();
        assert!((21_000..32_000).contains(&other));
        drop(taken);
        assert_eq!(choose_port(Some(port)), Ok(port));
    }
}
