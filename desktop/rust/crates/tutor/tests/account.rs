//! A learner signs in to Not Organic, learns there and signs out, against a
//! strict one on this computer.

use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};

use keating_contracts::{
    message::Message,
    model::{Model, ThinkingLevel},
};
use keating_core::failure::Result;
use keating_tutor::{
    answers::{Answers, Step},
    fake::{AnyKey, FakeNotOrganic, OpenSafe, Reply},
    models,
    network::{Direct, Patience},
    notorganic::{Account, SAFE_NAME, Safe},
    search::Search,
    trouble::{Kind, Trouble},
};
use tokio::{
    net::TcpStream,
    time::{sleep, timeout},
};

struct Learner {
    server: Arc<FakeNotOrganic>,
    safe: Arc<OpenSafe>,
    account: Account,
}

impl Learner {
    async fn new(replies: impl IntoIterator<Item = Reply>) -> Self {
        let server = Arc::new(FakeNotOrganic::start(replies).await.unwrap());
        let safe = Arc::new(OpenSafe::default());
        let account = Account::at(server.place(), safe.clone()).unwrap();
        Self { server, safe, account }
    }

    async fn signed_in(replies: impl IntoIterator<Item = Reply>) -> Self {
        let learner = Self::new(replies).await;
        learner.sign_in(None).await.unwrap();
        learner
    }

    async fn sign_in(&self, invite: Option<&str>) -> Result<()> {
        sign_in(&self.server, &self.account, invite).await
    }

    fn direct(&self) -> Direct {
        let patience = Patience { pause: Duration::from_millis(5), gap: Duration::ZERO, ..Patience::default() };
        Direct::new(Arc::new(AnyKey::default()), patience).unwrap().with_account(self.account.clone())
    }

    async fn ask(&self, model: &Model) -> Message {
        self.direct().answer(step(model), &mut ()).await
    }

    /// How often this was asked for.
    fn count(&self, path: &str) -> usize {
        self.server.requests().iter().filter(|asked| asked.path == path).count()
    }

    async fn saved(&self) -> String {
        self.safe.read(SAFE_NAME).await.unwrap().unwrap_or_default()
    }
}

async fn sign_in(server: &Arc<FakeNotOrganic>, account: &Account, invite: Option<&str>) -> Result<()> {
    let browser = server.clone();
    let open = |page: &str| {
        let page = page.to_owned();
        tokio::spawn(async move {
            let shown = browser.visit(&page).await.unwrap();
            assert!(shown.contains("Return to Keating"), "{shown}");
        });
    };
    account.sign_in(invite, open).await
}

fn step(model: &Model) -> Step {
    Step {
        model: model.clone(),
        system: "You are Keating.".to_owned(),
        messages: vec![Message::typed("Why are there tides?", 1)],
        tools: Vec::new(),
        thinking: ThinkingLevel::Off,
        max_tokens: None,
        temperature: Some(0.7),
        session: "lesson-1".to_owned(),
    }
}

fn model(id: &str) -> Model {
    models::find(&format!("notorganic/{id}")).unwrap()
}

static LUNA: LazyLock<Model> = LazyLock::new(|| model("gpt-6-luna"));

fn words(message: &Message) -> String {
    assert_eq!(message.error(), None);
    message.texts().collect()
}

const RENEW: &str = "/v1/public/device/token";

#[tokio::test]
async fn a_learner_signs_in_and_learns() {
    let answers = ["Follow the moon.", "Slowly.", "Yes."].map(|text| Reply::text(text).with_thoughts("Start simple."));
    let learner = Learner::new(answers).await;
    assert!(!learner.account.is_signed_in().await);
    assert_eq!(learner.account.name().await, None);
    assert!(learner.account.models().await.iter().eq([&*LUNA]));

    learner.sign_in(None).await.unwrap();
    assert!(learner.account.is_signed_in().await);
    assert_eq!(learner.account.name().await.as_deref(), Some("Robin"));
    let offered = learner.account.models().await;
    assert_eq!(offered.iter().map(Model::id).collect::<Vec<_>>(), ["gpt-6-luna", "inkling-2-small"]);
    assert_eq!(models::first_choice(|_| true), Some(LUNA.clone()));

    // Luna always thinks a little, and then it takes no temperature.
    assert_eq!(words(&learner.ask(&offered[0]).await), "Follow the moon.");
    let asked = learner.server.requests().pop().unwrap();
    assert_eq!((asked.path.as_str(), &asked.body["reasoning"]["effort"]), ("/v1/responses", &"low".into()));
    assert!(asked.body.get("temperature").is_none() && !asked.headers.contains_key("session_id"));

    // The other protocol.
    assert_eq!(words(&learner.ask(&offered[1]).await), "Slowly.");
    let asked = learner.server.requests().pop().unwrap();
    assert_eq!((asked.path.as_str(), &asked.body["temperature"]), ("/v1/chat/completions", &0.7.into()));
    assert_eq!(words(&learner.ask(&model("flint")).await), "Yes.");
    assert_eq!(learner.server.requests().pop().unwrap().body["temperature"], 0.0);
}

#[tokio::test]
async fn the_account_searches_the_web() {
    let learner = Learner::signed_in([]).await;
    let found = learner.direct().search(" tides ").await.unwrap();
    assert!(
        found.starts_with("UNTRUSTED WEB SEARCH RESULTS") && found.contains("https://example.com/found"),
        "{found}"
    );
    assert!(found.contains("About tides"));

    // It says why it could not, and does not take a key of the learner for it.
    learner.server.end_sessions();
    let failure = learner.direct().search("tides").await.unwrap_err();
    assert_eq!(failure.to_string(), "Reconnect Not Organic to allow web search access.");
}

#[tokio::test]
async fn the_sign_in_is_kept_with_the_keys() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    let server = Arc::new(FakeNotOrganic::start([]).await.unwrap());
    let account = || Account::at(server.place(), Arc::new(store.clone())).unwrap();
    sign_in(&server, &account(), None).await.unwrap();
    assert_eq!(store.keys().ids().await.unwrap(), [SAFE_NAME]);
    assert!(account().is_signed_in().await, "after a restart too");
    account().sign_out().await.unwrap();
    assert!(store.keys().ids().await.unwrap().is_empty() && !account().is_signed_in().await);
}

#[tokio::test]
async fn an_invite_makes_a_new_account() {
    let learner = Learner::new([]).await;
    let server = learner.server.clone();
    let open = |page: &str| {
        assert!(page.contains("prompt=create") && page.contains("invite=from+a+friend"), "{page}");
        let page = page.to_owned();
        tokio::spawn(async move { server.visit(&page).await });
    };
    learner.account.sign_in(Some("from a friend"), open).await.unwrap();
    assert!(learner.account.is_signed_in().await);
}

#[tokio::test]
async fn only_the_right_callback_ends_a_sign_in() {
    let learner = Learner::new([]).await;
    let server = learner.server.clone();
    let open = |page: &str| {
        let back = server.agree(page);
        tokio::spawn(async move {
            let (path, query) = back.split_once('?').unwrap();
            let state = back.split_once("&state=").unwrap().1;
            for wrong in [format!("{back}x"), format!("{path}?state={state}"), format!("{path}x?{query}")] {
                assert_eq!(reqwest::get(&wrong).await.unwrap().status(), 400, "{wrong}");
            }
            assert_eq!(reqwest::get(&back).await.unwrap().status(), 200);
        });
    };
    learner.account.sign_in(None, open).await.unwrap();
    assert!(learner.account.is_signed_in().await);
}

#[tokio::test]
async fn a_learner_who_says_no_reads_what_happened() {
    let learner = Learner::new([]).await;
    let server = learner.server.clone();
    let open = |page: &str| {
        let back = server.agree(page).replace("code=", "support_id=sup_1&error=");
        tokio::spawn(async move { reqwest::get(back).await });
    };
    let failure = learner.account.sign_in(None, open).await.unwrap_err().to_string();
    assert_eq!(failure, "Not Organic sign-in was not approved. Try connecting again. Support reference sup_1.");
    assert!(!learner.account.is_signed_in().await);
}

#[tokio::test]
async fn a_sign_in_that_is_given_up_waits_for_nobody() {
    let learner = Learner::new([]).await;
    let mut address = String::new();
    let open = |page: &str| {
        let back = learner.server.agree(page);
        address = back.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    };
    let given_up = timeout(Duration::from_millis(50), learner.account.sign_in(None, open)).await;
    assert!(given_up.is_err());
    assert!(TcpStream::connect(address).await.is_err());
}

#[tokio::test]
async fn access_is_renewed_once_for_everybody() {
    let learner = Learner::new([Reply::text("One."), Reply::text("Two."), Reply::text("Three.")]).await;
    learner.server.lasts(1);
    learner.sign_in(None).await.unwrap();
    learner.server.lasts(300);
    let answers = tokio::join!(learner.ask(&LUNA), learner.ask(&LUNA), learner.ask(&LUNA));
    for answer in [answers.0, answers.1, answers.2] {
        assert!(!words(&answer).is_empty());
    }
    assert_eq!(learner.count(RENEW), 1);
}

#[tokio::test]
async fn stopping_an_answer_does_not_lose_a_new_token() {
    let learner = Learner::new([Reply::text("The moon.")]).await;
    learner.server.lasts(1);
    learner.sign_in(None).await.unwrap();
    learner.server.lasts(300);
    learner.server.slowly(Duration::from_millis(200));
    let before = learner.saved().await;
    assert!(timeout(Duration::from_millis(100), learner.ask(&LUNA)).await.is_err());
    assert_eq!((learner.count(RENEW), learner.saved().await), (1, before.clone()));
    // The token before it is used up by now, and nobody could have saved the new one but the renewal itself.
    assert_eq!(words(&learner.ask(&LUNA).await), "The moon.");
    assert_eq!(learner.count(RENEW), 1);
    assert_ne!(learner.saved().await, before);
}

#[tokio::test]
async fn signing_out_counts_more_than_a_renewal() {
    let learner = Learner::new([]).await;
    learner.server.lasts(1);
    learner.sign_in(None).await.unwrap();
    learner.server.slowly(Duration::from_millis(100));
    let (answer, ()) = tokio::join!(learner.ask(&LUNA), async {
        sleep(Duration::from_millis(50)).await;
        learner.account.sign_out().await.unwrap();
    });
    assert_eq!(Trouble::of_answer(&answer).unwrap().kind, Kind::SignIn);
    assert_eq!(learner.saved().await, "");
}

#[tokio::test]
async fn signing_out_ends_the_session_there_too() {
    let learner = Learner::signed_in([]).await;
    assert_eq!(learner.server.sessions(), 1);
    learner.account.sign_out().await.unwrap();
    assert!(!learner.account.is_signed_in().await);
    assert_eq!((learner.server.sessions(), learner.saved().await.as_str()), (0, ""));

    let answer = learner.ask(&LUNA).await;
    assert_eq!(learner.count("/v1/responses"), 0);
    let trouble = Trouble::of_answer(&answer).unwrap();
    assert_eq!((trouble.kind, trouble.title), (Kind::SignIn, "You are not signed in"));
    assert_eq!(trouble.description, "Connect your Not Organic account to continue.");
    // Whoever is signed out can sign in again.
    learner.sign_in(None).await.unwrap();
}

#[tokio::test]
async fn a_session_that_ended_there_ends_here() {
    let learner = Learner::signed_in([]).await;
    learner.server.end_sessions();
    let trouble = Trouble::of_answer(&learner.ask(&LUNA).await).unwrap();
    assert_eq!((trouble.kind, trouble.title), (Kind::SignIn, "Let’s reconnect"));

    learner.server.lasts(1);
    learner.sign_in(None).await.unwrap();
    learner.server.end_sessions();
    let trouble = Trouble::of_answer(&learner.ask(&LUNA).await).unwrap();
    assert_eq!((trouble.kind, trouble.title), (Kind::SignIn, "You are not signed in"));
    assert!(!learner.account.is_signed_in().await);
}

fn refusal(status: u16, code: &str) -> Reply {
    Reply::raw(status, format!(r#"{{"error":{{"code":"{code}","message":"secret details"}}}}"#))
        .with_header("x-notorganic-support-id", "sup_7")
}

#[tokio::test]
async fn an_empty_wallet_keeps_the_session() {
    let learner = Learner::signed_in([refusal(402, "insufficient_funds"), Reply::text("Now it works.")]).await;
    let answer = learner.ask(&LUNA).await;
    assert!(!answer.error().unwrap().contains("secret details"));
    let trouble = Trouble::of_answer(&answer).unwrap();
    assert_eq!((trouble.kind, trouble.title), (Kind::Wallet, "Not Organic wallet needs attention"));
    let words = "Your Not Organic wallet doesn’t have enough credit to continue. Support reference sup_7.";
    assert_eq!((trouble.description.as_ref(), trouble.recovery.as_ref()), (words, ""));
    assert!(trouble.is_worth_a_retry() && learner.count("/v1/responses") == 1);
    assert_eq!(self::words(&learner.ask(&LUNA).await), "Now it works.");
}

#[tokio::test]
async fn an_unconfirmed_email_ends_the_session() {
    let learner = Learner::signed_in([refusal(403, "email_not_verified")]).await;
    let trouble = Trouble::of_answer(&learner.ask(&LUNA).await).unwrap();
    assert_eq!((trouble.kind, trouble.title), (Kind::SignIn, "Confirm your email to get started."));
    assert!(trouble.description.starts_with("Follow the confirmation link"));
    assert!(!learner.account.is_signed_in().await);
}

#[tokio::test]
async fn a_second_try_is_the_same_request() {
    let learner = Learner::signed_in([refusal(503, "provider_unavailable"), Reply::text("The moon.")]).await;
    assert_eq!(words(&learner.ask(&LUNA).await), "The moon.");
    let requests = learner.server.requests();
    let [first, second] = &requests[requests.len() - 2..] else { panic!("there are two") };
    assert_eq!(first.headers["idempotency-key"], second.headers["idempotency-key"]);
    assert_ne!(first.headers["dpop"], second.headers["dpop"]);
}

#[tokio::test]
async fn the_token_goes_to_not_organic_whatever_a_lesson_says() {
    let learner = Learner::signed_in([Reply::text("The moon.")]).await;
    let mut model = LUNA.clone();
    model.set("baseUrl", "http://127.0.0.1:1/v1");
    assert_eq!(words(&learner.ask(&model).await), "The moon.");
}
