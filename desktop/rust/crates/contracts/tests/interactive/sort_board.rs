use std::{collections::BTreeMap, iter, sync::Arc};

use keating_cases::{gives, hold};
use keating_contracts::interactive::sort_board::{Layout, Place, SortBoard, SortRun};
use serde_json::{Map, Value, json};

use crate::{accepted, changes_in};

struct Game {
    run: SortRun,
    /// How the board was when the learner shared it. Nothing is shared twice.
    shared_run: Option<SortRun>,
    items: Vec<String>,
    zones: Vec<String>,
    said: String,
    shared: Value,
}

fn ids(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap().to_owned()).collect()
}

impl Game {
    fn new(config: &Map<String, Value>) -> Self {
        let board = SortBoard::read(config).expect("these settings can be read");
        let (items, zones) = match board.layout {
            Layout::Line { .. } | Layout::Loop { .. } => (ids(&config["steps"]), vec!["track".to_owned()]),
            Layout::Groups => (ids(&config["items"]), ids(&config["bins"])),
            Layout::Picture { .. } => (ids(&config["parts"]), ids(&config["parts"])),
        };
        let run = SortRun::new(Arc::new(board));
        Self { run, shared_run: None, items, zones, said: String::new(), shared: Value::Null }
    }

    fn step(&mut self, step: &Value) {
        self.shared = Value::Null;
        let run = &mut self.run;
        let item = |id: &Value| self.items.iter().position(|item| id == item).unwrap();
        let said = match step {
            Value::Array(step) => {
                let at = step[2].as_u64().unwrap() as usize;
                let zone = self.zones.iter().position(|zone| step[1] == *zone);
                let is_there = matches!(run.place(item(&step[0])), Place::Zone { zone: now, .. } if Some(now) == zone);
                // Inside a group the web app was not asked to move an item: it then names another one.
                let is_left_out = is_there && matches!(run.board().layout, Layout::Groups);
                let place = zone.map_or(Place::Tray, |zone| Place::Zone { zone, at });
                if is_left_out { None } else { run.put(item(&step[0]), place) }
            }
            Value::Object(step) => run.doubt(item(&step["doubt"])),
            step => match step.as_str().unwrap() {
                "Undo" => run.undo(),
                "Check" => run.check(),
                "Retry" => run.retry(),
                "Start over" => run.restart(),
                "Share" if self.shared_run.as_ref() == Some(run) => None,
                "Share" => run.share().map(|share| {
                    self.shared_run = Some(run.clone());
                    self.shared = json!(share);
                    "Shared with Keating.".to_owned()
                }),
                step => panic!("there is no button {step}"),
            },
        };
        self.said = said.unwrap_or(std::mem::take(&mut self.said));
    }

    fn look(&self) -> Value {
        let Self { run, items, .. } = self;
        let ids = |list: &[usize]| list.iter().map(|item| items[*item].clone()).collect::<Vec<_>>();
        let every = 0..items.len();
        let zones = self.zones.iter().enumerate();
        let buttons = [
            run.can_check().then(|| run.check_label()),
            run.retry_label(),
            run.can_undo().then(|| "Undo".to_owned()),
            run.has_begun().then(|| "Start over".to_owned()),
        ];
        let misses = run.misses().into_iter().map(|miss| {
            let remark = miss.verdict.remark().map_or_else(String::new, |remark| format!(" · {remark}"));
            format!("{}{remark}{}", run.board().items[miss.item].label, miss.words)
        });
        json!({
            "count": run.count(),
            "hint": run.hint(),
            "said": self.said,
            "zones": zones.map(|(zone, name)| (name.clone(), ids(run.zone(zone)))).collect::<BTreeMap<_, _>>(),
            "unsure": ids(&every.clone().filter(|item| run.is_unsure(*item)).collect::<Vec<_>>()),
            "names": every.map(|item| run.name(item)).collect::<Vec<_>>(),
            "buttons": buttons.into_iter().flatten().collect::<Vec<_>>(),
            "misses": misses.collect::<Vec<_>>(),
            "shared": self.shared,
        })
    }

    fn places(&self, item: usize) -> String {
        let place = |place: &Place| match place {
            Place::Tray => "tray".to_owned(),
            Place::Zone { zone, at } => format!("{} {at}", self.zones[*zone]),
        };
        self.run.places(item).iter().map(place).collect::<Vec<_>>().join(", ")
    }
}

fn played(config: &Map<String, Value>, steps: &[Value]) -> Value {
    let mut game = Game::new(config);
    let first = game.look();
    let looks = steps.iter().map(|step| {
        game.step(step);
        game.look()
    });
    let looks = changes_in(iter::once(first).chain(looks));
    json!({"looks": looks, "places": (0..game.items.len()).map(|item| game.places(item)).collect::<Vec<_>>()})
}

#[test]
fn a_board_is_played_like_on_the_web() {
    hold("sort-board", |call, args, _| match call {
        "accepted" => gives(accepted(args, SortBoard::read)),
        "played" => {
            let (config, games) = (args.get::<Map<String, Value>>(0), args.get::<Vec<Vec<Value>>>(1));
            gives(games.iter().map(|steps| played(&config, steps)).collect::<Vec<_>>())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
