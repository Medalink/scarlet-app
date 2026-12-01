//! The item search hotkey: a Windows global hotkey held by a thread of its own, started the
//! first time one is asked for. It registers only while the setting is on, swaps or drops the
//! registration when the setting changes, and on a press brings the main window forward.

use crate::commands::state;
use crate::settings::{self, Settings};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::Win32::Foundation::GetLastError;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN, RegisterHotKey, UnregisterHotKey,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetMessageW, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW, WM_APP, WM_HOTKEY, WM_USER,
};

const HOTKEY_ID: i32 = 1;
const ERROR_HOTKEY_ALREADY_REGISTERED: u32 = 1409;
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

const NAMED_KEYS: &[(&str, u32)] = &[
    ("Space", 0x20),
    ("Enter", 0x0D),
    ("Tab", 0x09),
    ("Insert", 0x2D),
    ("Delete", 0x2E),
    ("Home", 0x24),
    ("End", 0x23),
    ("PageUp", 0x21),
    ("PageDown", 0x22),
    ("Left", 0x25),
    ("Up", 0x26),
    ("Right", 0x27),
    ("Down", 0x28),
    ("Semicolon", 0xBA),
    ("Equal", 0xBB),
    ("Comma", 0xBC),
    ("Minus", 0xBD),
    ("Period", 0xBE),
    ("Slash", 0xBF),
    ("Backquote", 0xC0),
    ("BracketLeft", 0xDB),
    ("Backslash", 0xDC),
    ("BracketRight", 0xDD),
    ("Quote", 0xDE),
];

const MODIFIERS: &[(&str, u32)] = &[
    ("Ctrl", MOD_CONTROL),
    ("Alt", MOD_ALT),
    ("Shift", MOD_SHIFT),
    ("Win", MOD_WIN),
];

/// A key combination as written in settings, like "Ctrl+Shift+Space".
#[derive(Clone, PartialEq, Eq)]
pub struct Chord {
    mods: u32,
    vk: u32,
    label: String,
}

fn key_code(name: &str) -> Option<u32> {
    let mut chars = name.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphabetic() => Some(c.to_ascii_uppercase() as u32),
        (Some(c), None) if c.is_ascii_digit() => Some(c as u32),
        (Some('F'), Some(_)) => name[1..]
            .parse::<u32>()
            .ok()
            .filter(|n| (1..=24).contains(n))
            .map(|n| 0x6F + n),
        _ => NAMED_KEYS
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, vk)| *vk),
    }
}

impl Chord {
    fn parse(text: &str) -> Result<Chord, String> {
        let mut mods = 0;
        let mut key: Option<(&str, u32)> = None;
        for part in text.split('+').map(str::trim) {
            let modifier = MODIFIERS
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(part));
            if let Some((_, flag)) = modifier {
                mods |= flag;
            } else if let Some(vk) = key_code(part) {
                if key.replace((part, vk)).is_some() {
                    return Err("Use one key with the modifiers.".into());
                }
            } else {
                return Err(format!("{part} is not a key Scarlet can listen for."));
            }
        }
        let Some((name, vk)) = key else {
            return Err("Add a key to the combination.".into());
        };
        if mods == 0 {
            return Err("Hold at least one of Ctrl, Alt, Shift or Win.".into());
        }
        let label = MODIFIERS
            .iter()
            .filter(|(_, flag)| mods & flag != 0)
            .map(|(modifier, _)| *modifier)
            .chain(std::iter::once(name))
            .collect::<Vec<_>>()
            .join("+");
        Ok(Chord { mods, vk, label })
    }
}

struct Request {
    id: u64,
    chord: Option<Chord>,
    reply: mpsc::Sender<Result<(), String>>,
}

static THREAD: Mutex<Option<u32>> = Mutex::new(None);
static PENDING: Mutex<Option<Request>> = Mutex::new(None);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
static REGISTERED: Mutex<Option<String>> = Mutex::new(None);
static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);
static OPEN_PENDING: AtomicBool = AtomicBool::new(false);

fn register(chord: &Chord) -> Result<(), String> {
    // SAFETY: a null window registers the hotkey for this thread, which owns the message loop that receives it.
    let ok = unsafe {
        RegisterHotKey(
            std::ptr::null_mut(),
            HOTKEY_ID,
            chord.mods | MOD_NOREPEAT,
            chord.vk,
        )
    };
    if ok != 0 {
        return Ok(());
    }
    // SAFETY: reads this thread's last error right after the failed call.
    let code = unsafe { GetLastError() };
    Err(if code == ERROR_HOTKEY_ALREADY_REGISTERED {
        format!(
            "Another program already uses {}. Pick a different combination.",
            chord.label
        )
    } else {
        format!("Windows would not register {} (error {code}).", chord.label)
    })
}

fn unregister() {
    // SAFETY: drops this thread's registration made by `register`; a missing one is harmless.
    unsafe { UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID) };
}

fn switch(current: &mut Option<Chord>, want: Option<Chord>) -> Result<(), String> {
    if *current == want {
        return Ok(());
    }
    let previous = current.take();
    if previous.is_some() {
        unregister();
    }
    let Some(chord) = want else {
        return Ok(());
    };
    match register(&chord) {
        Ok(()) => {
            *current = Some(chord);
            Ok(())
        }
        Err(e) => {
            if let Some(old) = previous
                && register(&old).is_ok()
            {
                *current = Some(old);
            }
            Err(e)
        }
    }
}

fn bring_forward(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    OPEN_PENDING.store(true, Ordering::SeqCst);
    let _ = app.emit_to("main", "spotlight-open", ());
}

fn message_loop(app: AppHandle, ready: mpsc::Sender<u32>) {
    // SAFETY: MSG is plain data and all-zero is a valid empty message.
    let mut msg: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: peeking a message in a range nobody posts creates this thread's message queue, so posts sent after `ready` are kept.
    unsafe {
        PeekMessageW(
            &mut msg,
            std::ptr::null_mut(),
            WM_USER,
            WM_USER,
            PM_NOREMOVE,
        )
    };
    // SAFETY: reads this thread's own id.
    let _ = ready.send(unsafe { GetCurrentThreadId() });
    let mut current: Option<Chord> = None;
    loop {
        // SAFETY: `msg` is a valid MSG this thread owns; a null window takes every message of this thread.
        let got = unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) };
        if got <= 0 {
            return;
        }
        match msg.message {
            WM_HOTKEY => bring_forward(&app),
            WM_APP => {
                let request = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
                if let Some(request) = request {
                    let result = switch(&mut current, request.chord);
                    *REGISTERED.lock().unwrap_or_else(|e| e.into_inner()) =
                        current.as_ref().map(|c| c.label.clone());
                    let _ = request.reply.send(result);
                }
            }
            _ => {}
        }
    }
}

fn spawn(app: AppHandle) -> Result<u32, String> {
    let (ready, id) = mpsc::channel();
    std::thread::spawn(move || message_loop(app, ready));
    id.recv_timeout(ANSWER_WITHIN)
        .map_err(|_| "The hotkey listener did not start.".to_string())
}

fn apply(app: &AppHandle, chord: Option<Chord>) -> Result<(), String> {
    let mut thread = THREAD.lock().unwrap_or_else(|e| e.into_inner());
    let id = match *thread {
        Some(id) => id,
        None if chord.is_none() => return Ok(()),
        None => *thread.insert(spawn(app.clone())?),
    };
    let (reply, answer) = mpsc::channel();
    let request_id = NEXT_REQUEST.fetch_add(1, Ordering::SeqCst);
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(Request {
        id: request_id,
        chord,
        reply,
    });
    // SAFETY: posts a plain message to the listener thread started by `spawn`, which never exits.
    if unsafe { PostThreadMessageW(id, WM_APP, 0, 0) } == 0 {
        withdraw(request_id);
        return Err("The hotkey listener is not running.".into());
    }
    let result = match answer.recv_timeout(ANSWER_WITHIN) {
        Ok(result) => result,
        Err(_) if withdraw(request_id) => Err("Windows did not answer the hotkey request.".into()),
        Err(_) => answer
            .recv()
            .map_err(|_| "Windows did not answer the hotkey request.".to_string())
            .and_then(|r| r),
    };
    *LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = result.clone().err();
    result
}

fn withdraw(request_id: u64) -> bool {
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    if pending.as_ref().is_some_and(|r| r.id == request_id) {
        *pending = None;
        return true;
    }
    false
}

/// Registers the saved hotkey at launch when the setting is on; a failure is kept for Settings to show.
pub fn start(app: &AppHandle, saved: &Settings) {
    let Some(text) = saved.spotlight_hotkey.as_deref() else {
        return;
    };
    let result = Chord::parse(text).and_then(|chord| apply(app, Some(chord)));
    *LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = result.err();
}

/// Turns the item search hotkey on with `key`, or off with `None`, and returns the combination as saved.
#[tauri::command(async)]
pub fn set_spotlight_hotkey(app: AppHandle, key: Option<String>) -> Result<Option<String>, String> {
    let chord = key.as_deref().map(Chord::parse).transpose()?;
    let label = chord.as_ref().map(|c| c.label.clone());
    save(&app, label.clone())?;
    if let Err(e) = apply(&app, chord) {
        let held = REGISTERED.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let _ = save(&app, held);
        return Err(e);
    }
    Ok(label)
}

fn save(app: &AppHandle, label: Option<String>) -> Result<(), String> {
    settings::update(|c| c.spotlight_hotkey = label.clone())?;
    state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .spotlight_hotkey = label;
    Ok(())
}

/// True once when the hotkey was pressed since the page last asked, so a press made before the page was listening still opens the search.
#[tauri::command]
pub fn take_spotlight_open() -> bool {
    OPEN_PENDING.swap(false, Ordering::SeqCst)
}

/// Why the saved hotkey could not be registered at launch or at the last change, if it could not.
#[tauri::command(async)]
pub fn hotkey_error() -> Option<String> {
    LAST_ERROR.lock().unwrap_or_else(|e| e.into_inner()).clone()
}
