//! A diagram that a learner hands in. Everything in it that can be calculated
//! is calculated again, so that nobody can claim their own checks. The Rust
//! version of the submissions in `packages/learner-contracts/src/system-design.ts`
//! and of `diagram-edit.ts`.

use serde_json::{Value, json};

use crate::{
    document::diagram::{Finding, Graph, Spec},
    fields::{any_text, one_of, record, within},
    json, text,
};

const MAX_EXPLANATION: usize = 8000;
const MAX_LENGTH: usize = 131_072;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Submission {
    pub graph: Graph,
    pub explanation: String,
    /// What the structure has and what it lacks. It says nothing about whether the diagram is right.
    pub findings: Vec<Finding>,
}

impl Spec {
    /// The text that hands a diagram in, or why it cannot be handed in.
    pub fn hand_in(&self, graph: &Graph, explanation: &str) -> Result<String, &'static str> {
        let is_named = graph.components.iter().all(|component| !text::is_blank(&component.label));
        if graph.components.is_empty() || !is_named || text::is_blank(explanation) {
            return Err("Give every component a name and explain your diagram before submitting.");
        }
        let refused = "This diagram could not be submitted. Shorten your labels or explanation and retry.";
        // Read again, so that what is handed in keeps every limit.
        let graph = serde_json::to_value(graph).ok().and_then(|graph| Graph::read(&graph)).ok_or(refused)?;
        if !self.has_kinds_of(&graph) || text::length(explanation) > MAX_EXPLANATION {
            return Err(refused);
        }
        let written = json::text(&json!({
            "schemaVersion": 1, "kind": "diagram", "graph": graph, "mermaid": graph.mermaid(),
            "checks": self.inspect(&graph), "explanation": explanation,
        }));
        if text::length(&written) > MAX_LENGTH {
            return Err(refused);
        }
        Ok(written)
    }
}

impl Submission {
    /// Reads a diagram that was handed in for this exercise.
    pub fn read(written: &str, spec: &Spec) -> Option<Self> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum Origin {
            SystemDesign,
            Diagram,
        }
        if text::length(written) > MAX_LENGTH {
            return None;
        }
        let written = json::parse(written).ok()?;
        let (submission, mermaid, checks) = record(&written, |fields| {
            fields.get("schemaVersion", within(1, 1))?;
            fields.get("kind", one_of::<Origin>)?;
            let graph = fields.get("graph", Graph::read).filter(|graph| spec.has_kinds_of(graph))?;
            let findings = spec.inspect(&graph);
            let explanation = fields.get("explanation", any_text(MAX_EXPLANATION))?;
            Some((Self { graph, explanation, findings }, fields.raw("mermaid")?, fields.raw("checks")?))
        })?;
        let is_true = *mermaid == submission.graph.mermaid()
            && serde_json::to_value(&submission.findings).is_ok_and(|findings| findings == *checks);
        is_true.then_some(submission)
    }

    /// The learner has to draw something and to say why. No check has to be met.
    pub fn is_complete(&self) -> bool {
        !self.graph.components.is_empty() && !text::is_blank(&self.explanation)
    }
}

impl Graph {
    /// The diagram in the language of Mermaid. Every letter that could mean
    /// something there is written as its number.
    pub fn mermaid(&self) -> String {
        let label = |label: &str| {
            let letter = |letter: char| match letter {
                ' ' | '0'..='9' | 'a'..='z' | 'A'..='Z' => letter.to_string(),
                _ => format!("#{};", u32::from(letter)),
            };
            label.chars().map(letter).collect::<String>()
        };
        let place = |id: &str| self.components.iter().position(|component| component.id == id).unwrap_or_default();
        let components = self.components.iter().enumerate();
        let components = components.map(|(place, component)| format!("  n{place}[\"{}\"]", label(&component.label)));
        let connections = self.connections.iter().map(|connection| {
            let words = connection.label.as_deref().filter(|words| !words.is_empty());
            let arrow = words.map_or_else(|| " --> ".to_owned(), |words| format!(" -->|\"{}\"| ", label(words)));
            format!("  n{}{arrow}n{}", place(&connection.from), place(&connection.to))
        });
        let lines = std::iter::once("flowchart LR".to_owned()).chain(components).chain(connections);
        lines.collect::<Vec<_>>().join("\n")
    }

    /// Adds a component and gives its name, or nothing when the diagram is full.
    pub fn add(&mut self, label: &str, kind: &str) -> Option<String> {
        let id = free_name("component", self.components.iter().map(|component| component.id.as_str()));
        (self.components.len() < crate::document::diagram::MAX_COMPONENTS).then(|| {
            self.components.push(crate::document::diagram::Component {
                id: id.clone(),
                label: label.to_owned(),
                kind: kind.to_owned(),
            });
            id
        })
    }

    /// Takes a component away, with every connection that begins or ends there.
    pub fn remove(&mut self, id: &str) {
        self.components.retain(|component| component.id != id);
        self.connections.retain(|connection| connection.from != id && connection.to != id);
    }

    /// Connects two components and gives the name of the connection, or nothing when that is not possible.
    pub fn connect(&mut self, from: &str, to: &str, label: &str) -> Option<String> {
        let has = |id: &str| self.components.iter().any(|component| component.id == id);
        if self.connections.len() >= crate::document::diagram::MAX_CONNECTIONS || !has(from) || !has(to) {
            return None;
        }
        let id = free_name("connection", self.connections.iter().map(|connection| connection.id.as_str()));
        self.connections.push(crate::document::diagram::Connection {
            id: id.clone(),
            from: from.to_owned(),
            to: to.to_owned(),
            label: Some(text::trim(label)).filter(|label| !label.is_empty()).map(ToOwned::to_owned),
        });
        Some(id)
    }

    pub fn disconnect(&mut self, id: &str) {
        self.connections.retain(|connection| connection.id != id);
    }
}

fn free_name<'a>(prefix: &str, used: impl Iterator<Item = &'a str>) -> String {
    let used: Vec<_> = used.collect();
    let mut number = 1;
    while used.contains(&format!("{prefix}-{number}").as_str()) {
        number += 1;
    }
    format!("{prefix}-{number}")
}

/// Under which name an unfinished diagram is kept in `tasks`.
pub fn draft_key(document_id: &str, revision: u64, node_id: &str) -> String {
    json::text(&json!(["system-design", document_id, revision, node_id]))
}

/// An unfinished diagram as the web app keeps it. Nothing while a component has
/// no name: that could not be read again, so the draft before it has to stay.
pub fn draft(graph: &Graph, explanation: &str) -> Option<Value> {
    let graph = serde_json::to_value(graph).ok()?;
    Graph::read(&graph)?;
    Some(json!({"version": 1, "graph": graph, "explanation": explanation}))
}

pub fn read_draft(draft: &Value, spec: &Spec) -> Option<(Graph, String)> {
    record(draft, |fields| {
        fields.get("version", within(1, 1))?;
        // What waited to be handed in is made again from the diagram.
        fields.raw("pending");
        let graph = fields.get("graph", Graph::read).filter(|graph| spec.has_kinds_of(graph))?;
        Some((graph, fields.get("explanation", any_text(MAX_EXPLANATION))?))
    })
}
