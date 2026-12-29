//! What a server understands of `openai-completions`: guessed from its address
//! and name, unless the model's entry in the catalogue says it.

use keating_contracts::model::{Model, ThinkingLevel};
use serde_json::{Map, Value, json};

use super::effort;
use crate::ask::Ask;

/// Tokens that stay for the answer when thinking counts against the same limit.
const ROOM_FOR_ANSWER: u64 = 1024;

pub struct Dialect<'a> {
    pub can_store: bool,
    pub knows_developer: bool,
    pub knows_effort: bool,
    pub knows_strict: bool,
    pub reports_usage: bool,
    pub says_why_it_ends: bool,
    /// The name of the field that limits an answer.
    pub limit: &'a str,
    pub names_results: bool,
    /// Wants an answer of the tutor between the result of a tool and the learner's next message.
    pub needs_answer_after_result: bool,
    pub thinks_in_text: bool,
    pub needs_thoughts_back: bool,
    pub streams_tools: bool,
    /// Keeps what is marked in Anthropic's way.
    pub marks_cache: bool,
    pub sends_affinity: bool,
    /// The headers that name the conversation.
    pub affinity: &'a str,
    /// How thinking is switched on.
    thinking: &'a str,
    /// The field that limits thinking, where there is one.
    thinking_limit: Option<&'a str>,
}

impl<'a> Dialect<'a> {
    pub fn of(model: &'a Model) -> Self {
        let (provider, address) = (model.provider(), model.base_url());
        let is = |names: &[&str], places: &[&str]| {
            names.contains(&provider) || places.iter().any(|place| address.contains(place))
        };
        let zai = is(&["zai", "zai-coding-cn"], &["api.z.ai", "open.bigmodel.cn"]);
        let together = is(&["together"], &["api.together.ai", "api.together.xyz"]);
        let moonshot = is(&["moonshotai", "moonshotai-cn"], &["api.moonshot."]);
        let openrouter = is(&["openrouter"], &["openrouter.ai"]);
        let cloudflare = is(&["cloudflare-workers-ai"], &["api.cloudflare.com"]);
        let gateway = is(&["cloudflare-ai-gateway"], &["gateway.ai.cloudflare.com"]);
        let nvidia = is(&["nvidia"], &["integrate.api.nvidia.com"]);
        let ant = is(&["ant-ling"], &["api.ant-ling.com"]);
        let deepseek = provider == "deepseek" || address.to_lowercase().contains("deepseek.com");
        let grok = is(&["xai"], &["api.x.ai"]);
        let chutes = is(&[], &["chutes.ai"]);
        let other = is(&["cerebras", "opencode"], &["cerebras.ai", "opencode.ai"]);
        let short_limit = chutes || deepseek || moonshot || gateway || together || nvidia || ant || zai;
        let is_standard = !(short_limit || grok || cloudflare || other);
        let is_routed = |makers: &[&str]| makers.iter().any(|maker| model.id().starts_with(maker));
        let formats = [(deepseek, "deepseek"), (zai, "zai"), (together, "together"), (ant, "ant-ling")];
        let format = formats.into_iter().chain([(openrouter, "openrouter")]).find(|(is_it, _)| *is_it);
        let thinking = format.map_or("openai", |(_, format)| format);

        let own = model.get("compat");
        let flag = |name: &str, guess: bool| own[name].as_bool().unwrap_or(guess);
        let word = |name: &str, guess: &'static str| own[name].as_str().unwrap_or(guess);
        let budget = flag("supportsThinkingTokenBudget", false).then_some("thinking_token_budget");
        Self {
            can_store: flag("supportsStore", is_standard),
            knows_developer: flag(
                "supportsDeveloperRole",
                if openrouter { is_routed(&["anthropic/", "openai/"]) } else { is_standard },
            ),
            knows_effort: flag(
                "supportsReasoningEffort",
                !(grok || zai || moonshot || together || gateway || nvidia || ant),
            ),
            knows_strict: flag("supportsStrictMode", !(moonshot || together || gateway || nvidia)),
            reports_usage: flag("supportsUsageInStreaming", true),
            says_why_it_ends: flag("supportsFinishReason", true),
            limit: word("maxTokensField", if short_limit { "max_tokens" } else { "max_completion_tokens" }),
            names_results: flag("requiresToolResultName", false),
            needs_answer_after_result: flag("requiresAssistantAfterToolResult", false),
            thinks_in_text: flag("requiresThinkingAsText", false),
            needs_thoughts_back: flag("requiresReasoningContentOnAssistantMessages", deepseek),
            streams_tools: flag("zaiToolStream", false),
            marks_cache: match own["cacheControlFormat"].as_str() {
                Some(format) => format == "anthropic",
                None => provider == "openrouter" && is_routed(&["anthropic/"]),
            },
            sends_affinity: flag("sendSessionAffinityHeaders", false),
            affinity: word("sessionAffinityFormat", if openrouter { "openrouter" } else { "openai" }),
            thinking: word("thinkingFormat", thinking),
            thinking_limit: own["thinkingTokenBudgetField"].as_str().or(budget),
        }
    }

    /// Asks for thinking, or for none, in the way this server understands.
    pub fn set_thinking(&self, ask: &Ask, room: u64, body: &mut Value) {
        let model = ask.model;
        if !model.can_think() {
            return;
        }
        let level = Some(model.nearest_thinking_level(ask.thinking))
            .filter(|level| ask.thinking != ThinkingLevel::Off && *level != ThinkingLevel::Off);
        let thinks = level.is_some();
        // The provider's name for the level, or Keating's where the catalogue is silent.
        let effort_or_level = level.map(|level| effort(model, level).unwrap_or_else(|| level.name().into()));
        let effort_only = level.and_then(|level| effort(model, level));
        let off = model.mapped_level(ThinkingLevel::Off);
        let can_stop = off.is_none_or(|off| !off.is_null());
        let budget = level.map(|level| budget(level, if room > 0 { room } else { model.max_tokens() }));
        let budget = budget.filter(|budget| *budget > 0);
        let mut set = |field: &str, value: Option<Value>| {
            if let Some(value) = value {
                body[field] = value;
            }
        };
        match self.thinking {
            "zai" => {
                let on = json!({ "type": "enabled", "clear_thinking": false });
                set("thinking", Some(if thinks { on } else { json!({ "type": "disabled" }) }));
                set("reasoning_effort", effort_only.filter(|_| self.knows_effort));
            }
            "qwen" => {
                set("enable_thinking", Some(thinks.into()));
                set("reasoning_effort", effort_or_level.filter(|_| self.knows_effort));
            }
            "qwen-chat-template" => {
                set("chat_template_kwargs", Some(json!({ "enable_thinking": thinks, "preserve_thinking": true })));
            }
            "chat-template" => set("chat_template_kwargs", self.template(model, "chatTemplateKwargs", level, budget)),
            "baseten" => {
                set("chat_template_args", self.template(model, "chatTemplateArgs", level, budget));
                let off = off.filter(|off| off.is_string()).cloned();
                set("reasoning_effort", if thinks { effort_only } else { off }.filter(|_| self.knows_effort));
            }
            "deepseek" => {
                let kind = if thinks { Some("enabled") } else { can_stop.then_some("disabled") };
                set("thinking", kind.map(|kind| json!({ "type": kind })));
                set("reasoning_effort", effort_or_level.filter(|_| self.knows_effort));
            }
            "openrouter" => {
                let none = || can_stop.then(|| off.cloned().unwrap_or_else(|| "none".into()));
                set("reasoning", effort_or_level.or_else(none).map(|effort| json!({ "effort": effort })));
            }
            "ant-ling" => {
                let named = level.and_then(|level| model.mapped_level(level)).filter(|name| name.is_string());
                set("reasoning", named.map(|effort| json!({ "effort": effort })));
            }
            "together" => {
                set("reasoning", Some(json!({ "enabled": thinks })));
                set("reasoning_effort", effort_or_level.filter(|_| self.knows_effort));
            }
            "string-thinking" => {
                let none = || can_stop.then(|| off.cloned().unwrap_or_else(|| "none".into()));
                set("thinking", effort_or_level.or_else(none));
            }
            _ => {
                let off = off.filter(|off| off.is_string()).cloned();
                set("reasoning_effort", effort_or_level.or(off).filter(|_| self.knows_effort));
            }
        }
        if let (Some(field), Some(budget)) = (self.thinking_limit, budget) {
            body[field] = budget.into();
        }
    }

    /// The values that a server hands to the model's own chat template.
    fn template(&self, model: &Model, field: &str, level: Option<ThinkingLevel>, budget: Option<u64>) -> Option<Value> {
        let value = |wanted: &Value| {
            let Some(name) = wanted.get("$var") else { return Some(wanted.clone()) };
            if level.is_none() && wanted["omitWhenOff"] == true {
                return None;
            }
            match name.as_str() {
                Some("thinking.enabled") => Some(level.is_some().into()),
                Some("thinking.budget") => budget.map(Value::from),
                _ => match model.mapped_level(level.unwrap_or_default()) {
                    Some(name) => name.is_string().then(|| name.clone()),
                    None => level.map(|level| level.name().into()),
                },
            }
        };
        let values = model.get("compat")[field].as_object()?;
        let values: Map<_, _> =
            values.iter().filter_map(|(name, wanted)| Some((name.clone(), value(wanted)?))).collect();
        (!values.is_empty()).then(|| values.into())
    }
}

/// The tokens a model may think, with room left for the answer.
pub fn budget(level: ThinkingLevel, limit: u64) -> u64 {
    let wanted = match level {
        ThinkingLevel::Off => 0,
        ThinkingLevel::Minimal => 1024,
        ThinkingLevel::Low => 2048,
        ThinkingLevel::Medium => 8192,
        _ => 16384,
    };
    wanted.min(limit.saturating_sub(ROOM_FOR_ANSWER))
}
