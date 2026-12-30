//! What the lessons were about, counted by what was made for each topic.

use gpui::{AnyElement, App, Entity, div, prelude::*};
use keating_contracts::learning::usage::{Branch, groups, tree};
use keating_kit::{Glyph, amount, bar_list, button, empty, rem};
use serde_json::Value;

use crate::{
    desk::Desk,
    parts::{caption, count, section},
};

const KINDS: [(&str, &str); 4] =
    [("lesson-plans", "plan"), ("lesson-maps", "map"), ("animations", "animation"), ("verifications", "check")];

pub fn topics(desk: &Entity<Desk>, cx: &App) -> AnyElement {
    let read = desk.read(cx);
    let made = KINDS.iter().flat_map(|(kind, _)| read.records(kind));
    let root = tree(&groups(made.filter_map(|record| record["topic"].as_str()), &read.filed));
    let counts =
        KINDS.map(|(kind, thing)| count(read.records(kind).iter().filter(|made| has_topic(made)).count(), thing));
    let card = section("Topics", true, cx);
    if root.children.is_empty() {
        let none = empty("No topics yet")
            .sentence("A plan, a map, an animation or a check that a lesson makes shows its topic here.");
        return card.child(none).into_any_element();
    }
    // The way in, as far as it still exists.
    let mut trail = vec![&root];
    for key in &read.looking.topics {
        match trail[trail.len() - 1].children.iter().find(|branch| branch.key == *key) {
            Some(branch) => trail.push(branch),
            None => break,
        }
    }
    let here = trail[trail.len() - 1];
    let crumbs = (trail.len() > 1).then(|| {
        let ways = trail[..trail.len() - 1].iter().enumerate().map(|(depth, branch)| {
            let desk = desk.clone();
            button(("crumb", depth), branch.label.clone())
                .named(format!("Back to {}", branch.label))
                .ghost()
                .small()
                .after(Glyph::Chevr)
                .on_click(move |_, _, cx| {
                    desk.update(cx, |desk, cx| desk.look(cx, |looking| looking.topics.truncate(depth)));
                })
        });
        div().flex().flex_wrap().items_center().gap(rem(0.1)).children(ways).child(caption(here.label.clone(), cx))
    });
    let first = &here.children[0];
    let reading = format!("{}: {} leads with {} of {}", here.label, first.label, first.count, here.count);
    let bars =
        here.children.iter().map(|branch| amount(branch.label.clone(), branch.count as f64, branch.count.to_string()));
    let bars = bar_list("topics", reading, ["Topic", "Made for it"], bars.collect());
    let keys: Vec<_> = here.children.iter().map(|branch: &Branch| branch.key.clone()).collect();
    let bars = if here.children.iter().any(|branch| !branch.children.is_empty()) {
        let (desk, depth) = (desk.clone(), trail.len() - 1);
        bars.on_select(move |index, _, cx| {
            let Some(key) = keys.get(index).cloned() else { return };
            desk.update(cx, |desk, cx| {
                desk.look(cx, |looking| {
                    looking.topics.truncate(depth);
                    looking.topics.push(key);
                });
            });
        })
    } else {
        bars
    };
    card.child(caption(format!("What your lessons made: {}.", counts.join(", ")), cx))
        .children(crumbs)
        .child(bars)
        .into_any_element()
}

fn has_topic(record: &Value) -> bool {
    record["topic"].as_str().is_some_and(|topic| !topic.trim().is_empty())
}
