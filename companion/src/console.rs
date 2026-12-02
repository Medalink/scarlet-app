//! Console lines from parallel jobs, printed in job order so a run reads the same on every machine.

use std::cell::RefCell;
use std::io::Write;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Copy)]
pub enum Stream {
    Out,
    Err,
}

type Held = Vec<(Stream, String)>;
type Job<'a, T> = Box<dyn FnOnce() -> T + Send + 'a>;

thread_local! {
    static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
}

/// One line to stdout or stderr, or to the lines this thread holds while it runs a parallel job.
pub fn emit(stream: Stream, args: std::fmt::Arguments<'_>) {
    let kept = HELD.with(|held| {
        held.borrow_mut().as_mut().map(|lines| {
            lines.push((stream, args.to_string()));
        })
    });
    if kept.is_some() {
        return;
    }
    match stream {
        Stream::Out => {
            let _ = writeln!(std::io::stdout().lock(), "{args}");
        }
        Stream::Err => {
            let _ = writeln!(std::io::stderr().lock(), "{args}");
        }
    }
}

fn held<R>(job: impl FnOnce() -> R) -> (R, Held) {
    let before = HELD.with(|held| held.replace(Some(Vec::new())));
    let result = job();
    let lines = HELD.with(|held| held.replace(before)).unwrap_or_default();
    (result, lines)
}

/// Runs `jobs` on up to `threads` threads and returns their results in job order. The lines each job prints come out
/// in job order too, once every job has finished.
pub fn ordered<'a, T: Send>(threads: usize, jobs: Vec<Job<'a, T>>) -> Vec<T> {
    if threads <= 1 || jobs.len() <= 1 {
        return jobs.into_iter().map(|job| job()).collect();
    }
    let count = jobs.len();
    let queue: Vec<Mutex<Option<Job<'a, T>>>> =
        jobs.into_iter().map(|job| Mutex::new(Some(job))).collect();
    let done: Vec<Mutex<Option<(T, Held)>>> = (0..count).map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..threads.min(count) {
            scope.spawn(|| {
                loop {
                    let at = next.fetch_add(1, Ordering::Relaxed);
                    if at >= count {
                        break;
                    }
                    let job = queue[at].lock().unwrap_or_else(|e| e.into_inner()).take();
                    if let Some(job) = job {
                        let result = held(job);
                        *done[at].lock().unwrap_or_else(|e| e.into_inner()) = Some(result);
                    }
                }
            });
        }
    });
    let mut results = Vec::with_capacity(count);
    for slot in done {
        if let Some((result, lines)) = slot.into_inner().unwrap_or_else(|e| e.into_inner()) {
            for (stream, line) in lines {
                emit(stream, format_args!("{line}"));
            }
            results.push(result);
        }
    }
    results
}

/// How many characters or tables to work on at once.
pub fn workers() -> usize {
    std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(2)
}
