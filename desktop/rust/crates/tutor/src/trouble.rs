//! What went wrong with an answer, in words for the learner. The Rust version
//! of `web/src/core/api-retry.ts`: a provider's error is only a text, and the
//! words and the number in it say what kind it is.

use std::{borrow::Cow, sync::LazyLock, time::Duration};

use keating_contracts::message::{Message, StopReason};
use regex::Regex;
use serde::Serialize;

use crate::{notorganic, offline};

/// Marks an answer whose error is a sentence of Keating's and not a provider's text.
pub const OWN_WORDS: &str = "__keatingOwnWords";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Aborted,
    /// The key was refused, or there is none.
    Auth,
    Billing,
    ContextLength,
    /// The tutor runs on this computer, and has to be downloaded first.
    Download,
    InvalidRequest,
    ModelUnavailable,
    Network,
    Permission,
    /// Keating's own account at a provider has a problem.
    ProviderBilling,
    RateLimit,
    Safety,
    Server,
    /// The learner has to sign in to Not Organic, or has to do it again.
    SignIn,
    Timeout,
    Unknown,
    /// The learner's wallet at Not Organic wants attention. After that the same question can be asked again.
    Wallet,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Trouble {
    pub kind: Kind,
    pub status: Option<u16>,
    pub title: &'static str,
    pub description: Cow<'static, str>,
    /// What the learner can do. Empty when the description says it.
    pub recovery: Cow<'static, str>,
    /// Whether it can go away by itself, so that asking again helps.
    pub may_pass: bool,
    /// How long the provider wants to be left alone.
    pub pause: Option<Duration>,
}

macro_rules! words {
    ($($name:ident = $words:literal;)*) => {
        $(static $name: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(r"(?-u:\b)(?:", $words, r")(?-u:\b)")).expect("the words are a right pattern")
        });)*
    };
}

// Compared with the error in small letters.
words! {
    ABORTED = "abort(?:ed)?|cancelled|canceled";
    BILLING = "insufficient[_ -]?(?:quota|funds|credits?|balance)|billing|payment required|credit balance|add (?:funds|credits?)|purchase credits?|spending limit";
    AUTH = "authentication[_ -]?error|invalid[_ .-]?api[_ .-]?key|api[_ .-]?key.*(?:invalid|expired)|authentication failed|security token|unauthorized|invalid[_ -]?token|token.*expired|login.*fail|credentials?.*(?:invalid|expired)";
    CONTEXT = "context[_ -]?(?:length|window)|maximum context|(?:prompt|input) is too long|too many (?:input )?tokens|token limit|reduce the length|request too large";
    MODEL = "resourcenotfoundexception|model.*(?:not found|does not exist|unavailable|disabled|deprecated|not supported)|unknown model|no endpoints found";
    SAFETY = "content[_ -]?(?:filter(?:ed)?|policy)|guardrail[_ ]intervened|safety (?:filter|policy)|blocked for safety|model refused|request was refused|moderation";
    PERMISSION = "accessdeniedexception|forbidden|permission denied|not authorized";
    RATE_LIMIT = "rate[_ -]?limit|too many requests|resource[_ -]?exhausted|requests per (?:minute|day)|tokens per minute";
    TIMEOUT = "timeout|timed out|etimedout|deadline exceeded|gateway timeout";
    NETWORK = "network error|failed to fetch|fetch failed|econnreset|econnrefused|enotfound|socket hang up|connection (?:reset|refused|closed)|dns error|offline";
    SERVER = "model(?: stream error|errorexception)|overload|overloaded|service unavailable|temporarily unavailable|upstream error|bad gateway|server error|try again later";
    INVALID = "validation error|bad request|invalid argument|invalid request|unprocessable";
    STATUS = r"(?:status|http|code|exit)?\s*[:=]?\s*([0-9]{3})";
}

static RETRY_AFTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"retry-after\s*[:=]\s*([^\n,;]+)").expect("a right pattern"));

/// The first number in the text that can be an HTTP status of a failure.
fn status_in(error: &str) -> Option<u16> {
    let codes = STATUS.captures_iter(error).filter_map(|found| found[1].parse().ok());
    codes.into_iter().find(|code| (400..=599).contains(code))
}

fn pause_in(error: &str) -> Option<Duration> {
    let seconds: f64 = RETRY_AFTER.captures(error)?[1].trim().parse().ok()?;
    Duration::try_from_secs_f64(seconds.max(0.0)).ok()
}

impl Trouble {
    /// What an answer that broke off says about itself. Nothing for a whole one.
    pub fn of_answer(message: &Message) -> Option<Self> {
        match message.stop_reason()? {
            StopReason::Aborted => Some(Self::of("aborted")),
            StopReason::Error => {
                let error = message.error().unwrap_or("Assistant response failed");
                let provider = message.model().0;
                let own = notorganic::trouble(provider, error).or_else(|| offline::trouble(provider, error));
                Some(own.unwrap_or_else(|| {
                    let trouble = Self::of(error);
                    if message.get(OWN_WORDS) == true { trouble.told(error) } else { trouble }
                }))
            }
            _ => None,
        }
    }

    /// The same trouble in Keating's own words, which already say what to do.
    fn told(self, sentence: &str) -> Self {
        let title = if self.kind == Kind::Unknown { "The tutor could not answer" } else { self.title };
        Self { title, description: sentence.to_owned().into(), recovery: "".into(), ..self }
    }

    pub fn of(error: &str) -> Self {
        let lower = error.to_lowercase();
        let status = status_in(&lower);
        let pause = pause_in(&lower);
        let says = |words: &Regex| words.is_match(&lower);
        let is = |codes: &[u16]| status.is_some_and(|status| codes.contains(&status));
        let trouble = |kind, may_pass, title, description: &'static str, recovery: &'static str| Self {
            kind,
            status,
            title,
            description: description.into(),
            recovery: recovery.into(),
            may_pass,
            pause,
        };
        if says(&ABORTED) {
            return trouble(
                Kind::Aborted,
                false,
                "Response stopped",
                "The request ended before the model finished responding.",
                "Retry the response when you are ready. Your conversation is still intact.",
            );
        }
        if says_our_bill_is_open(error) {
            return trouble(
                Kind::ProviderBilling,
                false,
                "Inkling is temporarily unavailable",
                "Thinking Machines has paused access for Keating’s provider account.",
                "Inkling is unavailable because of a billing issue with Keating’s provider. Choose another model to \
                 continue.",
            );
        }
        if says(&BILLING) || is(&[402]) {
            return trouble(
                Kind::Billing,
                false,
                "Provider credits unavailable",
                "The model provider rejected this request because the account is out of credits or has reached a \
                 spending limit.",
                "Add credits in the provider account, or choose another configured model. Retrying before that will not \
                 help.",
            );
        }
        if says(&AUTH) || is(&[401]) {
            return trouble(
                Kind::Auth,
                false,
                "Provider sign-in failed",
                "The selected provider rejected its API key or sign-in session.",
                "Re-enter the provider credentials. Keating can then retry the same turn without losing your prompt.",
            );
        }
        // Amazon says "too many tokens" to those who ask too often.
        let throttled = lower.contains("throttl");
        if says(&CONTEXT) && !throttled {
            return trouble(
                Kind::ContextLength,
                false,
                "Conversation is too large for this model",
                "The prompt, attachments, tools, and conversation history exceed the selected model's context window.",
                "Start a focused chat, remove large attachments, or choose a model with a larger context window.",
            );
        }
        if says(&MODEL) || is(&[404]) {
            return trouble(
                Kind::ModelUnavailable,
                false,
                "Model is unavailable",
                "The provider could not find or currently serve the selected model.",
                "Choose another model, or check that the custom model ID and endpoint are correct.",
            );
        }
        if says(&SAFETY) {
            return trouble(
                Kind::Safety,
                false,
                "Provider declined the request",
                "The model provider stopped this response because of its content or safety policy.",
                "Rephrase the request with the legitimate goal and necessary context. Repeated automatic retries will \
                 return the same result.",
            );
        }
        if is(&[403]) || says(&PERMISSION) {
            return trouble(
                Kind::Permission,
                false,
                "Model access is not allowed",
                "The credentials are valid, but they do not have access to this model or operation.",
                "Choose a model available to this account, or update the provider account permissions.",
            );
        }
        if throttled || says(&RATE_LIMIT) || is(&[429]) {
            let limited = trouble(
                Kind::RateLimit,
                true,
                "Provider is rate limiting requests",
                "Too many requests or tokens reached the provider at once. This is usually temporary.",
                "Keating retries this automatically with exponential backoff. If it still fails, wait a moment or \
                 choose another model.",
            );
            return limited.after(pause);
        }
        if says(&TIMEOUT) || is(&[408, 504]) {
            return trouble(
                Kind::Timeout,
                true,
                "The model took too long to respond",
                "The request timed out before a complete response arrived.",
                "Keating retries timeouts automatically before showing this message. You can retry again or choose \
                 another model.",
            );
        }
        if says(&NETWORK) {
            return trouble(
                Kind::Network,
                true,
                "Could not reach the model provider",
                "Keating lost its connection or could not reach the provider endpoint.",
                "Check your connection, VPN, proxy, or local model server. Keating will retry short network \
                 interruptions automatically.",
            );
        }
        if says(&SERVER) || is(&[409, 425]) || status.is_some_and(|status| status >= 500) {
            return trouble(
                Kind::Server,
                true,
                "Model provider is temporarily unavailable",
                "The provider or an upstream gateway could not complete the request.",
                "Keating retries temporary provider failures automatically. If the outage continues, choose another \
                 model.",
            );
        }
        if is(&[400, 422]) || says(&INVALID) {
            return trouble(
                Kind::InvalidRequest,
                false,
                "Provider could not process the request",
                "The selected model rejected the request shape, an attachment, or a tool definition.",
                "Remove the newest attachment or tool-dependent step, or choose another model. Automatic retries would \
                 send the same invalid request.",
            );
        }
        trouble(
            Kind::Unknown,
            false,
            "Request failed",
            "Keating received an error it could not safely classify.",
            "Retry once. If it fails again, show raw errors in settings and use the details to check the provider, \
             model, tool, or endpoint.",
        )
    }

    /// The same trouble when the provider also said how long to wait.
    pub fn after(mut self, pause: Option<Duration>) -> Self {
        self.pause = pause.or(self.pause);
        if let Some(pause) = self.pause.filter(|_| self.kind == Kind::RateLimit) {
            let seconds = (pause.as_secs_f64().ceil() as u64).max(1);
            let s = if seconds == 1 { "" } else { "s" };
            self.recovery = format!(
                "The provider asked Keating to wait about {seconds} second{s}. Keating honors that delay automatically."
            )
            .into();
        }
        self
    }

    /// Whether the learner can try the same question again without changing anything first.
    pub fn is_worth_a_retry(&self) -> bool {
        use Kind::*;
        !matches!(self.kind, Auth | SignIn | Billing | ProviderBilling | ContextLength | InvalidRequest | Safety)
    }
}

pub(crate) fn says_our_bill_is_open(error: &str) -> bool {
    error.contains("keating_hosted_inkling_billing")
        || (error.contains("Access is blocked due to billing status")
            && error.contains("https://tinker.thinkingmachines.ai/billing/"))
}
