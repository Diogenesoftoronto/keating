//! The models a learner can choose, as catalogues, saved sessions and settings
//! describe them. Like a message, a model stays the JSON it was read from.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::message::{Cost, Usage};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Model(Map<String, Value>);

/// How long a model may think before it answers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThinkingLevel {
    #[default]
    Off,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl ThinkingLevel {
    pub const ALL: [Self; 7] = [Self::Off, Self::Minimal, Self::Low, Self::Medium, Self::High, Self::Xhigh, Self::Max];

    pub fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
        }
    }
}

impl Model {
    pub fn new(fields: Map<String, Value>) -> Self {
        Self(fields)
    }

    pub fn fields(&self) -> &Map<String, Value> {
        &self.0
    }

    /// A field by its saved name. Null when it is not there.
    pub fn get(&self, field: &str) -> &Value {
        self.0.get(field).unwrap_or(&Value::Null)
    }

    pub fn set(&mut self, field: &str, value: impl Into<Value>) {
        self.0.insert(field.to_owned(), value.into());
    }

    fn text(&self, field: &str) -> &str {
        self.get(field).as_str().unwrap_or_default()
    }

    /// A model is known by its id together with its provider.
    pub fn id(&self) -> &str {
        self.text("id")
    }

    pub fn provider(&self) -> &str {
        self.text("provider")
    }

    /// The name for the learner.
    pub fn name(&self) -> &str {
        Some(self.text("name")).filter(|name| !name.is_empty()).unwrap_or(self.id())
    }

    /// The protocol that its provider speaks, for example `openai-completions`.
    pub fn api(&self) -> &str {
        self.text("api")
    }

    pub fn base_url(&self) -> &str {
        self.text("baseUrl")
    }

    pub fn can_think(&self) -> bool {
        self.get("reasoning") == true
    }

    /// Whether it takes `text`, `image` or `audio`. Pi's own list, the first one, never tells of recordings.
    pub fn takes(&self, input: &str) -> bool {
        let lists = ["input", "inputModalities"].map(|field| self.get(field).as_array());
        lists.into_iter().flatten().flatten().any(|known| known == input)
    }

    /// How many tokens fit into a conversation. Zero when nobody said.
    pub fn context_window(&self) -> u64 {
        count(self.get("contextWindow"))
    }

    /// How many tokens one answer may have. Zero when nobody said.
    pub fn max_tokens(&self) -> u64 {
        count(self.get("maxTokens"))
    }

    /// What the catalogue says about a thinking level: the provider's own name
    /// for it, or null when the model does not have it.
    pub fn mapped_level(&self, level: ThinkingLevel) -> Option<&Value> {
        self.get("thinkingLevelMap").get(level.name())
    }

    pub fn thinking_levels(&self) -> Vec<ThinkingLevel> {
        if !self.can_think() {
            return vec![ThinkingLevel::Off];
        }
        let has = |level: &ThinkingLevel| match self.mapped_level(*level) {
            Some(name) => !name.is_null(),
            // The two highest levels exist only where the catalogue names them.
            None => *level < ThinkingLevel::Xhigh,
        };
        ThinkingLevel::ALL.into_iter().filter(has).collect()
    }

    /// The level the learner asked for, or else the next higher one, or else the next lower one.
    pub fn nearest_thinking_level(&self, wanted: ThinkingLevel) -> ThinkingLevel {
        let levels = self.thinking_levels();
        let higher = levels.iter().find(|level| **level >= wanted);
        higher.or(levels.last()).copied().unwrap_or_default()
    }

    /// What an answer cost, in dollars.
    pub fn cost_of(&self, usage: &Usage) -> Cost {
        const MILLION: f64 = 1_000_000.0;
        let prices = self.get("cost");
        let sent = usage.input + usage.cache_read + usage.cache_write;
        // Some models cost more once a request passes a size, and then all of it does.
        let tiers = prices["tiers"].as_array().map_or(&[][..], Vec::as_slice).iter();
        let tier = tiers
            .filter_map(|tier| tier["inputTokensAbove"].as_f64().map(|above| (above, tier)))
            .filter(|(above, _)| sent as f64 > *above)
            .reduce(|best, tier| if tier.0 > best.0 { tier } else { best });
        let price = |name: &str| tier.map_or(prices, |(_, tier)| tier)[name].as_f64().unwrap_or_default();
        let for_an_hour = usage.cache_write_1h.unwrap_or_default() as f64;
        let input = price("input") / MILLION * usage.input as f64;
        let output = price("output") / MILLION * usage.output as f64;
        let cache_read = price("cacheRead") / MILLION * usage.cache_read as f64;
        // Anthropic takes twice the price of input for what its cache keeps for an hour.
        let cache_write = (price("cacheWrite") * (usage.cache_write as f64 - for_an_hour)
            + price("input") * 2.0 * for_an_hour)
            / MILLION;
        Cost { input, output, cache_read, cache_write, total: input + output + cache_read + cache_write }
    }
}

fn count(value: &Value) -> u64 {
    value.as_u64().or_else(|| value.as_f64().map(|count| count as u64)).unwrap_or_default()
}
