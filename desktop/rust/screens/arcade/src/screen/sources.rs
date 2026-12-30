//! The arcade reads copies already on this computer. A history entry, a gallery link or a paper URL is never opened.

use keating_contracts::paper::record_of;
use keating_core::reader::Reader;
use keating_store::{Store, learning::PAPERS};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Source {
    Lesson(String),
    Repository(String),
    /// The local file id, even when the paper originally came from a URL.
    Paper(String),
}

type Choices = Vec<(String, Source)>;

pub(super) struct Shelf {
    pub repositories: Choices,
    pub papers: Choices,
    pub problem: Option<&'static str>,
}

#[derive(Deserialize)]
struct Copies {
    begun: Vec<Repository>,
}

#[derive(Deserialize)]
struct Repository {
    key: String,
    name: String,
    stops: usize,
}

#[derive(Deserialize)]
struct Paper {
    title: String,
    kept: bool,
    keys: Vec<String>,
}

impl Shelf {
    pub async fn list(reader: &Reader, store: &Store) -> Self {
        let plan = store.codebases().reader();
        let begin = json!({ "directory": plan.copies, "ready": plan.ready });
        let repositories = async {
            reader.ask::<Value>("code.begin", begin).await?;
            reader.ask::<Copies>("code.shelf", json!({})).await
        }
        .await;
        let papers = reader.ask::<Vec<Paper>>("paper.shelf", json!({ "now": store.learning().now() })).await;
        let problem = match (repositories.is_err(), papers.is_err()) {
            (true, true) => Some("Couldn’t list saved repositories or papers."),
            (true, false) => Some("Couldn’t list saved repositories."),
            (false, true) => Some("Couldn’t list saved papers."),
            _ => None,
        };
        let repositories = repositories
            .into_iter()
            .flat_map(|copies| copies.begun)
            .filter(|entry| entry.stops > 0)
            .map(|entry| (entry.name, Source::Repository(entry.key)))
            .collect();
        let papers = papers
            .unwrap_or_default()
            .into_iter()
            .filter_map(|paper| {
                let file = paper.keys.iter().find_map(|key| file_id(key))?;
                paper.kept.then(|| (paper.title, Source::Paper(file.to_owned())))
            })
            .collect();
        Self { repositories, papers, problem }
    }
}

/// The reader recognises precisely this form as a local file. If it disappears, the read fails on this computer.
fn file_id(key: &str) -> Option<&str> {
    let id = key.strip_prefix("file:")?;
    (id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).then_some(id)
}

impl Source {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Lesson(_) => "lesson",
            Self::Repository(_) => "repository",
            Self::Paper(_) => "paper",
        }
    }

    pub fn session(&self) -> Option<String> {
        match self {
            Self::Lesson(id) => Some(id.clone()),
            Self::Repository(_) | Self::Paper(_) => None,
        }
    }

    pub async fn read(&self, reader: &Reader, store: &Store) -> Result<Value, ()> {
        let (method, params) = match self {
            Self::Lesson(id) => {
                let session = store.sessions().get(id).await.map_err(|_| ())?.ok_or(())?;
                ("games.lesson", json!({ "messages": session.messages() }))
            }
            Self::Repository(key) => {
                // A copy without stored course units could cause code.games to build a course and fetch missing texts.
                // Check again with the copy loaded, before asking for any questions.
                let about = reader.ask::<Value>("code.about", json!({ "key": key })).await.map_err(|_| ())?;
                if about["stops"].as_u64().unwrap_or_default() == 0 {
                    return Err(());
                }
                let progress = store.codebases().progress(key).await.map_err(|_| ())?;
                ("code.games", json!({ "key": key, "progress": progress }))
            }
            Self::Paper(file) => {
                #[derive(Deserialize)]
                struct Opened {
                    paper: OpenPaper,
                }
                #[derive(Deserialize)]
                struct OpenPaper {
                    key: String,
                    keys: Vec<String>,
                }
                let path = format!("file/{file}");
                let opened = reader.ask::<Opened>("paper.open", json!({ "paper": path })).await.map_err(|_| ())?;
                let paper = opened.paper;
                if !paper.keys.iter().any(|key| file_id(key) == Some(file.as_str())) {
                    return Err(());
                }
                let records = store.learning().all(PAPERS).await.map_err(|_| ())?;
                let made = record_of(records, &paper.keys).map(|record| record.made()).unwrap_or_default();
                ("paper.games", json!({ "key": paper.key, "made": made }))
            }
        };
        reader.ask(method, params).await.map_err(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_identifiers_can_reopen_a_paper() {
        let id = "0123456789abcdef0123456789abcdef";
        assert_eq!(file_id(&format!("file:{id}")), Some(id));
        for wrong in ["web:example.org/paper.pdf", "file:../paper.pdf", "file:abcd", "arxiv:1234.56789"] {
            assert!(file_id(wrong).is_none());
        }
        assert!(file_id(&format!("file:{id}/other")).is_none());
        assert!(file_id(&format!("file:{}", id.to_uppercase())).is_none());
    }
}
