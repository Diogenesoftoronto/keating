//! What a screen reader says by itself: something that the learner caused or waits for, and that they may not see.

use gpui::{
    A11ySubtreeBuilder, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, LayoutId, Pixels, Role,
    Window,
    accesskit::{Live, Node},
};

/// An element whose name a screen reader says when it appears and when it changes. A role alone does not do that:
/// `Role::Status` and `Role::Alert` only tell what this is to somebody who comes across it.
pub struct Aloud<E> {
    element: E,
    live: Live,
}

/// Put it on a verdict, a saved draft, a failure. Not on what stands on a page when it is opened: a screen reader would
/// say all of that at once.
pub trait AloudExt: Element + Sized {
    /// Says it as soon as the screen reader has finished its sentence.
    fn aloud(self) -> Aloud<Self> {
        Aloud { element: self, live: Live::Polite }
    }

    /// Says it at once: the learner should not go on without knowing it.
    fn aloud_at_once(self) -> Aloud<Self> {
        Aloud { element: self, live: Live::Assertive }
    }
}

impl<E: Element> AloudExt for E {}

impl<E: Element> Element for Aloud<E> {
    type RequestLayoutState = E::RequestLayoutState;
    type PrepaintState = E::PrepaintState;

    fn id(&self) -> Option<ElementId> {
        self.element.id()
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        self.element.source_location()
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        self.element.request_layout(id, inspector, window, cx)
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        self.element.prepaint(id, inspector, bounds, layout, window, cx)
    }

    fn paint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Self::RequestLayoutState,
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.element.paint(id, inspector, bounds, layout, prepaint, window, cx);
    }

    fn a11y_role(&self) -> Option<Role> {
        self.element.a11y_role()
    }

    fn write_a11y_info(&self, node: &mut Node) {
        self.element.write_a11y_info(node);
        node.set_live(self.live);
        // Linux and Windows say the name, macOS says the value.
        if let Some(name) = node.label().map(str::to_owned) {
            node.set_value(name);
        }
    }

    fn a11y_synthetic_children(&mut self, prepaint: &mut Self::PrepaintState, builder: &mut A11ySubtreeBuilder) {
        self.element.a11y_synthetic_children(prepaint, builder);
    }
}

#[cfg(test)]
mod tests {
    use gpui::{accesskit::Toggled, prelude::*};

    use super::*;
    use crate::named;

    fn node(element: &impl Element) -> Node {
        let mut node = Node::new(element.a11y_role().expect("it has a role"));
        element.write_a11y_info(&mut node);
        node
    }

    #[test]
    fn a_result_is_said_with_everything_else_that_it_is() {
        let verdict = || named("verdict", Role::Status, "Correct.");
        let silent = node(&verdict());
        assert_eq!((silent.label(), silent.live(), silent.value()), (Some("Correct."), None, None));

        let said = node(&verdict().aloud());
        assert_eq!((said.role(), said.label()), (Role::Status, Some("Correct.")));
        assert_eq!((said.live(), said.value()), (Some(Live::Polite), Some("Correct.")));
        assert_eq!(node(&verdict().aloud_at_once()).live(), Some(Live::Assertive));

        let switch = named("switch", Role::Switch, "Sounds").aria_toggled(Toggled::True);
        assert_eq!(node(&switch.aloud()).toggled(), Some(Toggled::True));
    }
}
