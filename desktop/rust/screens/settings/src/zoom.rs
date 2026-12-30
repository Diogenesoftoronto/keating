//! Makes everything inside larger. The web app shows its settings at one and a quarter of the usual size, because
//! their measures were drawn for a small dialog.

use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels,
    Window,
};

pub(crate) struct Zoom {
    factor: f32,
    child: AnyElement,
}

pub(crate) fn zoom(factor: f32, child: impl IntoElement) -> Zoom {
    Zoom { factor, child: child.into_any_element() }
}

impl Element for Zoom {
    type RequestLayoutState = ();
    type PrepaintState = ();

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
        let size = window.rem_size() * self.factor;
        (window.with_rem_size(Some(size), |window| self.child.request_layout(window, cx)), ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        (): &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let size = window.rem_size() * self.factor;
        window.with_rem_size(Some(size), |window| self.child.prepaint(window, cx));
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        (): &mut (),
        (): &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let size = window.rem_size() * self.factor;
        window.with_rem_size(Some(size), |window| self.child.paint(window, cx));
    }
}
