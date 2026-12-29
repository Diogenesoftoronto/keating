//! Reads the lesson language: `name = Component(…)`, one statement after the
//! other, with JSON-like values and names of other statements between the
//! parentheses. The Rust version of the reader in
//! `packages/learner-contracts/src/openui-source.ts`. Nothing is ever run.

use std::{collections::HashMap, fmt, sync::Arc};

use serde_json::{Map, Value};

use crate::{json, text};

/// Why a block cannot be shown. The message is for the tutor, who can write the
/// block again, and for a developer; a learner reads `openui::NOT_SHOWN`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub kind: ProblemKind,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProblemKind {
    /// It ends too early.
    Partial,
    Invalid,
    /// It tries something that no lesson may do. The tutor is not asked to try again.
    Unsafe,
    /// This version of Keating does not know the component.
    Unsupported,
}

impl Problem {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: ProblemKind::Invalid, message: message.into() }
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for Problem {}

type Result<T> = std::result::Result<T, Problem>;

fn problem<T>(kind: ProblemKind, message: impl Into<String>) -> Result<T> {
    Err(Problem { kind, message: message.into() })
}

fn partial<T>(message: impl Into<String>) -> Result<T> {
    problem(ProblemKind::Partial, message)
}

fn invalid<T>(message: impl Into<String>) -> Result<T> {
    problem(ProblemKind::Invalid, message)
}

fn not_safe<T>(message: impl Into<String>) -> Result<T> {
    problem(ProblemKind::Unsafe, message)
}

/// What stands between the parentheses.
#[derive(Debug, Clone)]
pub(super) enum Given {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Given>),
    Record(Props),
    /// The name of another statement. After `read` there are only elements.
    Name(String),
    Element(Arc<Element>),
}

/// One statement of a program, with everything it refers to.
#[derive(Debug)]
pub(super) struct Element {
    pub component: String,
    /// The name of the statement.
    pub name: String,
    pub props: Props,
}

#[derive(Debug, Clone, Default)]
pub(super) struct Props(Vec<(String, Given)>);

impl Props {
    pub fn get(&self, name: &str) -> Option<&Given> {
        self.0.iter().find(|(field, _)| field == name).map(|(_, value)| value)
    }

    pub fn text(&self, name: &str) -> Option<&str> {
        match self.get(name)? {
            Given::Text(text) => Some(text),
            _ => None,
        }
    }

    /// A text that is there and not empty.
    pub fn filled(&self, name: &str) -> Option<&str> {
        self.text(name).filter(|text| !text.is_empty())
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        match self.get(name)? {
            Given::Number(number) => Some(*number),
            _ => None,
        }
    }

    pub fn flag(&self, name: &str) -> Option<bool> {
        match self.get(name)? {
            Given::Bool(flag) => Some(*flag),
            _ => None,
        }
    }

    pub fn list(&self, name: &str) -> Option<&[Given]> {
        match self.get(name)? {
            Given::List(items) => Some(items),
            _ => None,
        }
    }

    /// A list that holds texts and nothing else.
    pub fn texts(&self, name: &str) -> Option<Vec<&str>> {
        let text = |item: &'_ Given| matches!(item, Given::Text(_));
        self.list(name).filter(|items| items.iter().all(text)).map(|items| {
            items
                .iter()
                .filter_map(|item| if let Given::Text(text) = item { Some(text.as_str()) } else { None })
                .collect()
        })
    }

    /// The field as data. A field that names a statement has none, and `false`
    /// in its place breaks the rules of every field that takes data.
    pub fn json(&self, name: &str) -> Option<Value> {
        self.get(name).map(|given| given.json().unwrap_or(Value::Bool(false)))
    }
}

impl Given {
    /// The fields of a record. Anything else has none.
    pub fn props(&self) -> &Props {
        static NONE: Props = Props(Vec::new());
        if let Self::Record(props) = self { props } else { &NONE }
    }

    /// The value as data, or nothing when it names a statement. Statements that
    /// name each other many times over would unfold into more than any memory.
    pub fn json(&self) -> Option<Value> {
        Some(match self {
            Self::Null => Value::Null,
            Self::Bool(flag) => (*flag).into(),
            Self::Number(number) => json::number(*number),
            Self::Text(text) => text.as_str().into(),
            Self::List(items) => items.iter().map(Self::json).collect::<Option<Value>>()?,
            Self::Record(props) => {
                let field = |(name, value): &(String, Self)| Some((name.clone(), value.json()?));
                props.0.iter().map(field).collect::<Option<Map<_, _>>>()?.into()
            }
            Self::Name(_) | Self::Element(_) => return None,
        })
    }
}

const MAX_SOURCE: usize = 131_072;
const MAX_STATEMENTS: usize = 64;
const MAX_ARGUMENTS: usize = 16;
const MAX_ITEMS: usize = 512;
const MAX_DEPTH: usize = 24;

/// Names that a program in JavaScript could do harm with. Here they mean
/// nothing, and there is no good reason to write them.
const FORBIDDEN: [&str; 15] = [
    "eval",
    "Function",
    "globalThis",
    "window",
    "document",
    "process",
    "require",
    "import",
    "export",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "constructor",
    "prototype",
    "__proto__",
];

/// Reads a program and gives the statement `root`. `fields` names the arguments of a component in
/// their order, or gives nothing for a component that does not exist.
pub(super) fn read(source: &str, fields: fn(&str) -> Option<&'static [&'static str]>) -> Result<Arc<Element>> {
    if text::is_blank(source) {
        return partial("OpenUI source is empty.");
    }
    if text::length(source) > MAX_SOURCE {
        return invalid("OpenUI source exceeds the shared size limit.");
    }
    if source.contains(|letter: char| (letter < ' ' && !"\t\n\r".contains(letter)) || letter > '\u{ffff}') {
        return not_safe("OpenUI source contains unsupported control characters.");
    }
    if source.match_indices('@').any(|(at, _)| is_first_in_line(&source[..at])) {
        return not_safe("OpenUI directives are not allowed.");
    }
    let mut statements = HashMap::new();
    for statement in (Reader { source, at: 0, fields }).statements()? {
        if let Some(twice) = statements.insert(statement.name.clone(), statement) {
            return invalid(format!("OpenUI binding {} is duplicated.", twice.name));
        }
    }
    Program { statements, fields, open: Vec::new(), done: HashMap::new() }.element("root")
}

/// Whether only space stands between the start of a line and the end of this text.
fn is_first_in_line(before: &str) -> bool {
    let words = before.trim_end_matches(text::is_space);
    words.is_empty() || before[words.len()..].contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

struct Statement {
    name: String,
    component: String,
    args: Vec<Given>,
}

struct Reader<'a> {
    source: &'a str,
    at: usize,
    fields: fn(&str) -> Option<&'static [&'static str]>,
}

impl<'a> Reader<'a> {
    fn rest(&self) -> &'a str {
        &self.source[self.at..]
    }

    fn peek(&self) -> Option<char> {
        self.rest().chars().next()
    }

    /// Goes over white space and says whether there was any.
    fn space(&mut self) -> bool {
        let rest = self.rest();
        let length = rest.len() - rest.trim_start_matches(text::is_space).len();
        self.at += length;
        length > 0
    }

    fn take(&mut self, letter: char) -> bool {
        let is_next = self.peek() == Some(letter);
        self.at += if is_next { letter.len_utf8() } else { 0 };
        is_next
    }

    fn expect(&mut self, letter: char, place: &str) -> Result<()> {
        match self.peek() {
            Some(next) if next == letter => {
                self.at += letter.len_utf8();
                Ok(())
            }
            Some(_) => invalid(format!("OpenUI {place} is malformed.")),
            None => partial(format!("OpenUI source ends inside {place}.")),
        }
    }

    fn statements(&mut self) -> Result<Vec<Statement>> {
        let mut statements = Vec::new();
        self.space();
        while self.peek().is_some() {
            if statements.len() == MAX_STATEMENTS {
                return invalid("OpenUI source contains too many statements.");
            }
            statements.push(self.statement()?);
            if !self.space() && self.peek().is_some() {
                return invalid("OpenUI statements must be separated by whitespace.");
            }
        }
        Ok(statements)
    }

    fn statement(&mut self) -> Result<Statement> {
        let name = allowed(self.name("binding name")?)?;
        self.space();
        self.expect('=', "assignment")?;
        self.space();
        let component = allowed(self.name("component name")?)?;
        if (self.fields)(component).is_none() {
            let message = format!("OpenUI component {component} is not supported by this contract version.");
            return problem(ProblemKind::Unsupported, message);
        }
        self.space();
        self.expect('(', "component arguments")?;
        self.space();
        let mut args = Vec::new();
        while self.peek() != Some(')') {
            if args.len() == MAX_ARGUMENTS {
                return invalid("OpenUI component contains too many arguments.");
            }
            args.push(self.value(0)?);
            self.space();
            if !self.take(',') {
                break;
            }
            self.space();
            if self.peek() == Some(')') {
                return invalid("Trailing commas are not accepted in OpenUI component arguments.");
            }
        }
        self.expect(')', "component arguments")?;
        Ok(Statement { name: name.to_owned(), component: component.to_owned(), args })
    }

    fn name(&mut self, what: &str) -> Result<&'a str> {
        let rest = self.rest();
        let is_start = |letter: char| letter.is_ascii_alphabetic() || matches!(letter, '_' | '$');
        if !rest.starts_with(is_start) {
            return match self.peek() {
                Some(_) => invalid(format!("OpenUI {what} is invalid.")),
                None => partial(format!("OpenUI source ends before the {what}.")),
            };
        }
        let end = rest.find(|letter| !(is_start(letter) || letter.is_ascii_digit() || letter == '-'));
        let name = &rest[..end.unwrap_or(rest.len())];
        self.at += name.len();
        Ok(name)
    }

    fn value(&mut self, depth: usize) -> Result<Given> {
        if depth > MAX_DEPTH {
            return invalid("OpenUI source is nested too deeply.");
        }
        self.space();
        Ok(match self.peek() {
            None => return partial("OpenUI source ends inside a value."),
            Some('"') => Given::Text(self.text()?),
            Some('[') => Given::List(self.list(depth + 1)?),
            Some('{') => Given::Record(self.record(depth + 1)?),
            Some('-' | '0'..='9') => Given::Number(self.number()?),
            Some('a'..='z' | 'A'..='Z' | '_' | '$') => match self.name("value")? {
                "true" => Given::Bool(true),
                "false" => Given::Bool(false),
                "null" => Given::Null,
                name => Given::Name(allowed(name)?.to_owned()),
            },
            Some('@') => return not_safe("OpenUI directives are not allowed."),
            Some(next) => {
                let next = json::text(&Value::from(next.to_string()));
                return invalid(format!("Unexpected token {next} in OpenUI source."));
            }
        })
    }

    fn list(&mut self, depth: usize) -> Result<Vec<Given>> {
        self.at += 1;
        self.space();
        let mut items = Vec::new();
        if self.take(']') {
            return Ok(items);
        }
        loop {
            if items.len() == MAX_ITEMS {
                return invalid("OpenUI array is too large.");
            }
            items.push(self.value(depth)?);
            self.space();
            if self.take(']') {
                return Ok(items);
            }
            self.expect(',', "array")?;
            self.space();
            if self.peek() == Some(']') {
                return invalid("Trailing commas are not accepted in OpenUI arrays.");
            }
        }
    }

    fn record(&mut self, depth: usize) -> Result<Props> {
        self.at += 1;
        self.space();
        let mut props = Props::default();
        if self.take('}') {
            return Ok(props);
        }
        loop {
            if props.0.len() == MAX_ITEMS {
                return invalid("OpenUI object has too many fields.");
            }
            let name = if self.peek() == Some('"') { self.text()? } else { self.name("object key")?.to_owned() };
            let refusal = || format!("OpenUI object field {name} is not allowed.");
            if FORBIDDEN.contains(&name.as_str()) {
                return not_safe(refusal());
            }
            if props.get(&name).is_some() {
                return invalid(refusal());
            }
            self.space();
            self.expect(':', "object field")?;
            let value = self.value(depth)?;
            props.0.push((name, value));
            self.space();
            if self.take('}') {
                return Ok(props);
            }
            self.expect(',', "object")?;
            self.space();
            if self.peek() == Some('}') {
                return invalid("Trailing commas are not accepted in OpenUI objects.");
            }
        }
    }

    fn text(&mut self) -> Result<String> {
        let rest = self.rest();
        let mut is_escaped = false;
        for (at, letter) in rest.char_indices().skip(1) {
            match letter {
                _ if is_escaped => is_escaped = false,
                '\\' => is_escaped = true,
                '"' => {
                    self.at += at + 1;
                    return match json::parse(&rest[..=at]) {
                        Ok(Value::String(text)) => Ok(text),
                        _ => invalid("OpenUI string contains an invalid escape sequence."),
                    };
                }
                _ if letter < ' ' => return invalid("OpenUI strings must use escaped control characters."),
                _ => {}
            }
        }
        partial("OpenUI source ends inside a string.")
    }

    /// A number as JSON writes it.
    fn number(&mut self) -> Result<f64> {
        let rest = self.rest();
        let digits = |from: usize| rest[from..].bytes().take_while(u8::is_ascii_digit).count();
        let mut length = usize::from(rest.starts_with('-'));
        length += match digits(length) {
            0 => return invalid("OpenUI number is invalid."),
            _ if rest[length..].starts_with('0') => 1,
            count => count,
        };
        if rest[length..].starts_with('.') && digits(length + 1) > 0 {
            length += 1 + digits(length + 1);
        }
        if rest[length..].starts_with(['e', 'E']) {
            let sign = usize::from(rest[length + 1..].starts_with(['+', '-']));
            let exponent = digits(length + 1 + sign);
            length += if exponent > 0 { 1 + sign + exponent } else { 0 };
        }
        self.at += length;
        match rest[..length].parse::<f64>() {
            Ok(number) if number.is_finite() => Ok(number),
            _ => invalid("OpenUI number must be finite."),
        }
    }
}

fn allowed(name: &str) -> Result<&str> {
    if FORBIDDEN.contains(&name) { not_safe(format!("OpenUI identifier {name} is not allowed.")) } else { Ok(name) }
}

/// Puts statements in the place of their names.
struct Program {
    statements: HashMap<String, Statement>,
    fields: fn(&str) -> Option<&'static [&'static str]>,
    /// The statements that are being put together.
    open: Vec<String>,
    done: HashMap<String, Arc<Element>>,
}

impl Program {
    fn element(&mut self, name: &str) -> Result<Arc<Element>> {
        if let Some(element) = self.done.get(name) {
            return Ok(element.clone());
        }
        if self.open.iter().any(|open| open == name) {
            return invalid(format!("OpenUI binding {name} is recursive."));
        }
        let Some(Statement { name, component, args }) = self.statements.remove(name) else {
            return invalid(format!("OpenUI binding {name} is unresolved."));
        };
        self.open.push(name.clone());
        let props = self.props(&component, args)?;
        self.open.pop();
        let element = Arc::new(Element { component, name: name.clone(), props });
        self.done.insert(name, element.clone());
        Ok(element)
    }

    /// One record holds the fields by name. Otherwise the arguments have a fixed order.
    fn props(&mut self, component: &str, mut args: Vec<Given>) -> Result<Props> {
        if let [Given::Record(_)] = args[..]
            && let Some(Given::Record(props)) = args.pop()
        {
            return self.record(props);
        }
        let names = (self.fields)(component).unwrap_or_default();
        if args.len() > names.len() {
            return invalid(format!("{component} has too many arguments."));
        }
        self.record(Props(names.iter().map(|name| (*name).to_owned()).zip(args).collect()))
    }

    fn record(&mut self, props: Props) -> Result<Props> {
        props.0.into_iter().map(|(name, value)| Ok((name, self.value(value)?))).collect::<Result<_>>().map(Props)
    }

    fn value(&mut self, value: Given) -> Result<Given> {
        Ok(match value {
            Given::Name(name) => Given::Element(self.element(&name)?),
            Given::List(items) => Given::List(items.into_iter().map(|item| self.value(item)).collect::<Result<_>>()?),
            Given::Record(props) => Given::Record(self.record(props)?),
            value => value,
        })
    }
}
