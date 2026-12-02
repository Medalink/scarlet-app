//! Scarlet companion library: reads the addon's SavedVariables chunks
//! (docs/FORMAT.md), exports them to text and zstd payloads, and renders
//! events. Shared by the `scarlet` CLI and the desktop app.

#[macro_export]
macro_rules! out {
    () => {
        $crate::out!("")
    };
    ($($arg:tt)*) => {{
        use ::std::io::Write as _;
        let _ = ::std::writeln!(::std::io::stdout().lock(), $($arg)*);
    }};
}

#[macro_export]
macro_rules! err {
    ($($arg:tt)*) => {{
        use ::std::io::Write as _;
        let _ = ::std::writeln!(::std::io::stderr().lock(), $($arg)*);
    }};
}

pub mod addons;
pub mod agg;
pub mod archive;
pub mod art;
pub mod clientcache;
pub mod combatlog;
pub mod counts;
pub mod dungeonjournal;
pub mod dungeons;
pub mod events;
pub mod export;
pub mod feats_catalog;
pub mod featscore;
pub mod fishing;
pub mod foreverfishing;
pub mod gamedir;
pub mod goals;
pub mod goals_lua;
pub mod import;
pub mod importarchive;
pub mod intel;
pub mod inventory;
pub mod joins;
pub mod killplaces;
pub mod legacy;
pub mod lifetime;
pub mod loot;
pub mod lua;
pub mod market_lua;
pub mod marks;
pub mod mastercraft;
pub mod naowhforever;
pub mod overview;
pub mod professions;
pub mod recap;
pub mod renames;
pub mod rxp;
pub mod sales;
pub mod site;
pub mod tables;
pub mod talents;
pub mod upload;
pub mod wdb;
pub mod world_lua;

pub use scarlet_part as part;

pub const DEFAULT_WOW: &str = r"F:\Games\World of Warcraft";
