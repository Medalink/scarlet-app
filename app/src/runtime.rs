//! The app process's own meters for the title bar: CPU, memory, threads, uptime and disk IO.
//! The WebView2 processes are separate and not counted.

use serde::Serialize;
use std::{
    mem,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, STILL_ACTIVE},
    System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::{
            GetCurrentProcess, GetExitCodeThread, GetProcessIoCounters, GetProcessTimes,
            IO_COUNTERS, THREAD_QUERY_LIMITED_INFORMATION,
        },
    },
};

/// One reading of the app process. `cpu_percent` is measured since the previous reading, so the
/// first one reads zero.
#[derive(Serialize)]
pub struct RuntimeStats {
    cpu_percent: f32,
    resident_bytes: u64,
    virtual_bytes: u64,
    threads: u32,
    uptime_secs: u64,
    read_bytes: u64,
    write_bytes: u64,
}

static LAST_CPU: Mutex<Option<(Instant, Duration)>> = Mutex::new(None);

const FILETIME_TICKS_BEFORE_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

fn intervals(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

fn cpu_time_and_uptime() -> (Duration, Duration) {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: the handle is a pseudo handle that needs no closing, and each out parameter
    // points at a live `FILETIME` the call fills in.
    let ok = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    };
    if ok == 0 {
        return (Duration::ZERO, Duration::ZERO);
    }
    let cpu = Duration::from_nanos(
        intervals(kernel)
            .saturating_add(intervals(user))
            .saturating_mul(100),
    );
    let started_unix = Duration::from_nanos(
        intervals(created)
            .saturating_sub(FILETIME_TICKS_BEFORE_UNIX_EPOCH)
            .saturating_mul(100),
    );
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (cpu, now_unix.saturating_sub(started_unix))
}

fn cpu_percent(now: Instant, cpu: Duration) -> f32 {
    let Ok(mut last) = LAST_CPU.lock() else {
        return 0.0;
    };
    match last.replace((now, cpu)) {
        Some((at, before)) => {
            let elapsed = now.saturating_duration_since(at).as_secs_f32();
            if elapsed > 0.0 {
                cpu.saturating_sub(before).as_secs_f32() / elapsed * 100.0
            } else {
                0.0
            }
        }
        None => 0.0,
    }
}

fn memory() -> (u64, u64) {
    // SAFETY: `PROCESS_MEMORY_COUNTERS` is plain integers, so all zeros is valid. `cb` is its
    // size, and the call writes at most that many bytes into it.
    let (ok, counters) = unsafe {
        let mut counters: PROCESS_MEMORY_COUNTERS = mem::zeroed();
        counters.cb = mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb);
        (ok, counters)
    };
    if ok == 0 {
        return (0, 0);
    }
    (
        counters.WorkingSetSize as u64,
        counters.PagefileUsage as u64,
    )
}

fn io() -> (u64, u64) {
    // SAFETY: `IO_COUNTERS` is plain integers, so all zeros is valid.
    let mut counters: IO_COUNTERS = unsafe { mem::zeroed() };
    // SAFETY: the handle is a pseudo handle and the pointer is to the counters above.
    let ok = unsafe { GetProcessIoCounters(GetCurrentProcess(), &mut counters) };
    if ok == 0 {
        return (0, 0);
    }
    (counters.ReadTransferCount, counters.WriteTransferCount)
}

#[link(name = "ntdll", kind = "raw-dylib")]
unsafe extern "system" {
    fn NtGetNextThread(
        process: HANDLE,
        thread: HANDLE,
        desired_access: u32,
        handle_attributes: u32,
        flags: u32,
        new_thread: *mut HANDLE,
    ) -> i32;
}

const STATUS_SUCCESS: i32 = 0;
const STATUS_NO_MORE_ENTRIES: i32 = 0x8000_001Au32 as i32;

fn live_thread_count() -> u32 {
    let mut count = 0u32;
    let mut thread: HANDLE = std::ptr::null_mut();
    loop {
        let mut next: HANDLE = std::ptr::null_mut();
        // SAFETY: the process handle is a pseudo handle, `thread` is null or the open handle the
        // last step returned, and `next` is a live out parameter the call fills in on success.
        let status = unsafe {
            NtGetNextThread(
                GetCurrentProcess(),
                thread,
                THREAD_QUERY_LIMITED_INFORMATION,
                0,
                0,
                &mut next,
            )
        };
        if !thread.is_null() {
            // SAFETY: closing the handle the last step returned, not used again.
            unsafe { CloseHandle(thread) };
        }
        if status == STATUS_NO_MORE_ENTRIES {
            return count;
        }
        if status != STATUS_SUCCESS {
            return 0;
        }
        thread = next;
        let mut exit_code = 0u32;
        // SAFETY: `thread` is the open handle above, and the pointer is to a live `u32`.
        let ok = unsafe { GetExitCodeThread(thread, &mut exit_code) };
        if ok != 0 && exit_code == STILL_ACTIVE as u32 {
            count += 1;
        }
    }
}

/// Reads the app process's meters now.
#[tauri::command]
pub fn runtime_stats() -> RuntimeStats {
    let (cpu, uptime) = cpu_time_and_uptime();
    let (resident_bytes, virtual_bytes) = memory();
    let (read_bytes, write_bytes) = io();
    RuntimeStats {
        cpu_percent: cpu_percent(Instant::now(), cpu),
        resident_bytes,
        virtual_bytes,
        threads: live_thread_count(),
        uptime_secs: uptime.as_secs(),
        read_bytes,
        write_bytes,
    }
}
