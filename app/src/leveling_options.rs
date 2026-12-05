//! The addon's leveling options chosen in the Leveling tab. They live in the app's settings with the time of the
//! player's last change, are written to `options.json` in the data folder, and the companion carries them into the
//! addon's `Options.lua`. The addon applies a file once per `made` stamp, so a re-export never overrides a change the
//! player makes in game afterwards.

use crate::commands::{state, with_store};
use crate::settings;
use scarlet::options_lua::{OptionsFile, OptionsSet, read_options, write_options};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

static WRITING: Mutex<()> = Mutex::new(());

fn chosen(app: &AppHandle) -> Option<OptionsFile> {
    state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .leveling_options
        .clone()
}

/// When the player last changed the options in the app (epoch seconds); 0 when nothing was set.
pub fn made(app: &AppHandle) -> i64 {
    chosen(app).map_or(0, |f| f.made)
}

/// What the player last set in the app; None when nothing was set.
#[tauri::command(async)]
pub fn leveling_options_get(app: AppHandle) -> Option<OptionsSet> {
    chosen(&app)?.set
}

/// Keeps the options the player chose, stamps the change, and writes into every WoW folder's `Options.lua` the
/// settings that differ from what the addon last reported, so a change made in game to any other setting stands.
#[tauri::command(async)]
pub fn leveling_options_set(app: AppHandle, opts: OptionsSet) -> Result<(), String> {
    if !opts.valid() {
        return Err(
            "The XP bar pace must be quarter, hour or session, its ticks 0, 4 or 10, and the camp reminder anywhere, near a campfire or when you carry a tent."
                .into(),
        );
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let fields = with_store(&app, crate::leveling::reported_options).map(|r| opts.differing(&r));
    settings::update_then(
        |c| {
            let before = c.leveling_options.as_ref().map_or(0, |f| f.made);
            c.leveling_options = Some(OptionsFile {
                made: now.max(before + 1),
                set: Some(opts),
                fields,
            });
        },
        |cur| {
            *state(&app)
                .settings
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = cur.clone();
        },
    )?;
    spawn(&app);
    Ok(())
}

/// Writes `options.json` and the addon's `Options.lua` when the chosen options differ from the file.
pub fn sync(app: &AppHandle) {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(file) = chosen(app) else {
        return;
    };
    let cur = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if read_options(&cur.data).as_ref() == Some(&file) {
        return;
    }
    if write_options(&cur.data, &file).is_ok() {
        scarlet::export::refresh_options(&cur.folders(), &cur.data);
    }
}

/// `sync` on a thread of its own, so no caller waits for the write.
pub fn spawn(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || sync(&app));
}
