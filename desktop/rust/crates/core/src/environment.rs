//! What a program started by Keating finds in its environment: only names listed
//! here. The app's own environment can hold keys that no child needs.

use std::{collections::BTreeMap, ffi::OsString, path::Path};

use serde_json::{Map, Value};

use crate::{
    failure::{Result, told},
    workspace::text,
};

pub type Environment = BTreeMap<OsString, OsString>;

/// For every program, the learner's own commands included.
const INHERITED: [&str; 16] = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "TERM",
];

/// What the host needs besides to reach the network the way the learner's computer does.
const NETWORK: [&str; 13] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "NODE_USE_SYSTEM_CA",
    "NODE_USE_ENV_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
];

const MAX_EXTRA: usize = 64;
const MAX_NAME: usize = 128;
const MAX_VALUE: usize = 8_192;

/// The app's own environment.
pub fn own() -> Environment {
    std::env::vars_os().collect()
}

pub fn inherited(parent: &Environment) -> Environment {
    pick(parent, |name| INHERITED.contains(&name))
}

/// For a learner's command: the inherited names, and what the request adds.
pub fn workspace(parent: &Environment, extra: Option<&Value>) -> Result<Environment> {
    let mut environment = inherited(parent);
    let empty = Map::new();
    let extra = match extra {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(extra)) => extra,
        Some(_) => return Err(told("Native payload must be an object.")),
    };
    if extra.len() > MAX_EXTRA {
        return Err(told("Too many environment entries."));
    }
    for (name, value) in extra {
        if !is_name(name) {
            return Err(told("Environment key is invalid."));
        }
        environment.insert(name.into(), text(Some(value), "Environment value", MAX_VALUE)?.into());
    }
    Ok(environment)
}

/// For the host process, which must not see the variables meant for its server.
pub fn host(parent: &Environment) -> Environment {
    pick(parent, |name| INHERITED.contains(&name) || NETWORK.contains(&name) || name == "TZ")
}

/// For the local web server: the public settings of the gateway, the learner's
/// own server settings, and folders inside the data folder for everything it keeps.
pub fn server(parent: &Environment, data: &Path, port: u16) -> BTreeMap<String, String> {
    let mut environment: BTreeMap<String, String> = pick(parent, |name| {
        INHERITED.contains(&name)
            || NETWORK.contains(&name)
            || name == "TZ"
            || name.starts_with("NOTORGANIC_")
            // The learner's secret names their store; the server has no use for it.
            || (name.starts_with("KEATING_") && name != "KEATING_USER_SECRET")
            || (name.starts_with("OAUTH_") && name.ends_with("_CLIENT_ID"))
    })
    .into_iter()
    .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
    .collect();
    // An installed app has no shell to set these. They are public, and signed-in
    // learners need them; no provider key is among them.
    for (name, value) in [
        ("NOTORGANIC_ENABLED", "true"),
        ("NOTORGANIC_ISSUER", "https://api.notorganic.info"),
        ("NOTORGANIC_MAX_COST_MICROUSD", "100000"),
    ] {
        environment.entry(name.into()).or_insert_with(|| value.into());
    }
    environment.insert("NITRO_HOST".into(), "127.0.0.1".into());
    environment.insert("NITRO_PORT".into(), port.to_string());
    for (name, folder) in server_folders(data) {
        environment.insert(name.into(), folder);
    }
    environment
}

/// Where the server keeps its data. Without these it would write beside its own
/// files, which an installed app cannot change.
pub(crate) fn server_folders(data: &Path) -> impl Iterator<Item = (&'static str, String)> {
    let state = data.join("nitro");
    [
        ("KEATING_COURSES_STORAGE_DIR", "courses"),
        ("KEATING_COURSES_PEAR_STORAGE_DIR", "courses-pear"),
        ("KEATING_COURSE_MATERIALS_STORAGE_DIR", "course-materials"),
        ("KEATING_SUBMISSION_STORAGE_DIR", "submissions"),
        ("KEATING_SHARE_STORAGE_DIR", "shares"),
        ("KEATING_PROFILE_MODERATION_STORAGE_DIR", "profile-moderation"),
    ]
    .into_iter()
    .map(move |(name, folder)| (name, state.join(folder).to_string_lossy().into_owned()))
}

fn pick(parent: &Environment, wanted: impl Fn(&str) -> bool) -> Environment {
    parent
        .iter()
        .filter(|(name, _)| name.to_str().is_some_and(&wanted))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

fn is_name(name: &str) -> bool {
    name.len() <= MAX_NAME
        && name.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}
