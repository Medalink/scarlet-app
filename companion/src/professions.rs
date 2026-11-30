//! A character's gathers, what each gather put in the bags, and its crafts, read from its lines by the same decoder the
//! website runs on an upload (`scarlet-part`), so a figure here and the same figure there come from one reading. The
//! decoder is made fresh at every `S` line and finished at the next one, as it is for each uploaded session.

use scarlet_part::professions::{Here, Present, Professions};
use scarlet_part::rows::Rows;
use serde::Deserialize;

/// The line codes the decoder reads. Any other line is skipped before it is looked at.
const READ: [&str; 13] = [
    "P", "F", "G", "SL", "C", "CH", "LO", "O", "TS", "CB", "CS", "RD", "CR",
];

/// A gathering attempt: a cast of fishing, herbalism, mining or skinning.
#[derive(Clone, Debug, Deserialize)]
pub struct Gather {
    pub session: i64,
    pub at: i64,
    /// `fish`, `herb`, `ore` or `skin`.
    pub kind: String,
    pub seconds: Option<f64>,
    pub map: Option<i64>,
    pub x: Option<i64>,
    pub y: Option<i64>,
    pub skill_up: bool,
}

/// One item that came out of the loot window of a gathering attempt.
#[derive(Clone, Debug, Deserialize)]
pub struct GatherItem {
    pub at: i64,
    pub kind: String,
    pub item_id: i64,
    pub quantity: i64,
}

/// One craft.
#[derive(Clone, Debug, Deserialize)]
pub struct Craft {
    pub at: i64,
    pub item_id: Option<i64>,
    pub quantity: Option<i64>,
    pub recipe_id: Option<i64>,
    pub profession_id: Option<i64>,
    pub skill_up: bool,
}

#[derive(Default, Debug)]
pub struct Decoded {
    pub gathers: Vec<Gather>,
    pub items: Vec<GatherItem>,
    pub crafts: Vec<Craft>,
}

#[derive(Deserialize)]
#[serde(tag = "t")]
enum Row {
    #[serde(rename = "gathers")]
    Gather(Gather),
    #[serde(rename = "gather_items")]
    Item(GatherItem),
    #[serde(rename = "crafts")]
    Craft(Craft),
}

/// Whether the decoder reads lines of this code.
pub fn reads(code: &str) -> bool {
    READ.contains(&code)
}

/// The crafting skill line (`profession_id` of a craft) a trade-skill id belongs to: the id itself, or the line of the
/// child skill the client reports for a profession's expansion.
pub fn skill_line(id: i64) -> i64 {
    match id {
        2937 => 171,
        2938 => 164,
        2939 => 185,
        2940 => 333,
        2941 => 202,
        2942 => 129,
        2945 => 165,
        2948 => 197,
        other => other,
    }
}

fn finish(prof: Professions, session: i64, out: &mut Decoded) {
    let mut text = String::new();
    prof.finish(
        session,
        Present {
            professions: true,
            loot: true,
        },
        &mut Rows::new(&mut text),
    );
    for line in text.lines() {
        match serde_json::from_str::<Row>(line) {
            Ok(Row::Gather(g)) => out.gathers.push(g),
            Ok(Row::Item(i)) => out.items.push(i),
            Ok(Row::Craft(c)) => out.crafts.push(c),
            Err(_) => {}
        }
    }
}

/// Reads the lines of one character in time order, positions (`P`) in place among them, one decoder to a session.
pub fn decode<'a>(lines: impl IntoIterator<Item = (i64, &'a str, &'a [String])>) -> Decoded {
    let here = Here {
        level: None,
        zone_id: None,
    };
    let mut out = Decoded::default();
    let (mut prof, mut session, mut dirty) = (Professions::default(), 0, false);
    for (ms, code, fields) in lines {
        if code == "S" && dirty {
            finish(std::mem::take(&mut prof), session, &mut out);
            session += 1;
            dirty = false;
        }
        if !reads(code) {
            continue;
        }
        let f: Vec<&str> = fields.iter().map(String::as_str).collect();
        prof.on_line(ms, code, &f, here);
        dirty = true;
    }
    if dirty {
        finish(prof, session, &mut out);
    }
    out
}
