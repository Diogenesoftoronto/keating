//! A machine that is always in one of a few states. A learner draws its arrows, follows inputs through it, or finds
//! what is wrong with it.

mod icons;
mod paint;

use std::{cell::RefCell, rc::Rc, sync::Arc};

use gpui::{
    AnyElement, App, Context, ElementId, FocusHandle, IntoElement, Role, SharedString, Task, Window, base, div,
    prelude::*, px, relative,
};
use keating_contracts::{
    document::{
        chart::{Area, Point},
        interactive::Share,
    },
    interactive::{
        Note,
        state_machine::{
            self as rules, Arrow, Canvas, End, Held as Thing, InputLine, MachineRun, Route, StateKind, StateMachine,
            Target, Transition, Words,
        },
    },
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, named, rem, words};

use super::{
    desk::{Desk, Drawn, Kind, Said},
    hold::{Held, Holding, glide, keys},
};
use crate::{
    fitted::fitted,
    pen::{Tints, distance, face, picture, zoom},
};
use paint::Paint;

/// How near the pointer has to come to a place in the open.
const NEAR: f32 = 26.0;
/// How far a state goes with each press of an arrow key.
const STEP: f32 = 12.0;

/// Where something in the hand goes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Place {
    To(Target),
    /// Nowhere in particular, with its middle here.
    Open(Point),
}

/// The lines of a name, and the size of their words.
type Name = (Vec<SharedString>, f32);

/// A machine as it is drawn.
struct Plan {
    canvas: Canvas,
    names: Rc<Vec<Name>>,
    arrows: Vec<Arrow>,
    /// The way of each arrow.
    routes: Vec<Route>,
    /// Where the event of each transition stands.
    events: Vec<Area>,
}

impl Plan {
    fn new(run: &MachineRun, canvas: Canvas, names: Rc<Vec<Name>>) -> Self {
        let arrows = run.arrows();
        let routes = canvas.routes(&arrows);
        let mut events = vec![Area::default(); run.transitions().len()];
        for (arrow, areas) in arrows.iter().zip(canvas.labels(run, &arrows, &routes)) {
            arrow.transitions.iter().zip(areas).for_each(|(one, area)| events[*one] = area);
        }
        Self { canvas, names, arrows, routes, events }
    }

    fn arrow(&self, from: usize, to: usize) -> Option<usize> {
        self.arrows.iter().position(|arrow| (arrow.from, arrow.to) == (from, to))
    }

    /// The area of all events on an arrow.
    fn events_on(&self, arrow: usize) -> Area {
        let mut areas = self.arrows[arrow].transitions.iter().map(|one| self.events[*one]);
        let first = areas.next().unwrap_or_default();
        let last = areas.next_back().unwrap_or(first);
        Area { width: last.x + last.width - first.x, ..first }
    }

    /// The area of the marker when it is at a state.
    fn marker(&self, state: usize) -> Area {
        let Area { x, y, height, .. } = self.canvas.around(state, 0.0);
        let middle = paint::MARKER / 2.0;
        Area { x: x + 2.0 - middle, y: y + height - 1.0 - middle, width: paint::MARKER, height: paint::MARKER }
    }
}

/// What is lit while the learner looks for a place.
struct Aim {
    /// The arrow that the thing would go to, and whether it is there already.
    arrow: Option<(Route, bool)>,
    ring: Option<Area>,
    is_shelf: bool,
}

/// How far a spot is from an area. Nothing inside of it.
fn outside(area: Area, spot: Point) -> f32 {
    let beyond = |spot: f32, start: f32, length: f32| (start - spot).max(spot - start - length).max(0.0);
    beyond(spot.x, area.x, area.width).hypot(beyond(spot.y, area.y, area.height))
}

pub(super) struct Machine {
    run: MachineRun,
    held: Option<Held<Thing, Place>>,
    /// What was drawn last. The states stay where they are until the learner moves them or tidies up.
    plan: Rc<RefCell<Option<Rc<Plan>>>>,
    /// Shows an input of the check step by step.
    _showing: Option<Task<()>>,
    /// These get the keyboard when something goes that had it: the button that goes on, the marker, and the events on
    /// the shelf.
    for_next: FocusHandle,
    for_marker: FocusHandle,
    for_events: Vec<FocusHandle>,
}

impl Machine {
    pub fn new(machine: StateMachine, cx: &mut App) -> Self {
        Self {
            for_events: machine.events.iter().map(|_| cx.focus_handle()).collect(),
            for_next: cx.focus_handle(),
            for_marker: cx.focus_handle(),
            run: MachineRun::new(Arc::new(machine)),
            held: None,
            plan: Rc::default(),
            _showing: None,
        }
    }

    fn state(&self, state: usize) -> &rules::State {
        &self.run.machine().states[state]
    }

    /// Where a thing stands when it is not in the hand.
    fn standing_place(&self, plan: &Plan, thing: Thing) -> Option<Area> {
        match thing {
            Thing::State(state) => Some(plan.canvas.around(state, 0.0)),
            Thing::Event(event) => plan.canvas.shelf.get(event).copied(),
            Thing::Transition(one) => plan.events.get(one).copied(),
            Thing::Marker => Some(plan.marker(self.run.at()?)),
        }
    }

    /// The place that the learner has chosen for what they hold.
    fn chosen(&self) -> Option<(Thing, Place)> {
        let held = self.held.as_ref()?;
        let place = held.place.filter(|_| held.place != self.place(held.thing))?;
        Some((held.thing, place))
    }

    /// The machine as it is shown now. A state in the hand takes its arrows along.
    fn shown(&self, plan: &Rc<Plan>) -> Rc<Plan> {
        let Some((Thing::State(state), Place::Open(spot))) = self.chosen() else { return plan.clone() };
        let mut canvas = plan.canvas.clone();
        canvas.put(state, spot);
        Rc::new(Plan::new(&self.run, canvas, plan.names.clone()))
    }

    /// Where an event or the marker is while it is in the hand: at the pointer, or where the keyboard would put it.
    fn in_hand(&self, plan: &Plan) -> Option<(Thing, Area)> {
        let held = self.held.as_ref().filter(|held| !matches!(held.thing, Thing::State(_)))?;
        let own = self.standing_place(plan, held.thing)?;
        let corner = |x: f32, y: f32| Area { x, y, ..own };
        if let Some(Point { x, y }) = held.corner(own.width, own.height) {
            return Some((held.thing, corner(x, y)));
        }
        let (thing, Place::To(target)) = self.chosen()? else { return None };
        let area = match (thing, target) {
            (Thing::Marker, Target::State(state)) => plan.marker(state),
            (_, Target::State(state)) => {
                let Area { x, y, width, height } = plan.canvas.around(state, 0.0);
                corner(x + (width - own.width) / 2.0, y + height - 4.0)
            }
            (_, Target::Arrow { from, to }) => {
                let Area { x, y, width, .. } = plan.events_on(plan.arrow(from, to)?);
                corner(x + width + 4.0, y)
            }
            (Thing::Transition(one), Target::Shelf) => plan.canvas.shelf[self.run.transitions()[one].event?],
            (_, Target::Shelf) => return None,
        };
        Some((thing, area))
    }

    /// The arrow that a thing would go to or make.
    fn way(&self, thing: Thing, target: Target) -> Option<(usize, usize)> {
        let to = match target {
            Target::Arrow { from, to } => return Some((from, to)),
            Target::State(to) => to,
            Target::Shelf => return None,
        };
        let from = match thing {
            Thing::State(from) => from,
            Thing::Transition(one) => self.run.transitions()[one].from,
            Thing::Marker => self.run.at()?,
            Thing::Event(_) => return None,
        };
        Some((from, to))
    }

    fn aim(&self, plan: &Plan) -> Option<Aim> {
        let (thing, Place::To(target)) = self.chosen()? else { return None };
        let way = self.way(thing, target);
        let there = way.and_then(|(from, to)| plan.arrow(from, to));
        let new = || {
            let mut run = self.run.clone();
            run.drop(thing, target);
            let arrows = run.arrows();
            let place = arrows.iter().position(|arrow| Some((arrow.from, arrow.to)) == way)?;
            Some(plan.canvas.routes(&arrows)[place])
        };
        let arrow = match there {
            Some(place) => Some((plan.routes[place], true)),
            // An arrow for the marker is there, or the learner has to look for another one.
            None if thing == Thing::Marker => None,
            None => new().map(|route| (route, false)),
        };
        let ring = match target {
            Target::State(state) => Some(plan.canvas.around(state, 6.0)),
            Target::Arrow { .. } => there.map(|place| {
                let Area { x, y, width, height } = plan.events_on(place);
                Area { x: x - 5.0, y: y - 5.0, width: width + 10.0, height: height + 10.0 }
            }),
            Target::Shelf => None,
        };
        Some(Aim { arrow, ring, is_shelf: target == Target::Shelf })
    }

    /// What letting go would do, or how to go on.
    fn line(&self) -> Option<SharedString> {
        match self.chosen() {
            Some((thing, place)) => Some(self.words(thing, place).into()),
            None => self.held.as_ref().filter(|held| held.is_waiting()).map(|held| self.help(held.thing).into()),
        }
    }

    fn move_state(&mut self, state: usize, to: Point) -> Option<String> {
        let plan = self.plan.borrow().clone()?;
        let mut canvas = plan.canvas.clone();
        canvas.put(state, to);
        if canvas.states == plan.canvas.states {
            return None;
        }
        *self.plan.borrow_mut() = Some(Rc::new(Plan::new(&self.run, canvas, plan.names.clone())));
        Some(format!("Moved {}.", self.state(state).label))
    }

    fn is_tidy(&self) -> bool {
        self.plan.borrow().as_ref().is_none_or(|plan| plan.canvas.is_tidy(&self.run))
    }

    /// Whether an input of the check is shown on the machine.
    fn is_shown(&self) -> bool {
        self.run.can_edit() && self.run.shown_input().is_some()
    }
}

impl Kind for Machine {
    const GLYPH: Glyph = Glyph::Route;

    fn title(&self) -> &str {
        &self.run.machine().title
    }

    fn instructions(&self) -> Option<&str> {
        self.run.machine().assumes.as_deref()
    }

    fn count(&self) -> Option<String> {
        Some(self.run.count())
    }

    fn note(&self) -> Option<Note> {
        let mut note = self.run.hint();
        if !self.run.has_begun() && !self.is_shown() {
            let what = if self.run.can_edit() { "a state or an event" } else { "the marker" };
            note.words = format!("{} {}", note.words, keys(what));
        }
        Some(note)
    }

    fn can_undo(&self) -> bool {
        self.run.can_undo()
    }

    fn undo(&mut self) -> Option<String> {
        self.run.undo()
    }

    fn has_begun(&self) -> bool {
        self.run.has_begun()
    }

    fn restart(&mut self) -> Option<String> {
        self.plan = Rc::default();
        self.run.restart()
    }

    fn is_solved(&self) -> bool {
        self.run.is_done() && self.run.pace().is_none()
    }

    fn share(&self) -> Option<Share> {
        self.run.share()
    }

    fn draw(desk: &mut Desk<Self>, _: &mut Window, cx: &mut Context<Desk<Self>>) -> Drawn {
        let (run, known) = (desk.kind.run.clone(), desk.kind.plan.clone());
        let plan = move |width: f32, window: &mut Window, cx: &mut App| {
            let (window, cx) = (&*window, &*cx);
            let measure = |words: &str, _: Words, size: f32| face(size).strong().width(words, window, cx);
            let canvas = match known.borrow().as_ref().map(|plan| &plan.canvas) {
                Some(canvas) if canvas.size.width == width => canvas.clone(),
                Some(canvas) => canvas.resized(&run, width, &measure),
                None => Canvas::new(&run, width, &measure),
            };
            let names = run.machine().states.iter().map(|state| {
                let (lines, size) = canvas.name(&state.label, state.icon.is_some(), &measure);
                (lines.into_iter().map(SharedString::from).collect(), size)
            });
            let names = Rc::new(names.collect());
            Plan::new(&run, canvas, names)
        };
        let (view, known) = (cx.entity(), desk.kind.plan.clone());
        let draw = move |plan: Rc<Plan>, window: &mut Window, cx: &mut App| {
            *known.borrow_mut() = Some(plan.clone());
            view.update(cx, |desk, cx| desk.stage(&plan, window, cx))
        };
        Drawn {
            stage: Some(fitted(plan, |plan| plan.canvas.size.height, draw).into_any_element()),
            below: desk.inputs(cx).into_iter().collect(),
            buttons: desk.buttons(cx),
        }
    }
}

impl Holding for Machine {
    type Thing = Thing;
    type Place = Place;

    fn held(&self) -> Option<&Held<Thing, Place>> {
        self.held.as_ref()
    }

    fn hand(&mut self) -> &mut Option<Held<Thing, Place>> {
        &mut self.held
    }

    fn name(&self, thing: Thing) -> String {
        let machine = self.run.machine();
        match thing {
            Thing::State(state) => self.state(state).label.clone(),
            Thing::Event(event) => machine.events[event].clone(),
            Thing::Transition(one) => {
                let Transition { event, from, to, .. } = self.run.transitions()[one];
                let event = event.map_or("Arrow without an event", |event| &machine.events[event]);
                format!("{event} from {} to {}", self.state(from).label, self.state(to).label)
            }
            Thing::Marker => "Marker".to_owned(),
        }
    }

    fn can_hold(&self, thing: Thing) -> bool {
        !self.run.targets(thing).is_empty()
    }

    fn standing(&self, thing: Thing) -> Option<String> {
        let run = &self.run;
        match thing {
            Thing::State(state) => {
                let kind = self.state(state).kind.map(|kind| match kind {
                    StateKind::Start => "Start",
                    StateKind::Goal => "Goal",
                    StateKind::Error => "Error",
                });
                let now = match () {
                    () if run.trouble() == Some(state) => Some("it goes wrong here"),
                    () if run.is_reached(state) => Some("reached"),
                    () if run.at() == Some(state) => Some("the input is here"),
                    () => None,
                };
                let words: Vec<_> = kind.into_iter().chain(now).collect();
                (!words.is_empty()).then(|| words.join(", "))
            }
            Thing::Event(_) => Some("On the shelf".to_owned()),
            Thing::Transition(one) => {
                let step = run.step_on(one).map(|step| format!("Step {step}"));
                let given = (run.can_edit() && run.transitions()[one].is_given).then(|| "Given".to_owned());
                let wrong = run.is_wrong(one).then(|| "Not right yet".to_owned());
                let words: Vec<_> = given.into_iter().chain(wrong).chain(step).collect();
                (!words.is_empty()).then(|| words.join(", "))
            }
            Thing::Marker => Some(format!("At {}", self.state(run.at()?).label)),
        }
    }

    fn area(&self, thing: Thing) -> Option<Area> {
        self.standing_place(self.plan.borrow().as_ref()?, thing)
    }

    /// The marker has none, because an event can lead back to the state in which it is.
    fn place(&self, thing: Thing) -> Option<Place> {
        match thing {
            Thing::State(state) => Some(Place::Open(self.plan.borrow().as_ref()?.canvas.states[state])),
            Thing::Event(_) => Some(Place::To(Target::Shelf)),
            Thing::Transition(one) => {
                let Transition { from, to, .. } = self.run.transitions()[one];
                Some(Place::To(Target::Arrow { from, to }))
            }
            Thing::Marker => None,
        }
    }

    fn places(&self, thing: Thing) -> Vec<Place> {
        self.run.targets(thing).into_iter().map(Place::To).collect()
    }

    /// The states begin with the one after where the thing is now.
    fn stops(&self, thing: Thing) -> Vec<Place> {
        let mut places = self.places(thing);
        let here = match thing {
            Thing::State(state) => Some(state),
            Thing::Marker => self.run.at(),
            _ => None,
        };
        let first = here.map_or(0, |here| here + 1).min(places.len());
        places.rotate_left(first);
        places
    }

    fn anywhere(&self, thing: Thing, middle: Point) -> Option<Place> {
        matches!(thing, Thing::State(_)).then_some(Place::Open(middle))
    }

    fn beside(&self, thing: Thing, place: Option<Place>, [right, down]: [f32; 2]) -> Option<Place> {
        let Thing::State(state) = thing else { return None };
        let mut canvas = self.plan.borrow().as_ref()?.canvas.clone();
        let Point { x, y } = match place {
            Some(Place::Open(spot)) => spot,
            _ => canvas.states[state],
        };
        canvas.put(state, Point { x: x + right * STEP, y: y + down * STEP });
        Some(Place::Open(canvas.states[state]))
    }

    fn help(&self, thing: Thing) -> &'static str {
        match thing {
            Thing::State(_) => {
                "Choose a state with the arrow keys and press Enter. With Shift, the arrow keys move this one about."
            }
            Thing::Marker => "Choose a state with the arrow keys and press Enter.",
            _ => "Choose an arrow with the arrow keys and press Enter.",
        }
    }

    fn distance(&self, thing: Thing, place: Place, pointer: Point) -> Option<f32> {
        let Place::To(target) = place else { return None };
        let plan = self.plan.borrow();
        let plan = plan.as_ref()?;
        let canvas = &plan.canvas;
        let from_loop = |state: usize| distance(canvas.loop_spot(state, &plan.arrows), pointer);
        let (far, reach) = match target {
            Target::Shelf => (pointer.y - canvas.top, 0.0),
            Target::State(state) if thing == Thing::State(state) => (from_loop(state), NEAR),
            Target::State(state) => {
                let far = outside(canvas.around(state, 0.0), pointer);
                // Close to where the marker is, it goes nowhere.
                let is_here = thing == Thing::Marker && self.run.at() == Some(state);
                let marker = plan.marker(state);
                if is_here && outside(marker, pointer) < 10.0 {
                    return None;
                }
                (if is_here { far.min(from_loop(state) - NEAR + 8.0) } else { far }, 8.0)
            }
            Target::Arrow { from, to } => {
                let arrow = plan.arrow(from, to)?;
                let far = plan.routes[arrow].distance(pointer).min(outside(plan.events_on(arrow), pointer));
                // A state that lies under the pointer comes first.
                (far + 1.0, NEAR)
            }
        };
        (far <= reach).then_some(far)
    }

    fn words(&self, thing: Thing, place: Place) -> String {
        match place {
            Place::To(target) => self.run.preview(thing, target),
            Place::Open(_) => format!("Drop to place {} here.", self.name(thing)),
        }
    }

    fn put(
        desk: &mut Desk<Self>,
        thing: Thing,
        place: Place,
        window: &mut Window,
        cx: &mut Context<Desk<Self>>,
    ) -> Option<Said> {
        let machine = &mut desk.kind;
        let target = match (thing, place) {
            (_, Place::To(target)) => target,
            (Thing::State(state), Place::Open(spot)) => {
                return machine.move_state(state, spot).map(|words| Said { words, is_new: false });
            }
            _ => return None,
        };
        let before = machine.run.transitions().to_vec();
        let words = machine.run.drop(thing, target)?;
        let now = machine.run.transitions();
        let is_new = thing == Thing::Marker || now != before;
        match thing {
            Thing::Transition(one) if now.iter().all(|other| other.id != before[one].id) => {
                window.focus(&machine.for_events[before[one].event.unwrap_or(0)], cx);
            }
            Thing::Marker => desk.focus_after_step(window, cx),
            _ => {}
        }
        Some(Said { words, is_new })
    }
}

impl Desk<Machine> {
    /// The marker goes when an input has been read.
    fn focus_after_step(&self, window: &mut Window, cx: &mut Context<Self>) {
        let run = &self.kind.run;
        let next = match () {
            () if run.can_step() => &self.kind.for_marker,
            () if run.can_go_on() => &self.kind.for_next,
            () => &self.for_share,
        };
        window.focus(next, cx);
    }

    /// Shows an input of the check step by step. Without motion, all steps are there at once.
    fn show_steps(&mut self, cx: &mut Context<Self>) {
        if cx.reduce_motion() {
            return self.skip(cx);
        }
        self.kind._showing = Some(cx.spawn(async move |desk, cx| {
            while let Ok(Some(pace)) = desk.read_with(cx, |desk, _| desk.kind.run.pace()) {
                cx.background_executor().timer(pace).await;
                let step = desk.update(cx, |desk, cx| {
                    desk.kind.run.advance();
                    desk.say_result(cx);
                });
                if step.is_err() {
                    return;
                }
            }
        }));
    }

    fn skip(&mut self, cx: &mut Context<Self>) {
        self.kind.run.skip();
        self.say_result(cx);
    }

    /// Lets a screen reader hear how the check went, once all steps are there.
    fn say_result(&mut self, cx: &mut Context<Self>) {
        let is_over = self.kind.is_shown() && self.kind.run.pace().is_none();
        self.tell(is_over.then(|| self.kind.run.hint().words), cx);
    }

    fn buttons(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let run = &self.kind.run;
        let check = run.check_label().map(|label| {
            let check = button("check", label).small().track_focus(&self.kind.for_next).disabled(!self.is_open);
            let check = if self.kind.is_solved() { check } else { check.primary() };
            check.on_click(cx.listener(|desk, _, _, cx| {
                let said = desk.kind.run.check();
                desk.tell(said, cx);
                desk.show_steps(cx);
            }))
        });
        let next = run.can_go_on().then(|| {
            button("next input", "Next input")
                .small()
                .primary()
                .track_focus(&self.kind.for_next)
                .disabled(!self.is_open)
                .on_click(cx.listener(|desk, _, window, cx| {
                    let said = desk.kind.run.next_input();
                    desk.focus_after_step(window, cx);
                    desk.tell(said, cx);
                }))
        });
        let stuck = run.stuck_label().map(|label| {
            button("stuck", label).small().disabled(!self.is_open).on_click(cx.listener(|desk, _, window, cx| {
                let said = desk.kind.run.step(End::Stuck);
                // This button goes together with the marker.
                if !desk.kind.run.can_step() {
                    desk.focus_after_step(window, cx);
                }
                desk.moved(said, cx);
            }))
        });
        let skip = (self.kind.is_shown() && run.pace().is_some()).then(|| {
            button("skip", "Skip").small().ghost().glyph(Glyph::Skip).on_click(cx.listener(|desk, _, window, cx| {
                window.focus(&desk.kind.for_next, cx);
                desk.skip(cx);
            }))
        });
        let tidy = (!self.kind.is_tidy()).then(|| {
            button("tidy", "Tidy layout").small().ghost().on_click(cx.listener(|desk, _, window, cx| {
                window.focus(&desk.kind.for_next, cx);
                desk.kind.plan = Rc::default();
                desk.tell(Some("Laid out from the arrows."), cx);
            }))
        });
        [check, next, stuck, skip, tidy].into_iter().flatten().map(IntoElement::into_any_element).collect()
    }

    /// The inputs and how each of them went. After a check, a press shows one on the machine.
    fn inputs(&self, cx: &Context<Self>) -> Option<AnyElement> {
        let (run, of, tints) = (&self.kind.run, cx.colours(), Tints::new(cx));
        let lines = run.input_lines();
        let row = |(input, line): (usize, InputLine)| {
            let is_shown = run.shown_input() == Some(input);
            let label: SharedString = run.machine().inputs[input].label.clone().into();
            let (mark, said) = match line.is_right {
                Some(true) => (Some(("✓", tints.accent_words)), ", right"),
                Some(false) => (Some(("✗", tints.warn_words)), ", not right"),
                None => (None, ""),
            };
            let name = format!("{label}{said}: {}", line.words);
            let row = |row: gpui::Div| {
                row.flex()
                    .flex_wrap()
                    .items_baseline()
                    .gap_x(rem(0.42))
                    .w_full()
                    .py(rem(0.17))
                    .line_height(relative(1.5))
                    .children(mark.map(|(mark, colour)| {
                        div().w(rem(0.6)).font_weight(dress::BOLD).text_color(colour).child(mark)
                    }))
                    .child(
                        div()
                            .mono(0.6, cx)
                            .text_color(if is_shown { of.ink } else { of.ink_soft })
                            .when(is_shown && mark.is_some(), |label| label.underline())
                            .child(label),
                    )
                    .child(div().text_color(of.ink_soft).child(line.words))
            };
            let desk = cx.entity();
            let line = if mark.is_some() {
                base::Toggle::new(("input", input))
                    .accessibility_label(name)
                    .pressed(is_shown)
                    .on_change(move |_, _, _, cx| {
                        desk.update(cx, |desk, cx| {
                            desk.kind.run.show(input);
                            desk.show_steps(cx);
                        });
                    })
                    .w_full()
                    .cursor_pointer()
                    .hover(|style| style.bg(of.wash))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .child(row(div()))
                    .into_any_element()
            } else {
                named(("input", input), Role::ListItem, name).child(row(div())).into_any_element()
            };
            div().ui(0.646, cx).when(input > 0, |this| this.border_t_1().border_color(of.line_soft)).child(line)
        };
        (!lines.is_empty()).then(|| {
            let rows = lines.into_iter().enumerate().map(row);
            named("inputs", Role::List, "Inputs").flex().flex_col().children(rows).into_any_element()
        })
    }

    fn stage(&mut self, plan: &Rc<Plan>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let zoom = zoom(window);
        let plan = self.kind.shown(plan);
        let (run, aim, in_hand) = (Rc::new(self.kind.run.clone()), self.kind.aim(&plan), self.kind.in_hand(&plan));
        let events = (0..plan.canvas.shelf.len()).map(Thing::Event);
        let states = (0..plan.canvas.states.len()).map(Thing::State);
        let transitions = (0..plan.events.len()).map(Thing::Transition);
        let mut things: Vec<_> = events.chain(states).chain(transitions).collect();
        things.extend(run.can_step().then_some(Thing::Marker));
        // What is in the hand lies over everything else.
        let held = self.kind.held.as_ref().filter(|held| held.is_dragged()).map(|held| held.thing);
        things.sort_by_key(|thing| Some(*thing) == held);

        let runner = run.at().filter(|_| self.kind.is_shown()).map(|state| {
            let area = glide("runner", plan.marker(state), false, window, cx);
            place(area, zoom).child(picture(zoom, |pen| paint::marker(pen, true)))
        });
        let things: Vec<_> = things
            .into_iter()
            .filter_map(|thing| {
                let own = self.kind.standing_place(&plan, thing)?;
                let hand = in_hand.filter(|(held, _)| *held == thing).map(|(_, area)| area);
                let ghost = hand.map(|_| {
                    let ghost = piece(&run, &plan, thing, zoom);
                    place(own, zoom).opacity(0.3).child(ghost)
                });
                let area = hand.unwrap_or(own);
                let area =
                    if thing == Thing::Marker { glide("marker", area, held == Some(thing), window, cx) } else { area };
                Some([ghost.map(IntoElement::into_any_element), Some(self.control(&run, &plan, thing, area, zoom, cx))])
            })
            .flatten()
            .flatten()
            .collect();
        let line = self.kind.line().map(|line| {
            div()
                .absolute()
                .bottom(px(6.0 * zoom))
                .right(px(10.0 * zoom))
                .left(px(10.0 * zoom))
                .text_right()
                .ui(0.585, cx)
                .line_height(relative(1.3))
                .text_color(cx.colours().ink_soft)
                .child(words(line))
        });
        let below = picture(zoom, move |pen| {
            let paint = Paint::new(pen);
            paint::ground(pen, &run, &plan, aim.as_ref(), &paint);
        });
        div()
            .relative()
            .size_full()
            .child(self.watch(cx))
            .child(below)
            .children(things)
            .children(runner)
            .children(line)
            .into_any_element()
    }

    /// Something that can be taken in hand, or only looked at.
    fn control(
        &self,
        run: &Rc<MachineRun>,
        plan: &Rc<Plan>,
        thing: Thing,
        area: Area,
        zoom: f32,
        cx: &Context<Self>,
    ) -> AnyElement {
        let id: ElementId = match thing {
            Thing::State(state) => ("state", state).into(),
            Thing::Event(event) => ("event", event).into(),
            Thing::Transition(one) => ("transition", run.transitions()[one].id).into(),
            Thing::Marker => "marker".into(),
        };
        let corner = if matches!(thing, Thing::State(_)) { paint::CORNER } else { area.height / 2.0 };
        let is_dragged = self.kind.held.as_ref().is_some_and(|held| held.thing == thing && held.is_dragged());
        let is_pale = match thing {
            Thing::Transition(one) => self.kind.is_shown() && run.step_on(one).is_none() && !run.is_wrong(one),
            _ => false,
        };
        let focus = match thing {
            Thing::Event(event) => Some(&self.kind.for_events[event]),
            Thing::Marker => Some(&self.kind.for_marker),
            _ => None,
        };
        let length = |length: f32| px(length * zoom);
        self.thing(id, thing, cx)
            .when_some(focus, |this, focus| this.track_focus(focus))
            .absolute()
            .left(length(area.x))
            .top(length(area.y))
            .w(length(area.width))
            .h(length(area.height))
            .rounded(length(corner))
            .when(is_pale, |this| this.opacity(0.45))
            .when(is_dragged && thing != Thing::Marker, |this| this.raised(cx))
            .focus_visible(|style| style.focus_line(cx))
            .child(piece(run, plan, thing, zoom))
            .into_any_element()
    }
}

fn place(area: Area, zoom: f32) -> gpui::Div {
    let length = |length: f32| px(length * zoom);
    div().absolute().left(length(area.x)).top(length(area.y)).w(length(area.width)).h(length(area.height))
}

/// The picture of a thing, for a box of its size.
fn piece(run: &Rc<MachineRun>, plan: &Rc<Plan>, thing: Thing, zoom: f32) -> impl IntoElement + use<> {
    let (run, plan) = (run.clone(), plan.clone());
    picture(zoom, move |pen| {
        let paint = Paint::new(pen);
        match thing {
            Thing::State(state) => paint::state(pen, &run, &plan, state, &paint),
            Thing::Event(event) => paint::on_shelf(pen, &run, &plan, event, &paint),
            Thing::Transition(one) => paint::on_arrow(pen, &run, &plan, one, &paint),
            Thing::Marker => paint::marker(pen, false),
        }
    })
}
