//! A board on which each thing is put where it belongs: the steps of a process
//! in their order, examples in groups, or names on the spots of a picture. The
//! Rust version of `web/src/components/interactive-replies/sort-board`.

mod art;
mod report;
mod run;

use std::collections::HashMap;

use serde_json::{Map, Value};

pub use art::{Anchor, Drawing, Form, Shape, Spot, Tone};
pub use run::{Miss, Place, SortRun, Verdict};

use crate::{
    fields::{Fields, are_distinct, by_name, flag, open, text},
    json,
    text::mixed,
};

/// A board as the tutor wrote it.
#[derive(Debug, Clone, PartialEq)]
pub struct SortBoard {
    pub title: String,
    pub instructions: Option<String>,
    pub layout: Layout,
    /// In a process they are listed in the right order.
    pub items: Vec<Item>,
    /// Where items can be put. The steps of a process share one zone.
    pub zones: Vec<Zone>,
    /// Whether the learner has to know an item by its drawing. Its name shows after the check.
    hides_names: bool,
    /// What the items are called together: `stages`.
    noun: Option<String>,
    ideas: HashMap<String, Idea>,
    /// The answer to a board that was right at once.
    praise: Option<String>,
    /// The order in which the items wait.
    order: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Layout {
    /// The steps of a process, with what was before the first and what comes after the last.
    Line { start: Option<End>, end: Option<End> },
    /// The steps of a process that begins again, with what drives it in the middle.
    Loop { center: Option<End> },
    /// Groups, one for each zone.
    Groups,
    /// A picture with a spot for each zone, and one name for each spot.
    Picture { drawing: Drawing, spots: Vec<Spot> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    id: String,
    pub label: String,
    pub art: Option<Drawing>,
    /// What happens at this step.
    pub effect: Option<String>,
    /// Where it belongs.
    zone: usize,
    why: String,
    /// The wrong idea behind most misses.
    idea: Option<String>,
    /// What to say about some wrong zones, by their names.
    wrong: HashMap<String, Wrong>,
}

#[derive(Debug, Clone, PartialEq)]
struct Wrong {
    why: String,
    idea: Option<String>,
}

/// A misconception, and what to say about it.
#[derive(Debug, Clone, PartialEq)]
struct Idea {
    name: String,
    reply: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Zone {
    id: String,
    /// `Evidence`, or `spot 2` on a picture.
    pub label: String,
    pub hint: Option<String>,
}

/// What stands at an end of a line or inside a loop.
#[derive(Debug, Clone, PartialEq)]
pub struct End {
    pub label: String,
    pub art: Option<Drawing>,
}

impl SortBoard {
    /// Reads the settings of an activity.
    pub fn read(config: &Map<String, Value>) -> Option<Self> {
        let fields = Fields::of(config);
        let kind = fields.raw("layout")?.as_str()?;
        let items = fields.raw(match kind {
            "sequence" => "steps",
            "bins" => "items",
            "label" => "parts",
            _ => return None,
        })?;
        let items = items.as_array().filter(|items| (2..=12).contains(&items.len()))?;
        let ids: Vec<_> = items.iter().map(|item| id(&item["id"])).collect::<Option<_>>()?;
        are_distinct(&ids).then_some(())?;

        let zone = |id: &str, label: String| Zone { id: id.to_owned(), label, hint: None };
        let (layout, zones) = match kind {
            "sequence" => {
                let layout = fields.maybe("track", Layout::track)?.unwrap_or(Layout::Line { start: None, end: None });
                (layout, vec![zone("track", "the track".to_owned())])
            }
            "bins" => {
                let zones = fields.raw("bins")?.as_array().filter(|zones| (2..=4).contains(&zones.len()))?;
                (Layout::Groups, zones.iter().map(Zone::read).collect::<Option<_>>()?)
            }
            _ => {
                let spots = ids.iter().enumerate().map(|(place, id)| zone(id, format!("spot {}", place + 1)));
                (Layout::picture(fields.raw("diagram")?, items)?, spots.collect())
            }
        };
        are_distinct(zones.iter().map(|zone| &zone.id)).then_some(())?;
        let item = |(place, item): (usize, &Value)| {
            let zone = match layout {
                Layout::Line { .. } | Layout::Loop { .. } => 0,
                Layout::Groups => zones.iter().position(|zone| item["bin"] == zone.id)?,
                Layout::Picture { .. } => place,
            };
            Item::read(item, kind, zone)
        };

        let title = fields.get("title", text(120))?;
        let wanted = |order: &Value| {
            let order = order.as_array()?.iter().map(|step| ids.iter().position(|id| step == *id));
            order.collect::<Option<Vec<_>>>().filter(|order| order.len() == ids.len() && are_distinct(order))
        };
        let wanted = if kind == "sequence" { fields.maybe("startOrder", wanted)? } else { None };
        let order = wanted.unwrap_or_else(|| {
            let mut order: Vec<_> = (0..ids.len()).collect();
            order.sort_by_key(|item| mixed(&format!("{title}{}", ids[*item])));
            if kind == "sequence" && order.is_sorted() {
                order.rotate_left(1);
            }
            order
        });
        Some(Self {
            instructions: fields.maybe("instructions", text(400))?,
            items: items.iter().enumerate().map(item).collect::<Option<_>>()?,
            hides_names: fields.maybe("hideLabels", flag)?.unwrap_or(false),
            noun: fields.maybe("noun", text(40))?,
            ideas: fields.maybe("misconceptions", by_name(Idea::read))?.unwrap_or_default(),
            praise: fields.maybe("perfectReply", text(600))?,
            title,
            layout,
            zones,
            order,
        })
    }

    fn is_process(&self) -> bool {
        matches!(self.layout, Layout::Line { .. } | Layout::Loop { .. })
    }

    fn is_loop(&self) -> bool {
        matches!(self.layout, Layout::Loop { .. })
    }
}

fn id(value: &Value) -> Option<&str> {
    let is_known = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-');
    value.as_str().filter(|id| (1..=40).contains(&id.len()) && id.bytes().all(is_known))
}

impl Layout {
    fn track(value: &Value) -> Option<Self> {
        open(value, |fields| {
            let is_loop = match fields.maybe("shape", Value::as_str)? {
                None | Some("line") => false,
                Some("cycle") => true,
                _ => return None,
            };
            let end = |name| fields.maybe(name, End::read);
            let (start, end, center) = (end("start")?, end("end")?, end("center")?);
            Some(if is_loop { Self::Loop { center } } else { Self::Line { start, end } })
        })
    }

    /// `parts` say where each name belongs.
    fn picture(value: &Value, parts: &[Value]) -> Option<Self> {
        let places = || parts.iter().map(|part| &part["at"]);
        // The web app compares them as they are written.
        are_distinct(places().map(json::text)).then_some(())?;
        if let Some(name) = value.as_str() {
            let known = art::diagram(name)?;
            let spots = places().map(|name| known.spots.get(name.as_str()?).copied()).collect::<Option<_>>()?;
            return Some(Self::Picture { drawing: known.drawing.clone(), spots });
        }
        let drawing = Drawing::read(value)?;
        let is_inside = |[x, y]: &[f64; 2]| (0.0..=drawing.width).contains(x) && (0.0..=drawing.height).contains(y);
        let spot = |place| Some(Spot { at: art::point(place).filter(is_inside)?, pin: None });
        let spots = places().map(spot).collect::<Option<_>>()?;
        Some(Self::Picture { drawing, spots })
    }
}

impl End {
    fn read(value: &Value) -> Option<Self> {
        open(value, |end| Some(Self { label: end.get("label", text(80))?, art: end.maybe("art", art::art)?.flatten() }))
    }
}

impl Zone {
    fn read(value: &Value) -> Option<Self> {
        open(value, |zone| {
            Some(Self {
                id: zone.get("id", id)?.to_owned(),
                label: zone.get("label", text(40))?,
                hint: zone.maybe("hint", text(200))?,
            })
        })
    }
}

impl Item {
    fn read(value: &Value, kind: &str, zone: usize) -> Option<Self> {
        open(value, |item| {
            Some(Self {
                id: item.get("id", id)?.to_owned(),
                label: item.get("label", text(140))?,
                art: if kind == "label" { None } else { item.maybe("art", art::art)?.flatten() },
                effect: if kind == "sequence" { item.maybe("effect", text(200))? } else { None },
                zone,
                why: item.get("why", text(600))?,
                idea: item.maybe("misconception", text(40))?,
                wrong: item.maybe("wrong", by_name(Wrong::read))?.unwrap_or_default(),
            })
        })
    }
}

impl Wrong {
    fn read(value: &Value) -> Option<Self> {
        if value.is_string() {
            return Some(Self { why: text(600)(value)?, idea: None });
        }
        open(value, |wrong| {
            Some(Self { why: wrong.get("why", text(600))?, idea: wrong.maybe("misconception", text(40))? })
        })
    }
}

impl Idea {
    fn read(value: &Value) -> Option<Self> {
        open(value, |idea| Some(Self { name: idea.get("name", text(120))?, reply: idea.get("reply", text(600))? }))
    }
}
