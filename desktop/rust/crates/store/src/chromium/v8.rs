//! Values as the browser saves them: the structured clone format of V8, inside
//! the envelope that Blink puts around it.

use serde_json::{Map, Value};

use super::{
    bytes::{Bytes, latin1, utf16},
    leveldb::unpack,
};

/// No page of Keating nests deeper, and the stack of this program ends somewhere.
const MAX_DEPTH: usize = 200;
/// A value can repeat a part of itself. This bounds what a few bytes can unfold to.
const MAX_VALUES: usize = 5_000_000;
/// An array with holes says how long it is without having to show for it.
const MAX_SPARSE: usize = 100_000;

/// A value of JavaScript.
#[derive(Debug, Clone, PartialEq)]
pub enum Js {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    /// In milliseconds since 1970.
    Date(f64),
    Array(Vec<Js>),
    Object(Vec<(String, Js)>),
    Map(Vec<(Js, Js)>),
    Set(Vec<Js>),
    /// A buffer or a view on one.
    Bytes(Vec<u8>),
    /// A Blob or a File: which one of those that are saved beside the value.
    File(usize),
    /// Something that no app of ours keeps.
    Other(&'static str),
}

impl Js {
    /// A field of an object.
    pub fn get(&self, field: &str) -> Option<&Self> {
        let Self::Object(fields) = self else { return None };
        fields.iter().find(|(name, _)| name == field).map(|(_, value)| value)
    }

    pub fn text(&self) -> Option<&str> {
        if let Self::Text(text) = self { Some(text) } else { None }
    }

    pub fn number(&self) -> Option<f64> {
        if let Self::Number(number) = self { Some(*number) } else { None }
    }

    pub fn bytes(&self) -> Option<&[u8]> {
        if let Self::Bytes(bytes) = self { Some(bytes) } else { None }
    }

    /// What `JSON.stringify` makes of it, or nothing where that gives nothing.
    pub fn into_json(self) -> Option<Value> {
        let or_null = |value: Self| value.into_json().unwrap_or_default();
        Some(match self {
            Self::Undefined => return None,
            Self::Null => Value::Null,
            Self::Bool(value) => value.into(),
            Self::Number(number) => keating_contracts::json::number(number),
            Self::Text(text) => text.into(),
            Self::Date(millis) => keating_contracts::time::format(millis as i64).into(),
            Self::Array(items) => items.into_iter().map(or_null).collect(),
            Self::Object(fields) => {
                fields.into_iter().filter_map(|(name, value)| Some((name, value.into_json()?))).collect()
            }
            Self::Map(_) | Self::Set(_) | Self::Bytes(_) | Self::File(_) | Self::Other(_) => Map::new().into(),
        })
    }
}

/// Reads a value as IndexedDB keeps it. `blob` gives the bytes of a file that
/// is saved beside it: a large value is only a note that names one.
pub fn read(saved: &[u8], blob: impl Fn(usize) -> Option<Vec<u8>>) -> Option<Js> {
    let mut bytes = std::borrow::Cow::Borrowed(saved);
    // A large value is packed first, then put aside.
    for _ in 0..2 {
        let next = match &*bytes {
            [0xff, 0x11, 1, note @ ..] => {
                let mut note = Bytes(note);
                let _size = note.varint()?;
                blob(note.length()?)?
            }
            [0xff, 0x11, 2, packed @ ..] => unpack(packed)?,
            _ => break,
        };
        bytes = next.into();
    }
    let mut rest = Bytes(&bytes);
    // Blink's version, and from version 21 on where its trailer is.
    let blink = version(&mut rest)?;
    if blink >= 21 && rest.peek() == Some(0xfe) {
        rest.take(13)?;
    }
    // V8 has a version of its own. In the oldest values there was only one of the two.
    let version = version(&mut rest).unwrap_or(blink);
    Reader { whole: rest.0, rest, version, known: Vec::new(), left: MAX_VALUES }.value(0)
}

fn version(rest: &mut Bytes) -> Option<u64> {
    if rest.peek()? != 0xff {
        return None;
    }
    rest.byte();
    rest.varint()
}

/// An object that was read. A later part of the value can name it again, and
/// then it is read again from where it stands.
struct Known {
    at: usize,
    state: State,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    /// Still being read: whoever names it now is inside it.
    Open,
    Whole,
    /// A buffer. The view that may follow it is another object.
    Buffer,
}

struct Reader<'a> {
    whole: &'a [u8],
    rest: Bytes<'a>,
    version: u64,
    known: Vec<Known>,
    left: usize,
}

impl Reader<'_> {
    fn at(&self) -> usize {
        self.whole.len() - self.rest.0.len()
    }

    fn peek(&mut self) -> Option<u8> {
        // Zeros only align what follows.
        while self.rest.peek() == Some(0) {
            self.rest.byte();
        }
        self.rest.peek()
    }

    fn tag(&mut self) -> Option<u8> {
        self.peek()?;
        self.rest.byte()
    }

    fn double(&mut self) -> Option<f64> {
        self.rest.array().map(f64::from_le_bytes)
    }

    /// A text with its tag, which tells how the letters are written.
    fn text(&mut self) -> Option<String> {
        match self.tag()? {
            b'S' => Some(String::from_utf8_lossy(self.rest.sized()?).into_owned()),
            b'"' => Some(latin1(self.rest.sized()?)),
            b'c' => Some(utf16(self.rest.sized()?, u16::from_le_bytes)),
            _ => None,
        }
    }

    fn value(&mut self, depth: usize) -> Option<Js> {
        let at = self.at();
        let value = self.single(depth)?;
        let Js::Bytes(buffer) = &value else { return Some(value) };
        if self.peek() != Some(b'V') {
            return Some(value);
        }
        // A view takes the buffer that stands before it, and is an object of its own.
        self.tag();
        let _kind = self.rest.byte()?;
        let (from, length) = (self.rest.length()?, self.rest.length()?);
        if self.version >= 14 {
            self.rest.varint()?;
        }
        self.known.push(Known { at, state: State::Whole });
        Some(Js::Bytes(buffer.get(from..from.checked_add(length)?)?.to_vec()))
    }

    fn single(&mut self, depth: usize) -> Option<Js> {
        self.left = self.left.checked_sub(1)?;
        if depth > MAX_DEPTH {
            return None;
        }
        let at = self.at();
        if matches!(self.peek()?, b'S' | b'"' | b'c') {
            return self.text().map(Js::Text);
        }
        Some(match self.tag()? {
            // Older versions wrote how many objects there were.
            b'?' => {
                self.rest.varint()?;
                return self.single(depth + 1);
            }
            b'_' | b'-' => Js::Undefined,
            b'0' => Js::Null,
            b'T' => Js::Bool(true),
            b'F' => Js::Bool(false),
            b'I' => {
                let number = self.rest.varint()? as u32;
                Js::Number(((number >> 1) as i32 ^ -((number & 1) as i32)).into())
            }
            b'U' => Js::Number(self.rest.varint()? as f64),
            b'N' => Js::Number(self.double()?),
            b'Z' => self.big_integer()?,
            b'^' => {
                let id = self.rest.length()?;
                return self.again(id, depth);
            }
            tag => {
                let id = self.known.len();
                self.known.push(Known { at, state: State::Open });
                let object = self.object(tag, depth)?;
                self.known[id].state = if matches!(object, Js::Bytes(_)) { State::Buffer } else { State::Whole };
                object
            }
        })
    }

    /// Reads an object that was read before.
    fn again(&mut self, id: usize, depth: usize) -> Option<Js> {
        let known = self.known.get(id)?;
        let (at, state) = (known.at, known.state);
        if state == State::Open {
            // It contains itself. JSON has nothing for that.
            return Some(Js::Null);
        }
        let earlier = self.known[..id].iter().map(|known| Known { at: known.at, state: known.state }).collect();
        let rest = Bytes(self.whole.get(at..)?);
        let mut reader = Reader { whole: self.whole, rest, version: self.version, known: earlier, left: self.left };
        let value = if state == State::Buffer { reader.single(depth + 1) } else { reader.value(depth + 1) };
        self.left = reader.left;
        value
    }

    fn object(&mut self, tag: u8, depth: usize) -> Option<Js> {
        Some(match tag {
            b'o' => Js::Object(self.fields(b'{', depth)?),
            b'A' => {
                let length = self.rest.length()?;
                let mut items = Vec::new();
                for _ in 0..length {
                    items.push(self.value(depth + 1)?);
                }
                self.fields(b'$', depth)?;
                self.rest.varint()?;
                Js::Array(items)
            }
            b'a' => {
                let length = self.rest.length().filter(|length| *length <= MAX_SPARSE)?;
                let mut items = vec![Js::Undefined; length];
                for (name, value) in self.fields(b'@', depth)? {
                    if let Some(item) = name.parse::<usize>().ok().and_then(|index| items.get_mut(index)) {
                        *item = value;
                    }
                }
                self.rest.varint()?;
                Js::Array(items)
            }
            b'D' => Js::Date(self.double()?),
            // Objects around simple values come out as what they hold.
            b'y' => Js::Bool(true),
            b'x' => Js::Bool(false),
            b'n' => Js::Number(self.double()?),
            b'z' => self.big_integer()?,
            b's' => Js::Text(self.text()?),
            b'R' => {
                self.text()?;
                self.rest.varint()?;
                Js::Other("RegExp")
            }
            b';' => {
                let mut entries = Vec::new();
                while self.peek()? != b':' {
                    entries.push((self.value(depth + 1)?, self.value(depth + 1)?));
                }
                self.tag();
                self.rest.varint()?;
                Js::Map(entries)
            }
            b'\'' => {
                let mut items = Vec::new();
                while self.peek()? != b',' {
                    items.push(self.value(depth + 1)?);
                }
                self.tag();
                self.rest.varint()?;
                Js::Set(items)
            }
            b'B' | b'~' => {
                let length = self.rest.length()?;
                if tag == b'~' {
                    self.rest.varint()?;
                }
                Js::Bytes(self.rest.take(length)?.to_vec())
            }
            b'r' => {
                self.error(depth)?;
                Js::Other("Error")
            }
            // Things of the browser. Only files have a meaning for us, and only they say how long they are.
            b'\\' => match self.rest.byte()? {
                b'i' | b'e' => Js::File(self.rest.length()?),
                _ => return None,
            },
            _ => return None,
        })
    }

    /// Names and values up to the tag that ends them, and their number.
    fn fields(&mut self, end: u8, depth: usize) -> Option<Vec<(String, Js)>> {
        let mut fields = Vec::new();
        while self.peek()? != end {
            let name = match self.value(depth + 1)? {
                Js::Text(name) => name,
                Js::Number(number) => keating_contracts::number::text(number),
                _ => return None,
            };
            fields.push((name, self.value(depth + 1)?));
        }
        self.tag();
        self.rest.varint()?;
        Some(fields)
    }

    fn big_integer(&mut self) -> Option<Js> {
        // One bit for the sign, then how many bytes there are.
        let length = self.rest.length()? >> 1;
        self.rest.take(length)?;
        Some(Js::Other("BigInt"))
    }

    fn error(&mut self, depth: usize) -> Option<()> {
        loop {
            match self.rest.byte()? {
                b'E' | b'R' | b'F' | b'S' | b'T' | b'U' => {}
                b'm' | b's' => drop(self.text()?),
                b'c' => drop(self.value(depth + 1)?),
                b'.' => return Some(()),
                _ => return None,
            }
        }
    }
}
