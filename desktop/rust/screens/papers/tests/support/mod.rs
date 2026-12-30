//! The app of a test, with the real program that reads papers. It has no network: what is on this computer is enough.

use std::{path::PathBuf, process::Command, sync::Once};

use keating_core::folders::{DataFolder, Resources};
use keating_frame::{
    Screen,
    stage::{Script, Theatre},
};
use keating_screen_papers::SCREEN;

static SCREENS: [Screen; 1] = [SCREEN];

fn desktop() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().expect("the folder `desktop`")
}

/// `desktop/dist`, with the program in it. It is built when it is not there.
fn resources() -> Resources {
    static BUILT: Once = Once::new();
    let dist = desktop().join("dist");
    BUILT.call_once(|| {
        if !dist.join("reader/reader.js").exists() {
            let built = Command::new("bun").arg("scripts/stage-reader.mjs").current_dir(desktop()).status();
            assert!(
                built.is_ok_and(|status| status.success()),
                "run `bun scripts/stage-reader.mjs` in `desktop` first"
            );
        }
    });
    Resources::new(dist)
}

fn with_papers(mut theatre: Theatre) -> Theatre {
    let data = DataFolder::open(theatre.folder()).expect("the folder of the test");
    let resources = resources();
    theatre.studio.cx.update(|cx| keating_screen_papers::init(&resources, &data, cx));
    theatre
}

pub fn theatre() -> Theatre {
    with_papers(Theatre::new(Script(Vec::new()), &SCREENS))
}

/// The same learner on the next day.
#[allow(dead_code, reason = "not every file of tests needs it")]
pub fn again(theatre: Theatre) -> Theatre {
    with_papers(theatre.restart(Script(Vec::new()), &SCREENS))
}

/// Keating's own paper, the one paper that comes with the app.
#[allow(dead_code, reason = "not every file of tests needs it")]
pub fn own_file() -> PathBuf {
    desktop().join("../web/public/keating-metaharness.pdf")
}
