//! Server-sent events: how most providers send an answer piece by piece.

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Event {
    /// Empty when the provider gave no name.
    pub name: String,
    pub data: String,
}

/// Puts the events of a response together from bytes that may be cut anywhere.
pub trait Decode: Send {
    fn feed(&mut self, bytes: &[u8]) -> Vec<Event>;

    /// What was left when the response ended.
    fn rest(&mut self) -> Option<Event>;
}

#[derive(Default)]
pub struct Decoder {
    line: Vec<u8>,
    /// The last byte was a carriage return, so a line feed that follows ends no other line.
    after_return: bool,
    name: String,
    data: Option<String>,
}

impl Decode for Decoder {
    fn feed(&mut self, bytes: &[u8]) -> Vec<Event> {
        let mut events = Vec::new();
        for byte in bytes {
            match byte {
                b'\n' if self.after_return => {}
                b'\n' | b'\r' => events.extend(self.end_line()),
                _ => self.line.push(*byte),
            }
            self.after_return = *byte == b'\r';
        }
        events
    }

    fn rest(&mut self) -> Option<Event> {
        self.end_line().or_else(|| self.end_event())
    }
}

impl Decoder {
    fn end_line(&mut self) -> Option<Event> {
        let line = std::mem::take(&mut self.line);
        if line.is_empty() {
            return self.end_event();
        }
        let line = String::from_utf8_lossy(&line);
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => value.clone_into(&mut self.name),
            "data" => match &mut self.data {
                Some(data) => {
                    data.push('\n');
                    data.push_str(value);
                }
                None => self.data = Some(value.to_owned()),
            },
            _ => {}
        }
        None
    }

    fn end_event(&mut self) -> Option<Event> {
        let (name, data) = (std::mem::take(&mut self.name), self.data.take());
        (data.is_some() || !name.is_empty()).then(|| Event { name, data: data.unwrap_or_default() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puts_events_together_wherever_they_are_cut() {
        let stream = ": hello\n\nevent: a\r\ndata: {\"é\":\r\ndata:\"☕\"}\r\n\r\ndata: 1\rdata: 2\r\rretry: 5\n\nevent: b\n\ndata:x";
        let event = |name: &str, data: &str| Event { name: name.into(), data: data.into() };
        let expected = [event("a", "{\"é\":\n\"☕\"}"), event("", "1\n2"), event("b", ""), event("", "x")];
        for size in 1..=stream.len() {
            let mut decoder = Decoder::default();
            let mut events: Vec<_> = stream.as_bytes().chunks(size).flat_map(|piece| decoder.feed(piece)).collect();
            events.extend(decoder.rest());
            assert_eq!(events, expected, "in pieces of {size}");
        }
    }
}
