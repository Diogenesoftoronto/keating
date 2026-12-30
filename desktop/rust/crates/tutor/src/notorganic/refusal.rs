//! Why Not Organic refused something, and what a learner reads then. The Rust
//! version of `web/src/notorganic-provider/gateway-failure.ts` and of the
//! failures in `authorization-contract.ts`.

use std::sync::LazyLock;

use keating_core::failure::{Failure, told};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::ID;
use crate::trouble::{Kind, Trouble, says_our_bill_is_open};

pub(super) const SIGNED_OUT: &str = "Connect your Not Organic account to continue.";
pub(super) const NOT_RENEWED: &str = "Not Organic could not renew your session. Check your connection and try again.";
const CONFIRM: &str = "Follow the confirmation link from Not Organic, then return to Keating.";

/// The names are Not Organic's own, but for two of Keating's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Reason {
    EmailNotVerified,
    VerificationUnknown,
    /// Keating's: tokens came, but no word on whether the email address is confirmed.
    VerificationProofMissing,
    /// Keating's: two requests got into each other's way.
    #[serde(alias = "verification_in_progress")]
    RequestFailed,
    InsufficientFunds,
    OutstandingBalance,
    BudgetExceeded,
    ProviderBillingError,
    ProviderUnavailable,
    InviteInvalid,
    InviteExpired,
    InviteAlreadyRedeemed,
    InvalidAuthorization,
    RateLimited,
    StorageQuotaExceeded,
}

use Reason::*;

impl Reason {
    fn named(name: &Value) -> Option<Self> {
        name.is_string().then(|| Self::deserialize(name).ok()).flatten()
    }

    pub fn sentence(self) -> &'static str {
        match self {
            EmailNotVerified => "Confirm your email to get started.",
            VerificationUnknown => "We couldn’t check your email confirmation status. Try signing in again.",
            VerificationProofMissing => "Not Organic couldn’t verify your sign-in. Sign in again to continue.",
            RequestFailed => "Not Organic could not complete this request. Try again in a moment.",
            InsufficientFunds => "Your Not Organic wallet doesn’t have enough credit to continue.",
            OutstandingBalance => "Settle the outstanding balance in your Not Organic wallet to continue.",
            BudgetExceeded => "This request exceeded your Not Organic budget.",
            ProviderBillingError => "Keating’s model provider has a billing issue. Try again later.",
            ProviderUnavailable => "Keating’s model provider is temporarily unavailable. Try again later.",
            InviteInvalid => "This invite code is invalid. Check the code or ask for a new invite.",
            InviteExpired => "This invite has expired. Ask for a new invite.",
            InviteAlreadyRedeemed => {
                "This invite was already used by another account. Use the original account or ask for a new invite."
            }
            InvalidAuthorization => "Your Not Organic sign-in expired or was rejected. Try signing in again.",
            RateLimited => "Not Organic received too many requests. Wait a moment and try again.",
            StorageQuotaExceeded => "Your Not Organic account is out of storage.",
        }
    }

    /// Whether a failed answer can keep it. The others belong to a sign-in.
    fn is_for_answers(self) -> bool {
        !matches!(
            self,
            InviteInvalid
                | InviteExpired
                | InviteAlreadyRedeemed
                | InvalidAuthorization
                | RateLimited
                | StorageQuotaExceeded
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Refusal {
    status: u16,
    /// Nothing for one that Keating does not know.
    pub(super) reason: Option<Reason>,
    /// Names the case to those who can help.
    support: Option<String>,
}

impl Refusal {
    /// Reads a refused request: its status, the header that names the case, and the page.
    pub fn of(status: u16, support: Option<&str>, page: &str) -> Self {
        let envelope: Value = serde_json::from_str(page).unwrap_or_default();
        let error = &envelope["error"];
        let name = [&error["code"], &envelope["code"], error].into_iter().find(|name| !name.is_null());
        let reason = name.and_then(Reason::named).filter(|reason| match reason {
            // On the email address only the right pair of status and name counts.
            EmailNotVerified => status == 403,
            VerificationUnknown => [412, 503].contains(&status),
            _ => true,
        });
        let support = [support, error["supportId"].as_str(), envelope["supportId"].as_str()];
        Self::new(status, reason.or((status == 402).then_some(InsufficientFunds)), &support)
    }

    /// Reads what the browser brought back instead of a code.
    pub fn named(name: Option<&str>, support: Option<&str>) -> Self {
        Self::new(400, name.and_then(|name| Reason::named(&name.into())), &[support])
    }

    /// Tokens that came without the word that the email address is confirmed.
    pub fn without_proof(support: Option<&str>) -> Self {
        Self::new(503, Some(VerificationProofMissing), &[support])
    }

    fn new(status: u16, reason: Option<Reason>, support: &[Option<&str>]) -> Self {
        let support = support.iter().flatten().find(|id| is_support_id(id));
        Self { status, reason, support: support.map(|id| (*id).to_owned()) }
    }

    /// Whether Not Organic took the session back.
    pub fn ends_the_session(&self) -> bool {
        matches!(self.reason, Some(EmailNotVerified | VerificationUnknown))
    }

    /// For a learner who signs in. `otherwise` is for a reason that Keating does not know.
    pub fn told(&self, otherwise: &'static str) -> Failure {
        let sentence = self.reason.map_or(otherwise, Reason::sentence);
        let confirm = (self.reason == Some(EmailNotVerified)).then_some(CONFIRM);
        told(with_support([Some(sentence), confirm].into_iter().flatten().collect::<Vec<_>>().join(" "), &self.support))
    }

    /// What a failed answer keeps of it. In letters that no rule takes for the status or the kind of a failure.
    fn marker(&self) -> Option<String> {
        let name = json!(self.reason.filter(|reason| reason.is_for_answers())?);
        let halves = |id: &String| id.bytes().flat_map(|byte| [byte >> 4, byte & 15]).collect::<Vec<_>>();
        let support = self.support.as_ref().map(halves).unwrap_or_default();
        let support: String = support.into_iter().map(|half| char::from(b'a' + half)).collect();
        let support = if support.is_empty() { support } else { format!(";~{support}") };
        Some(format!("Not Organic request failed [{}{support}].", name.as_str()?))
    }

    /// The error of an answer that could not even be asked for.
    pub fn error(&self) -> Option<String> {
        Some(format!("{} {}", self.status, self.marker()?))
    }
}

fn is_support_id(id: &str) -> bool {
    (1..=100).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

fn with_support(sentence: String, support: &Option<String>) -> String {
    match support {
        Some(id) => format!("{sentence} Support reference {id}."),
        None => sentence,
    }
}

/// The page of a refused answer in the form that failed answers keep. Nothing when it can stay as it is.
pub(super) fn page_for_answer(status: u16, support: Option<&str>, page: &str) -> Option<String> {
    let refusal = Refusal::of(status, support, page);
    // The bill of Keating's own provider names Keating's account there.
    if status == 402 && says_our_bill_is_open(page) {
        let message = Refusal { reason: Some(ProviderBillingError), ..refusal }.marker();
        let (code, kind) = ("keating_hosted_inkling_billing", "provider_billing_error");
        return Some(json!({ "error": { "code": code, "type": kind, "message": message } }).to_string());
    }
    let is_ours = match status {
        409 => refusal.reason == Some(RequestFailed),
        _ => [402, 403, 412, 502, 503].contains(&status),
    };
    let message = refusal.marker().filter(|_| is_ours)?;
    Some(json!({ "error": { "code": refusal.reason, "message": message } }).to_string())
}

/// Reads what a failed answer kept.
fn read(error: &str) -> Option<(Reason, Option<String>)> {
    static MARKER: LazyLock<Regex> = LazyLock::new(|| {
        let pattern =
            r"Not Organic request failed \[([a-z_]{1,32})(?:;(~(?:[a-p]{2}){1,100}|[a-zA-Z0-9_-]{1,100}))?\]\.";
        Regex::new(pattern).expect("a right pattern")
    });
    let found = MARKER.captures(error)?;
    let reason = Reason::named(&found[1].into()).filter(|reason| reason.is_for_answers())?;
    let support = found.get(2).and_then(|id| match id.as_str().strip_prefix('~') {
        Some(halves) => {
            let bytes = halves.as_bytes().chunks(2).map(|pair| (pair[0] - b'a') << 4 | (pair[1] - b'a')).collect();
            String::from_utf8(bytes).ok().filter(|id| is_support_id(id))
        }
        // Older lessons have it as it is.
        None => Some(id.as_str().to_owned()),
    });
    Some((reason, support))
}

/// What a learner reads about a failed answer. Nothing when it failed as it could with any provider.
pub(crate) fn trouble(provider: &str, error: &str) -> Option<Trouble> {
    let usual = Trouble::of(error);
    let (kind, title, description, may_pass) = match read(error) {
        _ if provider != ID => return None,
        // These words also say to choose another model.
        _ if usual.kind == Kind::ProviderBilling => return None,
        Some((reason, support)) => {
            let (kind, title) = match reason {
                EmailNotVerified => (Kind::SignIn, reason.sentence()),
                VerificationUnknown | VerificationProofMissing => (Kind::SignIn, "Let’s reconnect"),
                InsufficientFunds | OutstandingBalance | BudgetExceeded => {
                    (Kind::Wallet, "Not Organic wallet needs attention")
                }
                RequestFailed => (Kind::Server, "Not Organic request failed"),
                _ => (Kind::Server, "Keating’s model provider is unavailable"),
            };
            let description = if reason == EmailNotVerified { CONFIRM } else { reason.sentence() };
            (kind, title, with_support(description.to_owned(), &support), reason == ProviderUnavailable)
        }
        None if error == SIGNED_OUT => (Kind::SignIn, "You are not signed in", SIGNED_OUT.to_owned(), false),
        None if error == NOT_RENEWED => (Kind::Network, "Could not reach Not Organic", NOT_RENEWED.to_owned(), true),
        None if usual.kind == Kind::Auth => {
            let sentence = "Not Organic did not accept this sign-in. Sign in again to continue.";
            (Kind::SignIn, "Let’s reconnect", sentence.to_owned(), false)
        }
        None => return None,
    };
    Some(Trouble { kind, title, description: description.into(), recovery: "".into(), may_pass, ..usual })
}

#[cfg(test)]
pub(super) fn said(error: &str) -> Value {
    let said = |(reason, support): (Reason, Option<String>)| {
        let mut said = json!({ "code": reason, "message": reason.sentence() });
        if let Some(support) = support {
            said["supportId"] = support.into();
        }
        said
    };
    read(error).map_or(Value::Null, said)
}
