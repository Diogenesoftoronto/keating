//! A program together with everything it starts, so that ending it leaves nothing behind.

use std::io;

use tokio::process::{Child, Command};

#[cfg(unix)]
pub use unix::Tree;
#[cfg(windows)]
pub use windows::Tree;

/// Starts a program as the root of a tree of its own.
pub fn spawn(command: &mut Command) -> io::Result<(Child, Tree)> {
    Tree::prepare(command);
    // If the app forgets the program, the system ends at least the program itself.
    let mut child = command.kill_on_drop(true).spawn()?;
    match Tree::of(&child) {
        Ok(tree) => Ok((child, tree)),
        Err(error) => {
            let _ = child.start_kill();
            Err(error)
        }
    }
}

#[cfg(unix)]
mod unix {
    use std::io;

    use rustix::process::{Pid, Signal, kill_process_group, setsid};
    use tokio::process::{Child, Command};

    /// The program leads a session of its own. That makes a group of everything
    /// it starts, and takes the terminal away: a password question from a tool
    /// fails at once and does not wait where nobody sees it.
    pub struct Tree(Pid);

    impl Tree {
        pub(super) fn prepare(command: &mut Command) {
            // SAFETY: between fork and exec only `setsid` is called, which is
            // safe there: it takes no lock and allocates nothing.
            unsafe {
                command.pre_exec(|| Ok(setsid().map(drop)?));
            }
        }

        pub(super) fn of(child: &Child) -> io::Result<Self> {
            let pid = child.id().and_then(|id| Pid::from_raw(id.try_into().ok()?));
            pid.map(Self).ok_or_else(|| io::Error::other("The program has no number."))
        }

        /// Ends the program and everything that stayed in its group. Not to be
        /// used long after the program ended: the system can give its number away again.
        pub fn kill(&self) {
            let _ = kill_process_group(self.0, Signal::KILL);
        }

        /// Asks the program to end by itself.
        pub fn terminate(&self) {
            let _ = kill_process_group(self.0, Signal::TERM);
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        io, mem,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr,
    };

    use tokio::process::{Child, Command};
    use windows_sys::Win32::System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
            TerminateJobObject,
        },
        Threading::CREATE_NO_WINDOW,
    };

    /// A job of Windows. When the app ends, however it ends, Windows closes the
    /// job and ends everything in it.
    pub struct Tree(OwnedHandle);

    impl Tree {
        pub(super) fn prepare(command: &mut Command) {
            command.creation_flags(CREATE_NO_WINDOW);
        }

        pub(super) fn of(child: &Child) -> io::Result<Self> {
            let process = child.raw_handle().ok_or_else(|| io::Error::other("The program has already ended."))?;
            // SAFETY: both optional arguments may be null; the handle is checked before it is owned.
            let job = unsafe {
                let job = CreateJobObjectW(ptr::null(), ptr::null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                OwnedHandle::from_raw_handle(job)
            };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: both handles are open, and the limits have the size and the kind that are named here.
            let done = unsafe {
                SetInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    ptr::from_ref(&limits).cast(),
                    mem::size_of_val(&limits) as u32,
                ) != 0
                    && AssignProcessToJobObject(job.as_raw_handle(), process) != 0
            };
            if done { Ok(Self(job)) } else { Err(io::Error::last_os_error()) }
        }

        pub fn kill(&self) {
            // SAFETY: the handle is open as long as `self` lives.
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }

        /// Windows has no signal to ask a program without a window to end.
        pub fn terminate(&self) {
            self.kill();
        }
    }
}
