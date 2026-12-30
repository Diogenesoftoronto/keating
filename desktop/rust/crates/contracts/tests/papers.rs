//! Holds what is kept about a learner and a paper to the calls recorded from
//! `web/src/keating/papers`.

use keating_cases::{gives, hold};
use keating_contracts::paper::{self, Mark, PaperQuestion, Place, Progress, SavedAs, SavedPassage};
use keating_contracts::passage_quote::Quote;
use serde::Deserialize;
use serde_json::Value;

fn progress(value: Value) -> Progress {
    Progress::read(value).expect("a record")
}

fn passage(value: &Value) -> SavedPassage {
    SavedPassage {
        quote: Quote::saved(&value["quote"]).unwrap(),
        section: value["section"].as_str().unwrap().to_owned(),
        kind: SavedAs::deserialize(&value["kind"]).unwrap(),
        answer: value["answer"].as_str().map(ToOwned::to_owned),
    }
}

#[test]
fn what_a_learner_has_done() {
    hold("paper-progress", |call, args, _| {
        if call == "emptyProgress" {
            let (key, keys, title): (String, Vec<String>, String) = (args.get(0), args.get(1), args.get(2));
            return gives(Progress::new(&key, &keys, &title, args.get(3)));
        }
        if call == "dueQuestions" {
            return gives(progress(args.get(1)).due(&args.get::<Vec<_>>(0), args.get(2)));
        }
        let mut record = progress(args.get(0));
        match call {
            "mergeProgress" => return gives(Progress::merged(record, progress(args.get(1)))),
            "summarise" => {
                return gives(record.summary(args.get(1), args.get::<Option<Vec<PaperQuestion>>>(2).as_deref()));
            }
            "withPlace" => record.set_place(&args.get::<Place>(1), args.get(2)),
            "withRead" => record.set_read(&args.get::<String>(1), args.get(2)),
            "withMark" => record.set_mark(&args.get::<String>(1), args.get::<Mark>(2)),
            "withPassage" => record.add_passage(&passage(&args.get(1)), args.get(2)),
            "withAnswer" => record.add_answer(&args.get(1), args.get(2), args.get(3), args.get(4)),
            _ => panic!("{call} is not written in Rust"),
        }
        gives(record)
    });
}

#[test]
fn which_questions_come_next() {
    hold("paper-practice", |call, args, _| {
        let questions = || args.get::<Vec<PaperQuestion>>(0);
        match call {
            "composeRound" => gives(progress(args.get(1)).round(
                &questions(),
                args.get(2),
                args.get::<Option<_>>(3).unwrap_or(paper::ROUND_SIZE),
            )),
            "byKind" => gives(progress(args.get(1)).by_kind(&questions(), args.get(2))),
            "originOf" => {
                gives(paper::origin_of(&args.get(0), &args.get::<Vec<_>>(1), args.get::<Option<_>>(2).as_ref()))
            }
            _ => panic!("{call} is not written in Rust"),
        }
    });
}

#[test]
fn places_and_replies() {
    hold("paper-reading", |call, args, _| {
        if call == "placeLabel" {
            return gives(paper::place_label(args.get(0), &args.get::<String>(1)));
        }
        let first = args.get::<String>(0);
        match call {
            "pageSource" => gives(paper::page_source(&first, args.get(1))),
            "pageOfSource" => gives(paper::page_of_source(&first, &args.get::<String>(1))),
            "questionIn" => gives(paper::question_in(&first)),
            "pageReferences" => gives(paper::page_references(&first, args.get(1))),
            _ => panic!("{call} is not written in Rust"),
        }
    });
}

/// The same paper in this app and in the Electron app.
#[test]
fn two_records_of_one_paper_become_one() {
    use keating_contracts::learning::{PAPERS, merge};
    let mut ours = Progress::new("arxiv:1", &[], "A paper", 10);
    ours.set_notes("Read twice.");
    let mut theirs = Progress::new("arxiv:1", &["doi:2".into()], "A paper", 5);
    theirs.set_read("1-abstract", 20);
    let merge::Merged::One(both) = merge::records(PAPERS, ours.value(), theirs.value()) else { panic!("not one") };
    let both = progress(both);
    assert!(both.has_read("1-abstract") && both.notes() == "Read twice." && both.is_of(&["doi:2".into()]));
    assert_eq!(merge::records(PAPERS, both.value(), theirs.value()), merge::Merged::Ours);
    let found = paper::record_of([ours.value().clone(), theirs.value().clone()], &["doi:2".into()]).unwrap();
    assert!(found.has_read("1-abstract") && found.notes().is_empty());
}
