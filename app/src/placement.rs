//! Where the window sat when it last moved or closed, and putting it back at the next start.

use crate::settings;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow, Window, WindowEvent};
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, SW_HIDE, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SetWindowPlacement,
    WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

const SAVE_AFTER_LAST_EVENT: Duration = Duration::from_millis(500);

/// The window's restored rectangle in workspace pixels, and whether it opens maximized. The rectangle
/// is the one Windows returns the window to, so a maximized window keeps the size it had before.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub struct Placement {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub maximized: bool,
}

fn empty() -> WINDOWPLACEMENT {
    WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        flags: 0,
        showCmd: 0,
        ptMinPosition: windows_sys::Win32::Foundation::POINT { x: 0, y: 0 },
        ptMaxPosition: windows_sys::Win32::Foundation::POINT { x: 0, y: 0 },
        rcNormalPosition: windows_sys::Win32::Foundation::RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        },
    }
}

fn read(hwnd: HWND) -> Option<Placement> {
    let mut wp = empty();
    // SAFETY: `wp` is a WINDOWPLACEMENT with `length` set, and lives through the call.
    if unsafe { GetWindowPlacement(hwnd, &mut wp) } == 0 {
        return None;
    }
    let rc = wp.rcNormalPosition;
    let minimized_from_maximized =
        wp.showCmd == SW_SHOWMINIMIZED as u32 && wp.flags & WPF_RESTORETOMAXIMIZED != 0;
    Some(Placement {
        left: rc.left,
        top: rc.top,
        right: rc.right,
        bottom: rc.bottom,
        maximized: wp.showCmd == SW_SHOWMAXIMIZED as u32 || minimized_from_maximized,
    })
}

fn place_hidden(hwnd: HWND, p: Placement) -> bool {
    if p.right <= p.left || p.bottom <= p.top {
        return false;
    }
    let mut wp = empty();
    wp.showCmd = SW_HIDE as u32;
    wp.rcNormalPosition.left = p.left;
    wp.rcNormalPosition.top = p.top;
    wp.rcNormalPosition.right = p.right;
    wp.rcNormalPosition.bottom = p.bottom;
    // SAFETY: `wp` is a WINDOWPLACEMENT with `length` set, and lives through the call.
    unsafe { SetWindowPlacement(hwnd, &wp) != 0 }
}

/// Moves the hidden window to where it was last saved, then shows it, maximized if it was. The
/// window is shown whatever fails on the way.
pub fn open(window: &WebviewWindow) {
    let saved = settings::try_load().and_then(|s| s.window);
    if let (Some(p), Ok(hwnd)) = (saved, window.hwnd()) {
        place_hidden(hwnd.0, p);
        if p.maximized {
            let _ = window.maximize();
        }
    }
    let _ = window.show();
}

/// Saves where the main window is now. The settings file is left alone when it cannot be read.
pub fn save_now(app: &AppHandle) {
    let Some(hwnd) = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0)
    else {
        return;
    };
    if let Some(p) = read(hwnd) {
        settings::save_window(p);
    }
}

/// Follows the main window: a move or resize is saved once it has been still for half a second,
/// and a close request is saved at once.
pub fn on_event(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            queue(hwnd.0);
        }
        WindowEvent::CloseRequested { .. } => {
            if let Some(p) = read(hwnd.0) {
                settings::save_window(p);
            }
        }
        _ => {}
    }
}

fn queue(hwnd: HWND) {
    static SAVER: OnceLock<Sender<isize>> = OnceLock::new();
    let tx = SAVER.get_or_init(|| {
        let (tx, rx) = channel();
        std::thread::spawn(move || save_when_still(&rx));
        tx
    });
    let _ = tx.send(hwnd as isize);
}

fn save_when_still(rx: &Receiver<isize>) {
    while let Ok(mut hwnd) = rx.recv() {
        loop {
            match rx.recv_timeout(SAVE_AFTER_LAST_EVENT) {
                Ok(h) => hwnd = h,
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        if let Some(p) = read(hwnd as HWND) {
            settings::save_window(p);
        }
    }
}
