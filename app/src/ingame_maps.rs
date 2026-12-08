//! The Survey maps inside the game: Settings > Map > In-game Scarlet maps installs layered BLP textures and a
//! manifest into `Interface\AddOns\ScarletData` of each WoW folder, where the Scarlet addon draws them.
//!
//! A map with a detail file (see `mapdetail`) is drawn as four layers (`survey`): `b_` base, `t_` topology lines,
//! `g_` buildings and `o_` the dim mask outside the zone. A map with only a bundled sheet (continents, the world,
//! the two cities inside a model) is its sheet as `b_` tiles. Every layer is cut into 512 pixel tiles named
//! `<layer>_<column>_<row>.blp` in `Maps\<map>\`, and `Maps.lua` lists, for each map, which tiles exist as a bit mask
//! (bit `row * cols + col`). `.scarlet-maps.json` records the source each map was drawn from, so an install draws
//! again only what changed. Nothing here writes outside `ScarletData`, and nothing writes into a link or a checkout.
//!
//! Status reads files only. An install is an explicit ask, so it may fetch the website's list and detail files.

use crate::blp;
use crate::commands::{blocking, state};
use crate::mapart;
use crate::mapdetail::{self, Planned, ZoneState};
use crate::openmap;
use crate::sdtl;
use crate::survey::{self, Layer};
use scarlet::export;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const RENDERER: u32 = 1;
const RECORD_VERSION: u32 = 1;
const STATE_FILE: &str = ".scarlet-maps.json";
const MAPS_LUA: &str = "Maps.lua";
const MAPS_DIR: &str = "Maps";
const TILE: usize = 512;
const MAX_TILES: u32 = 32;
const MAX_WORKERS: usize = 4;
const ZEPHRAS_ISLE: u32 = 2521;

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Checking,
    Downloading,
    Rendering,
    Finishing,
}

/// What the install is doing, as Settings > Map shows it.
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InstallState {
    Idle,
    Running {
        phase: Phase,
        current_zone: String,
        done: u32,
        total: u32,
        bytes_done: u64,
        bytes_total: u64,
    },
}

static STATE: Mutex<InstallState> = Mutex::new(InstallState::Idle);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_running() -> bool {
    matches!(current_state(), InstallState::Running { .. })
}

fn current_state() -> InstallState {
    STATE.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

struct Guard;

impl Drop for Guard {
    fn drop(&mut self) {
        *STATE.lock().unwrap_or_else(PoisonError::into_inner) = InstallState::Idle;
    }
}

fn begin() -> Option<Guard> {
    let mut state = STATE.lock().unwrap_or_else(PoisonError::into_inner);
    if matches!(*state, InstallState::Running { .. }) {
        return None;
    }
    CANCEL.store(false, Ordering::SeqCst);
    *state = InstallState::Running {
        phase: Phase::Checking,
        current_zone: String::new(),
        done: 0,
        total: 0,
        bytes_done: 0,
        bytes_total: 0,
    };
    Some(Guard)
}

fn publish(report: &(impl Fn(&InstallState) + Sync), next: InstallState) {
    *STATE.lock().unwrap_or_else(PoisonError::into_inner) = next.clone();
    report(&next);
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct Geometry {
    w: u32,
    h: u32,
    cols: u32,
    rows: u32,
}

impl Geometry {
    fn of(w: usize, h: usize) -> Option<Geometry> {
        if !(2..=4096).contains(&w) || !(2..=4096).contains(&h) {
            return None;
        }
        let cols = u32::try_from(w.div_ceil(TILE)).ok()?;
        let rows = u32::try_from(h.div_ceil(TILE)).ok()?;
        let count = cols.checked_mul(rows)?;
        (count <= MAX_TILES).then_some(Geometry {
            w: w as u32,
            h: h as u32,
            cols,
            rows,
        })
    }

    fn valid(self) -> bool {
        (2..=4096).contains(&self.w)
            && (2..=4096).contains(&self.h)
            && self.cols > 0
            && self.rows > 0
            && self
                .cols
                .checked_mul(self.rows)
                .is_some_and(|n| n <= MAX_TILES)
    }

    fn bit(self, col: u32, row: u32) -> u32 {
        1 << (row * self.cols + col)
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
struct Masks {
    #[serde(default)]
    base: u32,
    #[serde(default)]
    topo: u32,
    #[serde(default)]
    bld: u32,
    #[serde(default)]
    out: u32,
}

impl Masks {
    fn get(self, layer: Layer) -> u32 {
        match layer {
            Layer::Base => self.base,
            Layer::Topo => self.topo,
            Layer::Bld => self.bld,
            Layer::Out => self.out,
        }
    }

    fn add(&mut self, layer: Layer, bit: u32) {
        match layer {
            Layer::Base => self.base |= bit,
            Layer::Topo => self.topo |= bit,
            Layer::Bld => self.bld |= bit,
            Layer::Out => self.out |= bit,
        }
    }

    fn layered(self) -> bool {
        self.topo | self.bld | self.out != 0
    }
}

#[derive(Clone, PartialEq, Eq)]
enum Source {
    Detail(String),
    Sheet(String),
}

impl Source {
    fn key(&self) -> String {
        match self {
            Source::Detail(sha) => format!("detail:{sha}"),
            Source::Sheet(sha) => format!("sheet:{sha}"),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct MapRecord {
    src: String,
    rev: u32,
    #[serde(flatten)]
    geometry: Geometry,
    #[serde(flatten)]
    masks: Masks,
}

impl MapRecord {
    fn tile_names(&self) -> impl Iterator<Item = String> + '_ {
        Layer::ALL.into_iter().flat_map(move |layer| {
            let g = self.geometry;
            let mask = self.masks.get(layer);
            (0..g.cols * g.rows)
                .filter(move |bit| (mask >> bit) & 1 == 1)
                .map(move |bit| tile_name(layer, bit % g.cols, bit / g.cols))
        })
    }
}

fn tile_name(layer: Layer, col: u32, row: u32) -> String {
    format!("{}_{col}_{row}.blp", layer.prefix())
}

#[derive(Default, Serialize, Deserialize)]
struct Record {
    #[serde(default)]
    ver: u32,
    #[serde(default)]
    maps: BTreeMap<u32, MapRecord>,
}

fn read_record(data: &Path) -> Record {
    let mut rec = fs::read(data.join(STATE_FILE))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Record>(&raw).ok())
        .filter(|r| r.ver == RECORD_VERSION)
        .unwrap_or_default();
    rec.maps.retain(|_, m| m.geometry.valid());
    rec
}

fn present_in(data: &Path, id: u32, record: &MapRecord) -> bool {
    let have: HashSet<String> = fs::read_dir(data.join(MAPS_DIR).join(id.to_string()))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    record.tile_names().all(|name| have.contains(&name))
}

fn whole<'a>(data: &Path, id: u32, record: &'a MapRecord) -> Option<&'a MapRecord> {
    (record.rev == RENDERER && present_in(data, id, record)).then_some(record)
}

fn up_to_date(data: &Path, id: u32, record: Option<&MapRecord>, source: &Source) -> bool {
    record
        .and_then(|r| whole(data, id, r))
        .is_some_and(|r| r.src == source.key())
}

struct Target {
    wow: PathBuf,
    data: Result<PathBuf, String>,
}

struct Env {
    paths: mapdetail::Paths,
    ids: Vec<u32>,
    targets: Vec<Target>,
}

struct Plan {
    source: Source,
    detail: Option<Planned>,
}

fn sheet_path(paths: &mapdetail::Paths, id: u32) -> Option<PathBuf> {
    Some(
        paths
            .resources
            .as_ref()?
            .join("dark")
            .join(format!("{id}.webp")),
    )
}

fn map_ids(paths: &mapdetail::Paths) -> Vec<u32> {
    let mut ids: BTreeSet<u32> = openmap::maps().iter().map(|e| e.id).collect();
    ids.insert(ZEPHRAS_ISLE);
    if let Some(resources) = &paths.resources {
        for file in fs::read_dir(resources.join("dark"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let path = file.path();
            if path.extension().is_some_and(|x| x == "webp")
                && let Some(id) = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.parse().ok())
            {
                ids.insert(id);
            }
        }
    }
    ids.into_iter().collect()
}

fn env(app: &AppHandle) -> Env {
    let paths = mapart::detail_paths(app);
    let folders = state(app)
        .settings
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .folders();
    Env {
        ids: map_ids(&paths),
        targets: folders
            .into_iter()
            .map(|wow| Target {
                data: export::maps_data_dir(&wow, false),
                wow,
            })
            .collect(),
        paths,
    }
}

fn plans(env: &Env, online: bool) -> BTreeMap<u32, Plan> {
    let details = mapdetail::plan(&env.paths, &env.ids, online);
    env.ids
        .iter()
        .filter_map(|&id| {
            let plan = match details.get(&id) {
                Some(p) => Plan {
                    source: Source::Detail(p.sha256.clone()),
                    detail: Some(p.clone()),
                },
                None => {
                    let (_, sha) = mapdetail::bundled_sha256(&sheet_path(&env.paths, id)?)?;
                    Plan {
                        source: Source::Sheet(sha),
                        detail: None,
                    }
                }
            };
            Some((id, plan))
        })
        .collect()
}

#[derive(Serialize)]
pub struct WowTarget {
    path: String,
    writable: bool,
    reason: Option<String>,
}

#[derive(Serialize)]
pub struct Status {
    installed_maps: u32,
    layered_maps: u32,
    total_maps: u32,
    bytes_on_disk: u64,
    needs_update: bool,
    wow_targets: Vec<WowTarget>,
    maps_dir: String,
    state: InstallState,
}

fn status(env: &Env) -> Status {
    let wow_targets = env
        .targets
        .iter()
        .map(|t| WowTarget {
            path: t.wow.display().to_string(),
            writable: t.data.is_ok(),
            reason: t.data.as_ref().err().cloned(),
        })
        .collect();
    let primary = env.targets.iter().find_map(|t| t.data.as_ref().ok());
    let mut out = Status {
        installed_maps: 0,
        layered_maps: 0,
        total_maps: env.ids.len() as u32,
        bytes_on_disk: 0,
        needs_update: false,
        wow_targets,
        maps_dir: primary
            .map(|d| d.join(MAPS_DIR).display().to_string())
            .unwrap_or_default(),
        state: current_state(),
    };
    let Some(data) = primary else {
        return out;
    };
    let record = read_record(data);
    for (id, rec) in &record.maps {
        if whole(data, *id, rec).is_some() {
            out.installed_maps += 1;
            out.layered_maps += u32::from(rec.masks.layered());
        }
    }
    out.bytes_on_disk = mapdetail::dir_bytes(&data.join(MAPS_DIR));
    if out.installed_maps > 0 {
        let planned = plans(env, false);
        out.needs_update = env
            .targets
            .iter()
            .filter_map(|t| t.data.as_ref().ok())
            .any(|dir| {
                let rec = read_record(dir);
                planned
                    .iter()
                    .any(|(id, plan)| !up_to_date(dir, *id, rec.maps.get(id), &plan.source))
            });
    }
    out
}

struct Tile {
    layer: Layer,
    col: u32,
    row: u32,
    bytes: Vec<u8>,
}

struct Built {
    source: Source,
    geometry: Geometry,
    tiles: Vec<Tile>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    mapdetail::hex(&Sha256::digest(bytes))
}

fn tile_pixels(px: &[u8], w: usize, h: usize, col: usize, row: usize) -> Vec<u8> {
    let mut out = vec![0u8; TILE * TILE * 4];
    for y in 0..TILE {
        let sy = (row * TILE + y).min(h - 1);
        for x in 0..TILE {
            let sx = (col * TILE + x).min(w - 1);
            out[(y * TILE + x) * 4..][..4].copy_from_slice(&px[(sy * w + sx) * 4..][..4]);
        }
    }
    out
}

fn cut(layer: Layer, px: &[u8], g: Geometry, into: &mut Vec<Tile>) {
    let (w, h) = (g.w as usize, g.h as usize);
    for row in 0..g.rows {
        for col in 0..g.cols {
            let pixels = tile_pixels(px, w, h, col as usize, row as usize);
            if layer.has_alpha() && pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
                continue;
            }
            let bytes = if layer.has_alpha() {
                blp::encode_dxt5(&pixels, TILE, TILE)
            } else {
                blp::encode_dxt1(&pixels, TILE, TILE)
            };
            into.push(Tile {
                layer,
                col,
                row,
                bytes,
            });
        }
    }
}

fn from_detail(bytes: &[u8]) -> Result<Built, String> {
    let detail = sdtl::decode(bytes)?;
    let (w, h) = survey::sheet_size(&detail.frame).ok_or("the map frame has invalid dimensions")?;
    let max_span_x = (detail.ground.rows as f64) * detail.ground.cell * 4.0;
    let max_span_y = (detail.ground.columns as f64) * detail.ground.cell * 4.0;
    if !(detail.ground.cell > 0.0
        && detail.ground.cell.is_finite()
        && detail.frame.x_north - detail.frame.x_south <= max_span_x
        && detail.frame.y_west - detail.frame.y_east <= max_span_y)
    {
        return Err("the map frame does not match its ground grid".into());
    }
    let geometry = Geometry::of(w, h).ok_or("the map is too large for the tile mask")?;
    let mut tiles = Vec::new();
    survey::render(&detail, w, h, |layer, px| {
        cut(layer, &px, geometry, &mut tiles)
    });
    Ok(Built {
        source: Source::Detail(sha256_hex(bytes)),
        geometry,
        tiles,
    })
}

fn from_sheet(bytes: &[u8]) -> Result<Built, String> {
    let image = webp::Decoder::new(bytes)
        .decode()
        .ok_or("the bundled sheet is not readable")?;
    let (w, h) = (image.width() as usize, image.height() as usize);
    let rgba: Vec<u8> = if image.is_alpha() {
        image.to_vec()
    } else {
        image
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2], 255])
            .collect()
    };
    let geometry = Geometry::of(w, h).ok_or("the sheet is too large for the tile mask")?;
    let mut tiles = Vec::new();
    cut(Layer::Base, &rgba, geometry, &mut tiles);
    Ok(Built {
        source: Source::Sheet(sha256_hex(bytes)),
        geometry,
        tiles,
    })
}

fn build(env: &Env, id: u32, plan: &Plan) -> Result<(Built, Option<String>), String> {
    let mut why = String::new();
    if plan.detail.is_some() {
        match mapdetail::read_zone(&env.paths, id) {
            Some(bytes) => match from_detail(&bytes) {
                Ok(built) => return Ok((built, None)),
                Err(e) => why = e,
            },
            None => why = "its detail file is not on this PC".into(),
        }
    }
    let sheet = sheet_path(&env.paths, id)
        .and_then(|p| fs::read(p).ok())
        .ok_or_else(|| {
            if why.is_empty() {
                "no detail file and no bundled sheet".to_string()
            } else {
                why.clone()
            }
        })?;
    let note = (!why.is_empty()).then(|| format!("{why}; used bundled sheet"));
    Ok((from_sheet(&sheet)?, note))
}

fn plain_dir(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let dir = parent.join(name);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if export::is_link(&meta) || !meta.is_dir() => {
            Err(format!("{} is a link or a file; left alone", dir.display()))
        }
        Ok(_) => Ok(dir),
        Err(_) => fs::create_dir_all(&dir)
            .map(|()| dir.clone())
            .map_err(|e| format!("could not create {}: {e}", dir.display())),
    }
}

fn write_whole(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = dest.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let done = fs::write(&tmp, bytes).and_then(|()| fs::rename(&tmp, dest));
    if let Err(e) = done {
        let _ = fs::remove_file(&tmp);
        return Err(format!("could not write {}: {e}", dest.display()));
    }
    Ok(())
}

fn write_map(data: &Path, id: u32, built: &Built) -> Result<MapRecord, String> {
    let maps = plain_dir(data, MAPS_DIR)?;
    let dir = plain_dir(&maps, &id.to_string())?;
    let mut masks = Masks::default();
    let mut kept = HashSet::new();
    for t in &built.tiles {
        let name = tile_name(t.layer, t.col, t.row);
        write_whole(&dir.join(&name), &t.bytes)?;
        masks.add(t.layer, built.geometry.bit(t.col, t.row));
        kept.insert(name);
    }
    for file in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if !kept.contains(&name) && file.metadata().is_ok_and(|m| m.is_file()) {
            let _ = fs::remove_file(file.path());
        }
    }
    Ok(MapRecord {
        src: built.source.key(),
        rev: RENDERER,
        geometry: built.geometry,
        masks,
    })
}

fn maps_lua(record: &Record, made: u64) -> String {
    let mut out = String::from("ScarletMaps = {\n  ver = 1,\n");
    out.push_str(r#"  root = "Interface\\AddOns\\ScarletData\\Maps\\","#);
    out.push_str(&format!("\n  made = {made},\n  maps = {{\n"));
    for (id, rec) in &record.maps {
        let g = rec.geometry;
        out.push_str(&format!(
            "    [{id}] = {{ w = {}, h = {}, cell = {TILE}, cols = {}, rows = {}",
            g.w, g.h, g.cols, g.rows
        ));
        for layer in Layer::ALL {
            let mask = rec.masks.get(layer);
            if layer == Layer::Base || mask != 0 {
                out.push_str(&format!(", {} = {mask}", layer.lua_key()));
            }
        }
        out.push_str(" },\n");
    }
    out.push_str("  },\n}\n");
    out
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn finish_target(wow: &Path, data: &Path, record: &mut Record) -> Result<(), String> {
    record.ver = RECORD_VERSION;
    record.maps.retain(|id, rec| present_in(data, *id, rec));
    let lua = maps_lua(record, now_secs());
    let lua_path = data.join(MAPS_LUA);
    export::write_atomic(&lua_path, &lua)
        .map_err(|e| format!("could not write {}: {e}", lua_path.display()))?;
    let json = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    let json_path = data.join(STATE_FILE);
    export::write_atomic(&json_path, &format!("{json}\n"))
        .map_err(|e| format!("could not write {}: {e}", json_path.display()))?;
    export::list_maps_in_toc(wow)
}

/// How an install went, as `ingame-maps-changed` carries it.
#[derive(Serialize, Default)]
pub struct Summary {
    installed: u32,
    skipped: u32,
    failed: u32,
    cancelled: bool,
    error: Option<String>,
}

struct Writable {
    wow: PathBuf,
    data: PathBuf,
    record: Record,
    dirty: bool,
}

struct Job<'a> {
    id: u32,
    plan: &'a Plan,
    targets: Vec<usize>,
}

fn remember(slot: &Mutex<Option<String>>, error: String) {
    let mut first = slot.lock().unwrap_or_else(PoisonError::into_inner);
    first.get_or_insert(error);
}

fn running(phase: Phase, zone: &str, done: u32, total: u32, bytes: (u64, u64)) -> InstallState {
    InstallState::Running {
        phase,
        current_zone: zone.to_string(),
        done,
        total,
        bytes_done: bytes.0,
        bytes_total: bytes.1,
    }
}

fn download_missing(
    env: &Env,
    jobs: &[Job<'_>],
    report: &(impl Fn(&InstallState) + Sync),
    summary: &mut Summary,
) {
    let wanted: Vec<(u32, u64)> = jobs
        .iter()
        .filter_map(|j| {
            let planned = j.plan.detail.as_ref()?;
            matches!(
                planned.state,
                ZoneState::NotDownloaded | ZoneState::UpdateReady
            )
            .then_some((j.id, planned.bytes))
        })
        .collect();
    let total = wanted.len() as u32;
    let bytes_total: u64 = wanted.iter().map(|(_, b)| b).sum();
    let mut bytes_done = 0;
    for (k, (id, bytes)) in wanted.into_iter().enumerate() {
        if CANCEL.load(Ordering::SeqCst) {
            return;
        }
        let zone = mapdetail::zone_name(id);
        publish(
            report,
            running(
                Phase::Downloading,
                &zone,
                k as u32,
                total,
                (bytes_done, bytes_total),
            ),
        );
        if mapdetail::fetch_zone(&env.paths, id) {
            bytes_done += bytes;
        } else if summary.error.is_none() {
            summary.error = Some(format!(
                "Could not download {zone}; it is drawn from the detail on this PC or its bundled sheet."
            ));
        }
    }
}

fn render_all(
    env: &Env,
    jobs: &[Job<'_>],
    writable: &Mutex<Vec<Writable>>,
    report: &(impl Fn(&InstallState) + Sync),
) -> (u32, u32, Option<String>) {
    let workers = thread::available_parallelism()
        .map_or(2, std::num::NonZero::get)
        .clamp(1, MAX_WORKERS)
        .min(jobs.len().max(1));
    let next = AtomicUsize::new(0);
    let done = AtomicU32::new(0);
    let failed = AtomicU32::new(0);
    let installed = AtomicU32::new(0);
    let first_error = Mutex::new(None);
    let total = jobs.len() as u32;
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                while !CANCEL.load(Ordering::SeqCst) {
                    let Some(job) = jobs.get(next.fetch_add(1, Ordering::SeqCst)) else {
                        break;
                    };
                    let zone = mapdetail::zone_name(job.id);
                    publish(
                        report,
                        running(
                            Phase::Rendering,
                            &zone,
                            done.load(Ordering::SeqCst),
                            total,
                            (0, 0),
                        ),
                    );
                    let drawn = catch_unwind(AssertUnwindSafe(|| build(env, job.id, job.plan)))
                        .unwrap_or_else(|_| Err("the renderer stopped on this map".into()));
                    match drawn {
                        Ok((built, note)) => {
                            if let Some(note) = note {
                                remember(&first_error, format!("{zone}: {note}"));
                            }
                            if write_to_targets(job, &built, writable, &first_error) {
                                installed.fetch_add(1, Ordering::SeqCst);
                            } else {
                                failed.fetch_add(1, Ordering::SeqCst);
                            }
                        }
                        Err(e) => {
                            failed.fetch_add(1, Ordering::SeqCst);
                            remember(&first_error, format!("{zone}: {e}"));
                        }
                    }
                    let finished = done.fetch_add(1, Ordering::SeqCst) + 1;
                    publish(
                        report,
                        running(Phase::Rendering, &zone, finished, total, (0, 0)),
                    );
                }
            });
        }
    });
    let error = first_error
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner);
    (installed.into_inner(), failed.into_inner(), error)
}

fn write_to_targets(
    job: &Job<'_>,
    built: &Built,
    writable: &Mutex<Vec<Writable>>,
    first_error: &Mutex<Option<String>>,
) -> bool {
    let mut all = true;
    for &index in &job.targets {
        let data = {
            let held = writable.lock().unwrap_or_else(PoisonError::into_inner);
            held[index].data.clone()
        };
        match write_map(&data, job.id, built) {
            Ok(rec) => {
                let mut held = writable.lock().unwrap_or_else(PoisonError::into_inner);
                held[index].record.maps.insert(job.id, rec);
                held[index].dirty = true;
            }
            Err(e) => {
                all = false;
                remember(first_error, e);
            }
        }
    }
    all
}

fn run(_guard: Guard, env: &Env, force: bool, report: &(impl Fn(&InstallState) + Sync)) -> Summary {
    let mut summary = Summary::default();
    publish(report, running(Phase::Checking, "", 0, 0, (0, 0)));
    let mut writable = Vec::new();
    for t in &env.targets {
        match export::maps_data_dir(&t.wow, true) {
            Ok(data) => writable.push(Writable {
                record: read_record(&data),
                wow: t.wow.clone(),
                data,
                dirty: false,
            }),
            Err(e) => summary.error = summary.error.take().or(Some(e)),
        }
    }
    if writable.is_empty() {
        summary.error = Some(
            summary
                .error
                .take()
                .unwrap_or_else(|| "No World of Warcraft folder is set.".into()),
        );
        return summary;
    }
    let drawn_from = plans(env, true);
    let mut jobs = Vec::new();
    for (&id, plan) in &drawn_from {
        let targets: Vec<usize> = writable
            .iter()
            .enumerate()
            .filter(|(_, w)| {
                force || !up_to_date(&w.data, id, w.record.maps.get(&id), &plan.source)
            })
            .map(|(k, _)| k)
            .collect();
        if targets.is_empty() {
            summary.skipped += 1;
        } else {
            jobs.push(Job { id, plan, targets });
        }
    }
    download_missing(env, &jobs, report, &mut summary);
    let writable = Mutex::new(writable);
    let (installed, failed, error) = render_all(env, &jobs, &writable, report);
    summary.installed = installed;
    summary.failed = failed;
    summary.error = summary.error.take().or(error);
    summary.cancelled = CANCEL.load(Ordering::SeqCst);
    publish(report, running(Phase::Finishing, "", 0, 0, (0, 0)));
    for w in writable
        .into_inner()
        .unwrap_or_else(PoisonError::into_inner)
    {
        let mut record = w.record;
        let listed = w.data.join(MAPS_LUA).is_file();
        if !w.dirty && (listed || record.maps.is_empty()) {
            continue;
        }
        if let Err(e) = finish_target(&w.wow, &w.data, &mut record) {
            summary.failed += 1;
            summary.error = summary.error.take().or(Some(e));
        }
    }
    summary
}

fn remove(env: &Env) -> Result<(), String> {
    let mut errors = Vec::new();
    for t in &env.targets {
        let Ok(data) = &t.data else { continue };
        if !data.is_dir() {
            continue;
        }
        let steps = [
            remove_file_if_present(&data.join(MAPS_LUA)),
            export::unlist_maps_in_toc(&t.wow).map_err(std::io::Error::other),
            remove_maps_dir(data),
            remove_file_if_present(&data.join(STATE_FILE)),
        ];
        errors.extend(
            steps
                .into_iter()
                .filter_map(Result::err)
                .map(|e| e.to_string()),
        );
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

fn remove_file_if_present(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

fn remove_maps_dir(data: &Path) -> std::io::Result<()> {
    let dir = data.join(MAPS_DIR);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if export::is_link(&meta) || !meta.is_dir() => Err(std::io::Error::other(
            format!("{} is a link or a file; left alone", dir.display()),
        )),
        Ok(_) => fs::remove_dir_all(&dir),
        Err(_) => Ok(()),
    }
}

/// The primary writable WoW folder's `ScarletData\Maps`, which `open_folder` shows.
pub fn maps_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let env = env(app);
    let data = env
        .targets
        .iter()
        .find_map(|t| t.data.as_ref().ok())
        .ok_or("No World of Warcraft folder with an AddOns folder is set.")?;
    let dir = data.join(MAPS_DIR);
    if dir.is_dir() {
        Ok(dir)
    } else {
        Err("The in-game maps are not installed.".into())
    }
}

/// What Settings > Map shows of the in-game maps. Reads files only; makes no request.
#[tauri::command]
pub async fn ingame_maps_status(app: AppHandle) -> Status {
    let env = env(&app);
    blocking(move || status(&env)).await
}

/// Installs or updates the in-game maps. Returns at once; `ingame-maps-progress` carries the progress and
/// `ingame-maps-changed` the end. A second call while one runs does nothing.
#[tauri::command]
pub async fn install_ingame_maps(app: AppHandle, force: Option<bool>) -> Result<(), String> {
    let Some(guard) = begin() else {
        return Ok(());
    };
    let env = env(&app);
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let summary = run(guard, &env, force, &|state| {
            let _ = app.emit("ingame-maps-progress", state);
        });
        let _ = app.emit("ingame-maps-changed", &summary);
    });
    Ok(())
}

#[tauri::command]
pub fn cancel_ingame_maps() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// Deletes the maps, the manifest and the record from every writable WoW folder.
#[tauri::command]
pub async fn remove_ingame_maps(app: AppHandle) -> Result<Status, String> {
    let Some(guard) = begin() else {
        return Err("The in-game maps are being installed. Cancel or wait for it first.".into());
    };
    let env = env(&app);
    blocking(move || {
        let res = remove(&env);
        drop(guard);
        res.map(|()| status(&env))
    })
    .await
}
