# Where Blood stopped this app

Blood 0.0.26 for Linux on x86-64. Each entry has the smallest program that shows it, what was expected, what happened, and what the app does instead. None of this has been reported to Blood's authors.

## Its own window library leaves people out on Linux

Blood has a window library of its own, the package `ui`. Its README says: "On Linux there is no screen reader support, no input method under Wayland, and no horizontal scrolling." It also needs a Vulkan driver and `wgpu-native` 29, which no distribution ships.

**Instead:** GTK 4 through a small C layer (`native/window.h`). GTK brings all of that, and the screens themselves are still written in Blood.

## Its cryptography may not carry secrets

Its authors say so themselves (`blood guide packages`): "Blood's cryptography and TLS are early pre-alpha and unaudited". **Instead:** libcurl speaks to the providers (`native/net.h`), and the system's keyring keeps the keys (`native/keyring.h`). Two hashes of Blood's are left, and no secret rests on them: HMAC-SHA-1 to read what the Electron app has encrypted, and SHA-256 to notice when that app has changed an entry.

## A closure that captures cannot be given a name

```blood
namespace gap

pub fn main() -> u8 {
    let unit = "km"
    let shown = { n: u64 => "$n $unit" }
    if shown(3) == "3 km" { 0 } else { 1 }
}
```

Expected: a helper inside of a function. Happened: "a closure or function can be stored or returned only as a `fn(T) -> R`, and only if it captures nothing". **Instead:** a function at the top level with one argument more. What a button does is therefore a value (`Wish` in `app.blood`), not a function, which turned out well.

## C sources that need a system library's headers

```blood
Package {
    name: "gap"
    entry: "gap.main"
    ffi: Ffi {
        symbols: ["gap_*"]
        linux: Link { c_sources: ["one.c"], c_flags: ["-I/usr/include/gtk-4.0", "-I/usr/lib64/graphene-1.0/include"], libs: ["gtk-4"] }
    }
}
```

Expected: the flags that `pkg-config --cflags gtk4` prints. Happened: "'-I/usr/lib64/graphene-1.0/include' is not allowed in 'c_flags'". Only headers below `/usr/include` and `/usr/local/include` can be named, and `pkg-config` cannot be asked. **Instead:** `scripts/build.sh` compiles the C layer into a static library first, and the package links that.

## The two directions of a child process belong to one task

```blood
priv fn read(mut child: std.sys.IoChild) -> u64 {
    let held = std.bytes.Bytes.new()
    child.read_stdout_within(mut held, 0) ?? 0
}

// in a scope:
let reader = fork { read(mut child) }
let _ = child.write_some("hello") ?? 0
```

Expected: one task reads while another writes. Happened: "cannot mutate `child` of type `std.sys.IoChild` in a concurrent task". **Instead:** the host process gets a socket pair as its input and output (`host.blood`), and a program that a tutor runs is looked after by one task that does both in turns (`workspace_programs.blood`).

## The linter asks for what the checker refuses

```blood
pub enum Found { Coming, Failed { problem: str } }
pub struct Entry { words: str }
pub fn boxed(words: str) -> Entry { Entry { words: words.clone() } }

pub fn listed(all: std.Map<str, Found>) -> Vec<Entry> {
    let entries: Vec<Entry> = []
    match all.get_view_str("a") {
        .Some(.Failed { problem }) => entries.push(boxed(problem.clone())),
        _ => {},
    }
    entries
}
```

Expected: no finding, or a fix that works. Happened: `needless_clone` advises to take the `.clone()` away, and without it `blood check` says `view_escapes`: "borrowed view kept past its lender". `boxed` keeps nothing of what it is given. **Instead:** the app looks at a copy of the whole entry (`provider_part` in `screens.blood`).

## Missing from the standard library

- **AES in CBC mode** (`std.crypto` has GCM and ChaCha20-Poly1305). Chromium's old secrets need it, so `safe_storage.blood` builds it from single blocks, for reading only. It is held to values that a real Electron has written.
- **Unicode normalisation** (`std.text` has none; `std.path.normalize` is about paths). Names in documents are made from the plain letters inside of accented ones, so `contract_id` in `source.blood` has a small table for the languages of Europe. A name in another script loses those letters, where the web app would take them apart first.
- **Who owns a file** (`std.sys.Stat` has nine fields, and none is the owner). The app checks a file's mode, and cannot check its owner.

## Slow to test

`blood test` says "test verdict cache disabled: native link inputs could not be proved" for a package that links a library, and then runs every test again each time: 40 to 60 seconds here. A single test takes about ten.
