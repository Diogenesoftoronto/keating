//! Which file or folder a request names. Every path stays inside the workspace,
//! and so does everything that its links lead to.

use std::{
    borrow::Cow,
    ffi::OsStr,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
};

use serde_json::Value;

use super::text;
use crate::failure::{Failure, Result, told};

const MAX_BYTES: usize = 8_192;

/// `/workspace` stands for the workspace, as it does in the browser's own one.
pub fn resolve(root: &Path, value: Option<&Value>, may_be_root: bool) -> Result<PathBuf> {
    let path = if value.is_none() { "." } else { text(value, "Path", MAX_BYTES)? };
    let path = match path.strip_prefix("/workspace") {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => Cow::Owned(format!(".{rest}")),
        _ => Cow::Borrowed(path),
    };
    let target = without_dots(&root.join(&*path));
    let below = below(root, &target).filter(|below| may_be_root || !below.as_os_str().is_empty());
    if below.is_none() {
        return Err(told("Path must stay inside the desktop workspace."));
    }
    check(root, &target)?;
    Ok(target)
}

/// Follows the links on the way to `target`. For what does not exist yet, the
/// nearest folder that exists decides.
pub fn check(root: &Path, target: &Path) -> Result<()> {
    for place in target.ancestors() {
        match dunce::canonicalize(place) {
            Ok(real) if below(root, &real).is_some() => return Ok(()),
            Ok(_) => return Err(told("Symlink points outside the desktop workspace.")),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(Failure::file(&error)),
        }
        // A link that leads nowhere must not become a way out once its target is made.
        match place.symlink_metadata() {
            Ok(entry) if entry.is_symlink() => return Err(told("Dangling symlinks are not allowed.")),
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(Failure::file(&error)),
            _ => {}
        }
        if place == root {
            break;
        }
    }
    Err(told("Workspace is unavailable."))
}

/// The path as learner and tutor know it: below the workspace, with `/` between the names.
pub fn name(root: &Path, path: &Path) -> String {
    let parts = below(root, path).unwrap_or(path).components();
    parts.map(|part| part.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// Takes `.` and `..` out of a path by its text alone, before any link is followed.
fn without_dots(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                plain.pop();
            }
            part => plain.push(part),
        }
    }
    plain
}

fn below<'a>(root: &Path, path: &'a Path) -> Option<&'a Path> {
    let mut parts = path.components();
    root.components()
        .all(|known| parts.next().is_some_and(|part| same(known.as_os_str(), part.as_os_str())))
        .then_some(parts.as_path())
}

#[cfg(not(windows))]
fn same(one: &OsStr, other: &OsStr) -> bool {
    one == other
}

/// Windows does not tell `Notes` from `notes`.
#[cfg(windows)]
fn same(one: &OsStr, other: &OsStr) -> bool {
    one.to_string_lossy().to_lowercase() == other.to_string_lossy().to_lowercase()
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_workspace_that_was_removed_is_unavailable() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap().join("workspace");
        assert_eq!(resolve(&root, None, true), Err(told("Workspace is unavailable.")));
        fs::create_dir(&root).unwrap();
        assert_eq!(resolve(&root, None, true), Ok(root.clone()));
        fs::remove_dir(&root).unwrap();
        assert_eq!(resolve(&root, Some(&"a/b".into()), true), Err(told("Workspace is unavailable.")));
    }

    #[test]
    fn a_sentence_about_a_file_names_no_path() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::write(root.join("a"), "").unwrap();
        std::os::unix::fs::symlink("circle", root.join("circle")).unwrap();
        for path in ["a/b", "circle/b"] {
            let refusal = resolve(&root, Some(&path.into()), true).unwrap_err().to_string();
            assert!(!refusal.contains(&*root.to_string_lossy()), "{refusal}");
        }
    }
}
