//! LevelDB: tables that never change once they are written, and a log with what
//! came after them. Every entry has a number, and the highest counts.

use std::{collections::HashMap, fs, path::Path, sync::LazyLock};

use super::{Result, Sense, Unreadable, bytes::Bytes};

const BLOCK: usize = 32_768;
const HEADER: usize = 7;
const FOOTER: usize = 48;
const MAGIC: [u8; 8] = 0xdb47_7524_8b80_fb57_u64.to_le_bytes();
/// The largest block that is unpacked. Chromium writes blocks of a few kilobytes, or one large value.
const MAX_BLOCK: usize = 512 * 1024 * 1024;

/// The entries whose keys are wanted, as they were written last.
pub fn read(folder: &Path, is_wanted: impl Fn(&[u8]) -> bool) -> Result<HashMap<Vec<u8>, Vec<u8>>> {
    let current = fs::read_to_string(folder.join("CURRENT"))?;
    let manifest = current.trim_end().strip_prefix("MANIFEST-").and_then(|number| number.parse::<u64>().ok());
    let manifest = fs::read(folder.join(format!("MANIFEST-{:06}", manifest.or_damaged("CURRENT")?)))?;
    let mut version = Version::default();
    for record in records(&manifest) {
        version.apply(Bytes(&record)).or_damaged("the manifest")?;
    }

    let mut newest: HashMap<Vec<u8>, (u64, Option<Vec<u8>>)> = HashMap::new();
    let mut take = |key: &[u8], number: u64, value: Option<&[u8]>| {
        if is_wanted(key) && newest.get(key).is_none_or(|(known, _)| *known <= number) {
            newest.insert(key.to_vec(), (number, value.map(<[u8]>::to_vec)));
        }
    };
    for number in version.tables {
        let table = fs::read(folder.join(format!("{number:06}.ldb")))
            .or_else(|_| fs::read(folder.join(format!("{number:06}.sst"))))?;
        read_table(&table, &mut take)?;
    }
    let mut logs: Vec<(u64, _)> = fs::read_dir(folder)?
        .filter_map(|file| {
            let path = file.ok()?.path();
            let number = path.file_name()?.to_str()?.strip_suffix(".log")?.parse().ok()?;
            Some((number, path))
        })
        .filter(|(number, _)| *number >= version.log || *number == version.previous_log)
        .collect();
    logs.sort();
    for (_, path) in logs {
        for record in records(&fs::read(path)?) {
            read_batch(Bytes(&record), &mut take).or_damaged("the log")?;
        }
    }
    Ok(newest.into_iter().filter_map(|(key, (_, value))| Some((key, value?))).collect())
}

/// Which files count.
#[derive(Default)]
struct Version {
    tables: std::collections::BTreeSet<u64>,
    log: u64,
    previous_log: u64,
}

impl Version {
    fn apply(&mut self, mut edit: Bytes) -> Option<()> {
        while !edit.is_empty() {
            match edit.varint()? {
                // The name of the order. Here nothing is sorted.
                1 => drop(edit.sized()?),
                2 => self.log = edit.varint()?,
                9 => self.previous_log = edit.varint()?,
                3 | 4 => drop(edit.varint()?),
                5 => {
                    edit.varint()?;
                    edit.sized()?;
                }
                6 => {
                    edit.varint()?;
                    self.tables.remove(&edit.varint()?);
                }
                7 => {
                    edit.varint()?;
                    self.tables.insert(edit.varint()?);
                    edit.varint()?;
                    edit.sized()?;
                    edit.sized()?;
                }
                _ => return None,
            }
        }
        Some(())
    }
}

/// The records of a log or a manifest. What a power cut left half written is
/// not one: LevelDB skips the rest of such a block too.
fn records(log: &[u8]) -> Vec<Vec<u8>> {
    let mut records = Vec::new();
    let mut whole: Option<Vec<u8>> = None;
    for block in log.chunks(BLOCK) {
        let mut rest = Bytes(block);
        while rest.0.len() >= HEADER {
            let Some((kind, part)) = fragment(&mut rest) else {
                whole = None;
                break;
            };
            match (kind, whole.as_mut()) {
                (1, _) => {
                    records.push(part.to_vec());
                    whole = None;
                }
                (2, _) => whole = Some(part.to_vec()),
                (3 | 4, Some(begun)) => {
                    begun.extend_from_slice(part);
                    if kind == 4 {
                        records.extend(whole.take());
                    }
                }
                _ => whole = None,
            }
        }
    }
    records
}

fn fragment<'a>(block: &mut Bytes<'a>) -> Option<(u8, &'a [u8])> {
    let sum = u32::from_le_bytes(block.array()?);
    let length = u16::from_le_bytes(block.array()?);
    let kind = block.byte()?;
    let part = block.take(length.into())?;
    (checksum(&[&[kind], part]) == sum).then_some((kind, part))
}

/// Changes that were made together.
fn read_batch(mut batch: Bytes, take: &mut impl FnMut(&[u8], u64, Option<&[u8]>)) -> Option<()> {
    let first = u64::from_le_bytes(batch.array()?);
    let count = u32::from_le_bytes(batch.array()?);
    for index in 0..u64::from(count) {
        let number = first.checked_add(index)?;
        match batch.byte()? {
            0 => take(batch.sized()?, number, None),
            1 => {
                let key = batch.sized()?;
                take(key, number, Some(batch.sized()?));
            }
            _ => return None,
        }
    }
    Some(())
}

fn read_table(table: &[u8], take: &mut impl FnMut(&[u8], u64, Option<&[u8]>)) -> Result<()> {
    let footer = table.len().checked_sub(FOOTER).map(|at| &table[at..]).or_damaged("a table")?;
    if !footer.ends_with(&MAGIC) {
        return Err(Unreadable::Damaged("the end of a table"));
    }
    let mut footer = Bytes(footer);
    let index = (|| {
        let _names = (footer.varint()?, footer.varint()?);
        Some((footer.length()?, footer.length()?))
    })();
    let index = block(table, index.or_damaged("the end of a table")?)?;
    let mut places = Vec::new();
    entries(&index, |_, place| {
        let mut place = Bytes(place);
        places.push((place.length()?, place.length()?));
        Some(())
    })
    .or_damaged("the index of a table")?;
    for place in places {
        entries(&block(table, place)?, |key, value| {
            let (key, number) = key.split_last_chunk::<8>()?;
            let number = u64::from_le_bytes(*number);
            // The last byte says whether the key was written or removed.
            take(key, number >> 8, (number & 0xff == 1).then_some(value));
            Some(())
        })
        .or_damaged("a block of a table")?;
    }
    Ok(())
}

fn block(table: &[u8], (at, length): (usize, usize)) -> Result<Vec<u8>> {
    const PART: &str = "a block of a table";
    let mut rest = Bytes(table.get(at..).or_damaged(PART)?);
    let packed = rest.take(length).or_damaged(PART)?;
    let kind = rest.byte().or_damaged(PART)?;
    let sum = u32::from_le_bytes(rest.array().or_damaged(PART)?);
    if checksum(&[packed, &[kind]]) != sum {
        return Err(Unreadable::Damaged(PART));
    }
    match kind {
        0 => Ok(packed.to_vec()),
        1 => unpack(packed).or_damaged(PART),
        _ => Err(Unreadable::Damaged("the packing of a table")),
    }
}

/// Snappy, with a limit: a few bytes can claim to be gigabytes.
pub fn unpack(packed: &[u8]) -> Option<Vec<u8>> {
    snap::raw::decompress_len(packed).ok().filter(|length| *length <= MAX_BLOCK)?;
    snap::raw::Decoder::new().decompress_vec(packed).ok()
}

/// Goes through the entries of a block. Each key only says what differs from the one before.
fn entries(block: &[u8], mut take: impl FnMut(&[u8], &[u8]) -> Option<()>) -> Option<()> {
    let (rest, restarts) = block.split_last_chunk::<4>()?;
    let restarts = usize::try_from(u32::from_le_bytes(*restarts)).ok()?.checked_mul(4)?;
    let mut rest = Bytes(&rest[..rest.len().checked_sub(restarts)?]);
    let mut key = Vec::new();
    while !rest.is_empty() {
        let (shared, own, value) = (rest.length()?, rest.length()?, rest.length()?);
        if shared > key.len() {
            return None;
        }
        key.truncate(shared);
        key.extend_from_slice(rest.take(own)?);
        take(&key, rest.take(value)?)?;
    }
    Some(())
}

/// CRC-32C as LevelDB writes it.
fn checksum(parts: &[&[u8]]) -> u32 {
    static TABLE: LazyLock<[u32; 256]> = LazyLock::new(|| {
        std::array::from_fn(|index| {
            (0..8).fold(index as u32, |sum, _| if sum & 1 == 1 { sum >> 1 ^ 0x82f6_3b78 } else { sum >> 1 })
        })
    });
    let bytes = parts.iter().copied().flatten();
    let sum = !bytes.fold(!0_u32, |sum, byte| TABLE[usize::from(sum as u8 ^ byte)] ^ sum >> 8);
    sum.rotate_right(15).wrapping_add(0xa282_ead8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checksum_is_the_one_of_leveldb() {
        // The values of its own tests, masked.
        let masked = |sum: u32| sum.rotate_right(15).wrapping_add(0xa282_ead8);
        assert_eq!(checksum(&[&[0; 32]]), masked(0x8a91_36aa));
        assert_eq!(checksum(&[&[0xff; 32]]), masked(0x62a8_ab43));
        assert_eq!(checksum(&[b"hello ", b"world"]), checksum(&[b"hello world"]));
    }

    #[test]
    fn a_torn_log_gives_what_is_whole() {
        let write = |log: &mut Vec<u8>, kind: u8, part: &[u8]| {
            log.extend(checksum(&[&[kind], part]).to_le_bytes());
            log.extend((part.len() as u16).to_le_bytes());
            log.push(kind);
            log.extend(part);
        };
        let mut log = Vec::new();
        write(&mut log, 1, b"one");
        // A record over the end of a block.
        let rest_of_block = vec![b'a'; BLOCK - log.len() - HEADER];
        write(&mut log, 2, &rest_of_block);
        write(&mut log, 4, b"end");
        write(&mut log, 1, b"two");
        let whole = records(&log);
        assert_eq!(whole.iter().map(Vec::len).collect::<Vec<_>>(), [3, BLOCK - 2 * HEADER - 3 + 3, 3]);
        assert_eq!(records(&log[..log.len() - 1]).len(), 2);
        log[BLOCK + HEADER] ^= 1;
        assert_eq!(records(&log), [b"one"], "what follows damage in a block is not trusted");
        log.extend([0; 40_000]);
        assert_eq!(records(&log).len(), 1);
    }
}
