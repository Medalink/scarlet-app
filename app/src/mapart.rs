//! Where the Map view's art comes from: Scarlet's own dark sheets and map detail files.

use crate::commands::{blocking, state};
use crate::mapdetail;
use crate::openmap;
use crate::settings;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// OpenMap's page, the one address `open_openmap_page` opens.
const OPENMAP_URL: &str = "https://github.com/openmap-world/openmap";

#[derive(Serialize)]
pub struct ArtStatus {
    /// The `live_maps` setting: draw the Survey look live from a map's detail file.
    live: bool,
}

#[tauri::command(async)]
pub fn map_art_status(app: AppHandle) -> ArtStatus {
    let s = state(&app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    ArtStatus { live: s.live_maps }
}

/// Turn "Download map detail for sharper maps" on or off; the Map view reads it the next time it is drawn.
#[tauri::command(async)]
pub fn set_live_maps(app: AppHandle, on: bool) -> Result<bool, String> {
    settings::update_then(
        |c| c.live_maps = on,
        |saved| {
            state(&app)
                .settings
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .live_maps = saved.live_maps;
        },
    )?;
    Ok(on)
}

/// The maps the app's `dark` resource folder has a sheet for.
pub fn dark_sheets(app: &AppHandle) -> std::collections::HashSet<u32> {
    let Some(dir) = app.path().resource_dir().ok().map(|d| d.join("dark")) else {
        return Default::default();
    };
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.path().file_stem()?.to_str()?.parse().ok())
        .collect()
}

/// A map's pre-rendered dark sheet from the app's `dark` resource folder; empty when the folder has
/// none, and the view then draws the sheet itself from whichever art it has. With `around` it is the
/// sheet of the land around the map (`<map>-around.webp`), empty for a map without one.
#[tauri::command(async)]
pub fn map_image_dark(app: AppHandle, map: u32, around: Option<bool>) -> tauri::ipc::Response {
    let name = if around.unwrap_or(false) {
        format!("{map}-around.webp")
    } else {
        format!("{map}.webp")
    };
    let bytes = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("dark").join(name))
        .and_then(|p| std::fs::read(p).ok());
    tauri::ipc::Response::new(bytes.unwrap_or_default())
}

/// A map's detail file (the format `tools/terrain/detail.mjs` writes) from the `map-detail` folder
/// beside the data folder, else from the app's `detail` resource folder; empty when neither has it.
/// With `live_maps` on, a map the folder lacks is downloaded into it first (see `mapdetail`).
#[tauri::command]
pub async fn map_detail(app: AppHandle, map: u32) -> tauri::ipc::Response {
    let (data, live) = {
        let s = state(&app)
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        (s.data.clone(), s.live_maps)
    };
    let resources = app.path().resource_dir().ok().map(|d| d.join("detail"));
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let beside = data.parent().unwrap_or(&data).join("map-detail");
        mapdetail::detail(&beside, resources.as_deref(), live, map)
    })
    .await
    .ok()
    .flatten();
    tauri::ipc::Response::new(bytes.unwrap_or_default())
}

pub(crate) fn detail_paths(app: &AppHandle) -> mapdetail::Paths {
    let (data, live) = {
        let s = state(app)
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        (s.data.clone(), s.live_maps)
    };
    mapdetail::Paths {
        folder: data.parent().unwrap_or(&data).join("map-detail"),
        resources: app.path().resource_dir().ok(),
        data,
        live,
    }
}

/// The folder `map_detail` files are cached in, beside the data folder.
pub fn detail_folder(app: &AppHandle) -> std::path::PathBuf {
    detail_paths(app).folder
}

async fn on_paths<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&mapdetail::Paths) -> T + Send + 'static,
) -> T {
    let paths = detail_paths(app);
    blocking(move || f(&paths)).await
}

/// What Settings > Map shows. With `live_maps` off and `force_refresh` unset it makes no request and writes nothing.
#[tauri::command]
pub async fn map_data_status(
    app: AppHandle,
    force_refresh: Option<bool>,
) -> mapdetail::MapDataInventory {
    on_paths(&app, move |p| {
        mapdetail::inventory(p, force_refresh.unwrap_or(false))
    })
    .await
}

/// Downloads every zone's detail the website lists and the PC lacks (and updates those with a newer file); with
/// `only_stale` only the updates. Returns at once; `map-detail-progress` carries the progress and
/// `map-detail-changed` the end. A second call while one runs does nothing.
#[tauri::command]
pub async fn download_all_map_detail(
    app: AppHandle,
    only_stale: Option<bool>,
) -> Result<(), String> {
    let Some(guard) = mapdetail::begin_bulk() else {
        return Ok(());
    };
    let paths = detail_paths(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let summary = mapdetail::run_bulk(guard, &paths, only_stale.unwrap_or(false), |state| {
            let _ = app.emit("map-detail-progress", state);
        });
        let _ = app.emit("map-detail-changed", &summary);
    });
    Ok(())
}

/// Downloads or updates one zone's detail file.
#[tauri::command]
pub async fn download_map_detail(
    app: AppHandle,
    map: u32,
) -> Result<mapdetail::MapDataInventory, String> {
    on_paths(&app, move |p| mapdetail::download_one(p, map)).await
}

#[tauri::command]
pub fn cancel_map_detail_download() {
    mapdetail::cancel_bulk();
}

/// Deletes the downloaded detail files; the website's list and hand-placed files stay.
#[tauri::command]
pub async fn clear_map_detail_cache(app: AppHandle) -> Result<mapdetail::MapDataInventory, String> {
    on_paths(&app, mapdetail::clear_cache).await
}

/// Deletes OpenMap's old world-map image cache from the data folder.
#[tauri::command]
pub async fn remove_legacy_openmap_cache(
    app: AppHandle,
) -> Result<mapdetail::MapDataInventory, String> {
    on_paths(&app, mapdetail::remove_legacy).await
}

const CONTINENT_MAP_MIN_SQUARE_YARDS: f64 = 100e6;

/// A map's rectangle in world yards, named as in a detail file's header.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    x_north: f64,
    x_south: f64,
    y_west: f64,
    y_east: f64,
}

#[derive(Serialize)]
pub struct Neighbour {
    id: u32,
    frame: Frame,
}

/// The other maps on `map`'s continent that can have a detail file (a continent's own map cannot), each with the
/// rectangle the game's table gives it. Empty for a map the table does not place. The view picks the ones that lie
/// around the map and opens their files itself.
#[tauri::command(async)]
pub fn map_neighbours(map: u32) -> Vec<Neighbour> {
    let table = openmap::maps();
    let Some((continent, _)) = table.iter().find(|e| e.id == map).and_then(openmap::place) else {
        return Vec::new();
    };
    table
        .iter()
        .filter(|e| e.id != map)
        .filter_map(|e| {
            let (c, [south, east, north, west]) = openmap::place(e)?;
            let area = (north - south).abs() * (west - east).abs();
            (c == continent && area < CONTINENT_MAP_MIN_SQUARE_YARDS).then_some(Neighbour {
                id: e.id,
                frame: Frame {
                    x_north: north,
                    x_south: south,
                    y_west: west,
                    y_east: east,
                },
            })
        })
        .collect()
}

/// Opens OpenMap's page in the default browser. Takes no address, so the page cannot open anything else.
#[tauri::command(async)]
pub fn open_openmap_page() -> Result<(), String> {
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| {
        s.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    // ShellExecute wants COM on the calling thread, and a command that runs off the window thread
    // has none. A success code (S_OK, or S_FALSE when the thread already had it) is paired with an
    // uninitialize; a thread that already holds COM in another mode needs neither.
    // SAFETY: the reserved argument must be null; the thread is the one that calls Uninitialize.
    let com = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    } >= 0;
    // SAFETY: both strings are NUL-terminated and outlive the call; the other arguments are null.
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(OPENMAP_URL).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as usize;
    if com {
        // SAFETY: pairs the successful CoInitializeEx above, on the same thread.
        unsafe { CoUninitialize() };
    }
    // ShellExecute reports success with a value above 32.
    if rc > 32 {
        Ok(())
    } else {
        Err(format!("Windows could not open the page (code {rc})."))
    }
}
