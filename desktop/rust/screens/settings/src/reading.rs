//! What the learner's profile says, in sentences for them to read. The Rust version of `profileReading` in
//! `web/src/components/LearnerProfileTab.tsx`.

use keating_contracts::{profile::Profile, pursuit};

pub(crate) fn reading(profile: &Profile) -> String {
    let text = |field: &str| profile.text(field).to_owned();
    let some = |field: &str| Some(profile.text(field)).filter(|text| !text.is_empty());
    let list = |field: &str| Some(profile.texts(field).join(", ")).filter(|text| !text.is_empty());
    let one_of = |field: &str, sentences: [(&str, &str); 3]| {
        sentences.into_iter().find(|(value, _)| profile.text(field) == *value).map(|(_, sentence)| sentence.to_owned())
    };
    let when = |field: &str, sentence: &str| profile.is(field).then(|| sentence.to_owned());
    let who = some("preferredName").unwrap_or("The learner");
    let languages = profile.texts("otherLanguages").into_iter().map(|language| match profile.fluency(&language) {
        "" => language,
        fluency => format!("{language} ({fluency})"),
    });
    let languages: Vec<_> = languages.collect();
    let pursuits = profile.pursuits();
    let minutes = |field: &str| profile.amount(field).filter(|minutes| *minutes > 0.0);
    let clauses = [
        Some([text("preferredName"), text("pronouns")].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>())
            .filter(|parts| !parts.is_empty())
            .map(|parts| parts.join(", ")),
        some("ageBand").map(|band| match band {
            "prefer-not-to-say" => "Age range withheld".to_owned(),
            band => format!("Age range {}", band.replace("-plus", " and older")),
        }),
        some("explainInLanguage").map(|language| format!("Explain in {language}")),
        some("instructionLanguageFluency").map(|fluency| format!("Instruction-language fluency is {fluency}")),
        (!languages.is_empty()).then(|| format!("Also speaks {}", languages.join(", "))),
        some("educationStage").map(|stage| format!("Education stage: {stage}")),
        some("priorKnowledge").map(|known| format!("Prior knowledge: {known}")),
        list("interests").map(|interests| format!("Use examples from {interests}")),
        some("goalText").map(|goal| format!("{who} wants to understand {goal}")),
        pursuit::current(&pursuits).map(|current| format!("Current pursuit: {}", current.title)),
        some("motivation").map(|motivation| format!("Motivation: {}", motivation.replace('-', " "))),
        some("deadline").map(|date| format!("Aim for {date}")),
        minutes("weeklyMinutes").map(|minutes| format!("Allow {minutes} minutes a week")),
        minutes("preferredSessionMinutes").map(|minutes| format!("Plan for {minutes}-minute sessions")),
        one_of(
            "socraticIntensity",
            [
                ("light", "Mostly explain, asking occasionally"),
                ("balanced", "Balance asking and telling"),
                ("deep", "Keep asking until it clicks"),
            ],
        ),
        one_of(
            "hintLevel",
            [
                ("minimal", "Allow time to struggle"),
                ("moderate", "Give a nudge when stuck"),
                ("generous", "Give a clear hint when stuck"),
            ],
        ),
        some("tone").map(|tone| format!("Use a {tone} tone")),
        one_of(
            "depth",
            [
                ("overview", "Give the shape of the idea"),
                ("standard", "Explain at standard depth"),
                ("rigorous", "Explain rigorously"),
            ],
        ),
        profile.get("examplesFirst").as_bool().map(|examples_first| {
            if examples_first { "Start with a concrete example" } else { "Start with the general rule" }.to_owned()
        }),
        list("analogyDomains").map(|domains| format!("Draw analogies from {domains}")),
        when("plainLanguage", "Use plain language"),
        when("screenReader", "Describe visuals in text"),
        when("captionsPreferred", "Provide captions and transcripts"),
        when("dyslexiaFriendlyFont", "Use dyslexia-friendly reading and speech"),
        when("reduceMotion", "Reduce motion"),
        when("highContrast", "Use higher contrast"),
        some("textScale").map(|scale| format!("Use {scale} text")),
        some("notes").map(str::to_owned),
    ];
    let sentences = clauses.into_iter().flatten().map(|clause| {
        let is_whole = clause.ends_with(['.', '!', '?']);
        if is_whole { clause } else { format!("{clause}.") }
    });
    sentences.collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_profile_in_sentences() {
        assert_eq!(reading(&Profile::default()), "");
        let profile = Profile::read(&json!({
            "preferredName": "Sam", "pronouns": "they/them", "ageBand": "65-plus", "otherLanguages": ["French", "Tamil"],
            "otherLanguageFluencies": { "Tamil": "native" }, "goalText": "why tides come twice a day.",
            "motivation": "teaching-others", "weeklyMinutes": 90, "examplesFirst": false, "plainLanguage": true,
        }));
        let read = "Sam, they/them. Age range 65 and older. Also speaks French, Tamil (native). Sam wants to \
                    understand why tides come twice a day. Motivation: teaching others. Allow 90 minutes a week. \
                    Start with the general rule. Use plain language.";
        assert_eq!(reading(&profile), read);
    }
}
