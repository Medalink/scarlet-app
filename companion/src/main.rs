//! scarlet: companion CLI for the Scarlet WoW addon. Turns SavedVariables
//! chunk records into a readable .txt per character plus a zstd upload
//! payload, per docs/FORMAT.md.

use lexopt::prelude::*;
use scarlet::upload::cli;
use scarlet::{DEFAULT_WOW, err, export, out};
use std::error::Error;
use std::path::PathBuf;

fn main() {
    if let Err(e) = run() {
        err!("scarlet: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut words: Vec<String> = Vec::new();
    let mut wows: Vec<PathBuf> = Vec::new();
    let mut out: Option<PathBuf> = None;
    let mut settings: Option<PathBuf> = None;
    let mut up = cli::Args::default();
    let mut ap = lexopt::Parser::from_env();
    while let Some(arg) = ap.next()? {
        match arg {
            Long("wow") => wows.push(ap.value()?.into()),
            Long("out") => out = Some(ap.value()?.into()),
            Long("settings") => settings = Some(ap.value()?.into()),
            Long("character") => up.character = Some(ap.value()?.string()?),
            Long("server") => up.server = Some(ap.value()?.string()?),
            Long("group") => up.groups.push(ap.value()?.string()?),
            Long("set-character") => up.characters.push(ap.value()?.string()?),
            Long("yes") => up.yes = true,
            Long("enable") => up.enable = true,
            Long("disable") => up.disable = true,
            Value(v) => words.push(v.string()?),
            _ => return Err(arg.unexpected().into()),
        }
    }
    let Some(cmd) = words.first().cloned() else {
        err!("usage: scarlet <export|watch|logs|sales|upload> [--wow <dir>]... [--out <dir>]");
        std::process::exit(2);
    };
    let out = out
        .or_else(|| std::env::var("SCARLET_OUT").ok().map(PathBuf::from))
        .unwrap_or_else(default_out);
    let settings = settings
        .or_else(|| std::env::var("SCARLET_SETTINGS").ok().map(PathBuf::from))
        .unwrap_or_else(default_settings);
    if cmd == "upload" {
        up.words = words[1..].to_vec();
        up.out = out;
        up.settings = settings;
        return Ok(cli::run(up)?);
    }
    scarlet::site::set_use_cache(
        scarlet::upload::config::load(&settings)
            .is_ok_and(|c| c.enabled && c.server_problem().is_none()),
    );
    if cmd == "join" || cmd == "separate" {
        let rest = &words[1..];
        return match (cmd.as_str(), rest) {
            ("join", [former, current]) => {
                let shown = scarlet::renames::join_names(&out, former, current)?;
                out!("{former} is shown as {shown}");
                Ok(())
            }
            ("separate", [former]) => {
                scarlet::renames::separate_name(&out, former)?;
                out!("{former} is shown as its own character");
                Ok(())
            }
            ("join", _) => Err("usage: scarlet join <former> <current> [--out <dir>]".into()),
            _ => Err("usage: scarlet separate <former> [--out <dir>]".into()),
        };
    }
    if cmd == "sales" {
        if words.len() > 1 {
            return Err("unexpected argument".into());
        }
        if !scarlet::sales::report(&out)? {
            return Err("sales do not add up".into());
        }
        return Ok(());
    }
    if words.len() > 1 {
        return Err("unexpected argument".into());
    }
    if wows.is_empty() {
        wows.push(PathBuf::from(DEFAULT_WOW));
    }
    for wow in wows.iter().filter(|w| !w.is_dir()) {
        err!(
            "scarlet: {} does not exist; pass --wow <the World of Warcraft folder>",
            wow.display()
        );
    }
    match cmd.as_str() {
        "export" => export::export_all(&wows, &out),
        "watch" => export::watch_all(&wows, &out),
        "logs" => export::logs_all(&wows, &out),
        other => Err(format!(
            "unknown command '{other}' (use export, watch, logs, sales or upload)"
        )
        .into()),
    }
}

/// `<exe dir>\data`.
fn default_out() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join("data")))
        .unwrap_or_else(|| PathBuf::from("data"))
}

/// `<exe dir>\settings.json`, the app's portable settings file.
fn default_settings() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join("settings.json")))
        .unwrap_or_else(|| PathBuf::from("settings.json"))
}
