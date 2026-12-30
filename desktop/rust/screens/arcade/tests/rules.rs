//! Holds the games to sessions that were recorded from the web app, move by move, and the arcade to what it says and
//! records around them.

use std::{collections::HashMap, rc::Rc, sync::LazyLock};

use keating_cases::{Answer, contract, gives, hold};
use keating_screen_arcade::rules::{
    bookmoth::{self, Bookmoth, Tool},
    catalog::{ACTIVITIES, Fit, GAMES, fit},
    content::{Content, Skill, Source, statement_key, text_key},
    deck,
    marks::{line_gap, proof_marks},
    misprint::{self, Mark, Misprint, Sheet},
    recommend::{Feed, Situation, recommend},
    record,
    rng::Rng,
    session::{GameId, Hud, Summary},
    trace::{self, Trace},
};
use serde::Deserialize;
use serde_json::{Value, json};

static LESSONS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    ["arcade-demos.json", "arcade-lessons.json"]
        .iter()
        .flat_map(|file| contract(file).as_array().unwrap().clone())
        .collect()
});

fn lesson(id: &str) -> Rc<Content> {
    let lesson = LESSONS.iter().find(|lesson| lesson["id"] == id).unwrap_or_else(|| panic!("there is no lesson {id}"));
    Rc::new(Content::read(lesson).unwrap())
}

#[derive(Deserialize)]
struct Play {
    on: String,
    seed: u32,
    level: u8,
    #[serde(default)]
    timed: bool,
    skill: f64,
    player: u32,
    quits: Option<usize>,
}

fn at(value: f64) -> i64 {
    (value * 1000.0 + 0.5).floor() as i64
}

/// Plays to the end, and writes a line for every move: what could be seen after it.
fn session<G>(
    game: &mut G,
    play: &Play,
    is_done: impl Fn(&G) -> bool,
    act: impl Fn(&mut G, &mut Rng, f64),
    seen: impl Fn(&G) -> Value,
) -> (Vec<String>, bool) {
    let mut dice = Rng::new(play.player);
    let mut moves = vec![seen(game).to_string()];
    while !is_done(game) && moves.len() <= play.quits.unwrap_or(500) {
        act(game, &mut dice, play.skill);
        moves.push(seen(game).to_string());
    }
    (moves, !is_done(game))
}

fn answer(moves: Vec<String>, hud: Hud, summary: Summary) -> Value {
    json!({ "moves": moves, "hud": hud, "summary": summary })
}

fn play_trace(play: &Play) -> Value {
    let mut game = Trace::new(lesson(&play.on), play.seed, play.level, play.timed).unwrap();
    let act = |game: &mut Trace, dice: &mut Rng, skill: f64| {
        if game.phase != trace::Phase::Play {
            game.go_on();
        } else if dice.unit() < 0.35 {
            let ms = (dice.unit() * 1500.0).floor() + 100.0;
            game.advance(ms);
        } else {
            let right = game.circuit.nodes.iter().position(|node| node.step == Some(game.wired.len())).unwrap();
            let node = if dice.unit() < skill { right } else { dice.below(game.circuit.nodes.len()) };
            game.pick(node);
        }
    };
    let seen = |game: &Trace| {
        let events: Vec<_> = game.events.iter().map(|event| json!(event)).collect();
        let circuit = &game.circuit;
        let is_dealt = events.iter().any(|event| event["type"] == "deal" || event["type"] == "start");
        let dealt = || {
            let mut dealt = vec![json!(circuit.prompt())];
            dealt.extend(circuit.nodes.iter().enumerate().map(|(at, node)| json!([circuit.text_of(at), node.step])));
            dealt.extend([json!(at(circuit.lead_ms)), json!(at(circuit.hop_ms))]);
            Value::from(dealt)
        };
        json!([
            game.phase,
            if game.lamp == trace::Phase::Play { json!("off") } else { json!(game.lamp) },
            game.wired,
            game.tried,
            game.hint,
            at(game.wait_ms),
            at(game.pulse),
            game.fuses,
            game.score,
            game.combo,
            game.difficulty.level,
            game.follows(),
            events.iter().map(|event| event.as_object().unwrap().values().cloned().collect()).collect::<Vec<Value>>(),
            if is_dealt { dealt() } else { 0.into() },
        ])
    };
    let (moves, quits) = session(&mut game, play, |game| game.phase == trace::Phase::Done, act, seen);
    answer(moves, game.hud(), game.summary(quits))
}

fn play_misprint(play: &Play) -> Value {
    use misprint::{Event, Phase};
    let mut game = Misprint::new(lesson(&play.on), play.seed, play.level, play.timed).unwrap();
    let act = |game: &mut Misprint, dice: &mut Rng, skill: f64| {
        if matches!(game.phase, Phase::Rest | Phase::Proved) {
            game.go_on();
        } else if dice.unit() < 0.3 {
            let ms = (dice.unit() * 2500.0).floor() + 100.0;
            game.advance(ms);
        } else if let Some(proof) = game.proof.as_ref().filter(|_| game.phase == Phase::Proof) {
            let line = if dice.unit() < skill { proof.wrong } else { dice.below(proof.lines.len()) };
            game.mark(line);
        } else {
            let wrong = game.paper.iter().find(|line| line.is_misprint && line.mark == Mark::Open).map(|line| line.key);
            if dice.unit() >= skill && !game.paper.is_empty() {
                let key = game.paper[dice.below(game.paper.len())].key;
                game.strike(key);
            } else if let Some(key) = wrong {
                game.strike(key);
            } else {
                game.feed();
            }
        }
    };
    let event = |game: &Misprint, event: &Event| match event {
        Event::Start => json!(["start"]),
        Event::Sheet(Sheet::Edition { lines, late }) => json!(["sheet", "edition", lines, late]),
        Event::Sheet(Sheet::Proof) => json!(["sheet", "proof"]),
        Event::Feed => json!(["feed"]),
        Event::Print { key } => {
            json!(["print", key, game.paper.iter().find(|line| line.key == *key).map(|line| &line.text)])
        }
        Event::Strike { key, combo, points } => json!(["strike", key, combo, points]),
        Event::Stet { key, ink } => json!(["stet", key, ink]),
        Event::Slip { line, ink } => json!(["slip", line.key, ink]),
        Event::Pass { line } => json!(["pass", line.key]),
        Event::Found { combo, points } => json!(["found", combo, points]),
        Event::WrongLine { line, ink } => json!(["wrongline", line, ink]),
        Event::Shown { ink } => json!(["shown", ink]),
        Event::Ink { ink } => json!(["ink", ink]),
        Event::Warning => json!(["warning"]),
        Event::Won => json!(["won"]),
        Event::Lost => json!(["lost"]),
    };
    let seen = |game: &Misprint| {
        let proof = game.proof.as_ref().filter(|_| game.tried.is_empty() && game.proof_ms == 0.0);
        let proof = proof.map(|proof| {
            let lines: Vec<_> = proof.lines.iter().map(|line| json!([line.lead, line.text])).collect();
            json!([proof.prompt, lines, proof.wrong, proof.fix, at(proof.budget_ms)])
        });
        json!([
            game.phase,
            game.index,
            game.left,
            game.paper.iter().map(|line| json!([line.key, line.age, line.mark, line.is_misprint])).collect::<Vec<_>>(),
            at(game.feed_ms),
            at(game.wait_ms),
            game.tried,
            at(game.proof_ms),
            game.ink,
            game.caught,
            game.missed,
            game.score,
            game.combo,
            game.difficulty.level,
            game.events.iter().map(|one| event(game, one)).collect::<Vec<_>>(),
            proof.unwrap_or(0.into()),
        ])
    };
    let (moves, quits) = session(&mut game, play, |game| game.phase == Phase::Done, act, seen);
    answer(moves, game.hud(), game.summary(quits))
}

fn play_bookmoth(play: &Play) -> Value {
    use bookmoth::Event;
    let mut game = Bookmoth::new(lesson(&play.on), play.seed, play.level).unwrap();
    let act = |game: &mut Bookmoth, dice: &mut Rng, skill: f64| {
        let what = dice.unit();
        if what < 0.12 {
            game.call();
        } else if what < 0.25 {
            game.use_tool(Tool::ALL[dice.below(3)]);
        } else if dice.unit() >= skill {
            let slip = game.hand[dice.below(game.hand.len())].key;
            game.play(slip, game.bites[dice.below(game.bites.len())].key);
        } else {
            let bite = game.bites.iter().min_by_key(|bite| bite.lands).unwrap();
            let answer = text_key(&game.card(bite).answer);
            let (bite, slip) =
                (bite.key, game.hand.iter().find(|slip| text_key(&slip.text) == answer).map(|slip| slip.key));
            match slip {
                Some(slip) => game.play(slip, bite),
                None => game.call(),
            };
        }
    };
    let event = |event: &Event| match event {
        Event::Start => json!(["start"]),
        Event::Bite { key } => json!(["bite", key]),
        Event::Sure(on) => json!(["sure", on]),
        Event::Mend { bite, slip, dust, combo, points, sure } => {
            json!(["mend", bite.key, slip.key, dust, combo, points, sure])
        }
        Event::Chew { bite, slip, sure } => json!(["chew", bite, slip.key, sure]),
        Event::Land { bite, pages } => json!(["land", bite.key, pages]),
        Event::Daze => json!(["daze"]),
        Event::Mood(mood) => json!(["mood", mood]),
        Event::Tool { tool, slips } => json!(["tool", tool, slips]),
        Event::Warning => json!(["warning"]),
        Event::Won => json!(["won"]),
        Event::Lost => json!(["lost"]),
    };
    let seen = |game: &Bookmoth| {
        let bite = |bite: &bookmoth::Bite| {
            json!([bite.key, game.card(bite).item_id, bite.size, bite.lands, bite.tried, bite.is_again])
        };
        json!([
            if game.is_done { "done" } else { "play" },
            game.bites.iter().map(bite).collect::<Vec<_>>(),
            game.hand.iter().map(|slip| json!([slip.key, slip.text])).collect::<Vec<_>>(),
            game.pages,
            game.dust,
            game.mood,
            game.sparks,
            game.sure,
            game.eaten.len(),
            game.turn,
            game.score,
            game.combo,
            game.difficulty.level,
            game.events.iter().map(event).collect::<Vec<_>>(),
        ])
    };
    let (moves, quits) = session(&mut game, play, |game| game.is_done, act, seen);
    answer(moves, game.hud(), game.summary(1234.5, quits))
}

/// The first move that differs says more than two whole sessions.
fn first_difference(play: &Play, call: &str, found: Value) -> Answer {
    static RECORDED: LazyLock<Value> = LazyLock::new(|| contract("rules/arcade.json"));
    let is_it = |case: &&Value| {
        case["call"] == call && case["args"][0]["seed"] == play.seed && case["args"][0]["player"] == play.player
    };
    let case = RECORDED["cases"].as_array().unwrap().iter().find(is_it).unwrap();
    let expected = case["result"]["moves"].as_array().unwrap();
    for (at, (found, expected)) in found["moves"].as_array().unwrap().iter().zip(expected).enumerate() {
        if found != expected {
            return Err(format!("move {at} was {found}, not {expected}"));
        }
    }
    gives(found)
}

fn fits(content: Option<&Content>) -> Value {
    let one = |id| {
        let Fit { is_ready, count, has, needs } = fit(id, content);
        json!({ "ready": is_ready, "count": count, "has": has, "needs": needs })
    };
    GameId::ALL.map(one).to_vec().into()
}

fn catalog() -> Value {
    let game = |game: &keating_screen_arcade::rules::catalog::Info| {
        json!({
            "id": game.id, "name": game.name, "play": game.play, "trains": game.trains, "minutes": game.minutes,
            "rules": game.rules, "feed": game.feed,
        })
    };
    let activity = |one: &keating_screen_arcade::rules::catalog::Activity| json!({ "name": one.name, "play": one.play, "minutes": one.minutes, "ask": one.ask });
    let skills = [Skill::Recall, Skill::Ordering, Skill::Discrimination, Skill::Transfer];
    let labels: HashMap<_, _> = skills.map(|skill| (json!(skill).as_str().unwrap().to_owned(), skill.label())).into();
    json!([GAMES.iter().map(game).collect::<Vec<_>>(), ACTIVITIES.iter().map(activity).collect::<Vec<_>>(), labels])
}

#[test]
fn the_games_play_as_they_do_on_the_web() {
    hold("arcade", |call, args, _| match call {
        "trace" | "misprint" | "bookmoth" => {
            let play: Play = args.get(0);
            let found = match call {
                "trace" => play_trace(&play),
                "misprint" => play_misprint(&play),
                _ => play_bookmoth(&play),
            };
            first_difference(&play, call, found)
        }
        "prints" => gives(misprint::prints(&lesson(&args.get::<String>(0)))),
        "cards" => gives(bookmoth::cards(&lesson(&args.get::<String>(0)))),
        "fits" => gives(fits(args.get::<Option<String>>(0).map(|on| lesson(&on)).as_deref())),
        "catalog" => gives(catalog()),
        "fromDeck" => gives(deck::content(&args.get(0), args.get(1))),
        "deals" => {
            let (mut rng, count) = (Rng::of_round(args.get(0), args.get(1)), args.get::<usize>(2));
            let items: Vec<_> = (0..count).collect();
            gives((rng.shuffled(&items), rng.scrambled(&items), rng.below(count)))
        }
        "keys" => gives(
            args.get::<Vec<String>>(0).iter().map(|words| [text_key(words), statement_key(words)]).collect::<Vec<_>>(),
        ),
        "marks" => {
            let (printed, right): (String, String) = (args.get(0), args.get(1));
            gives((proof_marks(&printed, &right), line_gap(&printed, &right)))
        }
        "labels" => gives(args.get::<Vec<Source>>(0).iter().map(Source::label).collect::<Vec<_>>()),
        "recommends" => {
            let situation: Value = args.get(0);
            let on = situation["lesson"].as_str().map(lesson);
            let due = situation["due"][0].as_str().map(lesson);
            let pick = recommend(&Situation {
                lesson: on.as_deref(),
                due: due.as_deref().map(|due| (due, situation["due"][1].as_u64().unwrap() as usize)),
                mastery: &serde_json::from_value(situation["mastery"].clone()).unwrap(),
                memory: &serde_json::from_value(situation["memory"].clone()).unwrap(),
                now: situation["now"].as_i64().unwrap(),
            });
            gives(pick.map(|pick| {
                let feed = if pick.feed == Feed::Due { "due" } else { "lesson" };
                json!({ "game": pick.game, "feed": feed, "reason": pick.reason })
            }))
        }
        "leaves" => {
            let (summary, on, session): (Summary, String, Option<String>) = (args.get(0), args.get(1), args.get(2));
            let (due, on): (Vec<String>, _) = (args.get(3), lesson(&on));
            let (label, detail) = summary.rank();
            let (cogs, sparks) = record::reward(&summary);
            gives(json!({
                "rows": record::check_rows(&summary, &on, session.as_deref(), "2027-01-15"),
                "ratings": record::card_ratings(&summary, &on, |deck, card| due.contains(&format!("{deck}:{card}"))),
                "cards": record::miss_cards(&summary, &on),
                "slug": record::miss_deck_slug(&summary.topic),
                "drafts": summary.checks.iter().map(|check| record::miss_draft(check, "Trace")).collect::<Vec<_>>(),
                "together": record::misses_draft(&summary, "Misprint"),
                "rank": { "label": label, "detail": detail },
                "reward": { "used": 0, "cogs": cogs, "sparks": sparks },
            }))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
