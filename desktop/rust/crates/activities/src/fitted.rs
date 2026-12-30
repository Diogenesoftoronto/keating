//! Something that is laid out for the width it gets, and is as high as that needs.

use std::{cell::RefCell, rc::Rc};

use gpui::{
    AnyElement, App, AvailableSpace, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, LayoutId, Pixels,
    Style, Window, px, relative, size,
};

use crate::pen::zoom;

type Plan<P> = Rc<dyn Fn(f32, &mut Window, &mut App) -> P>;
type Draw<P> = Box<dyn FnOnce(Rc<P>, &mut Window, &mut App) -> AnyElement>;
/// The plan for the last width that was asked for.
type Known<P> = RefCell<Option<(Pixels, Rc<P>)>>;

/// An element as wide as its parent. `plan` finds the places at a width, `height` says how high that is, and `draw`
/// shows it. All of them count in the web app's pixels.
pub(crate) struct Fitted<P> {
    plan: Plan<P>,
    height: fn(&P) -> f32,
    draw: Option<Draw<P>>,
    known: Rc<Known<P>>,
}

pub(crate) fn fitted<P: 'static>(
    plan: impl Fn(f32, &mut Window, &mut App) -> P + 'static,
    height: fn(&P) -> f32,
    draw: impl FnOnce(Rc<P>, &mut Window, &mut App) -> AnyElement + 'static,
) -> Fitted<P> {
    Fitted { plan: Rc::new(plan), height, draw: Some(Box::new(draw)), known: Rc::default() }
}

fn plan_for<P>(width: Pixels, plan: &Plan<P>, known: &Known<P>, window: &mut Window, cx: &mut App) -> Rc<P> {
    if let Some((_, plan)) = known.borrow().as_ref().filter(|(known, _)| *known == width) {
        return plan.clone();
    }
    let plan = Rc::new(plan(f32::from(width) / zoom(window), window, cx));
    *known.borrow_mut() = Some((width, plan.clone()));
    plan
}

impl<P: 'static> Element for Fitted<P> {
    type RequestLayoutState = ();
    type PrepaintState = Option<AnyElement>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        let mut style = Style::default();
        style.size.width = relative(1.0).into();
        let (plan, known, height) = (self.plan.clone(), self.known.clone(), self.height);
        let measure = move |exact: gpui::Size<Option<Pixels>>,
                            room: gpui::Size<AvailableSpace>,
                            window: &mut Window,
                            cx: &mut App| {
            let width = exact.width.or(match room.width {
                AvailableSpace::Definite(width) => Some(width),
                _ => None,
            });
            // How narrow or how wide it could be is not for the plan to say.
            let Some(width) = width.filter(|width| *width > px(0.0)) else { return size(px(0.0), px(0.0)) };
            let plan = plan_for(width, &plan, &known, window, cx);
            size(width, px(height(&plan) * zoom(window)))
        };
        let _ = cx;
        (window.request_measured_layout(style, measure), ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        (): &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> Option<AnyElement> {
        let draw = self.draw.take()?;
        let plan = plan_for(bounds.size.width, &self.plan, &self.known, window, cx);
        let mut drawn = draw(plan, window, cx);
        drawn.layout_as_root(bounds.size.map(AvailableSpace::Definite), window, cx);
        drawn.prepaint_at(bounds.origin, window, cx);
        Some(drawn)
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        (): &mut (),
        drawn: &mut Option<AnyElement>,
        window: &mut Window,
        cx: &mut App,
    ) {
        if let Some(drawn) = drawn {
            drawn.paint(window, cx);
        }
    }
}
