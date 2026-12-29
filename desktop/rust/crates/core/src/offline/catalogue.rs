//! The models that run on this computer, from `desktop/contract/offline-models.json`.

use std::{collections::BTreeMap, sync::LazyLock};

use serde::Deserialize;

/// One file to download. It is used only when its size and SHA-256 match.
#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub file: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LiteRtModel {
    #[serde(flatten)]
    pub asset: Asset,
    /// Reads images and recordings too.
    pub multimodal: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BonsaiFiles {
    pub id: String,
    pub runtime: String,
    pub endpoint: String,
    pub minimum_memory_bytes: u64,
    pub model: Asset,
    pub projector: Asset,
    /// By system, processor and kind of computing, as in `linux:x64:cpu`.
    pub runtimes: BTreeMap<String, Asset>,
}

#[derive(Debug, Deserialize)]
pub struct Runner {
    pub identity: String,
}

#[derive(Debug, Deserialize)]
pub struct Julia {
    pub id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalogue {
    /// The first one is used when none is named.
    pub tutors: Vec<String>,
    pub judges: Vec<String>,
    pub runner: Runner,
    pub lite_rt: BTreeMap<String, LiteRtModel>,
    pub bonsai: BonsaiFiles,
    pub julia: Julia,
}

pub static CATALOGUE: LazyLock<Catalogue> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../../contract/offline-models.json"))
        .expect("the list of models is right")
});
