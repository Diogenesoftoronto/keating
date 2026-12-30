//! Reads a profile that Electron 44 wrote (Chromium 152), packed in
//! `tests/files/profile.pack`. It was started twice. The first part of the
//! database `tables` lies in a table, and what came later in the log.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use keating_contracts::time;
use keating_store::chromium::{
    cookies,
    indexed_db::{self, Databases, Key},
    local_storage,
    sqlite::{Cell, Database},
    v8::{self, Js},
};
use serde_json::{Value, json};

/// The profile, unpacked for this run: after its length each file has its path and its content.
fn profile() -> &'static Path {
    static FOLDER: LazyLock<PathBuf> = LazyLock::new(|| {
        let folder = tempfile::tempdir().unwrap().keep();
        let pack = fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/files/profile.pack")).unwrap();
        let pack = snap::raw::Decoder::new().decompress_vec(&pack).unwrap();
        let mut rest = pack.as_slice();
        let mut part = || {
            let (length, after) = rest.split_first_chunk::<4>()?;
            let (part, after) = after.split_at(u32::from_le_bytes(*length) as usize);
            rest = after;
            Some(part.to_vec())
        };
        while let Some(path) = part() {
            let path = folder.join(String::from_utf8(path).unwrap());
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, part().unwrap()).unwrap();
        }
        folder
    });
    &FOLDER
}

fn databases(profile: &Path) -> Databases {
    indexed_db::read(profile, "http_127.0.0.1_43117", |_, _| true).unwrap()
}

#[test]
fn every_kind_of_value() {
    assert_eq!(indexed_db::origins(profile()), ["http_127.0.0.1_43117", "http_127.0.0.1_43118"]);
    let databases = databases(profile());
    let contents = &databases[&("kinds".to_owned(), "values".to_owned())];
    assert_eq!(contents.unreadable, 0);
    let entry = |name: &str| contents.entries.iter().find(|entry| entry.key.text() == Some(name)).expect(name);
    let value = |name: &str| entry(name).value.clone();
    // What `JSON.stringify` gives for them.
    for (name, expected) in [
        ("null", json!(null)),
        ("true", json!(true)),
        ("false", json!(false)),
        ("zero", json!(0)),
        ("minus", json!(-5)),
        ("big", json!(4_294_967_296_u64)),
        ("fraction", json!(0.1)),
        ("nan", json!(null)),
        ("infinity", json!(null)),
        ("minusZero", json!(0)),
        ("text", json!("plain")),
        ("wide", json!("日本🌊")),
        ("latin", json!("é")),
        ("empty", json!("")),
        ("half", json!("a\u{fffd}")),
        ("date", json!("2026-08-25T00:00:00.000Z")),
        ("array", json!([1, "a", null, null])),
        ("sparse", json!([null, null, null, 1])),
        ("dense", json!([1, 2])),
        ("object", json!({ "7": "seven", "": 1, "nested": { "deep": [[]] } })),
        ("twice", json!([{ "a": 1 }, { "a": 1 }])),
        ("itself", json!({ "name": "itself", "me": null })),
        ("afterError", json!([{}, "still there"])),
        ("booleanObject", json!(true)),
        ("numberObject", json!(5)),
        ("stringObject", json!("s")),
        ("packed", json!("lorem ipsum ".repeat(9_000))),
        ("map", json!({})),
        ("regexp", json!({})),
        ("error", json!({})),
        ("bigint", json!({})),
    ] {
        assert_eq!(value(name).into_json(), Some(expected), "{name}");
    }
    assert_eq!(value("undefined").into_json(), None);
    for (name, bytes) in [("bytes", &[0, 1, 254, 255][..]), ("slice", &[8, 7]), ("buffer", &[1, 2])] {
        assert_eq!(value(name).bytes(), Some(bytes), "{name}");
    }
    let parts = [&[9, 8, 7, 6][..], &[8, 7], &[9, 8, 7, 6]].map(|bytes| Js::Bytes(bytes.to_vec()));
    assert_eq!(value("views"), Js::Array(parts.into()), "a buffer and a view on it, one after the other");
    assert_eq!(value("floats"), Js::Bytes([0.5_f64, -1.0].iter().flat_map(|number| number.to_le_bytes()).collect()));
    assert_eq!(value("set"), Js::Set(vec![Js::Number(1.0), Js::Text("2".into())]));

    // A value that is too large for the database lies beside it, and so do files.
    let large = value("large");
    let bytes = large.get("large").and_then(Js::bytes).unwrap();
    assert_eq!(
        (bytes.len(), &bytes[65_997..], large.get("name").and_then(Js::text)),
        (66_000, &[1, 2, 3][..], Some("put aside"))
    );
    let file = &entry("file").files[0];
    assert_eq!((file.mime.as_str(), file.name.as_deref()), ("text/plain", Some("a.txt")));
    assert_eq!(file.modified_at.and_then(time::format).as_deref(), Some("2026-08-25T00:00:00.000Z"));
    assert_eq!((value("file"), file.read().unwrap()), (Js::File(0), b"hello file".to_vec()));
    let both = entry("withBlob");
    assert_eq!(both.value.get("files"), Some(&Js::Array(vec![Js::File(0), Js::File(1)])));
    assert_eq!(both.files.iter().map(|file| file.read().unwrap()).collect::<Vec<_>>(), [b"one", b"two"]);

    let keys = &databases[&("kinds".to_owned(), "keys".to_owned())].entries;
    let key = |name: &str| &keys.iter().find(|entry| entry.value.text() == Some(name)).expect(name).key;
    assert_eq!(key("number"), &Key::Number(5.0));
    assert_eq!(key("negative"), &Key::Number(-1.5));
    assert_eq!(key("date"), &Key::Date(5.0));
    assert_eq!(key("bytes"), &Key::Bytes(vec![1, 2]));
    let text = |text: &str| Key::Text(text.to_owned());
    assert_eq!(key("list"), &Key::List(vec![text("a"), Key::Number(1.0), Key::List(vec![text("b")])]));
}

#[test]
fn what_was_written_last_counts() {
    let databases = databases(profile());
    let rows = &databases[&("tables".to_owned(), "rows".to_owned())];
    let found = |number: usize| {
        let name = format!("row {number}");
        let entry = rows.entries.iter().find(|entry| entry.key.text() == Some(&name))?;
        Some(entry.value.get("text").unwrap_or(&entry.value).text().unwrap().to_owned())
    };
    for number in 0..400 {
        let expected = match number {
            // Removed, in the first run or in the second, and written once more.
            0 | 2 => Some("back again".to_owned()),
            _ if number % 3 != 1 => None,
            _ if number % 30 == 1 => Some("changed".to_owned()),
            _ => Some("tides ".repeat(2_000)),
        };
        assert_eq!(found(number), expected, "row {number}");
    }
    let names: Vec<_> = databases.keys().map(|(database, store)| format!("{database}/{store}")).collect();
    assert_eq!(names, ["kinds/keys", "kinds/values", "tables/rows"], "an empty store has nothing to show");
    let small = indexed_db::read(profile(), "http_127.0.0.1_43118", |database, _| database == "small").unwrap();
    assert_eq!(small.values().next().unwrap().entries[0].value.clone().into_json(), Some(json!({ "run": 2 })));
}

#[test]
fn texts_and_cookies() {
    let pages = local_storage::read(profile(), |origin| origin.starts_with("http://127.0.0.1:")).unwrap();
    let [first, second] = ["http://127.0.0.1:43117", "http://127.0.0.1:43118"].map(|origin| &pages[origin]);
    assert_eq!((first.texts["theme"].as_str(), second.texts["theme"].as_str()), ("dark", "midnight"));
    let mut names: Vec<_> = first.texts.keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(names, ["empty", "half", "latin", "profile", "run", "theme", "日本"], "what was removed is gone");
    let texts = ["empty", "half", "latin", "日本", "run"].map(|name| first.texts[name].as_str());
    assert_eq!(texts, ["", "a\u{fffd}", "café", "key", "2"]);
    let profile_text: Value = serde_json::from_str(&second.texts["profile"]).unwrap();
    assert_eq!(profile_text, json!({ "name": "Learner 2", "notes": "日本語 🌊" }));
    assert!(first.changed_at > 1_798_000_000_000 && second.changed_at > first.changed_at);
    assert!(local_storage::read(profile(), |_| false).unwrap().is_empty());

    let cookies = cookies::read(profile(), "127.0.0.1").unwrap();
    assert_eq!(cookies, [("keating_course_account".to_owned(), "account-2".to_owned())].into());
}

#[test]
fn rows_of_a_database_file() {
    let file = fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/files/rows.sqlite")).unwrap();
    let mut rows = Vec::new();
    let database = Database::open(&file).unwrap();
    database
        .each("rows", |row| {
            rows.push(["id", "NAME", "size", "share", "bytes", "other"].map(|name| row.get(name).clone()))
        })
        .unwrap();
    assert_eq!(rows.len(), 250);
    let sizes = [0, 1, -1, 200, -40_000, 9_000_000, -3_000_000_000, 1_i64 << 45];
    for (index, row) in rows.iter().enumerate() {
        let number = index + 1;
        let name = format!("row {number} {}", if number == 7 { "日本 long ".repeat(400) } else { String::new() });
        let share = if number % 5 == 0 { Cell::Null } else { Cell::Real(number as f64 / 4.0) };
        // SQLite keeps a whole number in a column for fractions as a whole one.
        let share = if number % 5 != 0 && number % 4 == 0 { Cell::Integer(number as i64 / 4) } else { share };
        let expected = [
            Cell::Integer(number as i64 * 3),
            Cell::Text(name),
            Cell::Integer(sizes[number % 8]),
            share,
            Cell::Bytes(vec![number as u8; number % 40]),
            Cell::Null,
        ];
        assert_eq!(row, &expected, "row {number}");
    }
    assert!(database.each("empty", |_| panic!("it has no rows")).is_some());
    assert!(database.each("missing", |_| {}).is_none());
}

/// Numbers that only look random, the same in every run.
fn numbers(mut seed: u64) -> impl FnMut() -> usize {
    move || {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) as usize
    }
}

#[test]
fn damage_is_an_error_and_never_a_panic() {
    let folder = tempfile::tempdir().unwrap();
    let copy = |from: &Path, to: &Path| {
        fs::create_dir_all(to).unwrap();
        for file in fs::read_dir(from).unwrap().map(|file| file.unwrap().path()).filter(|file| file.is_file()) {
            fs::copy(&file, to.join(file.file_name().unwrap())).unwrap();
        }
    };
    let level = "IndexedDB/http_127.0.0.1_43117.indexeddb.leveldb";
    let mut next = numbers(7);
    for round in 0..60 {
        let profile = folder.path().join(round.to_string());
        for part in [level, "Local Storage/leveldb"] {
            copy(&self::profile().join(part), &profile.join(part));
            for file in fs::read_dir(profile.join(part)).unwrap().map(|file| file.unwrap().path()) {
                let mut bytes = fs::read(&file).unwrap();
                if bytes.is_empty() || !next().is_multiple_of(3) {
                    continue;
                }
                match next() % 3 {
                    0 => bytes.truncate(next() % bytes.len()),
                    _ => {
                        for _ in 0..1 + next() % 9 {
                            let at = next() % bytes.len();
                            bytes[at] = next() as u8;
                        }
                    }
                }
                fs::write(&file, bytes).unwrap();
            }
        }
        let _ = indexed_db::read(&profile, "http_127.0.0.1_43117", |_, _| true);
        let _ = local_storage::read(&profile, |_| true);
    }
    let cookies = fs::read(profile().join("Cookies")).unwrap();
    let rows = fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/files/rows.sqlite")).unwrap();
    for (file, table) in [(cookies, "cookies"), (rows, "rows")] {
        for _ in 0..400 {
            let mut bytes = file.clone();
            for _ in 0..1 + next() % 12 {
                let at = next() % bytes.len();
                bytes[at] = next() as u8;
            }
            bytes.truncate(if next().is_multiple_of(4) { next() % bytes.len() } else { bytes.len() });
            if let Some(database) = Database::open(&bytes) {
                let mut count = 0;
                let _ = database.each(table, |_| count += 1);
            }
        }
    }
}

#[test]
fn hostile_values_end_soon() {
    let read = |value: &[u8]| v8::read(&[&[0xff, 15][..], value].concat(), |_| None);
    let nested = |depth: usize| [b"A\x01".repeat(depth), b"0".to_vec(), b"$\x00\x01".repeat(depth)].concat();
    assert!(read(&nested(100)).is_some());
    assert_eq!(read(&nested(100_000)), None, "too deep");
    // Thirty lists, each of which names the one before it twice, stand for a billion values.
    let mut bomb = b"A\x1e".to_vec();
    bomb.extend(b"A\x00$\x00\x00");
    for id in 1..30_u8 {
        bomb.extend([b'A', 2, b'^', id, b'^', id, b'$', 0, 2]);
    }
    bomb.extend(b"$\x00\x1e");
    assert_eq!(read(&bomb), None);
    // Lengths that nothing stands behind.
    for claim in [
        &b"A\xff\xff\xff\xff\x7f"[..],
        b"a\xff\xff\xff\xff\x0f@\x00\x00",
        b"B\xff\xff\xff\xff\xff\xff\xff\xff\x7f",
        b"\"\xff\xff\x7f",
        b"^\x05",
        b"o",
        b";",
        b"\\K",
        b"\\",
    ] {
        assert_eq!(read(claim), None, "{claim:?}");
    }
    assert_eq!(v8::read(&[], |_| None), None);
    assert_eq!(v8::read(&[0xff, 0x11, 1, 5, 0], |_| None), None, "the file beside it is gone");
    // A note that names itself.
    assert_eq!(v8::read(&[0xff, 0x11, 1, 5, 0], |_| Some(vec![0xff, 0x11, 1, 5, 0])), None);
    assert_eq!(v8::read(&[0xff, 0x11, 2, 0xff, 0xff, 0xff, 0xff, 0x0f, 0], |_| None), None);
}
