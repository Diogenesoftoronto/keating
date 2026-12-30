//! One app for each data folder. A second start brings the first one to the front.

use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};

/// What a second start says to the first.
const COME: &[u8] = b"show\n";
const PATIENCE: Duration = Duration::from_secs(2);

pub enum Instance {
    /// This is the only one. It hears when another one is started.
    First(Listener),
    /// Another one is open, and has been told to show itself.
    Second,
}

#[cfg(unix)]
pub struct Listener {
    listener: std::os::unix::net::UnixListener,
    path: PathBuf,
    /// Held as long as the app runs. The system gives it back even after a crash.
    _lock: std::fs::File,
}

/// Where the first app listens. The path of a socket may have about 100 letters, so the folder is named by a number.
#[cfg(unix)]
fn socket_path(folder: &Path) -> PathBuf {
    use std::{
        hash::{DefaultHasher, Hash as _, Hasher as _},
        os::unix::fs::MetadataExt as _,
    };
    let mut name = DefaultHasher::new();
    folder.hash(&mut name);
    let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|runtime| runtime.is_absolute());
    // Without a private folder of the session the data folder itself is private.
    let place = runtime.filter(|runtime| {
        let own = std::fs::metadata(folder).map(|folder| folder.uid());
        std::fs::metadata(runtime)
            .is_ok_and(|place| own.is_ok_and(|own| own == place.uid()) && place.mode() & 0o077 == 0)
    });
    place.unwrap_or_else(|| folder.to_owned()).join(format!("keating-{:016x}.sock", name.finish()))
}

#[cfg(unix)]
pub fn claim(folder: &Path) -> io::Result<Instance> {
    use std::{
        io::Write as _,
        os::unix::net::{UnixListener, UnixStream},
    };
    let lock = std::fs::File::create(folder.join("app.lock"))?;
    let path = socket_path(folder);
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => {
            // The first app may still be starting. Then it shows itself without being told.
            if let Ok(mut first) = UnixStream::connect(&path) {
                first.set_write_timeout(Some(PATIENCE))?;
                first.write_all(COME)?;
            }
            return Ok(Instance::Second);
        }
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
    }
    // Left behind by an app that crashed. Nobody listens there, because this app has the lock.
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    Ok(Instance::First(Listener { listener: UnixListener::bind(&path)?, path, _lock: lock }))
}

#[cfg(unix)]
impl Listener {
    /// Calls this whenever another start wants the window. Runs on a thread of its own until the app ends.
    pub fn listen(&self, come: impl Fn() + Send + 'static) -> io::Result<()> {
        use std::io::Read as _;
        let listener = self.listener.try_clone()?;
        std::thread::Builder::new().name("second starts".into()).spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut word = Vec::new();
                let _ = stream.set_read_timeout(Some(PATIENCE));
                let _ = stream.take(COME.len() as u64).read_to_end(&mut word);
                if word == COME {
                    come();
                }
            }
        })?;
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(windows)]
pub struct Listener {
    _lock: std::fs::File,
}

#[cfg(windows)]
pub fn claim(folder: &Path) -> io::Result<Instance> {
    // Windows brings an open window forward itself only for its own program, so a second start just ends here.
    let lock = std::fs::File::create(folder.join("app.lock"))?;
    match lock.try_lock() {
        Ok(()) => Ok(Instance::First(Listener { _lock: lock })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(Instance::Second),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(windows)]
impl Listener {
    pub fn listen(&self, _: impl Fn() + Send + 'static) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::sync::mpsc;

    use super::*;

    #[test]
    fn the_second_start_calls_the_first() {
        let folder = tempfile::tempdir().unwrap();
        let Instance::First(first) = claim(folder.path()).unwrap() else { panic!("nobody else is here") };
        let (come, called) = mpsc::channel();
        first.listen(move || come.send(()).unwrap()).unwrap();
        assert!(matches!(claim(folder.path()).unwrap(), Instance::Second));
        called.recv_timeout(Duration::from_secs(5)).expect("the first app was called");

        // Another folder is another app.
        let other = tempfile::tempdir().unwrap();
        assert!(matches!(claim(other.path()).unwrap(), Instance::First(_)));
    }

    #[test]
    fn an_app_that_crashed_is_not_in_the_way() {
        let folder = tempfile::tempdir().unwrap();
        let path = socket_path(folder.path());
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        assert!(path.exists());
        assert!(matches!(claim(folder.path()).unwrap(), Instance::First(_)));
        assert!(!path.exists(), "a clean end leaves nothing behind");
    }
}
