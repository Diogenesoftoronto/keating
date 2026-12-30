//! Just enough of SQLite to read the rows of a table out of a file that nobody writes to.

use std::cell::Cell as Changing;

use super::bytes::{Bytes, utf16};

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Bytes(Vec<u8>),
}

impl Cell {
    pub fn text(&self) -> Option<&str> {
        if let Self::Text(text) = self { Some(text) } else { None }
    }

    pub fn integer(&self) -> Option<i64> {
        if let Self::Integer(number) = self { Some(*number) } else { None }
    }
}

/// A row by the names of its columns.
pub struct Row<'a> {
    columns: &'a [String],
    cells: Vec<Cell>,
}

impl Row<'_> {
    pub fn get(&self, column: &str) -> &Cell {
        let at = self.columns.iter().position(|known| known.eq_ignore_ascii_case(column));
        at.and_then(|at| self.cells.get(at)).unwrap_or(&Cell::Null)
    }
}

pub struct Database<'a> {
    file: &'a [u8],
    page_size: usize,
    /// What of a page SQLite uses itself.
    usable: usize,
    letters: fn(&[u8]) -> String,
    /// How many bytes of pages and rows can still come. In a damaged file many ways can lead to the same page.
    budget: Changing<usize>,
}

struct Table {
    root: usize,
    columns: Vec<String>,
    /// The column that is the number of the row, and therefore not in it.
    number: Option<usize>,
}

/// Deeper than any tree of this size can be.
const MAX_DEPTH: usize = 24;

impl<'a> Database<'a> {
    pub fn open(file: &'a [u8]) -> Option<Self> {
        file.starts_with(b"SQLite format 3\0").then_some(())?;
        let page_size = match u16::from_be_bytes(file.get(16..18)?.try_into().ok()?) {
            1 => 65_536,
            size => usize::from(size),
        };
        let usable = page_size.checked_sub(usize::from(*file.get(20)?)).filter(|usable| *usable >= 480)?;
        let letters: fn(&[u8]) -> String = match file.get(59)? {
            2 => |bytes| utf16(bytes, u16::from_le_bytes),
            3 => |bytes| utf16(bytes, u16::from_be_bytes),
            _ => |bytes| String::from_utf8_lossy(bytes).into_owned(),
        };
        Some(Self { file, page_size, usable, letters, budget: Changing::default() })
    }

    /// Goes through the rows of a table. Nothing when there is no such table or the file is damaged.
    pub fn each(&self, table: &str, mut take: impl FnMut(Row)) -> Option<()> {
        let table = self.table(table)?;
        self.budget.set(2 * self.file.len());
        self.walk(table.root, 0, &mut |number, mut cells| {
            if let Some(cell) = table.number.and_then(|at| cells.get_mut(at)) {
                *cell = Cell::Integer(number);
            }
            take(Row { columns: &table.columns, cells });
        })
    }

    fn table(&self, name: &str) -> Option<Table> {
        let mut found = None;
        self.budget.set(2 * self.file.len());
        self.walk(1, 0, &mut |_, cells| {
            let text = |at: usize| cells.get(at).and_then(Cell::text).unwrap_or_default();
            if text(0) == "table" && text(1) == name {
                let root = cells.get(3).and_then(Cell::integer).and_then(|root| root.try_into().ok());
                found = root.map(|root| Table::describe(root, text(4)));
            }
        })?;
        found
    }

    fn page(&self, number: usize) -> Option<&'a [u8]> {
        let at = number.checked_sub(1)?.checked_mul(self.page_size)?;
        self.file.get(at..at.checked_add(self.page_size)?)
    }

    fn spend(&self, bytes: usize) -> Option<()> {
        self.budget.set(self.budget.get().checked_sub(bytes)?);
        Some(())
    }

    fn walk(&self, number: usize, depth: usize, take: &mut impl FnMut(i64, Vec<Cell>)) -> Option<()> {
        let page = self.page(number)?;
        self.spend(page.len())?;
        // The file has a header of its own in front of the first page.
        let start = if number == 1 { 100 } else { 0 };
        let mut header = Bytes(page.get(start..)?);
        let kind = header.byte()?;
        let short = |bytes: &mut Bytes| bytes.array().map(|bytes| usize::from(u16::from_be_bytes(bytes)));
        header.take(2)?;
        let count = short(&mut header)?;
        header.take(3)?;
        let last = if kind == 5 { Some(u32::from_be_bytes(header.array()?) as usize) } else { None };
        for _ in 0..count {
            let mut cell = Bytes(page.get(short(&mut header)?..)?);
            match kind {
                5 if depth < MAX_DEPTH => {
                    self.walk(u32::from_be_bytes(cell.array()?) as usize, depth + 1, take)?;
                }
                13 => {
                    let length = varint(&mut cell)?.try_into().ok()?;
                    let number = varint(&mut cell)?;
                    take(number, self.cells(&self.payload(cell, length)?)?);
                }
                _ => return None,
            }
        }
        last.map_or(Some(()), |last| if depth < MAX_DEPTH { self.walk(last, depth + 1, take) } else { None })
    }

    /// The content of a row. What does not fit into its page goes on in others.
    fn payload(&self, mut cell: Bytes, length: usize) -> Option<Vec<u8>> {
        self.spend(length)?;
        let most = self.usable - 35;
        if length <= most {
            return cell.take(length).map(<[u8]>::to_vec);
        }
        let least = (self.usable - 12) * 32 / 255 - 23;
        let here = least + (length - least) % (self.usable - 4);
        let mut payload = cell.take(if here <= most { here } else { least })?.to_vec();
        let mut next = u32::from_be_bytes(cell.array()?) as usize;
        while payload.len() < length {
            let mut page = Bytes(self.page(next)?.get(..self.usable)?);
            next = u32::from_be_bytes(page.array()?) as usize;
            payload.extend_from_slice(page.take((length - payload.len()).min(self.usable - 4))?);
        }
        Some(payload)
    }

    fn cells(&self, payload: &[u8]) -> Option<Vec<Cell>> {
        let mut start = Bytes(payload);
        let length: usize = varint(&mut start)?.try_into().ok()?;
        let mut kinds = Bytes(payload.get(payload.len() - start.0.len()..length)?);
        let mut values = Bytes(payload.get(length..)?);
        let mut cells = Vec::new();
        while !kinds.is_empty() {
            let mut integer = |length: usize| {
                let bytes = values.take(length)?;
                let first = i64::from(*bytes.first()? as i8);
                Some(Cell::Integer(bytes[1..].iter().fold(first, |number, byte| number << 8 | i64::from(*byte))))
            };
            cells.push(match varint(&mut kinds)? {
                0 => Cell::Null,
                kind @ 1..=4 => integer(kind as usize)?,
                5 => integer(6)?,
                6 => integer(8)?,
                7 => Cell::Real(f64::from_be_bytes(values.array()?)),
                kind @ (8 | 9) => Cell::Integer(kind - 8),
                kind if kind >= 12 => {
                    let bytes = values.take(((kind - 12) / 2).try_into().ok()?)?;
                    if kind % 2 == 0 { Cell::Bytes(bytes.to_vec()) } else { Cell::Text((self.letters)(bytes)) }
                }
                _ => return None,
            });
        }
        Some(cells)
    }
}

impl Table {
    /// Reads the names of the columns out of the statement that made the table.
    fn describe(root: usize, statement: &str) -> Self {
        let inside = statement.split_once('(').map_or("", |(_, rest)| rest);
        let mut parts = vec![String::new()];
        let mut depth = 0;
        for letter in inside.chars() {
            match letter {
                ',' if depth == 0 => {
                    parts.push(String::new());
                    continue;
                }
                '(' => depth += 1,
                ')' if depth == 0 => break,
                ')' => depth -= 1,
                _ => {}
            }
            parts.last_mut().expect("there is always a part").push(letter);
        }
        let is_column = |part: &&String| {
            let first = part.split_whitespace().next().unwrap_or_default().to_ascii_uppercase();
            let first = first.split('(').next().unwrap_or_default();
            !["PRIMARY", "UNIQUE", "CHECK", "FOREIGN", "CONSTRAINT", ""].contains(&first)
        };
        let parts: Vec<_> = parts.iter().filter(is_column).collect();
        let name = |part: &&String| {
            part.split_whitespace().next().unwrap_or_default().trim_matches(['"', '`', '[', ']', '\'']).to_owned()
        };
        let is_number = |part: &&String| {
            part.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_uppercase().contains(" INTEGER PRIMARY KEY")
        };
        Self { root, columns: parts.iter().map(name).collect(), number: parts.iter().position(is_number) }
    }
}

/// SQLite puts the highest bits first, and a ninth byte counts whole.
fn varint(bytes: &mut Bytes) -> Option<i64> {
    let mut number = 0_u64;
    for _ in 0..8 {
        let byte = bytes.byte()?;
        number = number << 7 | u64::from(byte & 0x7f);
        if byte < 0x80 {
            return Some(number as i64);
        }
    }
    Some((number << 8 | u64::from(bytes.byte()?)) as i64)
}
