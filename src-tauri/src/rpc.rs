// Discord Rich Presence over Discord's local IPC pipe, implemented
// directly (no extra crate): frames are [opcode u32 LE][length u32 LE]
// [JSON]. Handshake opcode 0 with the app client ID, then opcode 1
// SET_ACTIVITY commands. The same Discord application as sign-in.
//
// Threading (v0.6.5 crash fix): the Tauri commands NEVER touch the
// pipe. A sync command runs on the main thread, and the old code did
// blocking pipe connect/write there while holding a mutex — if
// Discord was busy or not reading, the whole window froze ("loading
// forever, click = not responding"). Now commands only drop the
// latest activity into a one-slot coalescing queue and return
// immediately. A dedicated worker thread owns the pipe; each IO
// attempt runs on a throwaway thread with a hard timeout and is
// abandoned on expiry, followed by a cooldown so a hung Discord can
// never pile up threads or stall anything. Presence is decoration:
// worst case it silently doesn't show.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const CLIENT_ID: &str = "1587983244438143059";

/// Hard cap for one connect+write attempt before it is abandoned.
const IO_TIMEOUT: Duration = Duration::from_millis(1000);
/// After a timeout/failure, skip presence attempts for this long so a
/// hung or absent Discord costs nothing and spawns no thread pile-up.
const COOLDOWN: Duration = Duration::from_secs(30);

#[cfg(windows)]
type Pipe = std::fs::File;
#[cfg(unix)]
type Pipe = std::os::unix::net::UnixStream;

// ---------------------------------------------------------------------------
// One-slot coalescing queue: enqueue replaces whatever is still pending
// (only the newest presence matters), so the queue can never grow and
// stale updates are dropped, counted, and forgotten.
// ---------------------------------------------------------------------------

struct Slot<T> {
    pending: Mutex<Option<T>>,
    ready: Condvar,
    coalesced: AtomicU64,
}

impl<T> Slot<T> {
    fn new() -> Self {
        Self { pending: Mutex::new(None), ready: Condvar::new(), coalesced: AtomicU64::new(0) }
    }

    /// Store `job`, replacing (dropping) any not-yet-taken job.
    /// Returns true when an older pending job was coalesced away.
    /// Only ever holds the lock for a pointer swap — never across IO.
    fn enqueue(&self, job: T) -> bool {
        let replaced = {
            let mut slot = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            slot.replace(job).is_some()
        };
        if replaced {
            self.coalesced.fetch_add(1, Ordering::Relaxed);
        }
        self.ready.notify_one();
        replaced
    }

    /// Block until a job is available, then take it (slot empties).
    fn take(&self) -> T {
        let mut slot = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(job) = slot.take() {
                return job;
            }
            slot = self.ready.wait(slot).unwrap_or_else(|e| e.into_inner());
        }
    }
}

type Job = Option<Value>; // Some(activity) = show, None = clear

fn queue() -> &'static Slot<Job> {
    static QUEUE: OnceLock<Slot<Job>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let slot = Slot::new();
        std::thread::Builder::new()
            .name("beatnova-discord-rpc".into())
            .spawn(worker)
            .expect("spawn rpc worker");
        slot
    })
}

static CONNECTED: AtomicBool = AtomicBool::new(false);
static ENQUEUED: AtomicU64 = AtomicU64::new(0);
static TIMEOUTS: AtomicU64 = AtomicU64::new(0);
static FAILURES: AtomicU64 = AtomicU64::new(0);
static DROPPED_COOLDOWN: AtomicU64 = AtomicU64::new(0);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

fn note_error(message: String) {
    if let Ok(mut slot) = LAST_ERROR.lock() {
        *slot = Some(message);
    }
}

// ---------------------------------------------------------------------------
// Worker: sole owner of the pipe. All blocking IO happens here (and in
// its timed throwaway threads), never on the UI/main thread.
// ---------------------------------------------------------------------------

fn worker() {
    let mut pipe: Option<Pipe> = None;
    let mut cooldown_until: Option<Instant> = None;
    loop {
        let job = queue().take();
        if let Some(until) = cooldown_until {
            if Instant::now() < until {
                DROPPED_COOLDOWN.fetch_add(1, Ordering::Relaxed);
                continue; // Discord hung/absent recently: skip silently
            }
            cooldown_until = None;
        }
        match attempt(pipe.take(), job) {
            Ok(open) => {
                pipe = open;
                CONNECTED.store(pipe.is_some(), Ordering::Relaxed);
            }
            Err(err) => {
                pipe = None;
                CONNECTED.store(false, Ordering::Relaxed);
                FAILURES.fetch_add(1, Ordering::Relaxed);
                if err.contains("timed out") {
                    TIMEOUTS.fetch_add(1, Ordering::Relaxed);
                }
                note_error(err);
                cooldown_until = Some(Instant::now() + COOLDOWN);
            }
        }
    }
}

/// One connect (if needed) + write, on a throwaway thread so a blocked
/// pipe can be abandoned after IO_TIMEOUT instead of wedging the
/// worker. On timeout the thread keeps the (hung) pipe and dies with
/// it whenever Discord answers or errors; the cooldown in `worker`
/// bounds how often that can happen. The pipe is handed back on
/// success for reuse.
fn attempt(pipe: Option<Pipe>, activity: Job) -> Result<Option<Pipe>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("beatnova-discord-rpc-io".into())
        .spawn(move || {
            let result = (|| {
                let mut pipe = match pipe {
                    Some(open) => open,
                    None => connect()?,
                };
                let payload = json!({
                    "cmd": "SET_ACTIVITY",
                    "args": { "pid": std::process::id(), "activity": activity },
                    "nonce": format!("beatnova-{}-{}", std::process::id(), nonce()),
                });
                write_frame(&mut pipe, 1, &payload)?;
                Ok(pipe)
            })();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    match rx.recv_timeout(IO_TIMEOUT) {
        Ok(Ok(pipe)) => Ok(Some(pipe)),
        Ok(Err(err)) => Err(err),
        Err(_) => Err(format!(
            "discord rpc timed out after {}ms (abandoned; presence skipped)",
            IO_TIMEOUT.as_millis()
        )),
    }
}

fn nonce() -> u64 {
    use std::sync::atomic::AtomicU64 as Counter;
    static NEXT: Counter = Counter::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn connect() -> Result<Pipe, String> {
    // Discord listens on discord-ipc-0..9; first one that opens wins.
    let mut last = String::from("Discord IPC pipe not found (is Discord running?)");
    for index in 0..10 {
        match open_pipe(index) {
            Ok(mut pipe) => {
                let handshake = json!({ "v": 1, "client_id": CLIENT_ID });
                write_frame(&mut pipe, 0, &handshake)?;
                // Drain Discord's replies (READY, SET_ACTIVITY acks) on
                // a side thread so the pipe buffer can never fill up
                // and block a later write. It only reads; it shares no
                // lock with the writer, so it cannot deadlock it.
                if let Ok(mut reader) = clone_pipe(&pipe) {
                    std::thread::spawn(move || {
                        let mut buf = [0u8; 4096];
                        while reader.read(&mut buf).map(|n| n > 0).unwrap_or(false) {}
                    });
                }
                return Ok(pipe);
            }
            Err(err) => last = err,
        }
    }
    Err(last)
}

#[cfg(windows)]
fn open_pipe(index: u32) -> Result<Pipe, String> {
    // Note: opening a busy named pipe can block on Windows. That is
    // exactly why this only ever runs on the timed throwaway thread
    // in `attempt`, never on the main thread.
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\discord-ipc-{index}"))
        .map_err(|e| e.to_string())
}

#[cfg(unix)]
fn open_pipe(index: u32) -> Result<Pipe, String> {
    let base = std::env::var("XDG_RUNTIME_DIR")
        .or_else(|_| std::env::var("TMPDIR"))
        .unwrap_or_else(|_| "/tmp".into());
    let stream = std::os::unix::net::UnixStream::connect(format!("{base}/discord-ipc-{index}"))
        .map_err(|e| e.to_string())?;
    // Belt and braces on unix: the socket itself also times out.
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    Ok(stream)
}

fn clone_pipe(pipe: &Pipe) -> std::io::Result<Pipe> {
    pipe.try_clone()
}

fn write_frame(pipe: &mut Pipe, opcode: u32, payload: &Value) -> Result<(), String> {
    let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend_from_slice(&opcode.to_le_bytes());
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(&body);
    pipe.write_all(&frame)
        .and_then(|()| pipe.flush())
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Tauri commands: enqueue and return immediately. `async` so they run
// off the main thread entirely; the enqueue itself is a pointer swap.
// ---------------------------------------------------------------------------

/// Show `activity` (built by src/rpc.js) on the Discord profile.
/// Fire-and-forget: never blocks, never errors to the frontend.
#[tauri::command]
pub async fn rpc_set(activity: Value) {
    ENQUEUED.fetch_add(1, Ordering::Relaxed);
    queue().enqueue(Some(activity));
}

/// Remove the presence (toggle off, no track, app close).
#[tauri::command]
pub async fn rpc_clear() {
    ENQUEUED.fetch_add(1, Ordering::Relaxed);
    queue().enqueue(None);
}

/// Diagnostics: connection state + queue counters. Reads atomics only,
/// so it can never block behind pipe IO.
#[tauri::command]
pub async fn rpc_status() -> Value {
    let last_error = LAST_ERROR.lock().ok().and_then(|slot| slot.clone());
    json!({
        "connected": CONNECTED.load(Ordering::Relaxed),
        "lastError": last_error,
        "enqueued": ENQUEUED.load(Ordering::Relaxed),
        "coalesced": queue().coalesced.load(Ordering::Relaxed),
        "timeouts": TIMEOUTS.load(Ordering::Relaxed),
        "failures": FAILURES.load(Ordering::Relaxed),
        "droppedCooldown": DROPPED_COOLDOWN.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
    use super::Slot;
    use std::sync::atomic::Ordering;

    #[test]
    fn enqueue_coalesces_to_latest_only() {
        let slot = Slot::new();
        assert!(!slot.enqueue(1));
        assert!(slot.enqueue(2)); // 1 dropped/coalesced
        assert!(slot.enqueue(3)); // 2 dropped/coalesced
        assert_eq!(slot.take(), 3); // only the newest survives
        assert_eq!(slot.coalesced.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn take_empties_the_slot() {
        let slot = Slot::new();
        slot.enqueue("a");
        assert_eq!(slot.take(), "a");
        assert!(!slot.enqueue("b")); // nothing pending: no coalesce
        assert_eq!(slot.take(), "b");
    }
}
