//! Keating's desktop app.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod instance;
mod screens;
mod start;

fn main() -> std::process::ExitCode {
    start::run()
}
