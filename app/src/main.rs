//! Scarlet: the desktop viewer. Loads every payload under the data folder
//! into memory and serves aggregates to the static UI in ui/.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod addon_check;
mod addon_sync;
mod addons;
mod agg;
mod armory;
mod backup;
mod blp;
mod browse;
mod card_extras;
mod classpage;
mod commands;
mod diagnostic;
mod digest;
mod digest_book;
mod discover;
mod dungeon_maps;
mod dungeons;
mod farm;
mod feats;
mod feats_catalog;
mod gear;
mod goals_sync;
mod health;
mod hotkey;
mod impact;
mod ingame_maps;
mod intel_sync;
mod items;
mod journey;
mod launch;
mod layers;
mod ledger;
mod ledger_goals;
mod legacy;
mod leveling;
mod leveling_eta;
mod leveling_options;
mod lifetime;
mod loot;
mod mapart;
mod mapdetail;
mod openmap;
mod ops;
mod placement;
mod planner;
mod playtime;
mod prices;
mod professions;
mod race;
mod recap;
mod replay;
mod roster;
mod run;
mod runtime;
mod sdtl;
mod session_groups;
mod settings;
mod share;
mod shots;
mod spotlight;
mod storage;
mod store;
mod survey;
mod talents;
mod treasury;
mod updater;
mod upload;
mod watch;

/// `--home <folder>` (or `--home=<folder>`) as `SCARLET_HOME`: the installer restarts the app after an
/// update with the arguments it had, but not its environment. Runs before any thread starts.
fn home_from_args() {
    if std::env::var_os("SCARLET_HOME").is_some_and(|v| !v.is_empty()) {
        return;
    }
    let mut args = std::env::args_os().skip(1);
    while let Some(a) = args.next() {
        let home = if a == "--home" {
            args.next()
        } else {
            a.to_str()
                .and_then(|s| s.strip_prefix("--home="))
                .map(std::ffi::OsString::from)
        };
        if let Some(h) = home.filter(|h| !h.is_empty()) {
            // SAFETY: first thing main does, before any thread exists.
            unsafe { std::env::set_var("SCARLET_HOME", h) };
            return;
        }
    }
}

const WINDOW_ZOOM: f64 = 1.15;

fn main() {
    home_from_args();
    // The background copy that opens Scarlet when WoW Forever starts; no window, no Tauri.
    if std::env::args().any(|a| a == launch::FLAG) {
        launch::watch();
        return;
    }
    updater::note_start();
    if let Some(run) = run::from_args() {
        run::set_pending(run);
    }
    // One Scarlet window: a second launch brings the open one to the front and exits.
    let restarted = std::env::args().any(|a| a == launch::RESTARTED);
    let mut tries = 0;
    while !launch::claim_app() {
        if !restarted || tries >= launch::RESTART_WAIT_TRIES {
            launch::focus_existing();
            return;
        }
        tries += 1;
        std::thread::sleep(std::time::Duration::from_millis(100));
    }

    // A portable copy keeps temp off C:. Safe here: before any thread spawns.
    if let Some(temp) = settings::temp_dir() {
        let _ = std::fs::create_dir_all(&temp);
        // SAFETY: no other thread exists yet, so nothing can read the environment while it changes.
        unsafe {
            std::env::set_var("TMP", &temp);
            std::env::set_var("TEMP", &temp);
        }
    }

    // Reads the settings and loads every payload while the window and WebView2 start; the
    // first command waits for it only if it is still running.
    std::thread::spawn(|| {
        commands::preload();
    });

    let run = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::app_state,
            runtime::runtime_stats,
            addons::addons,
            commands::overview,
            roster::roster,
            farm::account_goals,
            commands::stats,
            run::run_summary,
            run::take_wow_run,
            commands::heatmap,
            playtime::playtime,
            race::level_race,
            race::race_characters,
            health::data_health,
            backup::backup_get,
            backup::backup_set,
            backup::backup_now,
            diagnostic::diagnostic_save,
            commands::timeline,
            commands::sessions,
            commands::session_cards,
            commands::session_extras,
            commands::goals,
            commands::session_list,
            commands::map_list,
            commands::map_data,
            commands::map_image,
            commands::map_labels,
            commands::map_layers,
            replay::map_replay,
            mapart::map_art_status,
            mapart::set_live_maps,
            mapart::map_image_dark,
            mapart::map_detail,
            mapart::map_neighbours,
            mapart::map_data_status,
            mapart::download_all_map_detail,
            mapart::download_map_detail,
            mapart::cancel_map_detail_download,
            mapart::clear_map_detail_cache,
            mapart::remove_legacy_openmap_cache,
            mapart::open_openmap_page,
            ingame_maps::ingame_maps_status,
            ingame_maps::install_ingame_maps,
            ingame_maps::cancel_ingame_maps,
            ingame_maps::remove_ingame_maps,
            commands::charts,
            commands::trends,
            loot::loot,
            dungeons::dungeons,
            dungeons::dungeon_floor_image,
            dungeons::dungeon_plan_image,
            talents::talents,
            legacy::legacy,
            gear::gear,
            impact::impact,
            impact::impact_levels,
            impact::impact_moment,
            items::items,
            treasury::treasury_worth,
            treasury::treasury_flow,
            treasury::treasury_banks,
            lifetime::lifetime,
            ops::compress_export,
            ops::toggle_watch,
            ops::set_setup_done,
            storage::storage,
            storage::storage_clear,
            storage::set_text_exports,
            ops::wow_clients,
            ops::live_status,
            ops::wow_folders,
            ops::get_settings,
            ops::set_settings,
            browse::browse_wow,
            browse::browse_data,
            browse::open_folder,
            ops::save_view,
            ops::set_open_with_wow,
            ops::set_group_by_account,
            ops::join_characters,
            ops::separate_character,
            ops::set_session_mode,
            ops::session_start,
            ops::session_stop,
            updater::update_info,
            updater::update_check,
            updater::update_install,
            updater::restart_rebuilt,
            updater::set_track,
            updater::release_notes,
            addon_sync::addon_status,
            addon_check::addon_checks,
            addon_sync::set_keep_addon,
            addon_sync::addon_install,
            upload::upload_get,
            upload::upload_set_enabled,
            upload::upload_set_server,
            upload::upload_set_group,
            upload::upload_remove_group,
            upload::upload_set_character,
            upload::upload_delete_all,
            upload::upload_now,
            upload::upload_linked,
            upload::upload_check,
            upload::upload_unlink_account,
            upload::upload_unlink_character,
            upload::upload_log,
            upload::open_web_upload_history,
            upload::upload_link,
            upload::session_on_web,
            upload::open_session_on_web,
            armory::armory_card,
            armory::armory_record,
            classpage::class_icon,
            classpage::gear_icon,
            classpage::class_page_get,
            classpage::class_page_open,
            prices::item_value_days,
            prices::item_values_get,
            prices::open_prices_credit,
            prices::prices_info,
            prices::prices_refresh,
            professions::professions_view,
            professions::profession_item,
            professions::professions_places,
            planner::plan_view,
            shots::moments,
            shots::screenshot_image,
            journey::journey,
            digest::digest_week,
            digest::digest_journey,
            share::share_route,
            share::share_card_copy,
            share::share_card_save,
            feats::feats_get,
            feats::feats_seen,
            spotlight::spotlight,
            hotkey::set_spotlight_hotkey,
            hotkey::hotkey_error,
            hotkey::take_spotlight_open,
            ledger::ledger_query,
            ledger::ledger_options,
            ledger::ledger_schema,
            ledger_goals::ledger_goals,
            ledger_goals::ledger_goal_save,
            ledger_goals::ledger_goal_remove,
            ledger_goals::ledger_dungeons,
            leveling::leveling,
            leveling::leveling_peers,
            leveling_eta::leveling_eta,
            leveling_options::leveling_options_get,
            leveling_options::leveling_options_set,
        ])
        .on_window_event(|window, event| {
            placement::on_event(window, event);
        })
        .setup(move |app| {
            let mut window = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Scarlet")
            // The header in ui/ is the title bar: it drags, and holds the window buttons.
            // The shadow keeps the edge visible; the frame stays resizable.
            .decorations(false)
            .shadow(true)
            .background_color(tauri::window::Color(0x14, 0x14, 0x16, 255))
            .inner_size(1280.0 * WINDOW_ZOOM, 840.0 * WINDOW_ZOOM)
            .min_inner_size(960.0, 620.0)
            .zoom_hotkeys_enabled(true)
            .visible(false);
            if let Some(dir) = settings::webview_data() {
                let _ = std::fs::create_dir_all(&dir);
                window = window.data_directory(dir);
            }
            let window = window.build()?;
            window.set_zoom(WINDOW_ZOOM)?;
            placement::open(&window);

            scarlet::upload::api::set_agent(
                "scarlet-app",
                &updater::version(app.handle()).to_string(),
            );
            settings::ensure_saved();
            let s = commands::state(app.handle())
                .settings
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            scarlet::overview::set_group_by_account(s.group_by_account);
            upload::init_web();
            if s.watch {
                watch::set_watch(app.handle(), true);
            }
            hotkey::start(app.handle(), &s);
            if !s.wow.is_dir() {
                discover::spawn(app.handle().clone());
            }
            updater::spawn(app.handle().clone());
            intel_sync::spawn();
            {
                let app = app.handle().clone();
                std::thread::spawn(move || run::watch_window(app));
            }
            upload::start_if_on_after_launch(app.handle());
            backup::maybe_auto(app.handle());
            goals_sync::spawn(app.handle());
            leveling_options::spawn(app.handle());
            // Keeps the startup entry pointing at this exe and the watcher running after
            // a rebuild or a kill.
            if s.open_with_wow {
                let _ = launch::set_registered(true);
                launch::spawn_watcher();
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .map(|app| {
            app.run(|_, event| {
                if matches!(event, tauri::RunEvent::Exit) {
                    backup::remove_unfinished();
                }
            });
        });
    // No console in release builds: a startup failure goes to scarlet.log next to settings.json,
    // and into a message box, since a PC without the WebView2 runtime has no window to show it.
    if let Err(e) = run {
        let text = format!("Scarlet failed to start: {e}\n");
        let log = settings::log_path();
        if let Some(dir) = log.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if std::fs::write(&log, &text).is_err() {
            let _ = std::fs::write(std::env::temp_dir().join("scarlet.log"), &text);
        }
        launch::message_box(
            "Scarlet",
            &format!(
                "{text}\nIf the Microsoft Edge WebView2 Runtime is not installed, install it and start Scarlet again."
            ),
        );
    }
}
