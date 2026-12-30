//! Concept maps: one that can be drawn, one that cannot, and one in the middle of a text.

mod bench;

use bench::Bench;
use gpui::px;
use serde_json::{Value, json};

const TIDES: &str = r#"flowchart TD
    moon((Moon)) -->|pulls| water[(The sea)]
    sun((Sun)) -.->|pulls less| water
    water --> near[A bulge on the side of the Moon]
    water --> far[A bulge on the far side]
    subgraph turning [The Earth turns once a day]
        near --> high{High tide twice?}
        far --> high
    end
    high ==>|yes| coast([Six hours up, six hours down])
"#;

const IN_WORDS: &str = "Diagram: Moon to The sea: pulls. Sun to The sea: pulls less. The sea to A bulge on the side of the \
    Moon. The sea to A bulge on the far side. A bulge on the side of the Moon to High tide twice?. A bulge on the far \
    side to High tide twice?. High tide twice? to Six hours up, six hours down: yes. The Earth turns once a day.";

fn map(source: &str) -> Value {
    json!({ "type": "concept-map", "id": "map", "title": "Why there are two tides", "source": source })
}

#[test]
fn a_map_can_be_enlarged_moved_and_opened() {
    let mut bench = Bench::new(json!([map(TIDES)]), px(700.0));
    bench.expect(IN_WORDS);
    bench.photograph("activities-map");
    bench.click("Zoom in");
    bench.expect("125 %");
    // The keyboard does the same on the map itself.
    bench.click(IN_WORDS);
    for (key, share) in [("+", "150 %"), ("-", "125 %"), ("right", "125 %"), ("0", "100 %")] {
        bench.press(key);
        bench.expect(share);
    }
    bench.click("Expand diagram");
    bench.expect("Expanded diagram");
    bench.photograph("activities-map-expanded");
    bench.press("escape");
    assert!(!bench.has("Expanded diagram"));
}

#[test]
fn a_map_that_cannot_be_drawn_shows_its_source() {
    let mut bench = Bench::new(json!([map("pie title Water\n  \"Salt\" : 97\n  \"Fresh\" : 3")]), px(260.0));
    bench.expect("Keating cannot draw this kind of diagram here yet. This is its source.");
    assert!(!bench.has("Zoom in"));
    bench.photograph("activities-map-not-drawn");
}

#[test]
fn a_map_in_a_text_is_drawn_and_other_code_stays_code() {
    let text = "The pull comes from two sides:\n\n```mermaid\nflowchart LR\n  moon[Moon] --> sea[Sea]\n  \
        sun[Sun] --> sea\n```\n\nIn a program:\n\n```python\npull = moon + sun\n```\n\nThis one never ends:\n\n\
        ```mermaid\nflowchart LR\n  a --> b\n";
    let mut bench = Bench::new(json!([{ "type": "markdown", "id": "text", "markdown": text }]), px(520.0));
    bench.expect("Diagram: Moon to Sea. Sun to Sea.");
    assert!(!bench.has("Diagram: a to b."));
    bench.photograph("activities-map-in-a-text");
}
