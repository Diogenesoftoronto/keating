//! What a learner wrote themselves in a message, and what a remark like "I'm
//! lost" says. The Rust version of `shared/learner-words.ts` and
//! `shared/pedagogy/learner-turn-signal.ts`.

use std::{ops::Range, sync::LazyLock};

use regex::Regex;

use crate::{
    attachment_text::text_outside,
    message::{Message, Role},
    passage_quote::QuotedTurn,
    text::{collapse, cut, length, trim},
};

/// A message that the app wrote for the learner: the answers of a card, a
/// finished quiz. It repeats questions and keys, and is no word of theirs.
static REPORTS: LazyLock<[Regex; 6]> = LazyLock::new(|| {
    [
        r"^[\s\u{feff}]*<keating-learner-response\b",
        r"(?s)^I finished the quiz\b.*<keating-quiz-result json=",
        r"^I finished the quiz on [^\n]*\. Score: [0-9][^\n]* guide what to study next\.\s*$",
        r"^(?:I'm submitting my work on the interactive assignment|I finished the interactive exercise|Here is what I found in the interactive page) “[^\n]*”\.\n\nResult: ",
        r"^I finished the [^\n]* quiz: [0-9]+/[0-9]+ correct \([0-9]+% with partial credit\)\.",
        r"(?s)^Here are my answers(?: about [^\n]*)?:\n\n- .*\n\nUse these to pitch the next step at the right level\.\s*$",
    ]
    .map(|pattern| Regex::new(pattern).expect("the pattern is right"))
});

/// The parts of a text that the learner wrote: not attached files, not quoted
/// passages, not a report of the app. As ranges of bytes.
pub fn own_words(text: &str) -> Vec<Range<usize>> {
    let is_file = text
        .strip_prefix("[file: ")
        .and_then(|rest| rest.split_once('\n'))
        .is_some_and(|(name, _)| name.ends_with(']'));
    if is_file || REPORTS.iter().any(|report| report.is_match(text)) {
        return Vec::new();
    }
    if text.contains("<!-- keating-quotes") {
        return QuotedTurn::own_words(text);
    }
    text_outside(text)
}

/// The learner's own words in a saved message. Nothing for a message of
/// someone else, or for one that another person's work was imported with.
pub fn of_message(message: &Message) -> String {
    let fork = message.get("keatingPrivateFork");
    let is_imported = fork["version"] == 1 && fork["kind"] == "imported-context";
    if message.role() != Role::User || is_imported {
        return String::new();
    }
    let words = message.texts().flat_map(|text| own_words(text).into_iter().map(move |range| trim(&text[range])));
    words.collect::<Vec<_>>().join("\n")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Signal {
    ThumbsUp,
    ThumbsDown,
    Confused,
}

/// What a remark says about the last answer, when it says something.
pub fn signal(text: &str) -> Option<Signal> {
    static SIGNALS: LazyLock<[(Signal, Regex); 3]> = LazyLock::new(|| {
        [
            (Signal::ThumbsDown, "wrong|incorrect|not helpful|bad explanation|no,? that's not|still wrong"),
            (
                Signal::Confused,
                "confused|lost|stuck|unclear|not sure|don't understand|dont understand|doesn't make sense|doesnt make \
                 sense|can you explain|what do you mean|why is|how does",
            ),
            (Signal::ThumbsUp, "got it|makes sense|i understand|that helps|clear now|yes exactly|correct"),
        ]
        // Only ASCII letters make a word here, as in the web app.
        .map(|(signal, words)| (signal, Regex::new(&format!(r"(?-u:\b)(?:{words})(?-u:\b)")).expect("it is right")))
    });
    let text = collapse(text).to_lowercase();
    let found = SIGNALS.iter().find(|(_, words)| length(&text) >= 4 && words.is_match(&text));
    found.map(|(signal, _)| *signal)
}

/// A remark as it is kept: on one line, and not too long.
pub fn evidence(text: &str) -> String {
    cut(&collapse(text), 240).to_owned()
}
