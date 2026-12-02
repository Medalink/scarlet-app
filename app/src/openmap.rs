//! The game's own map rectangles (`openmap_maps.json`, made by `tools/openmap-maps.mjs`) and the files of the
//! OpenMap addon the player has installed (https://github.com/openmap-world/openmap), read in place and never
//! written to. None of the addon's art or data is copied into this repository. The art is Blizzard's.
//!
//! This module knows nothing of Tauri.

use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

const WEBP_QUALITY: f32 = 90.0;

#[derive(Deserialize)]
struct Table {
    maps: Vec<Entry>,
}

/// One row of the client's UiMapAssignment: the part of a map's sheet (`min`..`max`) that lies
/// on world continent `c` between `r` = [x0, y0, x1, y1] in yards.
#[derive(Deserialize, Clone)]
struct Rect {
    c: u32,
    r: [f64; 4],
}

#[derive(Deserialize)]
pub struct Entry {
    pub id: u32,
    pub name: String,
    #[serde(flatten)]
    rect: Option<Rect>,
}

#[allow(
    clippy::expect_used,
    reason = "the table is a file compiled into the app, so a parse failure is a build defect"
)]
fn table() -> &'static Table {
    static T: std::sync::OnceLock<Table> = std::sync::OnceLock::new();
    T.get_or_init(|| {
        serde_json::from_str(include_str!("openmap_maps.json")).expect("openmap_maps.json is valid")
    })
}

/// The game's maps with their rectangles.
pub fn maps() -> &'static [Entry] {
    &table().maps
}

/// The world continent a map lies on and the rectangle its sheet covers there in yards, as `[south, east, north, west]`.
/// `None` for the world map, which lies on no continent.
pub fn place(e: &Entry) -> Option<(u32, [f64; 4])> {
    e.rect.as_ref().map(|r| (r.c, r.r))
}

/// An OpenMap install: its folder and the version its TOC names.
#[derive(Clone)]
pub struct Install {
    dir: PathBuf,
    pub version: String,
}

/// Why OpenMap was not found, as the words the Map view and Settings switch on.
pub const NO_WOW: &str = "no-wow";
pub const NO_FOREVER: &str = "no-forever";
pub const NO_ADDON: &str = "no-addon";
pub const BROKEN_ADDON: &str = "broken-addon";

impl Install {
    /// OpenMap inside a WoW Forever install, when its files are all there.
    pub fn find(wow: &Path) -> Option<Install> {
        Install::probe(wow).ok()
    }

    /// Like `find`, and says which part is missing when OpenMap is not usable.
    pub fn probe(wow: &Path) -> Result<Install, &'static str> {
        // An empty path would join onto the working folder.
        if wow.as_os_str().is_empty() || !wow.is_dir() {
            return Err(NO_WOW);
        }
        let forever = wow.join("_forever_");
        if !forever.is_dir() {
            return Err(NO_FOREVER);
        }
        let dir = forever.join("Interface").join("AddOns").join("OpenMap");
        let toc = fs::read(dir.join("OpenMap.toc")).map_err(|_| NO_ADDON)?;
        if !dir.join("Data/Forever/ZoneArt.lua").is_file()
            || !dir.join("Media/Textures/Forever/MapZones").is_dir()
        {
            return Err(BROKEN_ADDON);
        }
        let version = String::from_utf8_lossy(&toc)
            .lines()
            .find_map(|l| l.trim_start_matches('\u{feff}').strip_prefix("## Version:"))
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "unknown".into());
        Ok(Install { dir, version })
    }

    pub(crate) fn addon_file(&self, inside: &str) -> PathBuf {
        self.dir.join(inside)
    }
}
// ---------------------------------------------------------------- BLP

/// A decoded picture: RGBA, 8 bits a channel.
pub struct Image {
    pub(crate) w: usize,
    pub(crate) h: usize,
    pub(crate) px: Vec<u8>,
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Decodes mip `level` of a BLP2 file compressed with DXT1, DXT3 or DXT5, the only kinds the tiles use.
pub fn decode_blp(file: &[u8], level: u32) -> Result<Image, String> {
    if file.get(..4) != Some(b"BLP2") || u32_at(file, 4) != Some(1) {
        return Err("not a BLP2 file".into());
    }
    let Some(head) = file.get(8..11) else {
        return Err("short BLP".into());
    };
    // Encoding, alpha bits (not needed: the alpha type says how the blocks are laid out), alpha type.
    let (encoding, alpha_type) = (head[0], head[2]);
    if encoding != 2 {
        return Err(format!("BLP encoding {encoding} is not DXT"));
    }
    let w = u32_at(file, 12).ok_or("short BLP")? as usize;
    let h = u32_at(file, 16).ok_or("short BLP")? as usize;
    if w == 0 || h == 0 || w > 4096 || h > 4096 {
        return Err("BLP size out of range".into());
    }
    let level = level as usize;
    let offset = u32_at(file, 20 + 4 * level).ok_or("short BLP")? as usize;
    let size = u32_at(file, 84 + 4 * level).ok_or("short BLP")? as usize;
    let (mw, mh) = ((w >> level).max(1), (h >> level).max(1));
    if level > 15 || size == 0 {
        return Err("BLP has no such mip".into());
    }
    let data = file
        .get(offset..offset + size)
        .ok_or("BLP mip is past the end of the file")?;
    // The alpha type picks the compression: 0 is DXT1 (8-byte blocks, with a 1-bit alpha when the
    // colours say so), 1 is DXT3 and 7 is DXT5 (16-byte blocks).
    let block = match alpha_type {
        0 => 8,
        1 | 7 => 16,
        t => return Err(format!("BLP alpha type {t} is not DXT1, DXT3 or DXT5")),
    };
    let (bw, bh) = (mw.div_ceil(4), mh.div_ceil(4));
    if data.len() < bw * bh * block {
        return Err("BLP mip is short".into());
    }
    let mut px = vec![0u8; mw * mh * 4];
    for by in 0..bh {
        for bx in 0..bw {
            let b = &data[(by * bw + bx) * block..][..block];
            let (alpha, color) = if block == 16 {
                b.split_at(8)
            } else {
                (&b[..0], b)
            };
            let mut a = [255u8; 16];
            if block == 16 {
                if alpha_type == 7 {
                    let (a0, a1) = (alpha[0] as u32, alpha[1] as u32);
                    let mut pal = [0u8; 8];
                    pal[0] = a0 as u8;
                    pal[1] = a1 as u8;
                    for k in 1..=(if a0 > a1 { 6 } else { 4 }) {
                        pal[k + 1] = if a0 > a1 {
                            (((7 - k as u32) * a0 + k as u32 * a1) / 7) as u8
                        } else {
                            (((5 - k as u32) * a0 + k as u32 * a1) / 5) as u8
                        };
                    }
                    if a0 <= a1 {
                        pal[6] = 0;
                        pal[7] = 255;
                    }
                    let bits = u64::from_le_bytes([
                        alpha[2], alpha[3], alpha[4], alpha[5], alpha[6], alpha[7], 0, 0,
                    ]);
                    for (k, out) in a.iter_mut().enumerate() {
                        *out = pal[((bits >> (3 * k)) & 7) as usize];
                    }
                } else {
                    // DXT3: four bits of alpha a pixel.
                    for (k, out) in a.iter_mut().enumerate() {
                        let nib = (alpha[k / 2] >> (4 * (k % 2))) & 15;
                        *out = nib * 17;
                    }
                }
            }
            let c0 = u16::from_le_bytes([color[0], color[1]]);
            let c1 = u16::from_le_bytes([color[2], color[3]]);
            let rgb = |c: u16| {
                let (r, g, b) = ((c >> 11) & 31, (c >> 5) & 63, c & 31);
                [
                    ((r << 3) | (r >> 2)) as u32,
                    ((g << 2) | (g >> 4)) as u32,
                    ((b << 3) | (b >> 2)) as u32,
                ]
            };
            let (p0, p1) = (rgb(c0), rgb(c1));
            let mut pal = [[0u32; 4]; 4];
            pal[0] = [p0[0], p0[1], p0[2], 255];
            pal[1] = [p1[0], p1[1], p1[2], 255];
            // Only DXT1 (no alpha block) has the three-colour mode with a clear fourth.
            if c0 > c1 || block == 16 {
                for k in 0..3 {
                    pal[2][k] = (2 * p0[k] + p1[k]) / 3;
                    pal[3][k] = (p0[k] + 2 * p1[k]) / 3;
                }
                pal[2][3] = 255;
                pal[3][3] = 255;
            } else {
                for k in 0..3 {
                    pal[2][k] = (p0[k] + p1[k]) / 2;
                }
                pal[2][3] = 255;
            }
            let idx = u32::from_le_bytes([color[4], color[5], color[6], color[7]]);
            for k in 0..16 {
                let (x, y) = (bx * 4 + k % 4, by * 4 + k / 4);
                if x >= mw || y >= mh {
                    continue;
                }
                let c = pal[((idx >> (2 * k)) & 3) as usize];
                let o = (y * mw + x) * 4;
                px[o] = c[0] as u8;
                px[o + 1] = c[1] as u8;
                px[o + 2] = c[2] as u8;
                px[o + 3] = if block == 16 { a[k] } else { c[3] as u8 };
            }
        }
    }
    Ok(Image { w: mw, h: mh, px })
}

pub(crate) fn encode(rgb: &[u8], w: u32, h: u32) -> Vec<u8> {
    webp::Encoder::from_rgb(rgb, w, h)
        .encode(WEBP_QUALITY)
        .to_vec()
}

/// A cached picture, when the file is a whole WebP: a half-written file or junk is a miss.
pub(crate) fn cached(file: &Path) -> Option<Vec<u8>> {
    let bytes = fs::read(file).ok()?;
    let whole = bytes.len() > 12
        && &bytes[..4] == b"RIFF"
        && &bytes[8..12] == b"WEBP"
        && u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize == bytes.len() - 8;
    whole.then_some(bytes)
}

/// Writes `file` whole or not at all: to a temp name of its own (so two writers never share one),
/// flushed to disk, then renamed over it.
fn write_whole(file: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let tmp = file.with_file_name(format!(
        "{name}.{}.{}.tmp",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let put = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, file)
    })();
    if let Err(e) = put {
        let _ = fs::remove_file(&tmp);
        return Err(format!("{}: {e}", file.display()));
    }
    Ok(())
}

/// Caches a picture, and removes the pictures of older versions.
pub(crate) fn store(dir: &Path, file: &Path, bytes: &[u8]) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let _ = write_whole(file, bytes);
    prune(dir);
}

/// Deletes the other versions' folders next to `keep`: `<version>-<number>` folders holding only
/// pictures this module wrote.
fn prune(keep: &Path) {
    // Temp files a crashed write left here; a writer still going has had far less than an hour.
    for f in fs::read_dir(keep).into_iter().flatten().flatten() {
        let old = f.metadata().and_then(|m| m.modified()).is_ok_and(|t| {
            t.elapsed()
                .is_ok_and(|age| age > std::time::Duration::from_secs(3600))
        });
        if old && f.path().extension().is_some_and(|x| x == "tmp") {
            let _ = fs::remove_file(f.path());
        }
    }
    let Some(parent) = keep.parent() else { return };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        let ours = p.is_dir()
            && p != keep
            && name
                .rsplit_once('-')
                .is_some_and(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if !ours {
            continue;
        }
        let files: Vec<_> = fs::read_dir(&p)
            .map(|d| d.flatten().collect())
            .unwrap_or_default();
        if files.iter().all(|f| {
            f.path()
                .extension()
                .is_some_and(|x| x == "webp" || x == "tmp")
        }) {
            for f in files {
                let _ = fs::remove_file(f.path());
            }
            let _ = fs::remove_dir(&p);
        }
    }
}
