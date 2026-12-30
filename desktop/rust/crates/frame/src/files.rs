//! The system's own windows in which the learner chooses a file.

use std::path::{Path, PathBuf};

use gpui::{App, PathPromptOptions, SharedString, Task};
use keating_core::failure::{Failure, Result, told};

/// What a test chooses instead of the learner, one file for each question.
#[cfg(feature = "driver")]
#[derive(Default)]
pub struct Chosen(pub std::collections::VecDeque<Option<PathBuf>>);

#[cfg(feature = "driver")]
impl gpui::Global for Chosen {}

/// Asks for a file to read. `verb` stands on the button. Nothing comes back when the learner thought better of it.
pub fn choose_file(verb: impl Into<SharedString>, cx: &mut App) -> Task<Result<Option<PathBuf>>> {
    let choosing = choose(verb.into(), false, cx);
    cx.background_executor().spawn(async move { Ok(choosing.await?.into_iter().next()) })
}

/// Asks for one or more files to read.
pub fn choose_files(verb: impl Into<SharedString>, cx: &mut App) -> Task<Result<Vec<PathBuf>>> {
    choose(verb.into(), true, cx)
}

fn choose(verb: SharedString, multiple: bool, cx: &mut App) -> Task<Result<Vec<PathBuf>>> {
    #[cfg(feature = "driver")]
    if let Some(chosen) = chosen(cx) {
        return cx.background_executor().spawn(async move { Ok(chosen.await?.into_iter().collect()) });
    }
    let options = PathPromptOptions { files: true, directories: false, multiple, prompt: Some(verb) };
    let asking = cx.prompt_for_paths(options);
    cx.background_executor().spawn(async move {
        let no_window = |cause| no_window(cause, "Drop the file onto this window instead.");
        let paths = asking.await.unwrap_or_else(|gone| Err(gone.into())).map_err(no_window)?;
        Ok(paths.unwrap_or_default())
    })
}

/// Asks where a new file goes, and offers a name for it. The name can come from a stranger, so only its last part counts.
pub fn choose_new_file(name: &str, cx: &mut App) -> Task<Result<Option<PathBuf>>> {
    #[cfg(feature = "driver")]
    if let Some(chosen) = chosen(cx) {
        return chosen;
    }
    let home = std::env::home_dir().unwrap_or_default();
    let downloads = home.join("Downloads");
    let folder: &Path = if downloads.is_dir() { &downloads } else { &home };
    let asking = cx.prompt_for_new_path(folder, last_part(name));
    cx.background_executor().spawn(async move {
        let path = asking.await.unwrap_or_else(|gone| Err(gone.into()));
        path.map_err(|cause| no_window(cause, "Install the file portal of your desktop, then try again."))
    })
}

fn last_part(name: &str) -> Option<&str> {
    name.rsplit(['/', '\\']).next().filter(|name| !["", ".", ".."].contains(name))
}

fn no_window(cause: impl std::fmt::Display, way_out: &str) -> Failure {
    keating_core::note!("the system showed no window for files: {cause}");
    told(format!("The system could not open its window for files. {way_out}"))
}

#[cfg(feature = "driver")]
fn chosen(cx: &mut App) -> Option<Task<Result<Option<PathBuf>>>> {
    cx.has_global::<Chosen>().then(|| Task::ready(Ok(cx.global_mut::<Chosen>().0.pop_front().flatten())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_leads_to_no_other_folder() {
        let names = ["my notes.txt", "../../.bashrc", r"C:\\Windows\\system.ini", "..", "photos/"].map(last_part);
        assert_eq!(names, [Some("my notes.txt"), Some(".bashrc"), Some("system.ini"), None, None]);
    }
}
