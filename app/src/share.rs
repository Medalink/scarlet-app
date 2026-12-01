//! Share cards: the route of a moment for the card, the card on the Windows clipboard and the card in a file.

use crate::commands::{blocking, with_store};
use chrono::Local;
use percent_encoding::percent_decode_str;
use scarlet::recap::CardMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri::ipc::{InvokeBody, Request};
use windows_sys::Win32::Foundation::{GlobalFree, HANDLE};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const CF_DIB: u32 = 8;
const OPEN_TRIES: u32 = 10;
const OPEN_WAIT_MS: u64 = 25;
const DIB_HEADER_BYTES: usize = 40;
const STAMP: &str = "%Y%m%d-%H%M%S";
const NAME_MAX: usize = 40;
const PNG_MAX_BYTES: usize = 8 * 1024 * 1024;
const FOLDER_HEADER: &str = "x-share-folder";
const NAME_HEADER: &str = "x-share-name";

const CARD_WIDTH: u32 = 1200;
const CARD_HEIGHT: u32 = 675;
const IHDR_END: usize = 24;

/// The route of character `ch` between `from` and `to` (ms) as a share card draws it: the survey sheet of the map it
/// spent the most time on, with its level-ups as fractions of the span. None when the character has no such span.
#[tauri::command]
pub async fn share_route(app: AppHandle, ch: String, from: i64, to: i64) -> Option<CardMap> {
    blocking(move || {
        let sheets = crate::mapart::dark_sheets(&app);
        with_store(&app, |st| {
            let c = st.char_index(&ch)?;
            crate::recap::card_scan(st, c, &[(from, to)], |map| sheets.contains(&map)).map
        })
    })
    .await
}

fn decode(png: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    if png.len() > PNG_MAX_BYTES {
        return Err("The share card is too large.".into());
    }
    if !png.starts_with(&PNG_SIGNATURE) || png.len() < IHDR_END || &png[12..16] != b"IHDR" {
        return Err("The share card is not a PNG.".into());
    }
    let size = |at: usize| u32::from_be_bytes([png[at], png[at + 1], png[at + 2], png[at + 3]]);
    if (size(16), size(20)) != (CARD_WIDTH, CARD_HEIGHT) {
        return Err(format!(
            "The share card is not {CARD_WIDTH} by {CARD_HEIGHT} pixels."
        ));
    }
    let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|e| format!("The share card could not be read: {e}"))?;
    let rgba = img.to_rgba8();
    Ok((rgba.width(), rgba.height(), rgba.into_raw()))
}

fn dib_of(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let stride = width as usize * 4;
    let mut out = Vec::with_capacity(DIB_HEADER_BYTES + rgba.len());
    out.extend_from_slice(&(DIB_HEADER_BYTES as u32).to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(rgba.len() as u32).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]);
    for row in rgba.chunks_exact(stride).rev() {
        for &[r, g, b, a] in row.as_chunks::<4>().0 {
            out.extend_from_slice(&[b, g, r, a]);
        }
    }
    out
}

fn put(format: u32, bytes: &[u8]) -> Result<(), String> {
    // SAFETY: the block is allocated, filled while locked and unlocked before it is handed over; the clipboard owns
    // it after a successful SetClipboardData, and it is freed here when that fails.
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if mem.is_null() {
            return Err("Windows had no memory for the share card.".into());
        }
        let at = GlobalLock(mem).cast::<u8>();
        if at.is_null() {
            GlobalFree(mem);
            return Err("Windows had no memory for the share card.".into());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), at, bytes.len());
        GlobalUnlock(mem);
        if SetClipboardData(format, mem as HANDLE).is_null() {
            GlobalFree(mem);
            return Err("Windows would not take the share card.".into());
        }
    }
    Ok(())
}

fn open_clipboard() -> Result<(), String> {
    for _ in 0..OPEN_TRIES {
        // SAFETY: a null owner window attaches the open clipboard to the current task, which is all this needs.
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(OPEN_WAIT_MS));
    }
    Err("Another program has the clipboard open. Try again.".into())
}

fn copy(png: &[u8]) -> Result<(), String> {
    let (width, height, rgba) = decode(png)?;
    let dib = dib_of(width, height, &rgba);
    let name: Vec<u16> = "PNG\0".encode_utf16().collect();
    open_clipboard()?;
    // SAFETY: the clipboard is open on this thread, and `name` is NUL-terminated.
    let png_format = unsafe { RegisterClipboardFormatW(name.as_ptr()) };
    // SAFETY: the clipboard is open on this thread.
    let emptied = unsafe { EmptyClipboard() } != 0;
    let done = if emptied {
        put(CF_DIB, &dib).and_then(|()| {
            if png_format == 0 {
                Ok(())
            } else {
                put(png_format, png)
            }
        })
    } else {
        Err("Windows would not clear the clipboard.".into())
    };
    // SAFETY: the clipboard was opened on this thread above.
    unsafe { CloseClipboard() };
    done
}

fn png_of(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) if bytes.len() <= PNG_MAX_BYTES => Ok(bytes.clone()),
        InvokeBody::Raw(_) => Err("The share card is too large.".into()),
        InvokeBody::Json(_) => Err("The share card must be sent as raw PNG bytes.".into()),
    }
}

fn header(request: &Request<'_>, name: &str) -> String {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_decode_str(v).decode_utf8_lossy().into_owned())
        .unwrap_or_default()
}

/// Puts the PNG sent as the raw request body on the Windows clipboard as an image.
#[tauri::command]
pub async fn share_card_copy(request: Request<'_>) -> Result<(), String> {
    let png = png_of(&request)?;
    blocking(move || copy(&png)).await
}

fn file_slug(name: &str) -> String {
    let slug: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .take(NAME_MAX)
        .collect();
    let slug = slug.trim_matches('-');
    if slug.is_empty() { "card" } else { slug }.to_string()
}

fn save(folder: &Path, name: &str, png: &[u8]) -> Result<PathBuf, String> {
    decode(png)?;
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("Choose an existing folder for the share card.".into());
    }
    let stem = format!("Scarlet-{}-{}", file_slug(name), Local::now().format(STAMP));
    let mut path = folder.join(format!("{stem}.png"));
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = folder.join(format!("{stem}-{n}.png"));
    }
    let part = path.with_extension("png.part");
    fs::write(&part, png)
        .and_then(|()| fs::rename(&part, &path))
        .map_err(|e| {
            let _ = fs::remove_file(&part);
            format!("{}: {e}", path.display())
        })?;
    Ok(path)
}

/// Writes the PNG sent as the raw request body into the existing absolute folder named by the percent-encoded
/// `x-share-folder` header as `Scarlet-<x-share-name>-<date>-<time>.png` and returns its path.
#[tauri::command]
pub async fn share_card_save(request: Request<'_>) -> Result<String, String> {
    let png = png_of(&request)?;
    let folder = PathBuf::from(header(&request, FOLDER_HEADER).trim());
    let name = header(&request, NAME_HEADER);
    blocking(move || save(&folder, &name, &png).map(|p| p.display().to_string())).await
}
