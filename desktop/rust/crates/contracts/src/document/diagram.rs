//! Diagrams that a learner draws, and what can be said about their structure.
//! The Rust version of `packages/learner-contracts/src/system-design.ts`.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::Value;

use crate::fields::{Fields, any_text, are_distinct, list, record, text, within};

/// The kinds of things a diagram can hold when the exercise does not name its own.
pub const KINDS: [&str; 14] = [
    "concept",
    "step",
    "decision",
    "input",
    "output",
    "actor",
    "state",
    "client",
    "service",
    "database",
    "cache",
    "queue",
    "load-balancer",
    "external",
];
pub const MAX_COMPONENTS: usize = 40;
pub const MAX_CONNECTIONS: usize = 80;
pub const MAX_LABEL: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Component {
    pub id: String,
    pub label: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Connection {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
pub struct Graph {
    pub components: Vec<Component>,
    pub connections: Vec<Connection>,
}

/// Something that the structure of a diagram should have. It says nothing about whether the diagram is right.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    pub id: String,
    pub label: String,
    pub wanted: Wanted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wanted {
    Component {
        kind: String,
        minimum: Option<u64>,
    },
    Connection {
        from: String,
        to: String,
    },
    /// A way from one kind to another, over any number of connections.
    Path {
        from: String,
        to: String,
    },
}

/// What the learner begins with, and what is looked at in the end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spec {
    pub graph: Graph,
    pub checks: Vec<Check>,
    /// The kinds of this exercise, or nothing for the usual ones.
    pub kinds: Option<Vec<String>>,
}

/// A letter, then letters, digits, underscores and hyphens.
fn name(value: &Value) -> Option<String> {
    let is_name = |name: &&str| {
        name.len() <= 64
            && name.starts_with(|first: char| first.is_ascii_alphabetic())
            && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    };
    value.as_str().filter(is_name).map(ToOwned::to_owned)
}

impl Graph {
    pub fn read(value: &Value) -> Option<Self> {
        record(value, Self::read_fields)
    }

    fn read_fields(fields: &Fields) -> Option<Self> {
        let component = |value: &Value| {
            record(value, |fields| {
                Some(Component {
                    id: fields.get("id", name)?,
                    label: fields.get("label", text(MAX_LABEL))?,
                    kind: fields.get("kind", name)?,
                })
            })
        };
        let connection = |value: &Value| {
            record(value, |fields| {
                Some(Connection {
                    id: fields.get("id", name)?,
                    from: fields.get("from", name)?,
                    to: fields.get("to", name)?,
                    label: fields.maybe("label", any_text(MAX_LABEL))?,
                })
            })
        };
        let graph = Self {
            components: fields.get("components", list(MAX_COMPONENTS, component))?,
            connections: fields.get("connections", list(MAX_CONNECTIONS, connection))?,
        };
        graph.is_whole().then_some(graph)
    }

    /// Whether every name is used once and every connection has two ends.
    pub fn is_whole(&self) -> bool {
        let names: HashSet<_> = self.components.iter().map(|component| component.id.as_str()).collect();
        names.len() == self.components.len()
            && are_distinct(self.connections.iter().map(|connection| connection.id.as_str()))
            && self
                .connections
                .iter()
                .all(|connection| names.contains(connection.from.as_str()) && names.contains(connection.to.as_str()))
    }
}

impl Spec {
    pub fn read(value: &Value) -> Option<Self> {
        let check = |value: &Value| {
            record(value, |fields| {
                Some(Check {
                    id: fields.get("id", name)?,
                    label: fields.get("label", text(MAX_LABEL))?,
                    wanted: match fields.raw("type")?.as_str()? {
                        "component" => Wanted::Component {
                            kind: fields.get("kind", name)?,
                            minimum: fields.maybe("minimum", within(1, MAX_COMPONENTS as u64))?,
                        },
                        kind @ ("connection" | "path") => {
                            let (from, to) = (fields.get("fromKind", name)?, fields.get("toKind", name)?);
                            if kind == "path" { Wanted::Path { from, to } } else { Wanted::Connection { from, to } }
                        }
                        _ => return None,
                    },
                })
            })
        };
        let spec = record(value, |fields| {
            Some(Self {
                graph: Graph::read_fields(fields)?,
                checks: fields.get("checks", list(24, check))?,
                kinds: fields.maybe("kinds", crate::fields::some(32, name))?,
            })
        })?;
        let is_whole = are_distinct(spec.checks.iter().map(|check| check.id.as_str()))
            && are_distinct(spec.kinds.iter().flatten().map(String::as_str))
            && spec.has_kinds_of(&spec.graph)
            && spec.checks.iter().all(|check| match &check.wanted {
                Wanted::Component { kind, .. } => spec.has_kind(kind),
                Wanted::Connection { from, to } | Wanted::Path { from, to } => spec.has_kind(from) && spec.has_kind(to),
            });
        is_whole.then_some(spec)
    }

    pub fn kinds(&self) -> impl Iterator<Item = &str> {
        let usual = if self.kinds.is_none() { &KINDS[..] } else { &[] };
        self.kinds.iter().flatten().map(String::as_str).chain(usual.iter().copied())
    }

    fn has_kind(&self, kind: &str) -> bool {
        self.kinds().any(|known| known == kind)
    }

    /// Whether the diagram holds only kinds that belong to this exercise.
    pub fn has_kinds_of(&self, graph: &Graph) -> bool {
        graph.components.iter().all(|component| self.has_kind(&component.kind))
    }

    /// Looks at the structure of a diagram, and at nothing else.
    pub fn inspect(&self, graph: &Graph) -> Vec<Finding> {
        let kinds: HashMap<_, _> =
            graph.components.iter().map(|component| (component.id.as_str(), component.kind.as_str())).collect();
        let kind_of = |id: &str| kinds.get(id).copied().unwrap_or_default();
        let mut after: HashMap<&str, Vec<&str>> = HashMap::new();
        for connection in &graph.connections {
            after.entry(&connection.from).or_default().push(&connection.to);
        }
        // A way has at least one connection, so the search begins behind the first component.
        let leads = |from: &str, to: &str| {
            graph.components.iter().filter(|component| component.kind == from).any(|component| {
                let next = |id: &str| after.get(id).into_iter().flatten().copied();
                let mut waiting: Vec<_> = next(&component.id).collect();
                let mut seen = HashSet::new();
                while let Some(id) = waiting.pop() {
                    if kind_of(id) == to {
                        return true;
                    }
                    if seen.insert(id) {
                        waiting.extend(next(id));
                    }
                }
                false
            })
        };
        let finding = |check: &Check| {
            let link = |passed, kind: &str, from: &str, to: &str| {
                let found = if passed { "Found" } else { "Missing" };
                (passed, format!("{found} a directed {kind} from {from} to {to}."))
            };
            let (passed, detail) = match &check.wanted {
                Wanted::Component { kind, minimum } => {
                    let count = graph.components.iter().filter(|component| component.kind == *kind).count() as u64;
                    let minimum = minimum.unwrap_or(1);
                    (count >= minimum, format!("Found {count} {kind} component(s); requires at least {minimum}."))
                }
                Wanted::Connection { from, to } => {
                    let fits = |next: &Connection| kind_of(&next.from) == from && kind_of(&next.to) == to;
                    link(graph.connections.iter().any(fits), "connection", from, to)
                }
                Wanted::Path { from, to } => link(leads(from, to), "path", from, to),
            };
            Finding { id: check.id.clone(), label: check.label.clone(), passed, detail }
        };
        self.checks.iter().map(finding).collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Finding {
    pub id: String,
    pub label: String,
    pub passed: bool,
    pub detail: String,
}
