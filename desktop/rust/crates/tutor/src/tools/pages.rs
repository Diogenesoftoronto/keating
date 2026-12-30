//! What the tutor writes in HTML: pages to try things out in, and animations. The Rust version of `interactive_page`
//! and `animate` in `web/src/keating/browser-tools/media.ts`. The learner opens them in a browser from a card in the
//! chat, so the tutor is told that, and not that they stand in the chat.

use keating_contracts::{
    learning::materials::SavedKind,
    page::{Kind, Page, Purpose},
    text::{length, trim},
    time, topic,
};
use keating_core::failure::{Result, told};
use keating_store::Store;
use serde_json::json;

use super::{learner::Topic, marked};
use crate::tool::Call;

/// What the web app says of these tools, and what is true here.
pub const WORDS: [(&str, &str); 10] = [
    (
        "Render a self-contained interactive HTML page you write, inline in the chat, for the learner to manipulate.",
        "Give the learner a self-contained interactive HTML page you write, to manipulate in their own browser. A card \
         in the chat opens it.",
    ),
    (
        "you will receive their result as their next message. Respond to what they actually did.",
        "the learner copies their result there and pastes it into a message to you. Nothing reaches you by itself. \
         Respond to what they actually did.",
    ),
    ("that renders inline in the chat for the learner to manipulate", "that the learner manipulates in their browser"),
    (
        "The frame is the chat column: about 360px on phones up to ~760px.",
        "The frame is a column in a browser window: from about 360px up to ~900px.",
    ),
    ("the chat already frames the page", "the page around yours already has your title and a frame"),
    ("resumable page state (plain JSON", "page state that lasts until the learner closes the tab (plain JSON"),
    (
        "hands the learner's result to you, the tutor.",
        "shows the learner their result, with a button to copy it for you, the tutor.",
    ),
    ("\"Send to tutor\" button", "\"Show my result\" button"),
    ("Show the learner what was sent.", "Never say that the result was sent: it is ready to copy."),
    (
        "The tool renders whatever Hyperframes HTML document you author in a sandboxed iframe inline in the chat.",
        "The learner watches whatever Hyperframes HTML document you author in their own browser, in a sandboxed iframe. \
         A card in the chat opens it. GSAP is loaded for you, and nothing else from the web: no other scripts, \
         pictures or fonts.",
    ),
];

pub async fn interactive_page((): (), call: Call) -> Result<String> {
    let page = Page::new(&call.arguments).map_err(told)?;
    let has_result = !matches!(page.kind, Kind::Interactive { purpose: Purpose::Explore, .. });
    Ok(format!(
        "The interactive page “{}” is ready. The learner opens it in their browser from the card in the chat.{}\n\n{}",
        page.title,
        if has_result { " They copy their result there and paste it into a message to you." } else { "" },
        marked("keating-interactive", &page.data())
    ))
}

const EXAMPLE: &str = r#"<!doctype html><html><body style="background:#0a0a0a;color:#f4f1e8;font-family:ui-monospace,monospace;margin:0;">
  <section id="clip-0" data-start="0" data-duration="3" style="opacity:0;"><h2>Browser cache</h2><p>The OS asks the resolver</p></section>
  <section id="clip-3" data-start="3" data-duration="4" style="opacity:0;"><h2>Recursive resolver</h2><p>The heavy lifting happens here</p></section>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
  <script>
    const tl = gsap.timeline({paused:true});
    tl.to('#clip-0', {opacity:1, duration:0.4}, 0);
    tl.to('#clip-0', {opacity:0, duration:0.3}, 3);
    tl.to('#clip-3', {opacity:1, duration:0.4}, 3);
    tl.play(0);
  </script>
</body></html>"#;

pub async fn animate(store: Store, call: Call) -> Result<String> {
    let scene = call.arguments["body"].as_str().unwrap_or_default();
    if length(trim(scene)) < 50 {
        return Err(told(format!(
            "Author the Hyperframes animation yourself. Pass `body` as real, non-placeholder HTML for THIS topic (>=50 \
             chars).\n\nExample body shape:\n\n{EXAMPLE}"
        )));
    }
    let name = call.arguments["topic"].as_str().unwrap_or_default();
    let Topic { title, summary, .. } = Topic::of(name);
    let about = call.text("summary");
    let storyboard = match call.text("storyboard") {
        "" => storyboard(&title, if about.is_empty() { &summary } else { about }),
        own => own.to_owned(),
    };
    let page = Page { title, about: about.to_owned(), html: scene.to_owned(), kind: Kind::Animation };
    let kind = SavedKind::Animation.store();
    let id = store
        .learning()
        .change(&[kind], |desk| {
            let (id, renderer) = (desk.new_id(), "hyperframes");
            let manifest = json!({
                "topic": page.title,
                "slug": topic::slug(&page.title),
                "renderer": renderer,
                "kind": renderer,
                "sourceBytes": length(scene),
                "generatedAt": time::format(desk.now),
            });
            desk.put(
                kind,
                json!({
                    "id": id,
                    "topic": name,
                    "createdAt": desk.now,
                    "storyboard": storyboard,
                    "scene": scene,
                    "manifest": format!("{manifest:#}"),
                    "renderer": renderer,
                    "sessionId": call.session,
                }),
            );
            Ok(id)
        })
        .await?;
    Ok(format!("[artifact://animation/{id}]\n\n{}", marked("keating-animation", &page.data())))
}

/// The plan of a scene for which the tutor wrote none.
fn storyboard(topic: &str, premise: &str) -> String {
    format!(
        "# Animation Storyboard: {topic}

## Scene 1: Establish the question (0-3s)
- **Visual**: Open with the core structure of {topic} and make the learner's starting question visible.
- **Narration**: {premise}
- **Highlight**: Name the thing that will change on screen.

## Scene 2: Show the motion (3-8s)
- **Visual**: Use the authored Hyperframes scene to animate the central relationship, not just a static title card.
- **Narration**: Point to the moving parts and connect them to the learner's intuition.
- **Highlight**: The animation source is stored in the scene field.

## Scene 3: Lock the takeaway (8-12s)
- **Visual**: End on the key contrast, equation, or diagram state that should remain in memory.
- **Narration**: State the transfer rule the learner can reuse.
- **Transition**: Fade out after the final state is legible.
"
    )
}
