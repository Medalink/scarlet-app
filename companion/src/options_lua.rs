//! The text of Options.lua (`ScarletOptions`): the leveling options the player chose in the app, as the app wrote
//! them to `options.json` in the data folder. The addon applies the file once per `made` stamp.

use serde::{Deserialize, Serialize};

/// Where the app keeps the options, in the data folder.
pub const OPTIONS_FILE: &str = "options.json";

/// The pace choices of the addon's XP bar.
pub const PACES: [&str; 3] = ["quarter", "hour", "session"];

/// The tick counts of the addon's XP bar.
pub const TICKS: [i64; 3] = [0, 4, 10];

/// The addon settings the app can set.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct OptionsSet {
    pub bar: bool,
    pub pace: String,
    pub ticks: i64,
    pub summary: bool,
    pub danger: bool,
    pub tooltips: bool,
}

/// One addon setting the app can set, named as `options.json` lists it.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum OptionField {
    Bar,
    Pace,
    Ticks,
    Summary,
    Danger,
    Tooltips,
}

impl OptionField {
    pub const ALL: [OptionField; 6] = [
        OptionField::Bar,
        OptionField::Pace,
        OptionField::Ticks,
        OptionField::Summary,
        OptionField::Danger,
        OptionField::Tooltips,
    ];
}

impl OptionsSet {
    /// Whether the addon would accept every value.
    pub fn valid(&self) -> bool {
        PACES.contains(&self.pace.as_str()) && TICKS.contains(&self.ticks)
    }

    /// The settings whose values differ from `other`.
    pub fn differing(&self, other: &OptionsSet) -> Vec<OptionField> {
        OptionField::ALL
            .into_iter()
            .filter(|f| match f {
                OptionField::Bar => self.bar != other.bar,
                OptionField::Pace => self.pace != other.pace,
                OptionField::Ticks => self.ticks != other.ticks,
                OptionField::Summary => self.summary != other.summary,
                OptionField::Danger => self.danger != other.danger,
                OptionField::Tooltips => self.tooltips != other.tooltips,
            })
            .collect()
    }
}

/// The content of `options.json`. `made` is when the player last changed the options in the app, 0 with none set.
/// `fields` names the settings Options.lua carries: those that differ from what the addon last reported, so a change
/// made in game to any other setting stands. None carries every setting (the addon had reported nothing).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct OptionsFile {
    pub made: i64,
    pub set: Option<OptionsSet>,
    pub fields: Option<Vec<OptionField>>,
}

/// Reads `options.json` from the data folder; None when it is missing or unreadable.
pub fn read_options(out: &std::path::Path) -> Option<OptionsFile> {
    serde_json::from_str(&std::fs::read_to_string(out.join(OPTIONS_FILE)).ok()?).ok()
}

/// Writes `options.json` into the data folder, beside the file it replaces so a reader never sees half of it.
pub fn write_options(out: &std::path::Path, file: &OptionsFile) -> std::io::Result<()> {
    let text = serde_json::to_string_pretty(file).map_err(std::io::Error::other)?;
    std::fs::create_dir_all(out)?;
    crate::export::write_atomic(&out.join(OPTIONS_FILE), &format!("{text}\n"))
}

/// The text of Options.lua. Without a valid setting the file carries `made = 0` and no fields, so the addon file
/// always exists and the addon leaves every setting alone. Otherwise it carries only the settings `fields` names.
pub fn options_lua(file: Option<&OptionsFile>) -> String {
    let Some((f, s)) = file.and_then(|f| Some((f, f.set.as_ref().filter(|s| s.valid())?))) else {
        return "ScarletOptions = { v = 1, made = 0 }\n".to_string();
    };
    let carries = |field: OptionField| f.fields.as_ref().is_none_or(|l| l.contains(&field));
    let mut bar = Vec::new();
    if carries(OptionField::Bar) {
        bar.push(format!("enabled = {}", s.bar));
    }
    if carries(OptionField::Pace) {
        bar.push(format!("pace = \"{}\"", s.pace));
    }
    if carries(OptionField::Ticks) {
        bar.push(format!("ticks = {}", s.ticks));
    }
    let mut parts = vec!["v = 1".to_string(), format!("made = {}", f.made)];
    if !bar.is_empty() {
        parts.push(format!("xpbar = {{ {} }}", bar.join(", ")));
    }
    for (field, name, on) in [
        (OptionField::Summary, "summary", s.summary),
        (OptionField::Danger, "danger", s.danger),
        (OptionField::Tooltips, "tooltips", s.tooltips),
    ] {
        if carries(field) {
            parts.push(format!("{name} = {on}"));
        }
    }
    format!("ScarletOptions = {{ {} }}\n", parts.join(", "))
}
