//! What belongs to a lesson besides its activities: texts, pictures, recordings and films. The app draws texts and
//! pictures. The learner's browser plays the rest.

use gpui::{Context, EventEmitter, IntoElement, Render, SharedString, Window, div, prelude::*, relative};
use keating_contracts::document::{MediaKind, Node, Resource, ResourceFormat};
use keating_frame::{browse, can_browse};
use keating_kit::{Dress as _, Glyph, button, picture, rem, still_prose, warning, words};

use crate::{
    Act, Known, Working, frame,
    parts::{saving, well},
};

enum Kind {
    Text,
    /// With what it shows, in words.
    Picture(SharedString),
    Media(MediaKind),
}

pub struct ResourceView {
    node: String,
    kind: Kind,
    resource: Resource,
    is_open: bool,
    is_saved: bool,
}

impl EventEmitter<Act> for ResourceView {}

impl ResourceView {
    /// Nothing for a node that is no resource.
    pub(crate) fn new(node: &Node, known: &Known) -> Option<Self> {
        let (kind, resource) = match node {
            Node::Artifact(artifact) => (Kind::Text, &artifact.resource),
            // Plans were one text before they had steps.
            Node::StudyPlan(plan) => (Kind::Text, plan.resource.as_ref()?),
            Node::Image(image) => (Kind::Picture(image.alt.clone().into()), &image.resource),
            Node::Media(media) => (Kind::Media(media.kind), &media.resource),
            _ => return None,
        };
        let (is_open, is_saved) = (known.is_open(), known.is_saved(node.id()));
        Some(Self { node: node.id().to_owned(), kind, resource: resource.clone(), is_open, is_saved })
    }
}

/// A tutor writes such an address for something that does not exist.
fn leads_nowhere(address: &str) -> bool {
    let host = address.split('/').nth(2).unwrap_or_default();
    host.split(':').next().is_some_and(|name| name.ends_with(".invalid"))
}

impl Working for ResourceView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        (self.is_open, self.is_saved) = (known.is_open(), known.is_saved(&self.node));
        cx.notify();
    }
}

impl Render for ResourceView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Resource { title, content, format, uri, .. } = &self.resource;
        let page = uri.clone().filter(|address| can_browse(address) && !leads_nowhere(address));
        let open = |label: &'static str, address: &String| {
            let address = address.clone();
            button("open", label).small().glyph(Glyph::Ext).on_click(move |_, _, cx| browse(&address, cx))
        };
        let missing = "This is not available here. The lesson can go on without it.";
        let card = match &self.kind {
            Kind::Text => {
                let text = content.as_ref().filter(|content| !content.trim().is_empty()).map(|content| match format {
                    ResourceFormat::Markdown => {
                        still_prose(SharedString::from(format!("text {}", self.node)), content.clone(), cx)
                            .text_size(rem(0.625))
                            .line_height(relative(1.55))
                            .into_any_element()
                    }
                    _ => well(cx)
                        .child(words(content.clone()).mono(0.53, cx).line_height(relative(1.55)))
                        .into_any_element(),
                });
                let is_missing = text.is_none() && page.is_none();
                frame(Glyph::Doc, "Resource")
                    .children(text)
                    .children(is_missing.then(|| warning(missing, cx)))
                    .when_some(page, |card, page| card.footer(open("Open in the browser", &page)))
            }
            Kind::Picture(about) => {
                frame(Glyph::Image, "Image").stage(picture(uri.clone().unwrap_or_default(), about.clone()).stage())
            }
            Kind::Media(kind) => {
                let (glyph, name, remark, verb) = match kind {
                    MediaKind::Audio => {
                        (Glyph::Speaker, "Audio", "Your browser plays this recording.", "Listen in the browser")
                    }
                    MediaKind::Video => {
                        (Glyph::Video, "Video", "Your browser plays this film.", "Watch in the browser")
                    }
                    MediaKind::Animation => {
                        (Glyph::Video, "Animation", "Your browser plays this animation.", "Watch in the browser")
                    }
                };
                match page {
                    Some(page) => frame(glyph, name).child(words(remark).ui(0.6, cx)).footer(open(verb, &page)),
                    None => frame(glyph, name).child(warning(missing, cx)),
                }
            }
        };
        card.title(title.clone()).footer(div().flex_1()).footer(saving(
            &self.node,
            title,
            self.is_saved,
            self.is_open,
            cx,
        ))
    }
}
