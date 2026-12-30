//! Exercises that run something: a small function, a program, an instrument, a sensor.

use std::sync::LazyLock;

use regex::RegexSet;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::simulation::Parameter;
use crate::fields::{Fields, any_text, are_distinct, flag, id, list, number, one_of, record, some, text, within};
use crate::text;

const MAX_CODE: usize = 32_768;

/// A pure function for the learner to write.
#[derive(Debug, Clone, PartialEq)]
pub struct CodingChallenge {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub language: CodeLanguage,
    pub starter_code: String,
    /// The name of the function.
    pub entrypoint: String,
    pub tests: Vec<CodeTest>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CodeLanguage {
    JavaScript,
    TypeScript,
}

/// Data, never code.
#[derive(Debug, Clone, PartialEq)]
pub struct CodeTest {
    pub id: String,
    pub label: String,
    pub args: Vec<Value>,
    pub expected: Value,
}

/// An instrument whose pattern is written in Strudel. It plays only when the learner asks for it.
#[derive(Debug, Clone, PartialEq)]
pub struct MusicLab {
    pub id: String,
    pub title: String,
    pub code: String,
    pub brief: Option<String>,
    /// Numbers that the pattern reads as `controls.<id>`.
    pub controls: Vec<Parameter>,
    pub visualization: Option<Visualization>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Visualization {
    PianoRoll,
    Scope,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Lab {
    pub id: String,
    pub title: String,
    pub brief: String,
    pub adapter: Adapter,
    pub checkpoints: Vec<Checkpoint>,
}

/// What a lab works with.
#[derive(Debug, Clone, PartialEq)]
pub enum Adapter {
    Program {
        language: ProgramLanguage,
        source: String,
    },
    /// WebAssembly as text, with the function to call and what to call it with.
    WebAssembly {
        source: String,
        export: Option<String>,
        args: Vec<Value>,
    },
    Midi {
        require_device: bool,
    },
    Serial {
        baud_rate: u64,
        unit: String,
        require_device: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProgramLanguage {
    Sh,
    Nix,
    Kubernetes,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Checkpoint {
    pub id: String,
    pub title: String,
    pub hint: Option<String>,
    pub check: Check,
}

/// What an attempt has to show.
#[derive(Debug, Clone, PartialEq)]
pub enum Check {
    Output {
        stdout: String,
        exit_code: u64,
    },
    /// MIDI numbers, in the order in which they are played.
    Notes(Vec<u64>),
    Range {
        min: f64,
        max: f64,
    },
}

impl CodingChallenge {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let test = |value: &Value| {
            record(value, |fields| {
                Some(CodeTest {
                    id: fields.get("id", id)?,
                    label: fields.get("label", text(256))?,
                    args: fields.get("args", |args| {
                        args.as_array().filter(|items| items.len() <= 16 && is_harmless(args, 0)).cloned()
                    })?,
                    expected: fields.get("expected", |value| is_harmless(value, 0).then(|| value.clone()))?,
                })
            })
        };
        let challenge = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            prompt: fields.get("prompt", text(8192))?,
            language: fields.get("language", one_of)?,
            starter_code: fields.get("starterCode", any_text(MAX_CODE))?,
            entrypoint: fields.get("entrypoint", any_text(128))?,
            tests: fields.get("tests", some(24, test))?,
            hint: fields.maybe("hint", any_text(4096))?,
        };
        let is_name =
            challenge.entrypoint.starts_with(|first: char| first.is_ascii_alphabetic() || "_$".contains(first))
                && challenge.entrypoint.chars().all(|letter| letter.is_ascii_alphanumeric() || "_$".contains(letter));
        (is_name && are_distinct(challenge.tests.iter().map(|test| test.id.as_str()))).then_some(challenge)
    }
}

impl MusicLab {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let controls =
            |value: &Value| if value == &Value::Array(vec![]) { Some(vec![]) } else { Parameter::read_some(value) };
        Some(Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            code: fields.get("code", text(MAX_CODE))?,
            brief: fields.maybe("brief", any_text(4096))?,
            controls: fields.maybe("controls", controls)?.unwrap_or_default(),
            visualization: fields.maybe("visualization", one_of)?,
        })
    }
}

impl Lab {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let lab = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            brief: fields.get("brief", text(8192))?,
            adapter: fields.get("adapter", Adapter::read)?,
            checkpoints: fields.get("checkpoints", some(24, Checkpoint::read))?,
        };
        let is_whole = are_distinct(lab.checkpoints.iter().map(|point| point.id.as_str()))
            && lab.checkpoints.iter().all(|point| match lab.adapter {
                Adapter::Program { .. } | Adapter::WebAssembly { .. } => matches!(point.check, Check::Output { .. }),
                Adapter::Midi { .. } => matches!(point.check, Check::Notes(_)),
                Adapter::Serial { .. } => matches!(point.check, Check::Range { .. }),
            });
        is_whole.then_some(lab)
    }
}

impl Adapter {
    fn read(value: &Value) -> Option<Self> {
        let argument = |value: &Value| match value {
            Value::Number(_) => Some(value.clone()),
            _ => text(128)(value).map(Value::from),
        };
        record(value, |fields| {
            let requires = |fields: &Fields| Some(fields.maybe("requireDevice", flag)?.unwrap_or(false));
            Some(match (fields.raw("kind")?.as_str()?, value["language"].as_str()) {
                ("code", Some("wat")) => {
                    fields.is("language", "wat")?;
                    let export = fields.maybe("exportName", text(256))?;
                    let args = fields.maybe("args", list(16, argument))?.filter(|_| export.is_some());
                    if value.get("args").is_some() && args.is_none() {
                        return None;
                    }
                    let source = fields.get("source", any_text(MAX_CODE))?;
                    Self::WebAssembly { source, export, args: args.unwrap_or_default() }
                }
                ("code", _) => Self::Program {
                    language: fields.get("language", one_of)?,
                    source: fields.get("source", any_text(MAX_CODE))?,
                },
                ("midi", _) => Self::Midi { require_device: requires(fields)? },
                ("serial", _) => Self::Serial {
                    baud_rate: fields
                        .get("baudRate", within(9600, 115_200))
                        .filter(|rate| matches!(rate, 9600 | 115_200))?,
                    unit: fields.get("unit", text(32))?,
                    require_device: requires(fields)?,
                },
                _ => return None,
            })
        })
    }
}

impl Checkpoint {
    fn read(value: &Value) -> Option<Self> {
        let check = |value: &Value| {
            record(value, |fields| {
                Some(match fields.raw("kind")?.as_str()? {
                    "output" => Check::Output {
                        stdout: fields.get("stdout", any_text(8192))?,
                        exit_code: fields.get("exitCode", within(0, 255))?,
                    },
                    "notes" => Check::Notes(fields.get("notes", some(64, within(0, 127)))?),
                    "range" => {
                        let (min, max) = (fields.get("min", number)?, fields.get("max", number)?);
                        (min <= max).then_some(Check::Range { min, max })?
                    }
                    _ => return None,
                })
            })
        };
        record(value, |fields| {
            Some(Self {
                id: fields.get("id", id)?,
                title: fields.get("title", text(512))?,
                hint: fields.maybe("hint", text(2048))?,
                check: fields.get("check", check)?,
            })
        })
    }
}

/// Parts of a field's name that say that it holds a secret.
const SECRET: [&str; 10] = [
    "apikey",
    "assertion",
    "authorization",
    "cookie",
    "credential",
    "dpop",
    "password",
    "privatekey",
    "secret",
    "token",
];

/// Texts that look like a key, a token or a sign-in.
static CREDENTIALS: LazyLock<RegexSet> = LazyLock::new(|| {
    let patterns = [
        r"(?i-u)-----BEGIN(?: [A-Z]+)* PRIVATE KEY-----",
        r"(?i-u)\b(?:Bearer|DPoP)\s+[A-Z0-9._~+/=-]{16,}\b",
        r"(?i-u)\b(?:sk|pk|rk|ghp|github_pat|xox[bap])-?[A-Z0-9_-]{16,}\b",
        r"(?-u)\bAIza[A-Za-z0-9_-]{20,}\b",
        r"(?-u)\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b",
    ];
    RegexSet::new(patterns).expect("the patterns are valid")
});

/// Small data without anything that looks like a secret.
fn is_harmless(value: &Value, depth: usize) -> bool {
    const MAX_DEPTH: usize = 6;
    const MAX_ITEMS: usize = 128;
    let is_open = |name: &str| {
        let plain: String = name.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
        text::length(name) <= 128 && !SECRET.iter().any(|part| plain.contains(part))
    };
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => true,
        Value::String(text) => text::length(text) <= 4096 && !CREDENTIALS.is_match(text),
        _ if depth >= MAX_DEPTH => false,
        Value::Array(items) => items.len() <= MAX_ITEMS && items.iter().all(|item| is_harmless(item, depth + 1)),
        Value::Object(fields) => {
            fields.len() <= MAX_ITEMS && fields.iter().all(|(name, item)| is_open(name) && is_harmless(item, depth + 1))
        }
    }
}
