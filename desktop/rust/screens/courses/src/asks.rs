//! What a learner can ask Keating about a course. The words of `web/src/courses/course-ask.ts`. They go into the
//! field of the conversation, and the learner sends them.

use keating_contracts::course::Lesson;

pub struct Ask {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub prompt: String,
}

pub fn asks(course: &str, lesson: Option<&Lesson>, is_review: bool) -> Vec<Ask> {
    let course = format!("“{course}”");
    let mut asks = Vec::new();
    let mut ask = |id, label, description, prompt| asks.push(Ask { id, label, description, prompt });
    if let Some(lesson) = lesson.filter(|_| !is_review) {
        let lesson = format!("“{}” (lesson id `{}`)", lesson.title, lesson.id);
        ask(
            "lesson-review",
            "Review this lesson",
            "Find what is missing, unclear, or out of order",
            format!(
                "Inspect {course} and read the lesson {lesson}. Tell me the two weakest parts of it and why, then wait \
                 for me to choose before changing anything."
            ),
        );
        ask(
            "lesson-practice",
            "Write a practice question",
            "One exercise with a rubric",
            format!(
                "Write one practice question with a three-point rubric for the lesson {lesson} in {course}. Explain \
                 what a wrong answer would reveal, then wait for my go-ahead."
            ),
        );
        ask(
            "lesson-sources",
            "Find sources for it",
            "Search for readings worth attaching",
            format!(
                "Search for three reliable, current sources that would strengthen the lesson {lesson} in {course}. For \
                 each one give the link, what it adds, and where in the lesson it belongs. Ask me before adding \
                 anything."
            ),
        );
        ask(
            "lesson-quiz",
            "Draft a quiz",
            "Post-lesson questions that test transfer",
            format!(
                "Draft a short quiz for the lesson {lesson} in {course} that tests transfer rather than recall. Show \
                 me the questions first; add it to the course only once I agree."
            ),
        );
    }
    if is_review {
        ask(
            "review-help",
            "Help me review work",
            "Turn a rubric into useful feedback",
            format!(
                "Help me review learner submissions in {course}. Ask to see one submission at a time, then draft \
                 feedback that names what is working before what is missing."
            ),
        );
    }
    ask(
        "course-gaps",
        "Find the course's gaps",
        "Sequence, prerequisites, and pacing",
        format!(
            "Inspect {course} and tell me where the sequence, prerequisites, or pacing break down. Give me the single \
             most important fix first, and ask before you change anything."
        ),
    );
    ask(
        "course-next",
        "Plan what comes next",
        "The next module or lesson",
        format!(
            "Based on what is already in {course}, propose the next module or lesson: its outcome, its practice, and \
             why it belongs there. Wait for my changes before writing it into the course."
        ),
    );
    asks
}

/// For something that the search of a course did not find.
pub fn search_ask(query: &str, course: &str, lesson: Option<&Lesson>) -> String {
    let place = lesson.map_or(String::new(), |lesson| format!(" I am on the lesson “{}”.", lesson.title));
    format!(
        "I searched “{query}” inside my course “{course}” and did not find enough.{place} Search for it properly — in \
         the course and on the web — and tell me what is worth adding, with links. Ask before changing the course."
    )
}
