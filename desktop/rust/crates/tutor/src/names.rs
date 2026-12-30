//! Models sometimes write a tool's name a little differently. The Rust version
//! of `web/src/keating/tool-call-normalizer.ts`.

use keating_contracts::message::Message;

use crate::{answer::Change, ask::ToolText};

/// The tool that is meant, or the name as it is when no tool comes close.
pub fn resolve<'a>(name: &'a str, tools: &'a [ToolText]) -> &'a str {
    if tools.iter().any(|tool| tool.name == name) {
        return name;
    }
    let whole = name.trim();
    let last = whole.rsplit(['.', ':', '/']).next().unwrap_or(whole);
    let prefixes = ["functions_", "function_", "tools_", "tool_"];
    let plain = prefixes.iter().find_map(|prefix| whole.strip_prefix(prefix)).unwrap_or(whole);
    let aliases = [whole.to_owned(), last.to_owned(), plain.to_owned(), last.replace('-', "_"), last.replace('_', "-")]
        .map(|alias| alias.to_lowercase());
    let is_meant = |tool: &&ToolText| aliases.contains(&tool.name.to_lowercase());
    tools.iter().find(is_meant).map_or(name, |tool| &tool.name)
}

/// Gives the calls of an answer the names of real tools.
pub fn settle(answer: &mut Message, tools: &[ToolText]) {
    if answer.tool_calls().next().is_none() {
        return;
    }
    for part in answer.content_mut().iter_mut().filter(|part| part["type"] == "toolCall") {
        let name = resolve(part["name"].as_str().unwrap_or_default(), tools).to_owned();
        part["name"] = name.into();
    }
}

pub fn settle_change(change: Change, tools: &[ToolText]) -> Change {
    match change {
        Change::ToolCallStarted(at, id, name) => {
            let name = resolve(&name, tools).to_owned();
            Change::ToolCallStarted(at, id, name)
        }
        other => other,
    }
}
