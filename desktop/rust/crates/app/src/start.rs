//! From the start of the program to its end.

use std::{
    path::PathBuf,
    process::ExitCode,
    sync::{Arc, OnceLock},
    time::Duration,
};

use gpui::{App, AsyncApp, Bounds, TaskExt as _, WindowAppearance, WindowBounds, WindowOptions, point, px, size};
use keating_core::{
    environment,
    failure::{Failure, Result, told},
    folders::{self, DataFolder, Resources},
    keyring::SystemKeyring,
    offline::{self, Offline},
    workspace::Workspace,
};
use keating_frame::{ActiveKeating as _, CloseWindow, Place, Quit, Services, Theme, shell, work};
use keating_kit::{Assets, Choices};
use keating_store::{KeyringChoice, START, Store, keeper::Plan};
use tokio::runtime::Runtime;

use crate::{
    instance::{self, Instance},
    screens::{SCREENS, furnish},
};

/// What Electron calls the released app: the name in its package. Its data folder is called like this, and so is the
/// entry with its key in the system's keyring.
const APP: &str = "@keating/desktop";
/// So long the app waits for what is not saved yet when it closes.
const LAST_SAVES: Duration = Duration::from_secs(10);

/// So long the window waits for the learner's choices when nothing was left by the last start.
const FIRST_SETTINGS: Duration = Duration::from_millis(1_500);
/// So long it waits to hear whether the system is dark.
const SYSTEM_COLOURS: Duration = Duration::from_millis(200);

/// What the learner, or a test, said on the command line.
struct Arguments {
    data: Option<PathBuf>,
}

impl Arguments {
    fn read() -> Self {
        let mut data = None;
        for argument in std::env::args_os().skip(1) {
            // The Electron app has the same one.
            if let Some(folder) = argument.to_string_lossy().strip_prefix("--user-data-dir=") {
                data = Some(PathBuf::from(folder));
            }
        }
        Self { data }
    }
}

pub fn run() -> ExitCode {
    match open() {
        Ok(()) => ExitCode::SUCCESS,
        Err(failure) => {
            eprintln!("keating: {}", failure.for_learner("Keating could not start."));
            ExitCode::FAILURE
        }
    }
}

fn data_folder() -> Result<PathBuf> {
    let settings = dirs::config_dir().ok_or_else(|| told("Keating found no folder for your settings."))?;
    Ok(settings.join(APP))
}

/// Where the parts lie that are not in this program: beside it, or in the build folder while it is developed.
fn resources() -> Result<PathBuf> {
    let beside = std::env::current_exe().ok().and_then(|program| Some(program.parent()?.join("resources")));
    // A release must never contain the build machine's path, even if locating the executable fails.
    #[cfg(debug_assertions)]
    if !beside.as_ref().is_some_and(|folder| folder.is_dir()) {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../dist"));
    }
    beside.ok_or_else(|| told("Keating could not locate its application folder."))
}

fn open() -> Result<()> {
    let folder = Arguments::read().data.map_or_else(data_folder, Ok)?;
    let data = DataFolder::open(&folder)?;
    let first = match instance::claim(data.path()).map_err(Failure::hidden)? {
        Instance::First(first) => first,
        Instance::Second => return Ok(()),
    };
    let is_first = !data.path().join(START).exists();
    let runtime = Runtime::new().map_err(Failure::hidden)?;
    let guard = runtime.enter();
    let parts = Resources::new(resources()?);
    let plan = Plan::new(&parts, data.clone(), environment::own());
    let keyring = KeyringChoice::System(SystemKeyring::new(APP, data.path().to_owned()));
    let store = Store::open(plan, keyring);
    let workspace = Arc::new(Workspace::open(&data.workspace(), environment::own())?.with_diff_reader(&parts));
    drop(guard);
    let offline = Offline::new(offline::Settings {
        folder: data.offline(),
        runner: parts.offline_runner(),
        bundled: parts.bundled_tutor(),
        environment: environment::own(),
    })?;
    let services = Services { workspace: Some(workspace.clone()), ..Services::new(&store, &data)? };
    let services = services.with_offline(offline.clone());
    let handle = runtime.handle().clone();
    let closing = store.clone();
    let last = Arc::new(OnceLock::new());
    let last_things = last.clone();

    let app = gpui::platform::application().with_assets(Assets);
    app.run(move |cx| {
        keating_kit::init(Choices::default(), cx);
        furnish();
        last_things.set(keating_frame::init(store, services, SCREENS, handle, cx)).ok();
        keating_screen_papers::init(&parts, &data, cx);
        keating_screen_arcade::init(&parts, &data, cx);
        keating_sound::start(keating_frame::ui_settings(cx).sound);
        cx.on_action(|_: &Quit, cx| cx.quit());
        cx.on_action(|_: &CloseWindow, cx| {
            if let Some(window) = cx.active_window() {
                window.update(cx, |_, window, _| window.remove_window()).ok();
            }
        });
        cx.on_window_closed(|cx, _| {
            // On a Mac an app stays open without a window.
            if cx.windows().is_empty() && !cfg!(target_os = "macos") {
                cx.quit();
            }
        })
        .detach();
        let (come, mut calls) = tokio::sync::mpsc::unbounded_channel();
        let call = move || {
            // Nobody hears it only while the app ends.
            come.send(()).ok();
        };
        if let Err(error) = first.listen(call) {
            keating_core::note!("a second start cannot call this one: {error}");
        }
        cx.spawn(async move |cx: &mut AsyncApp| {
            while calls.recv().await.is_some() {
                cx.update(|cx| {
                    cx.activate(true);
                    if let Some(window) = cx.windows().first() {
                        window.update(cx, |_, window, _| window.activate_window()).ok();
                    }
                });
            }
        })
        .detach();
        // The lock is held until the program ends.
        std::mem::forget(first);
        open_window(data, is_first, cx);
    });

    // The window is closed. What the learner did last must be saved before the program ends.
    let ending = async {
        workspace.stop().await;
        if let Some(last) = last.get() {
            last.done().await;
        }
        closing.close().await
    };
    let ending = async { tokio::join!(tokio::time::timeout(LAST_SAVES, ending), offline.stop()).0 };
    let saved = runtime.block_on(ending);
    let failure = match saved {
        Ok(Ok(())) => None,
        Ok(Err(failure)) => Some(failure),
        Err(_) => Some(told("Saving took too long.")),
    };
    if let Some(failure) = failure {
        eprintln!("keating: {}", failure.for_learner("Not everything could be saved."));
        runtime.block_on(closing.leave());
    }
    runtime.shutdown_timeout(Duration::from_secs(2));
    Ok(())
}

fn open_window(data: DataFolder, is_first: bool, cx: &mut App) {
    let remembered = data.recall();
    let last_was_dark = remembered.is_dark;
    let usual = size(px(1200.0), px(800.0));
    let bounds = remembered.window.map_or_else(
        || WindowBounds::Windowed(Bounds::centered(None, usual, cx)),
        |window| {
            let bounds = Bounds {
                origin: point(px(window.x as f32), px(window.y as f32)),
                size: size(px(window.width as f32), px(window.height as f32)),
            };
            if window.maximized { WindowBounds::Maximized(bounds) } else { WindowBounds::Windowed(bounds) }
        },
    );
    let options = WindowOptions {
        window_bounds: Some(bounds),
        window_min_size: Some(size(px(480.0), px(360.0))),
        app_id: Some("help.keating.desktop".into()),
        titlebar: Some(gpui::TitlebarOptions { title: Some("Keating".into()), ..Default::default() }),
        ..Default::default()
    };
    cx.spawn(async move |cx: &mut AsyncApp| {
        cx.background_executor().timer(input_method_pause()).await;
        know_the_look(is_first, last_was_dark, cx).await;
        cx.update(|cx| {
            gpui::open_window(options, cx, move |window, cx| {
                remember_bounds(data, window, cx);
                shell(Place::at(""), window, cx)
            })
        })
        .await
    })
    .detach_and_log_err(cx);
}

/// Waits a moment for what the first picture depends on, so that no light window opens in a dark room: the learner's
/// choices, which are there at once except at the very first start, and whether the system is dark. Linux says that a
/// little after the start; until then the toolkit takes it for light.
async fn know_the_look(is_first: bool, last_was_dark: Option<bool>, cx: &mut AsyncApp) {
    if is_first {
        let store = cx.update(|cx| cx.keating().store.clone());
        let reading =
            cx.update(|cx| work(async move { tokio::time::timeout(FIRST_SETTINGS, store.ready()).await }, cx));
        // Without them the app begins as it is for everybody.
        drop(reading.await);
    }
    let follows = |cx: &App| Theme::of(cx.keating().store.settings()) == Theme::System;
    if !cfg!(target_os = "linux") || last_was_dark == Some(false) || !cx.update(|cx| follows(cx)) {
        return;
    }
    const STEP: Duration = Duration::from_millis(10);
    let is_light = |cx: &mut App| cx.window_appearance() == WindowAppearance::Light;
    let mut waited = Duration::ZERO;
    while waited < SYSTEM_COLOURS && cx.update(is_light) {
        cx.background_executor().timer(STEP).await;
        waited += STEP;
    }
}

/// On X11 the toolkit loses its connection to an input method when the first window gets the keyboard before the
/// two have finished greeting each other, and then nobody can write Chinese, Japanese or Korean. They need two
/// milliseconds of an idle app. Without an input method there is nothing to wait for.
fn input_method_pause() -> Duration {
    let is_set = |name| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    let has_method =
        std::env::var("XMODIFIERS").is_ok_and(|value| value.contains("@im=") && !value.contains("@im=none"));
    let is_x11 = cfg!(target_os = "linux") && !is_set("WAYLAND_DISPLAY") && is_set("DISPLAY");
    if is_x11 && has_method { Duration::from_millis(50) } else { Duration::ZERO }
}

/// The next start opens the window where this one leaves it.
fn remember_bounds(data: DataFolder, window: &mut gpui::Window, cx: &mut App) {
    window.on_window_should_close(cx, move |window, cx| {
        let bounds = window.window_bounds();
        let place = bounds.get_bounds();
        let memory = folders::Remembered {
            window: Some(folders::Bounds {
                x: f32::from(place.origin.x) as i32,
                y: f32::from(place.origin.y) as i32,
                width: f32::from(place.size.width) as u32,
                height: f32::from(place.size.height) as u32,
                maximized: matches!(bounds, WindowBounds::Maximized(_)),
            }),
            is_dark: Some(matches!(cx.window_appearance(), WindowAppearance::Dark | WindowAppearance::VibrantDark)),
            ..data.recall()
        };
        if let Err(failure) = data.remember(&memory) {
            keating_core::note!("the place of the window was not kept: {failure}");
        }
        true
    });
}
