//! Topics are filed under the same keys and shown with the same names as in the web app.

use keating_cases::{gives, hold};
use keating_contracts::topic;

#[test]
fn keys_and_names_of_topics() {
    hold("topic-slug", |call, args, _| match call {
        "topicSlug" => gives(topic::slug(&args.get::<String>(0))),
        "topicKey" => gives(topic::key(&args.get::<String>(0))),
        "topicTitle" => gives(topic::title(&args.get::<String>(0))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn a_name_that_someone_wrote_takes_the_place_of_a_key() {
    let labels = topic::labels(["bayes-rule", "Tides", "Bayes' Rule", "bayes rule", "tides", "潮汐"]);
    let names: Vec<_> = labels.iter().map(|(key, name)| (key.as_str(), *name)).collect();
    assert_eq!(names, [("bayes-rule", "Bayes' Rule"), ("tides", "Tides"), ("潮汐", "潮汐")]);
}
