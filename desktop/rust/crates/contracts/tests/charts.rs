//! Holds the reading of concept maps to what Mermaid reads, and their layout to what
//! a learner has to be able to rely on: nothing covers anything else, and every
//! arrow can be followed.

use keating_cases::{gives, hold};
use keating_contracts::document::{
    chart::{Area, Arrow, Chart, Direction, End, Group, Item, Layout, Line, Point, Route, Shape, Size, Tip, Words},
    diagram::{Component, Connection, Graph},
    plan::{PlanItem, StudyPlan},
};
use serde_json::{Value, json};

/// Numbers that look random and are the same every time.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self.0.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
        ((self.0 >> 33) % sides as u64) as usize
    }

    fn pick<T: Copy>(&mut self, from: &[T]) -> T {
        from[self.roll(from.len())]
    }
}

const DIRECTIONS: [Direction; 4] = [Direction::Down, Direction::Up, Direction::Right, Direction::Left];

fn any_chart(dice: &mut Dice) -> Chart {
    let words = |dice: &mut Dice| "word ".repeat(1 + dice.roll(5)) + if dice.roll(6) == 0 { "\nmore" } else { "" };
    let shapes = [
        Shape::Box,
        Shape::Box,
        Shape::Round,
        Shape::Pill,
        Shape::Circle,
        Shape::Diamond,
        Shape::Hexagon,
        Shape::Cylinder,
        Shape::Slanted,
        Shape::Note,
        Shape::Plain,
        Shape::Start,
        Shape::End,
        Shape::Bar,
    ];
    let count = dice.roll(6);
    let groups = (0..count).map(|place| Group {
        title: if dice.roll(5) == 0 { String::new() } else { words(dice) },
        parent: (place > 0 && dice.roll(2) == 0).then(|| dice.roll(place)),
        direction: (dice.roll(3) == 0).then(|| dice.pick(&DIRECTIONS)),
    });
    let groups: Vec<_> = groups.collect();
    let items = (0..1 + dice.roll(20)).map(|_| {
        let shape = dice.pick(&shapes);
        let label = if matches!(shape, Shape::Start | Shape::End | Shape::Bar) { String::new() } else { words(dice) };
        Item { group: (count > 0 && dice.roll(3) > 0).then(|| dice.roll(count)), ..Item::new(label, shape) }
    });
    let items: Vec<_> = items.collect();
    let arrows = (0..dice.roll(30)).map(|_| {
        let mut end = || {
            if count > 0 && dice.roll(8) == 0 {
                End::Group(dice.roll(count))
            } else {
                End::Item(dice.roll(items.len()))
            }
        };
        let (from, to) = (end(), end());
        let label = (dice.roll(3) == 0).then(|| words(dice));
        Arrow {
            length: 1 + dice.roll(6) / 4,
            line: dice.pick(&[Line::Plain, Line::Plain, Line::Dotted, Line::Hidden]),
            tail: dice.pick(&[Tip::None, Tip::None, Tip::Arrow]),
            ..Arrow::new(from, to, label)
        }
    });
    let arrows = arrows.collect();
    Chart { direction: dice.pick(&DIRECTIONS), arrows, items, groups }
}

fn measure(text: &str, _: Words) -> Size {
    let widest = text.lines().map(|line| line.chars().count()).max().unwrap_or_default();
    Size { width: widest as f32 * 7.5, height: text.lines().count() as f32 * 20.0 }
}

/// Points along an arrow, close enough to each other that nothing fits between them.
fn points(route: &Route) -> Vec<Point> {
    let mut points = vec![route.start];
    for [one, two, end] in &route.curves {
        let start = points[points.len() - 1];
        let steps = ((end.x - start.x).abs() + (end.y - start.y).abs()) as usize / 8 + 8;
        points.extend((1..=steps).map(|step| {
            let after = step as f32 / steps as f32;
            let before = 1.0 - after;
            let parts = [before.powi(3), 3.0 * before * before * after, 3.0 * before * after * after, after.powi(3)];
            let mean = |of: fn(&Point) -> f32| {
                [&start, one, two, end].iter().zip(parts).map(|(point, part)| of(point) * part).sum::<f32>()
            };
            Point { x: mean(|point| point.x), y: mean(|point| point.y) }
        }));
    }
    points
}

fn inner(area: Area, by: f32) -> Area {
    Area { x: area.x + by, y: area.y + by, width: area.width - 2.0 * by, height: area.height - 2.0 * by }
}

fn covers(one: Area, two: Area) -> bool {
    one.x < two.x + two.width && two.x < one.x + one.width && one.y < two.y + two.height && two.y < one.y + one.height
}

fn contains(one: Area, two: Area) -> bool {
    one.x <= two.x
        && one.y <= two.y
        && two.x + two.width <= one.x + one.width
        && two.y + two.height <= one.y + one.height
}

fn has(area: Area, point: Point) -> bool {
    area.x < point.x && point.x < area.x + area.width && area.y < point.y && point.y < area.y + area.height
}

/// Whether something stands in a group, or is that group.
fn is_in(chart: &Chart, mut end: End, group: usize) -> bool {
    loop {
        let parent = match end {
            End::Group(place) if place == group => return true,
            End::Group(place) => chart.groups[place].parent,
            End::Item(place) => chart.items[place].group,
        };
        let Some(parent) = parent else { return false };
        end = End::Group(parent);
    }
}

fn faults(chart: &Chart, layout: &Layout) -> Vec<String> {
    let mut faults = vec![];
    let mut fault = |is_wrong: bool, what: &dyn Fn() -> String| faults.extend(is_wrong.then(what));
    // A tenth of a point is nothing that can be seen.
    let slack = 0.1;
    let whole = inner(Area { x: 0.0, y: 0.0, width: layout.size.width, height: layout.size.height }, -slack);
    let labels: Vec<_> = layout.arrows.iter().map(|route| route.label).collect();
    let solid: Vec<(String, Area)> = (layout.items.iter().enumerate().map(|(at, area)| (format!("item {at}"), *area)))
        .chain(labels.iter().enumerate().filter_map(|(at, area)| area.map(|area| (format!("label {at}"), area))))
        .chain(layout.groups.iter().enumerate().map(|(at, (_, title))| (format!("title {at}"), *title)))
        .filter(|(_, area)| area.width > 0.0)
        .map(|(name, area)| (name, inner(area, slack)))
        .collect();
    for (at, (name, area)) in solid.iter().enumerate() {
        fault(!contains(whole, *area), &|| format!("{name} is outside"));
        for (other, other_area) in &solid[..at] {
            fault(covers(*area, *other_area), &|| format!("{name} covers {other}"));
        }
    }
    let ends = (0..chart.items.len()).map(End::Item).chain((0..chart.groups.len()).map(End::Group));
    for end in ends {
        let area = match end {
            End::Item(at) => layout.items[at],
            End::Group(at) => layout.groups[at].0,
        };
        for (group, (frame, title)) in layout.groups.iter().enumerate().filter(|(group, _)| End::Group(*group) != end) {
            let is_member = is_in(chart, end, group);
            fault(is_member && !contains(*frame, inner(area, slack)), &|| {
                format!("{end:?} is not in the frame {group}")
            });
            let holds = matches!(end, End::Group(place) if is_in(chart, End::Group(group), place));
            fault(!is_member && !holds && covers(*frame, inner(area, slack)), &|| {
                format!("{end:?} covers the frame {group}")
            });
            fault(!contains(*frame, inner(*title, slack)), &|| format!("title {group} is not in its frame"));
        }
    }
    for (at, (arrow, route)) in chart.arrows.iter().zip(&layout.arrows).enumerate() {
        let points = points(route);
        for point in &points {
            fault(!has(inner(whole, -1.0), *point), &|| format!("arrow {at} leaves the map at {point:?}"));
            for (place, area) in layout.items.iter().enumerate() {
                let is_end = [arrow.from, arrow.to].contains(&End::Item(place));
                fault(!is_end && has(inner(*area, slack), *point), &|| format!("arrow {at} crosses item {place}"));
            }
            for (other, label) in labels.iter().enumerate().filter(|(other, _)| *other != at) {
                let is_on = label.is_some_and(|label| has(inner(label, slack), *point));
                fault(is_on, &|| format!("arrow {at} crosses the label of {other}"));
            }
            for (group, (frame, title)) in layout.groups.iter().enumerate() {
                fault(has(inner(*title, slack), *point), &|| format!("arrow {at} crosses the title {group}"));
                let is_foreign = ![arrow.from, arrow.to].iter().any(|end| is_in(chart, *end, group));
                fault(is_foreign && has(inner(*frame, slack), *point), &|| {
                    format!("arrow {at} crosses the frame {group}")
                });
            }
        }
        for (end, point, heading) in
            [(arrow.from, route.start, route.tail_heading()), (arrow.to, points[points.len() - 1], route.heading())]
        {
            let area = match end {
                End::Item(place) => layout.items[place],
                End::Group(place) => layout.groups[place].0,
            };
            fault(!has(inner(area, -slack), point), &|| {
                format!("arrow {at} misses {end:?}: {point:?} is not at {area:?}")
            });
            // The next step in the direction of the tip goes into the thing, or out of the frame it starts in.
            let length = heading.x.hypot(heading.y);
            fault((length - 1.0).abs() > 0.01, &|| format!("arrow {at} has no heading at {end:?}"));
        }
        let is_through = route.label.is_none_or(|label| points.iter().any(|point| has(inner(label, -14.0), *point)));
        fault(!is_through, &|| format!("arrow {at} is not at its label"));
        fault(arrow.label.is_some() != route.label.is_some() && arrow.line != Line::Hidden, &|| {
            format!("arrow {at} lost its label")
        });
    }
    faults.dedup();
    faults
}

#[test]
fn nothing_covers_anything_else() {
    for seed in 0..300 {
        let chart = any_chart(&mut Dice(seed));
        let layout = chart.layout(20.0, measure);
        assert_eq!(faults(&chart, &layout), [""; 0], "map {seed}");
        assert_eq!(chart.layout(20.0, measure), layout, "map {seed} is not the same twice");
    }
}

/// A map as `desktop/test/support/charts.ts` shows it.
fn view(chart: &Chart) -> Value {
    let around = |mut group: Option<usize>| {
        let mut titles = vec![];
        while let Some(place) = group {
            titles.push(chart.groups[place].title.as_str());
            group = chart.groups[place].parent;
        }
        titles
    };
    let end = |end: End| match end {
        End::Item(place) => json!(place),
        End::Group(place) => json!(chart.groups[place].title),
    };
    let items = chart.items.iter().map(|item| json!([item.label, item.shape, around(item.group)]));
    let arrows = chart.arrows.iter().map(|arrow| {
        json!([end(arrow.from), end(arrow.to), arrow.label, arrow.line, arrow.tail, arrow.head, arrow.length])
    });
    let mut groups: Vec<_> = chart.groups.iter().collect();
    groups.sort_by_key(|group| &group.title);
    let groups = groups.iter().map(|group| json!([group.title, around(group.parent), group.direction]));
    json!({
        "direction": chart.direction,
        "items": items.collect::<Vec<_>>(),
        "arrows": arrows.collect::<Vec<_>>(),
        "groups": groups.collect::<Vec<_>>(),
    })
}

#[test]
fn maps_read_as_mermaid_reads_them() {
    hold("concept-map", |_, args, _| gives(Chart::read(&args.get::<String>(0)).ok().as_ref().map(view)));
}

fn sentences(source: &str) -> Vec<String> {
    Chart::read(source).unwrap().sentences()
}

#[test]
fn what_tutors_often_write_is_read_too() {
    // Mermaid refuses all of these.
    assert_eq!(sentences("flowchart TD\nA[f(x) = 2x] -> B[P(A|B)]"), ["f(x) = 2x to P(A|B)"]);
    assert_eq!(sentences("graph LR\nA [One] --> B (Two)"), ["One to Two"]);
    assert_eq!(sentences("```mermaid\nflowchart\nA -->|by hand (slow)| B\n```"), ["A to B: by hand (slow)"]);
    assert_eq!(sentences("flowchart LR\nend --> class"), ["end to class"]);
}

#[test]
fn a_map_can_be_read_aloud() {
    let source = "stateDiagram-v2\n[*] --> Idle\nIdle --> Busy : start\nBusy --> [*]\nstate Alone";
    assert_eq!(sentences(source), ["Start to Idle", "Idle to Busy: start", "Busy to End", "Alone"]);
    let source = "flowchart LR\nsubgraph g [All of it]\nA[\"One<br>two\"]\nend\nA <--> B\nB --- C\nB ~~~ D\ng --> D\nE";
    let expected = ["One two to B and back", "B and C", "All of it to D", "E"];
    assert_eq!(sentences(source), expected);
}

#[test]
fn a_map_that_cannot_be_drawn_says_why() {
    let problem = |source: &str| Chart::read(source).unwrap_err().to_string();
    let source = "flowchart TD\n%% a remark\nA --> B\nB --> [";
    let again = "This is its source. Ask for the map again to get a new one.";
    assert_eq!(problem(source), format!("Keating cannot read line 4 of this map. {again}"));
    assert_eq!(problem("```mermaid\nmindmap\n```"), "This map has nothing in it. Ask for it again to get a new one.");
    let kind = "Keating cannot draw this kind of diagram here yet. This is its source.";
    assert_eq!(problem("pie\n\"a\": 3"), kind);
    let large = "This map is too large to draw. This is its source. Ask for a smaller part of it.";
    let many: String = (0..400).map(|place| format!("n{place}\n")).collect();
    assert_eq!(problem(&format!("flowchart TD\n{many}")), large);
    let many: String = (0..400).map(|place| format!("A --> B\nB --> A{place}\n")).collect();
    assert_eq!(problem(&format!("flowchart TD\n{many}")), large);
    assert_eq!(problem(&format!("flowchart TD\nA[{}]", "a".repeat(60_000))), large);
}

#[test]
fn frames_are_drawn_from_the_outside() {
    let source = "flowchart TD\nsubgraph a\nA\nend\nsubgraph b\nsubgraph c\nB\nend\na\nend";
    let chart = Chart::read(source).unwrap();
    let names: Vec<_> = chart.frames().iter().map(|place| chart.groups[*place].title.as_str()).collect();
    assert_eq!(names, ["b", "a", "c"]);
}

#[test]
fn a_learners_diagram_is_the_map_that_the_web_app_draws() {
    let component = |id: &str, label: &str| Component { id: id.into(), label: label.into(), kind: "Service".into() };
    let connection = |from: &str, to: &str, label: Option<&str>| Connection {
        id: format!("{from}-{to}"),
        from: from.into(),
        to: to.into(),
        label: label.map(str::to_owned),
    };
    let graph = Graph {
        components: vec![component("ui", "Chat \"view\""), component("db", "Notes [saved]"), component("x", "Alone")],
        connections: vec![connection("ui", "db", Some("reads | writes")), connection("db", "ui", None)],
    };
    assert_eq!(Chart::from(&graph), Chart::read(&graph.mermaid()).unwrap());
}

#[test]
fn a_plan_shows_what_has_to_come_first() {
    let item = |id: &str, depends_on: &[&str], children: Vec<PlanItem>| PlanItem {
        id: id.into(),
        title: format!("Do {id}"),
        detail: None,
        depends_on: depends_on.iter().map(|id| (*id).to_owned()).collect(),
        estimated_minutes: None,
        outcomes: vec![],
        status: None,
        children,
    };
    let plan = |items: Vec<PlanItem>| StudyPlan {
        id: "plan".into(),
        title: None,
        overview: None,
        items,
        related_plans: vec![],
        resource: None,
    };
    let items =
        vec![item("a", &[], vec![item("b", &["a"], vec![])]), item("c", &["a", "b"], vec![]), item("d", &[], vec![])];
    let map = plan(items).dependencies().unwrap();
    assert_eq!(map.sentences(), ["Do a to Do b", "Do a to Do c", "Do b to Do c"]);
    assert_eq!((map.direction, map.items.len()), (Direction::Right, 3), "without what stands alone");
    assert_eq!(plan(vec![item("a", &[], vec![])]).dependencies(), None);
}
