//! A concept map. When Keating cannot draw it, the learner reads why, and sees the source.

use gpui::{Context, Entity, IntoElement, Render, Window, div, prelude::*, relative};
use keating_contracts::document::{
    ConceptMap,
    chart::{Chart, NotDrawn},
};
use keating_kit::{ChartView, Dress as _, Glyph, hint, rem, warning};

use crate::{frame, parts::well};

pub struct MapView {
    map: ConceptMap,
    chart: Result<Entity<ChartView>, NotDrawn>,
}

impl MapView {
    pub fn new(map: ConceptMap, cx: &mut Context<Self>) -> Self {
        let chart = Chart::read(&map.source).map(|chart| {
            let view = cx.new(|cx| ChartView::new(map.id.clone(), chart, cx));
            cx.observe(&view, |_, _, cx| cx.notify()).detach();
            view
        });
        Self { map, chart }
    }
}

impl Render for MapView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let frame =
            frame(Glyph::Route, "Concept map").when_some(self.map.title.clone(), |frame, title| frame.title(title));
        let view = match &self.chart {
            Ok(view) => view,
            Err(reason) => {
                let source =
                    well(cx).id("source").max_h(rem(10.0)).overflow_y_scroll().child(
                        div().mono(0.5, cx).line_height(relative(1.55)).child(self.map.source.trim().to_owned()),
                    );
                return frame.child(warning(reason.to_string(), cx)).child(source);
            }
        };
        let most = rem(28.0).to_pixels(window.rem_size());
        // The map comes first: its buttons show how large it is drawn.
        let (stage, tools) = view.update(cx, |view, cx| (view.stage(most, window, cx), view.tools(cx)));
        frame.tool(tools).stage(stage).footer(hint("Drag to move it. The buttons make it larger or smaller.", cx))
    }
}
