//! How much memory this computer has.

#[cfg(unix)]
pub fn total() -> u64 {
    // SAFETY: `sysconf` only reads a number; it answers -1 for a name it does not know.
    let (pages, page) = unsafe { (libc::sysconf(libc::_SC_PHYS_PAGES), libc::sysconf(libc::_SC_PAGESIZE)) };
    u64::try_from(pages).unwrap_or(0) * u64::try_from(page).unwrap_or(0)
}

#[cfg(windows)]
pub fn total() -> u64 {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut memory = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: the structure says how large it is, as Windows asks for.
    if unsafe { GlobalMemoryStatusEx(&mut memory) } == 0 { 0 } else { memory.ullTotalPhys }
}
