//! Where a link in the pages of a codebase leads. `desktop/contract/reader/blocks.ts` writes these addresses.

use crate::data::Spot;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Address {
    /// Lines of a file, or the whole of it.
    Code(Spot),
    /// A part of the code: a module or a folder.
    Part(String),
    /// A file on the map, which is its deepest level, or lines of it.
    Map(Spot),
    /// A turning point, a chapter or a section of the overview.
    At(String),
    /// A step of the course, by the place in the code that it is about.
    Stop(String),
    /// A film about the code.
    Film(String),
    /// A page of the course, in the reader's own words: nothing for its first page, or `unit/…`, `lesson/…`, `check/…`.
    Course(String),
    /// A view, by its path.
    View(String),
    /// A change to walk through: `commit:<id>` or `pull:<number>`.
    Review(String),
    /// Questions about a part, a file or a chapter.
    Practise(String),
    /// A question for the tutor.
    Ask(String),
    /// Lines to take into a question.
    Lines(Spot),
    /// Reads the history of the repository.
    Story,
    /// Looks up more about why a file is the way it is.
    Why(String),
    /// A page on the web.
    Web(String),
    /// Something that the tutor named, and that is not in this codebase.
    Missing,
    /// Lines of an earlier commit that nobody can show any more.
    Past(String),
}

impl Address {
    /// Nothing for an address that this app does not know.
    pub fn read(address: &str) -> Option<Self> {
        if address.starts_with("https://") || address.starts_with("http://") {
            return Some(Self::Web(address.to_owned()));
        }
        let (scheme, rest) = address.split_once(':')?;
        Some(match scheme {
            "code" => Self::Code(spot(rest)?),
            "lines" => Self::Lines(spot(rest)?),
            "map" => Self::Map(spot(rest)?),
            "part" => Self::Part(decode(rest)?),
            "at" => Self::At(decode(rest)?),
            "stop" => Self::Stop(decode(rest)?),
            "film" => Self::Film(decode(rest)?),
            "course" => Self::Course(rest.to_owned()),
            "view" => Self::View(rest.to_owned()),
            "review" => Self::Review(rest.to_owned()),
            "practise" => Self::Practise(decode(rest)?),
            "ask" => Self::Ask(decode(rest)?),
            "why" => Self::Why(rest.to_owned()),
            "story" => Self::Story,
            "missing" => Self::Missing,
            "past" => Self::Past(rest.to_owned()),
            _ => return None,
        })
    }

    /// The word in front of it, by which a [`crate::View`] says what it shows.
    pub fn scheme(&self) -> &'static str {
        match self {
            Self::Code(_) => "code",
            Self::Part(_) => "part",
            Self::Map(_) => "map",
            Self::At(_) => "at",
            Self::Stop(_) => "stop",
            Self::Film(_) => "film",
            Self::Course(_) => "course",
            Self::View(_) => "view",
            Self::Review(_) => "review",
            Self::Practise(_) => "practise",
            Self::Ask(_) => "ask",
            Self::Lines(_) => "lines",
            Self::Story => "story",
            Self::Why(_) => "why",
            Self::Web(_) => "https",
            Self::Missing => "missing",
            Self::Past(_) => "past",
        }
    }
}

fn spot(text: &str) -> Option<Spot> {
    let (path, lines) = text.split_once('#').map_or((text, None), |(path, lines)| (path, Some(lines)));
    let mut lines = lines.into_iter().flat_map(|lines| lines.split('-')).map(str::parse::<u32>);
    let start_line = lines.next().transpose().ok()?;
    let end_line = lines.next().transpose().ok()?.or(start_line);
    Some(Spot { path: decode(path)?, start_line, end_line, is_missing: false })
}

/// Turns `%20` into the letter that it stands for. Nothing when the bytes are no text.
pub fn decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&byte, after)) = rest.split_first() {
        let hex = |digits: &[u8]| u8::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok();
        match (byte, after.get(..2).and_then(hex)) {
            (b'%', Some(letter)) => {
                bytes.push(letter);
                rest = &after[2..];
            }
            _ => {
                bytes.push(byte);
                rest = after;
            }
        }
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_reader_writes() {
        let spot =
            |path: &str, start_line, end_line| Spot { path: path.into(), start_line, end_line, is_missing: false };
        for (address, meant) in [
            ("code:src/a%20b.ts", Address::Code(spot("src/a b.ts", None, None))),
            ("code:src/m.py#12", Address::Code(spot("src/m.py", Some(12), Some(12)))),
            ("lines:%C3%A4.py#3-9", Address::Lines(spot("ä.py", Some(3), Some(9)))),
            ("map:src/m.py#3-9", Address::Map(spot("src/m.py", Some(3), Some(9)))),
            ("part:src/%5Bid%5D", Address::Part("src/[id]".into())),
            ("ask:Why%3F 100%", Address::Ask("Why? 100%".into())),
            ("review:commit:1feef4d", Address::Review("commit:1feef4d".into())),
            ("film:unit:path", Address::Film("unit:path".into())),
            ("course:lesson/u%2F1/end", Address::Course("lesson/u%2F1/end".into())),
            ("course:", Address::Course(String::new())),
            ("story:read", Address::Story),
            ("missing:", Address::Missing),
            ("past:1feef4d", Address::Past("1feef4d".into())),
            ("https://example.org/a#b", Address::Web("https://example.org/a#b".into())),
        ] {
            assert_eq!(Address::read(address), Some(meant), "{address}");
        }
        for wrong in ["", "code", "javascript:alert(1)", "file:///etc/passwd", "code:%FF", "code:a#x"] {
            assert_eq!(Address::read(wrong), None, "{wrong}");
        }
    }
}
