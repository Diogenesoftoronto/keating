//! The pictures of a paper that are on the screen, or were a moment ago.

use std::{collections::HashMap, path::PathBuf, sync::Arc};

use gpui::{App, Context, EventEmitter, RenderImage, Task};

use crate::printer::{Area, Cut, Printer};

/// More than these many bytes of pictures are not kept.
const ROOM: usize = 220 << 20;
/// A picture that was not shown for so many frames may go.
const OLD: u64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Key {
    page: usize,
    /// The area in tenths of a point.
    area: [i32; 4],
    /// Pixels across.
    width: u32,
    ink: Option<[u8; 3]>,
}

enum State {
    Drawing(#[expect(dead_code, reason = "dropping it stops the drawing")] Task<()>),
    Drawn { image: Arc<RenderImage>, area: Area, bytes: usize },
    Failed,
}

struct Kept {
    state: State,
    /// The frame in which it was last shown.
    seen: u64,
}

/// A picture was trimmed: its place in the text can change in height.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Settled {
    pub page: usize,
}

pub(crate) struct Pictures {
    printer: Printer,
    kept: HashMap<Key, Kept>,
    /// What trimming left of an area, whatever its size on the screen.
    trimmed: HashMap<(usize, [i32; 4]), Area>,
    frame: u64,
}

impl EventEmitter<Settled> for Pictures {}

/// What there is to show of an area now.
pub(crate) enum Look {
    Drawing(Option<Arc<RenderImage>>),
    Drawn(Arc<RenderImage>),
    Failed,
}

fn tenths(area: Area) -> [i32; 4] {
    area.map(|length| (length * 10.0).round() as i32)
}

impl Pictures {
    pub(crate) fn new(file: PathBuf, cx: &mut Context<Self>) -> Self {
        cx.on_release(|pictures, cx| {
            for kept in std::mem::take(&mut pictures.kept).into_values() {
                if let State::Drawn { image, .. } = kept.state {
                    cx.drop_image(image, None);
                }
            }
        })
        .detach();
        Self { printer: Printer::new(file), kept: HashMap::new(), trimmed: HashMap::new(), frame: 0 }
    }

    /// Call it once for each frame, before anything is asked for.
    pub(crate) fn begin_frame(&mut self, cx: &mut App) {
        self.frame += 1;
        let size = |kept: &Kept| if let State::Drawn { bytes, .. } = kept.state { bytes } else { 0 };
        let mut total: usize = self.kept.values().map(size).sum();
        let frame = self.frame;
        // What nobody waits for is not drawn.
        self.kept.retain(|_, kept| !matches!(kept.state, State::Drawing(_)) || kept.seen + OLD > frame);
        while total > ROOM {
            let old = self.kept.iter().filter(|(_, kept)| size(kept) > 0 && kept.seen + OLD < frame);
            let Some(oldest) = old.min_by_key(|(_, kept)| kept.seen).map(|(key, _)| *key) else { return };
            if let Some(Kept { state: State::Drawn { image, bytes, .. }, .. }) = self.kept.remove(&oldest) {
                total -= bytes;
                cx.drop_image(image, None);
            }
        }
    }

    /// What is left of an area once the blank paper around it is gone.
    pub(crate) fn trimmed(&self, page: usize, area: Area) -> Area {
        self.trimmed.get(&(page, tenths(area))).copied().unwrap_or(area)
    }

    /// The picture for this place, which is begun when it is not there yet. The scale of `cut` counts pixels of the screen.
    pub(crate) fn look(&mut self, cut: Cut, cx: &mut Context<Self>) -> Look {
        let place = (cut.page, tenths(cut.area));
        let key = Key { page: cut.page, area: place.1, width: (cut.area[2] * cut.scale).round() as u32, ink: cut.ink };
        let frame = self.frame;
        if !self.kept.contains_key(&key) {
            let drawing = self.printer.draw(cut);
            let task = cx.spawn(async move |this, cx| {
                let drawn = drawing.await.ok().flatten();
                this.update(cx, |pictures, cx| {
                    let state = match drawn {
                        Some(drawn) => {
                            let is_new = cut.trims && pictures.trimmed.insert(place, drawn.area) != Some(drawn.area);
                            if is_new {
                                cx.emit(Settled { page: cut.page });
                            }
                            State::Drawn { image: drawn.image, area: drawn.area, bytes: drawn.bytes }
                        }
                        None => State::Failed,
                    };
                    let seen = pictures.frame;
                    pictures.kept.insert(key, Kept { state, seen });
                    cx.notify();
                })
                .ok();
            });
            self.kept.insert(key, Kept { state: State::Drawing(task), seen: frame });
        }
        let Some(kept) = self.kept.get_mut(&key) else { return Look::Failed };
        kept.seen = frame;
        match &kept.state {
            State::Drawn { image, .. } => Look::Drawn(image.clone()),
            State::Failed => Look::Failed,
            State::Drawing(_) => {
                // The same place in another size stands in for it.
                let like = |other: &Key| (other.page, other.area, other.ink) == (key.page, key.area, key.ink);
                let other = self.kept.iter_mut().filter(|(other, _)| like(other)).find_map(|(_, kept)| {
                    let State::Drawn { image, .. } = &kept.state else { return None };
                    kept.seen = frame;
                    Some(image.clone())
                });
                Look::Drawing(other)
            }
        }
    }

    /// Tries again to draw what failed.
    pub(crate) fn forgive(&mut self, cx: &mut Context<Self>) {
        self.kept.retain(|_, kept| !matches!(kept.state, State::Failed));
        cx.notify();
    }
}
