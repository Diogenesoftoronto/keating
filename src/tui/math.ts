/**
 * TeX, set for a terminal. A formula is read into a small tree, which is then
 * set either on one line, to stand in a sentence, or on as many rows as its
 * fractions, limits and matrices ask for, to stand alone. A command this does
 * not know is not guessed at: the whole formula is null then, and whoever asked
 * shows the source, which can at least be read.
 */
import type { TerminalGlyphMode } from "./design-contract.js";
import { sacredTextWidth } from "./sacred.js";

/** What a piece is to its neighbours, after TeX's own classes. */
type Kind = "letter" | "name" | "operator" | "relation" | "punctuation" | "open" | "close" | "closed" | "big" | "words" | "space";

type Accent = "bar" | "hat" | "tilde" | "vec" | "dot" | "ddot";

interface Glyph { type: "glyph"; kind: Kind; text: string; /** Its scripts go above and below, not beside. */ stacks?: boolean }
interface Row { type: "row"; items: readonly Formula[] }
interface Scripts { type: "scripts"; base: Formula; over?: Formula; under?: Formula; stacked: boolean }
interface Grid { type: "grid"; rows: readonly (readonly Formula[])[]; open: string; close: string; columns: "centre" | "left" | "pairs" }

type Formula =
  | Glyph
  | Row
  | Scripts
  | Grid
  | { type: "fraction"; top: Formula; bottom: Formula; small: boolean }
  | { type: "choose"; top: Formula; bottom: Formula }
  | { type: "root"; inside: Formula; degree?: Formula }
  | { type: "fence"; open: string; close: string; inside: Formula }
  | { type: "accent"; accent: Accent; inside: Formula }
  | { type: "brace"; over: boolean; inside: Formula };

/** Thrown while reading and caught at the door: this formula is not one we can set. */
class Unknown extends Error {}

/** Longer or deeper than this, it was not written to be read. */
const MOST_CHARACTERS = 4_000;
const DEEPEST = 40;

const glyph = (kind: Kind, text: string, stacks = false): Glyph => ({ type: "glyph", kind, text, stacks });
const row = (...items: Formula[]): Formula => (items.length === 1 ? items[0]! : { type: "row", items });

// --- symbols ------------------------------------------------------------------

/** For each class of symbol: a command, its glyph, and its spelling in ASCII. */
const SYMBOLS: Partial<Record<Kind, string>> = {
  letter: `
    alpha α alpha  beta β beta  gamma γ gamma  delta δ delta  epsilon ε epsilon  varepsilon ε epsilon  zeta ζ zeta
    eta η eta  theta θ theta  vartheta ϑ theta  iota ι iota  kappa κ kappa  lambda λ lambda  mu μ mu  nu ν nu  xi ξ xi
    pi π pi  varpi ϖ pi  rho ρ rho  varrho ϱ rho  sigma σ sigma  varsigma ς sigma  tau τ tau  upsilon υ upsilon
    phi φ phi  varphi φ phi  chi χ chi  psi ψ psi  omega ω omega  Gamma Γ Gamma  Delta Δ Delta  Theta Θ Theta
    Lambda Λ Lambda  Xi Ξ Xi  Pi Π Pi  Sigma Σ Sigma  Upsilon Υ Upsilon  Phi Φ Phi  Psi Ψ Psi  Omega Ω Omega
    infty ∞ inf  partial ∂ d  nabla ∇ grad  hbar ℏ hbar  ell ℓ l  Re ℜ Re  Im ℑ Im  aleph ℵ aleph  wp ℘ P
    emptyset ∅ {}  varnothing ∅ {}  forall ∀ forall  exists ∃ exists  nexists ∄ !exists  neg ¬ not  lnot ¬ not
    top ⊤ T  bot ⊥ _|_  angle ∠ angle  triangle △ triangle  square □ []  Box □ []  blacksquare ■ []  checkmark ✓ ok
    prime ′ '  degree ° deg  ldots … ...  dots … ...  dotsc … ...  cdots ⋯ ...  dotsb ⋯ ...  vdots ⋮ :  ddots ⋱ ...
    dagger † +  vert | |  Vert ‖ ||  imath ı i  jmath ȷ j  backslash \\ \\
  `,
  operator: `
    times × x  cdot · *  div ÷ /  pm ± +-  mp ∓ -+  ast * *  star ⋆ *  circ ∘ o  bullet • *  setminus ∖ \\
    cup ∪ union  cap ∩ intersect  land ∧ and  wedge ∧ ^  lor ∨ or  vee ∨ or  oplus ⊕ (+)  ominus ⊖ (-)  otimes ⊗ (x)
    odot ⊙ (.)  bmod mod mod  mod mod mod
  `,
  relation: `
    le ≤ <=  leq ≤ <=  leqslant ≤ <=  ge ≥ >=  geq ≥ >=  geqslant ≥ >=  lt < <  gt > >  ne ≠ !=  neq ≠ !=
    approx ≈ ~=  equiv ≡ ==  sim ∼ ~  simeq ≃ ~=  cong ≅ ~=  propto ∝ ~  asymp ≍ ~  doteq ≐ .=  coloneqq ≔ :=  triangleq ≜ :=
    to → ->  rightarrow → ->  longrightarrow → ->  leftarrow ← <-  longleftarrow ← <-  gets ← <-  leftrightarrow ↔ <->
    Rightarrow ⇒ =>  Longrightarrow ⇒ =>  implies ⇒ =>  Leftarrow ⇐ <==  impliedby ⇐ <==  Leftrightarrow ⇔ <=>
    Longleftrightarrow ⇔ <=>  iff ⇔ <=>  mapsto ↦ |->  longmapsto ↦ |->  hookrightarrow ↪ ->  rightleftharpoons ⇌ <=>
    leadsto ⇝ ~>  uparrow ↑ ^  downarrow ↓ v  in ∈ in  notin ∉ !in  ni ∋ ni  subset ⊂ subset  subseteq ⊆ subseteq
    supset ⊃ supset  supseteq ⊇ supseteq  perp ⊥ _|_  parallel ∥ ||  mid | |  nmid ∤ !|  models ⊨ |=  vdash ⊢ |-
    ll ≪ <<  gg ≫ >>  prec ≺ <  succ ≻ >  therefore ∴ therefore  because ∵ because
  `,
  big: `
    sum ∑ sum  prod ∏ prod  coprod ∐ coprod  bigcup ⋃ union  bigcap ⋂ intersect  bigvee ⋁ or  bigwedge ⋀ and
    bigoplus ⨁ (+)  bigotimes ⨂ (x)  int ∫ int  iint ∬ iint  iiint ∭ iiint  oint ∮ oint
  `,
  punctuation: "colon : :",
  open: "lbrace { {  lbrack [ [  langle ⟨ <  lfloor ⌊ |_  lceil ⌈ |^  lvert | |  lVert ‖ ||",
  close: "rbrace } }  rbrack ] ]  rangle ⟩ >  rfloor ⌋ _|  rceil ⌉ ^|  rvert | |  rVert ‖ ||",
};

/** Functions written by their names, and those whose condition goes underneath. */
const NAMES = "sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp det dim ker deg gcd lcm hom arg Pr".split(" ");
const STACKED_NAMES = { lim: "lim", max: "max", min: "min", sup: "sup", inf: "inf", limsup: "lim sup", liminf: "lim inf", argmax: "arg max", argmin: "arg min" };

/** Commands that only choose a size or a style for what follows; a terminal has the one. */
const IGNORED = new Set(`
  displaystyle textstyle scriptstyle scriptscriptstyle nonumber notag middle hline bf it rm sf tt cal
  big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr bigm Bigm
`.trim().split(/\s+/));
const FACES = new Set("mathbf mathrm mathit mathsf mathtt mathcal mathscr mathfrak mathnormal boldsymbol bm pmb boxed underline".split(" "));
const WORDS = new Set("text textbf textit textrm textsf texttt textnormal mbox operatorname".split(" "));

const SPACES: Readonly<Record<string, number>> = {
  ",": 1, ":": 1, ";": 1, " ": 1, "\n": 1, "!": 0, thinspace: 1, medspace: 1, thickspace: 1, enspace: 1, quad: 3, qquad: 6,
};
const ACCENTS: Readonly<Record<string, Accent>> = {
  bar: "bar", overline: "bar", hat: "hat", widehat: "hat", tilde: "tilde", widetilde: "tilde", vec: "vec", overrightarrow: "vec", dot: "dot", ddot: "ddot",
};
/** An accent as the mark that joins one letter, and as it lies above several. */
const ACCENT_MARKS: Readonly<Record<Accent, readonly [mark: string, above: string]>> = {
  bar: ["\u0304", "─"], hat: ["\u0302", "^"], tilde: ["\u0303", "~"], vec: ["\u20d7", "→"], dot: ["\u0307", "."], ddot: ["\u0308", ".."],
};
/** The blackboard's letters, where Unicode's first plane has them. */
const BLACKBOARD: Readonly<Record<string, string>> = { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" };
const NEGATED: Readonly<Record<string, string>> = {
  "=": "≠", "<": "≮", ">": "≯", "≤": "≰", "≥": "≱", "≡": "≢", "∼": "≁", "≈": "≉", "∈": "∉", "⊂": "⊄", "⊆": "⊈", "|": "∤", "∃": "∄",
};
const VULGAR: Readonly<Record<string, string>> = { "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾", "1/5": "⅕", "1/6": "⅙", "1/8": "⅛" };

/** Letters, each followed by its raised or lowered form. */
function shifts(text: string): ReadonlyMap<string, string> {
  const letters = [...text];
  return new Map(Array.from({ length: letters.length / 2 }, (_, index) => [letters[2 * index]!, letters[(2 * index) + 1]!]));
}
const RAISED = shifts("0⁰1¹2²3³4⁴5⁵6⁶7⁷8⁸9⁹+⁺−⁻=⁼(⁽)⁾aᵃbᵇcᶜdᵈeᵉfᶠgᵍhʰiⁱjʲkᵏlˡmᵐnⁿoᵒpᵖrʳsˢtᵗuᵘvᵛwʷxˣyʸzᶻAᴬBᴮDᴰEᴱGᴳHᴴIᴵJᴶKᴷLᴸMᴹNᴺOᴼPᴾRᴿTᵀUᵁVⱽWᵂ⊤ᵀβᵝγᵞδᵟθᶿφᵠχᵡ");
const LOWERED = shifts("0₀1₁2₂3₃4₄5₅6₆7₇8₈9₉+₊−₋=₌(₍)₎aₐeₑhₕiᵢjⱼkₖlₗmₘnₙoₒpₚrᵣsₛtₜuᵤvᵥxₓβᵦγᵧρᵨφᵩχᵪ");
/** What stands high enough as it is. */
const HIGH = new Set(["′", "″", "‴", "'", "''", "'''", "*", "°", "†"]);

function symbolTable(ascii: boolean): ReadonlyMap<string, Glyph> {
  const table = new Map<string, Glyph>();
  for (const [kind, list] of Object.entries(SYMBOLS) as Array<[Kind, string]>) {
    const words = list.trim().split(/\s+/);
    for (let index = 0; index < words.length; index += 3) {
      const [name, symbol, spelling] = [words[index]!, words[index + 1]!, words[index + 2]!];
      // An integral wears its limits at its side.
      const entry = glyph(kind, ascii ? spelling : symbol, kind === "big" && !name.includes("int"));
      table.set(name, entry);
      // The symbol itself may have been typed.
      if (symbol > "\u007f" && !table.has(symbol)) table.set(symbol, entry);
    }
  }
  for (const name of NAMES) table.set(name, glyph("name", name));
  for (const [name, words] of Object.entries(STACKED_NAMES)) table.set(name, glyph("name", words, true));
  return table;
}
const TABLES = { unicode: symbolTable(false), ascii: symbolTable(true) } as const;

const ENVIRONMENTS: Readonly<Record<string, Pick<Grid, "open" | "close" | "columns">>> = {
  matrix: { open: "", close: "", columns: "centre" },
  smallmatrix: { open: "", close: "", columns: "centre" },
  array: { open: "", close: "", columns: "centre" },
  pmatrix: { open: "(", close: ")", columns: "centre" },
  bmatrix: { open: "[", close: "]", columns: "centre" },
  Bmatrix: { open: "{", close: "}", columns: "centre" },
  vmatrix: { open: "|", close: "|", columns: "centre" },
  Vmatrix: { open: "‖", close: "‖", columns: "centre" },
  cases: { open: "{", close: "", columns: "left" },
  aligned: { open: "", close: "", columns: "pairs" },
  align: { open: "", close: "", columns: "pairs" },
  split: { open: "", close: "", columns: "pairs" },
  gathered: { open: "", close: "", columns: "centre" },
  gather: { open: "", close: "", columns: "centre" },
  equation: { open: "", close: "", columns: "centre" },
};

// --- reading ------------------------------------------------------------------

/** Tokens at which a row, a cell or a group is over. */
const ENDS = new Set(["}", "&", "\\\\", "\\right", "\\end"]);

class Reader {
  private readonly tokens: readonly string[];
  private readonly symbols: ReadonlyMap<string, Glyph>;
  private at = 0;
  private depth = 0;

  constructor(tex: string, private readonly ascii: boolean) {
    // Blanks only matter inside \text, and how far apart rows stand is not ours to set.
    this.tokens = tex.replace(/\\\\\s*\[[\d.]+\s*[a-z]+\]/g, "\\\\").match(/\\[a-zA-Z]+\*?|\\[^]|\s+|[^]/gu) ?? [];
    this.symbols = ascii ? TABLES.ascii : TABLES.unicode;
  }

  /** The whole formula, which may be several lines of one. */
  read(): Formula {
    const rows = this.rows();
    if (this.at < this.tokens.length) throw new Unknown();
    if (rows.length === 1 && rows[0]!.length === 1) return rows[0]![0]!;
    return { type: "grid", rows, open: "", close: "", columns: rows.some((cells) => cells.length > 1) ? "pairs" : "centre" };
  }

  private peek(): string | undefined {
    while (/^\s/.test(this.tokens[this.at] ?? "")) this.at += 1;
    return this.tokens[this.at];
  }

  private next(): string {
    const token = this.peek();
    if (token === undefined) throw new Unknown();
    this.at += 1;
    return token;
  }

  private expect(token: string): void {
    if (this.next() !== token) throw new Unknown();
  }

  private takes(token: string): boolean {
    if (this.peek() !== token) return false;
    this.at += 1;
    return true;
  }

  /** Everything up to one of `ENDS`, or to `end`, which whoever called for the row then reads. */
  private row(end?: string): Formula {
    if ((this.depth += 1) > DEEPEST) throw new Unknown();
    const items: Formula[] = [];
    for (let token = this.peek(); token !== undefined && token !== end && !ENDS.has(token); token = this.peek()) {
      const item = this.scripted();
      if (item) items.push(item);
    }
    this.depth -= 1;
    return row(...parted(fenced(joined(items))));
  }

  /** Cells between `&`, rows between `\\`. A last row with nothing in it was only a line end. */
  private rows(): Formula[][] {
    const rows: Formula[][] = [[this.row()]];
    for (let token = this.peek(); token === "&" || token === "\\\\"; token = this.peek()) {
      this.at += 1;
      if (token === "&") rows.at(-1)!.push(this.row());
      else rows.push([this.row()]);
    }
    if (rows.length > 1 && rows.at(-1)!.every(isEmpty)) rows.pop();
    return rows;
  }

  private group(): Formula {
    this.expect("{");
    const inside = this.row();
    this.expect("}");
    return inside;
  }

  /** What a command or a script takes: a group, or the one thing that follows. */
  private argument(): Formula {
    if (this.peek() === "{") return this.group();
    const item = this.piece();
    if (!item) throw new Unknown();
    return item;
  }

  /** The words between braces as they were typed, blanks included. */
  private words(): string {
    this.expect("{");
    let text = "";
    for (let open = 1; ; this.at += 1) {
      const token = this.tokens[this.at];
      if (token === undefined) throw new Unknown();
      if (token === "{") open += 1;
      if (token === "}" && (open -= 1) === 0) break;
      if (token === "$" || token === "{" || token === "}") continue;
      if (/^\\[a-zA-Z]/.test(token)) text += this.symbols.get(token.slice(1))?.text ?? "";
      else text += token === "~" ? " " : token.replace(/^\\/, "").replace(/\s+/g, " ");
    }
    this.at += 1;
    return text;
  }

  /** A piece with whatever is hung above and below it. */
  private scripted(): Formula | null {
    const token = this.peek();
    let base = token === "^" || token === "_" ? glyph("letter", "") : this.piece();
    if (!base) return null;
    let primes = 0;
    while (this.takes("'")) primes += 1;
    if (primes > 0) {
      const mark = this.ascii ? "'".repeat(primes) : ["′", "″", "‴"][primes - 1] ?? "′".repeat(primes);
      base = { type: "scripts", base, over: glyph("letter", mark), stacked: false };
    }
    let over: Formula | undefined;
    let under: Formula | undefined;
    for (;;) {
      if (this.takes("\\limits") || this.takes("\\nolimits")) continue;
      if (!over && this.takes("^")) over = this.argument();
      else if (!under && this.takes("_")) under = this.argument();
      else break;
    }
    const again = this.peek();
    if (again === "^" || again === "_" || again === "'") throw new Unknown();
    return over || under ? { type: "scripts", base, over, under, stacked: stacks(base) } : base;
  }

  /** The next thing there is, or null for a command that leaves nothing on the page. */
  private piece(): Formula | null {
    if (this.peek() === "{") {
      const inside = this.group();
      // Braces around a sign, as in 3{,}000, take its spacing away.
      return inside.type === "glyph" && ["operator", "relation", "punctuation"].includes(inside.kind) ? glyph("letter", inside.text) : inside;
    }
    const token = this.next();
    if (ENDS.has(token)) throw new Unknown();
    if (token[0] !== "\\") return this.character(token);
    const name = token.slice(1);
    const spaces = SPACES[name];
    if (spaces !== undefined) return spaces === 0 ? null : glyph("space", " ".repeat(spaces));
    if (IGNORED.has(name)) return null;
    if (name === "{" || name === "}") return glyph(name === "{" ? "open" : "close", name);
    if (name === "|") return glyph("letter", this.ascii ? "||" : "‖");
    if ("%$#&_".includes(name)) return glyph("letter", name);
    const known = this.symbols.get(name);
    if (known) return known;
    if (FACES.has(name)) return spelled(this.argument());
    if (WORDS.has(name.replace("*", ""))) {
      const words = this.words();
      return name.startsWith("operatorname") ? glyph("name", words, name.endsWith("*")) : glyph("words", words);
    }
    const accent = ACCENTS[name];
    return accent ? { type: "accent", accent, inside: this.argument() } : this.command(name);
  }

  private character(token: string): Formula {
    if (token === "-") return glyph("operator", this.ascii ? "-" : "−");
    if (token === "+" || token === "*") return glyph("operator", token);
    if (token === ":" && this.takes("=")) return glyph("relation", ":=");
    // A ratio closes up, 1:2; what follows the colon of f: A → B stands apart from it.
    if (token === ":") return glyph(/\d/.test(this.peek() ?? "") ? "letter" : "punctuation", token);
    if ("=<>".includes(token)) return glyph("relation", token);
    if (",;".includes(token)) return glyph("punctuation", token);
    if ("([".includes(token)) return glyph("open", token);
    if (")]".includes(token)) return glyph("close", token);
    if (token === "~") return glyph("space", " ");
    return this.symbols.get(token > "\u007f" ? token : "") ?? glyph("letter", token);
  }

  private command(name: string): Formula {
    switch (name) {
      case "frac": case "dfrac": case "cfrac": case "tfrac":
        return { type: "fraction", top: this.argument(), bottom: this.argument(), small: name === "tfrac" };
      case "binom": case "dbinom": case "tbinom":
        return { type: "choose", top: this.argument(), bottom: this.argument() };
      case "sqrt": {
        if (!this.takes("[")) return { type: "root", inside: this.argument() };
        const degree = this.row("]");
        this.expect("]");
        return { type: "root", degree, inside: this.argument() };
      }
      case "left": {
        const open = this.delimiter();
        const inside = this.row();
        this.expect("\\right");
        return { type: "fence", open, close: this.delimiter(), inside };
      }
      case "begin": return this.environment();
      case "mathbb": {
        const letters = this.argument();
        return letters.type === "glyph" && !this.ascii ? glyph("letter", BLACKBOARD[letters.text] ?? letters.text) : letters;
      }
      case "not": {
        const next = this.piece();
        if (next?.type !== "glyph") throw new Unknown();
        return { ...next, text: this.ascii ? `!${next.text}` : NEGATED[next.text] ?? `${next.text}\u0338` };
      }
      case "pmod": return row(glyph("space", " "), glyph("words", "(mod "), this.argument(), glyph("words", ")"));
      case "overset": case "stackrel": {
        const over = this.argument();
        return { type: "scripts", base: this.argument(), over, stacked: true };
      }
      case "underset": {
        const under = this.argument();
        return { type: "scripts", base: this.argument(), under, stacked: true };
      }
      case "xrightarrow": return { type: "scripts", base: glyph("relation", this.ascii ? "-->" : "──→"), over: this.argument(), stacked: true };
      case "overbrace": case "underbrace": return { type: "brace", over: name === "overbrace", inside: this.argument() };
      case "color": case "label": this.words(); return glyph("letter", "");
      case "textcolor": this.words(); return this.argument();
      case "hspace": this.words(); return glyph("space", " ");
      case "tag": case "tag*": return row(glyph("space", "   "), glyph("words", `(${this.words()})`));
      default: throw new Unknown();
    }
  }

  private delimiter(): string {
    const token = this.next();
    if (token === ".") return "";
    if (token[0] !== "\\") return token;
    const name = token.slice(1);
    if (name === "{" || name === "}") return name;
    const symbol = name === "|" ? "Vert" : name;
    const known = this.symbols.get(symbol);
    if (!known) throw new Unknown();
    return known.text;
  }

  private environment(): Formula {
    const name = this.words().replace("*", "");
    const environment = ENVIRONMENTS[name];
    if (!environment) throw new Unknown();
    // How an array lines up its columns is more than fits here.
    if (name === "array") this.words();
    const rows = this.rows();
    this.expect("\\end");
    if (this.words().replace("*", "") !== name) throw new Unknown();
    return { type: "grid", rows, ...environment };
  }
}

const isEmpty = (formula: Formula) => formula.type === "row" && formula.items.length === 0;
const isDigit = (formula: Formula | undefined) => formula?.type === "glyph" && /^\d$/.test(formula.text);
/** Whether scripts belong above and below: a sum, a limit, a braced sum of terms. */
const stacks = (base: Formula) => base.type === "brace" || (base.type === "glyph" && base.stacks === true);

/** Letters set in a face of their own spell a word, as in \mathrm{area}; one alone is a letter still. */
function spelled(formula: Formula): Formula {
  if (formula.type !== "row") return formula;
  const letters = formula.items.map((item) => (item.type === "glyph" && /^[a-zA-Z]$/.test(item.text) ? item.text : null));
  return letters.length > 0 && letters.every((letter) => letter !== null) ? glyph("words", letters.join("")) : formula;
}

/** Digits run together into the number they spell, with its point and its thousands. */
function joined(items: readonly Formula[]): Formula[] {
  const result: Formula[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (!isDigit(items[index])) {
      result.push(items[index]!);
      continue;
    }
    let number = "";
    for (; index < items.length; index += 1) {
      const item = items[index] as Glyph;
      const point = item.text === "." && isDigit(items[index + 1]);
      const comma = item.text === "," && [1, 2, 3].every((step) => isDigit(items[index + step])) && !isDigit(items[index + 4]);
      if (!isDigit(item) && !point && !comma) break;
      number += item.text;
    }
    index -= 1;
    result.push(glyph("letter", number));
  }
  return result;
}

/** Brackets that match become one fence, so that it can grow with what it holds. */
function fenced(items: readonly Formula[]): Formula[] {
  const levels: Array<{ open: string; items: Formula[] }> = [{ open: "", items: [] }];
  for (const item of items) {
    const bracket = item.type === "scripts" ? item.base : item;
    if (item.type === "glyph" && item.kind === "open") {
      levels.push({ open: item.text, items: [] });
    } else if (bracket.type === "glyph" && bracket.kind === "close" && levels.length > 1) {
      const { open, items: inside } = levels.pop()!;
      const fence: Formula = { type: "fence", open, close: bracket.text, inside: row(...inside) };
      levels.at(-1)!.items.push(item.type === "scripts" ? { ...item, base: fence } : fence);
    } else {
      levels.at(-1)!.items.push(item);
    }
  }
  while (levels.length > 1) {
    const { open, items: inside } = levels.pop()!;
    levels.at(-1)!.items.push(glyph("open", open), ...inside);
  }
  return levels[0]!.items;
}

/** The dx of an integral stands apart from what is integrated, whether or not the space was typed. */
function parted(items: Formula[]): Formula[] {
  const signs = items.map((item) => (item.type === "scripts" ? item.base : item));
  if (!signs.some((sign) => sign.type === "glyph" && sign.kind === "big" && !sign.stacks)) return items;
  return items.flatMap((item, index) => {
    const [before, after] = [signs[index - 1], signs[index + 1]];
    const measure = item.type === "glyph" && item.text === "d" && after?.type === "glyph" && after.kind === "letter";
    return measure && before && ["letter", "closed"].includes(kindOf(before)) ? [glyph("space", " "), item] : [item];
  });
}

// --- what stands beside what --------------------------------------------------

function kindOf(formula: Formula): Kind {
  switch (formula.type) {
    case "glyph": return formula.kind;
    case "scripts": {
      const kind = kindOf(formula.base);
      // With its condition, a name reads as a sum does.
      return kind === "name" && formula.stacked ? "big" : kind;
    }
    case "fence": case "choose": return "closed";
    default: return "letter";
  }
}

/** Blank cells between two neighbours. In a script everything closes up. */
function gap(left: Kind, right: Kind, tight: boolean): number {
  if (left === "space" || right === "space" || left === "open" || right === "punctuation" || right === "close") return 0;
  if ([left, right].some((kind) => kind === "relation" || kind === "operator") || left === "punctuation") return tight ? 0 : 1;
  if (left === "words" || right === "words") return 0;
  if (left === "big") return 1;
  if (left === "name") return right === "closed" || right === "open" ? 0 : 1;
  return right === "name" || right === "big" ? 1 : 0;
}

/** After these, and at the start or the end of a row, + and − are signs. */
const SIGNED_AFTER = new Set<Kind | undefined>([undefined, "operator", "relation", "open", "punctuation", "name", "big"]);
const FACTORS = new Set<Kind | undefined>(["letter", "closed", "name", "big"]);

interface Placed {
  item: Formula;
  /** Blank cells before it. */
  before: number;
  /** Set right against a neighbour, as factors are. */
  touches: { left: boolean; right: boolean };
  /** A sign goes right before it. */
  signed: boolean;
}

/** The items of a row, and how each stands beside the last. */
function placed(formula: Formula, tight: boolean): Placed[] {
  const items = (formula.type === "row" ? formula.items : [formula]).filter((item) => item.type !== "glyph" || item.text !== "");
  const kinds = items.map(kindOf);
  // A sign belongs to what follows it; an operator stands between two things.
  let before: Kind | undefined;
  const signs = kinds.map((kind, index) => {
    const sign = kind === "operator" && (index === kinds.length - 1 || SIGNED_AFTER.has(before));
    if (kind !== "space") before = kind;
    return sign;
  });
  const gaps = kinds.map((kind, index) => (index === 0 ? 0
    : gap(signs[index - 1] ? "open" : kinds[index - 1]!, signs[index] ? "letter" : kind, tight)));
  const meet = (index: number) => gaps[index] === 0 && FACTORS.has(kinds[index - 1]) && FACTORS.has(kinds[index]);
  return items.map((item, index) => ({
    item, before: gaps[index]!, touches: { left: meet(index), right: meet(index + 1) }, signed: signs[index - 1] === true,
  }));
}

/** One item of a row, printed. */
interface Printed<Piece> {
  piece: Piece;
  /** What stands on the row its neighbours stand on. */
  text: string;
  /** It would take in what follows it, as √2x would. */
  open: boolean;
  /** It would run on into its neighbours on both sides, as a fraction does among factors. */
  apart?: boolean;
  /** It begins with a bar, which would lengthen a minus. */
  barred?: boolean;
}

/** Print a row item by item, with blanks where the spacing asks for them or two pieces would read as one. */
function assemble<Piece>(
  formula: Formula,
  tight: boolean,
  print: (item: Formula, touching: boolean) => Printed<Piece>,
): Array<{ blanks: number; piece: Piece }> {
  let last: Pick<Printed<Piece>, "text" | "open"> = { text: "", open: false };
  return placed(formula, tight).map(({ item, before, touches, signed }) => {
    const next = print(item, touches.left || touches.right);
    // A word set against another letter would make one word of the two.
    const joins = /[a-z0-9]$/i.test(last.text) && /^[a-z0-9]/i.test(next.text) && /[a-z]{2}/i.test(`${last.text} ${next.text}`);
    const parted = joins || (touches.left && (last.open || next.apart)) || (signed && next.barred);
    const blanks = /\s$/.test(last.text) ? 0 : Math.max(before, parted ? 1 : 0);
    last = next;
    return { blanks, piece: next.piece };
  });
}

/** One thing, which needs no brackets to be raised. */
function isOne(formula: Formula): boolean {
  switch (formula.type) {
    case "glyph": return !/\s/.test(formula.text);
    case "row": return formula.items.length === 0;
    case "scripts": return isOne(formula.base);
    case "fence": case "choose": case "root": case "accent": return true;
    default: return false;
  }
}

const textOf = (formula: Formula | undefined) => (formula?.type === "glyph" ? formula.text : formula?.type === "scripts" && formula.base.type === "glyph" ? formula.base.text : "");

/** What a bar on one line can divide by without brackets: x, f(x), n!, |x|, dx. */
function isDivisor(formula: Formula): boolean {
  if (formula.type !== "row") return isOne(formula);
  const { items } = formula;
  const [first, last] = [items[0], items.at(-1)];
  if (items.length === 2) return isOne(first!) && (last!.type === "fence" || textOf(last) === "!" || isDifferential(items));
  return isDifferential(items) || (items.length === 3 && textOf(first) === "|" && textOf(last) === "|" && isOne(items[1]!));
}
const isDifferential = (items: readonly Formula[]) => items.length % 2 === 0 && items.every((item, index) => (index % 2 === 0 ? /^[d∂]$/.test(textOf(item)) : isOne(item)));

/** What can stand above one without brackets: a product. */
const isProduct = (formula: Formula) => (formula.type === "row"
  ? formula.items.every((item) => kindOf(item) === "space" || (isOne(item) && ["letter", "closed"].includes(kindOf(item))))
  : isOne(formula));

// --- on one line --------------------------------------------------------------

const blank = (width: number) => " ".repeat(Math.max(0, width));

/** `text` in raised or lowered letters, or null when some have no such form. */
function shifted(text: string, letters: ReadonlyMap<string, string>): string | null {
  const result = [...text].map((letter) => letters.get(letter));
  return result.every((letter) => letter !== undefined) ? result.join("") : null;
}

/** A script beside its base: small letters where there are some, or its mark and brackets around more than a word. */
function script(formula: Formula, mark: "^" | "_", ascii: boolean): string {
  const text = line(formula, ascii, true).replace(/^∘$/, "°");
  if (text === "" || (mark === "^" && HIGH.has(text))) return text;
  const words = [formula, ...(formula.type === "row" ? formula.items : [])].some((item) => ["words", "name"].includes(kindOf(item)));
  const small = ascii || words ? null : shifted(text, mark === "^" ? RAISED : LOWERED);
  return small ?? `${mark}${/^(\w+|.)$/u.test(text) ? text : `(${text})`}`;
}

/** A letter with its accent, or null when there is no mark that joins what is under it. */
function joinedAccent(text: string, accent: Accent, ascii: boolean): string | null {
  if (ascii) return null;
  const letters = [...text];
  if (letters.length === 1) return `${text}${ACCENT_MARKS[accent][0]}`.normalize("NFC");
  return accent === "bar" && letters.length <= 4 && /^\p{L}+$/u.test(text) ? letters.map((letter) => `${letter}\u0305`).join("") : null;
}

function line(formula: Formula, ascii: boolean, tight = false): string {
  switch (formula.type) {
    case "glyph": return formula.text;
    case "row": return assemble(formula, tight, (item, touching) => {
      const text = line(item, ascii, tight);
      // A fraction among factors would take them in: (a/b) c, but ½c.
      const apart = item.type === "fraction" && touching && text.includes("/");
      const piece = apart ? `(${text})` : text;
      return { piece, text: piece, apart, open: apart || item.type === "root" || (item.type === "scripts" && /[\^_]/.test(text)) };
    }).map(({ blanks, piece }) => `${blank(blanks)}${piece}`).join("");
    case "scripts": {
      const base = line(formula.base, ascii, tight);
      const { over, under } = formula;
      return `${isOne(formula.base) ? base : `(${base})`}${under ? script(under, "_", ascii) : ""}${over ? script(over, "^", ascii) : ""}`;
    }
    case "fraction": {
      const [top, bottom] = [line(formula.top, ascii, tight), line(formula.bottom, ascii, tight)];
      const divided = `${isProduct(formula.top) ? top : `(${top})`}/${isDivisor(formula.bottom) && !/\s/.test(bottom) ? bottom : `(${bottom})`}`;
      return ascii ? divided : VULGAR[divided] ?? divided;
    }
    case "choose": return `(${line(formula.top, ascii, tight)} choose ${line(formula.bottom, ascii, tight)})`;
    case "root": {
      const inside = line(formula.inside, ascii, tight);
      const degree = formula.degree ? line(formula.degree, ascii, true) : "";
      if (ascii) return degree ? `root(${degree}, ${inside})` : `sqrt(${inside})`;
      const sign = degree === "3" ? "∛" : degree === "4" ? "∜" : `${shifted(degree, RAISED) ?? `${degree} `}√`;
      return `${sign}${isOne(formula.inside) ? inside : `(${inside})`}`;
    }
    case "fence": return `${formula.open}${line(formula.inside, ascii, tight)}${formula.close}`;
    case "grid": {
      const rows = formula.rows.map((cells) => cells.map((cell) => line(cell, ascii, tight)));
      // An aligned row that starts with nothing goes on from the one above it.
      const text = rows.map((cells, index) => `${index === 0 ? "" : formula.columns === "pairs" && !cells[0] ? " " : "; "}${cells.filter(Boolean).join(" ")}`).join("");
      return `${formula.open}${text}${formula.close || (formula.open === "{" ? "}" : "")}`;
    }
    case "accent": {
      const inside = line(formula.inside, ascii, true);
      return joinedAccent(inside, formula.accent, ascii) ?? `${formula.accent}(${inside})`;
    }
    case "brace": return line(formula.inside, ascii, tight);
  }
}

// --- on several rows ----------------------------------------------------------

/** Rows of one width, and which of them the rest of the formula lines up with. */
interface Box {
  readonly rows: readonly string[];
  readonly base: number;
  readonly width: number;
}

const flat = (text: string): Box => ({ rows: [text], base: 0, width: sacredTextWidth(text) });
const padded = (text: string, width: number) => `${text}${blank(width - sacredTextWidth(text))}`;
const centred = (text: string, width: number) => padded(`${blank(Math.floor((width - sacredTextWidth(text)) / 2))}${text}`, width);

/** Boxes side by side, lined up on their bases. */
function beside(boxes: readonly Box[]): Box {
  const base = Math.max(0, ...boxes.map((box) => box.base));
  const below = Math.max(0, ...boxes.map((box) => box.rows.length - 1 - box.base));
  const rows = Array.from({ length: base + below + 1 }, (_, index) => boxes.map((box) => box.rows[index - base + box.base] ?? blank(box.width)).join(""));
  return { rows, base, width: boxes.reduce((sum, box) => sum + box.width, 0) };
}

/** Boxes one above another, centred; the rest of the formula lines up with the one at `anchor`. */
function stack(boxes: readonly Box[], anchor: number): Box {
  const width = Math.max(0, ...boxes.map((box) => box.width));
  const above = boxes.slice(0, anchor).reduce((sum, box) => sum + box.rows.length, 0);
  return { rows: boxes.flatMap((box) => box.rows.map((text) => centred(text, width))), base: above + boxes[anchor]!.base, width };
}

/** A bracket as tall as what it holds: its top, its side, its foot, and what stands halfway. */
const TALL: Readonly<Record<string, readonly [unicode: string, ascii: string]>> = {
  "(": ["╭│╰│", "/|\\|"], ")": ["╮│╯│", "\\|/|"], "[": ["┌│└│", "[[[["], "]": ["┐│┘│", "]]]]"],
  "{": ["╭│╰┤", "/|\\<"], "}": ["╮│╯├", "\\|/>"], "|": ["││││", "||||"], "‖": ["║║║║", "||||"],
  "⌊": ["││└│", ""], "⌋": ["││┘│", ""], "⌈": ["┌│││", ""], "⌉": ["┐│││", ""],
};

function bracket(text: string, { rows, base }: Box, ascii: boolean): Box {
  const [top, side, foot, halfway] = rows.length > 1 ? [...(TALL[text]?.[ascii ? 1 : 0] ?? "")] : [];
  const width = top ? 1 : sacredTextWidth(text);
  const last = rows.length - 1;
  return {
    rows: rows.map((_, index) => (top
      ? (index === 0 ? top : index === last ? foot : index === Math.floor(last / 2) ? halfway : side)!
      : index === base ? text : blank(width))),
    base,
    width,
  };
}

function enclosed(open: string, inside: Box, close: string, ascii: boolean): Box {
  const air = flat(inside.rows.length > 1 ? " " : "");
  return beside([bracket(open, inside, ascii), ...(open ? [air] : []), inside, ...(close ? [air] : []), bracket(close, inside, ascii)]);
}

function box(formula: Formula, ascii: boolean): Box {
  const bar = ascii ? "-" : "─";
  switch (formula.type) {
    case "glyph": return flat(formula.text);
    case "row": return beside(assemble(formula, false, (item) => {
      const piece = box(item, ascii);
      const tall = piece.rows.length > 1;
      const text = tall ? piece.rows[piece.base]!.trim() : piece.rows[0]!;
      // Bars and tall brackets run on into what they touch.
      const barred = tall && item.type === "fraction";
      return { piece, text, barred, apart: barred, open: tall || item.type === "root" || (item.type === "scripts" && /[\^_]/.test(text)) };
    }).flatMap(({ blanks, piece }) => [flat(blank(blanks)), piece]));
    case "scripts": return scripts(formula, ascii);
    case "fraction": {
      const small = formula.small ? line(formula, ascii) : "";
      if ([...small].length === 1) return flat(small);
      const [top, bottom] = [box(formula.top, ascii), box(formula.bottom, ascii)];
      // The bar that divides the others is the longest.
      const overhang = top.rows.length > 1 || bottom.rows.length > 1 ? 2 : 0;
      return stack([top, flat(bar.repeat(Math.max(1, top.width, bottom.width) + overhang)), bottom], 1);
    }
    case "choose": return enclosed("(", stack([box(formula.top, ascii), flat(" "), box(formula.bottom, ascii)], 1), ")", ascii);
    case "root": {
      const inside = box(formula.inside, ascii);
      if (inside.rows.length === 1) return flat(line(formula, ascii));
      const degree = formula.degree ? line(formula.degree, ascii, true) : "";
      if (ascii) return beside([flat(degree ? `root ${degree} ` : "sqrt"), enclosed("(", inside, ")", ascii)]);
      const sign = `${shifted(degree, RAISED) ?? `${degree} `}√`;
      const width = sacredTextWidth(sign);
      const rows = inside.rows.map((text, index) => `${index === inside.rows.length - 1 ? sign : blank(width)}│ ${text}`);
      return { rows: [`${blank(width)}┌${bar.repeat(inside.width + 1)}`, ...rows], base: inside.base + 1, width: width + 2 + inside.width };
    }
    case "fence": return enclosed(formula.open, box(formula.inside, ascii), formula.close, ascii);
    case "grid": return grid(formula, ascii);
    case "accent": {
      const { accent } = formula;
      const inside = box(formula.inside, ascii);
      if (inside.rows.length === 1 && (ascii || joinedAccent(inside.rows[0]!, accent, ascii))) return flat(line(formula, ascii));
      const above = accent === "bar" ? bar.repeat(inside.width)
        : accent === "vec" ? `${bar.repeat(Math.max(0, inside.width - 1))}${ascii ? ">" : "→"}` : ACCENT_MARKS[accent][1];
      return stack([flat(above), inside], 1);
    }
    case "brace": {
      const inside = box(formula.inside, ascii);
      const half = Math.max(0, inside.width - 3) / 2;
      const [left, point, right] = ascii ? ["\\", "|", "/"] : formula.over ? ["╭", "┴", "╮"] : ["╰", "┬", "╯"];
      const brace = flat(`${left}${bar.repeat(Math.floor(half))}${point}${bar.repeat(Math.ceil(half))}${right}`);
      return formula.over ? stack([brace, inside], 1) : stack([inside, brace], 0);
    }
  }
}

function scripts(formula: Scripts, ascii: boolean): Box {
  const { over, under } = formula;
  const base = box(formula.base, ascii);
  const small = (part: Formula | undefined) => (part ? [flat(line(part, ascii, true))] : []);
  if (formula.stacked) return stack([...small(over), base, ...small(under)], over ? 1 : 0);
  const [raised, lowered] = [over ? script(over, "^", ascii) : "", under ? script(under, "_", ascii) : ""];
  // What would need brackets to stand beside its base stands above or below it instead.
  const rises = [raised, lowered].some((text) => /^[\^_]\(/.test(text));
  if (!rises && base.rows.length === 1) return flat(line(formula, ascii));
  const [above, below] = rises ? [small(over)[0], small(under)[0]] : [flat(raised.replace(/^\^/, "")), flat(lowered.replace(/^_/, ""))];
  const width = Math.max(above?.width ?? 0, below?.width ?? 0);
  const side = base.rows.map(() => blank(width));
  if (!rises) {
    // Beside something tall they go to its corners.
    side[0] = padded(above!.rows[0]!, width);
    side[side.length - 1] = padded(below!.rows[0]!, width);
    return beside([base, { rows: side, base: base.base, width }]);
  }
  const rows = [...(above ? [padded(above.rows[0]!, width)] : []), ...side, ...(below ? [padded(below.rows[0]!, width)] : [])];
  return beside([base, { rows, base: base.base + (above ? 1 : 0), width }]);
}

function grid(formula: Grid, ascii: boolean): Box {
  const { columns, open } = formula;
  const cells = formula.rows.map((row) => row.map((cell) => box(cell, ascii)));
  const widths = Array.from({ length: Math.max(...cells.map((row) => row.length)) }, (_, column) => Math.max(0, ...cells.map((row) => row[column]?.width ?? 0)));
  // Tall rows need air between them, and two cases a middle for the point of their brace.
  const apart = cells.some((row) => row.some((cell) => cell.rows.length > 1)) || (open === "{" && cells.length === 2);
  const rows = cells.flatMap((row, index) => {
    const { rows: set } = beside(widths.flatMap((width, column) => {
      const cell = row[column] ?? flat("");
      // An aligned pair meets at its relation; other columns keep their distance.
      const between = column === 0 ? 0 : columns === "pairs" ? (column % 2 === 1 ? 1 : 3) : columns === "left" ? 3 : 2;
      const place = (text: string) => (columns === "centre" ? centred(text, width)
        : columns === "pairs" && column % 2 === 0 ? `${blank(width - cell.width)}${text}` : padded(text, width));
      return [flat(blank(between)), { rows: cell.rows.map(place), base: cell.base, width }];
    }));
    return apart && index > 0 ? [blank(sacredTextWidth(set[0]!)), ...set] : set;
  });
  return enclosed(open, { rows, base: Math.floor((rows.length - 1) / 2), width: sacredTextWidth(rows[0]!) }, formula.close, ascii);
}

/** One line of a formula too wide for its column, continued at its relations; null when a single part is too wide. */
function continued(formula: Formula, columns: number, ascii: boolean): Box[] | null {
  const parts: Formula[][] = [[]];
  for (const item of formula.type === "row" ? formula.items : [formula]) {
    if (kindOf(item) === "relation" && parts.at(-1)!.length > 0) parts.push([]);
    parts.at(-1)!.push(item);
  }
  const lines: Box[] = [];
  for (const part of parts) {
    const piece = box(row(...part), ascii);
    const longer = lines.length > 0 ? beside([lines.at(-1)!, flat(" "), piece]) : piece;
    if (longer.width <= columns) lines.splice(-1, 1, longer);
    else lines.push(lines.length > 0 ? beside([flat("  "), piece]) : piece);
    if (lines.at(-1)!.width > columns) return null;
  }
  return lines;
}

/** The formula on one line after all, broken at its blanks. */
function folded(text: string, columns: number): string[] {
  const rows: string[] = [];
  for (const piece of text.split(" ")) {
    const longer = `${rows.at(-1) ?? ""} ${piece}`;
    if (rows.length > 0 && sacredTextWidth(longer) <= columns) rows[rows.length - 1] = longer;
    else rows.push(rows.length === 0 ? piece : `  ${piece}`);
  }
  return rows;
}

// --- the door -----------------------------------------------------------------

function read(tex: string, ascii: boolean): Formula | null {
  if (tex.length > MOST_CHARACTERS) return null;
  try {
    return new Reader(tex.trim(), ascii).read();
  } catch (error) {
    if (error instanceof Unknown) return null;
    throw error;
  }
}

/** The formula on one line, or null when it cannot be set. */
export function mathLine(tex: string, glyphMode: TerminalGlyphMode): string | null {
  const ascii = glyphMode === "ascii";
  const formula = read(tex, ascii);
  return formula && line(formula, ascii).trim();
}

/** The formula on as many rows as it needs, broken to fit `columns`, or null when it cannot be set. */
export function mathRows(tex: string, glyphMode: TerminalGlyphMode, columns = Infinity): string[] | null {
  const ascii = glyphMode === "ascii";
  const formula = read(tex, ascii);
  if (!formula) return null;
  const whole = box(formula, ascii);
  if (whole.width <= columns) return whole.rows.map((text) => text.trimEnd());
  const lines = formula.type === "grid" && !formula.open && formula.columns === "pairs"
    ? formula.rows.map((cells) => row(...cells.flatMap((cell) => (cell.type === "row" ? cell.items : [cell]))))
    : [formula];
  const boxes: Box[] = [];
  for (const one of lines) {
    const set = continued(one, columns, ascii);
    if (!set) return folded(line(formula, ascii).trim(), columns);
    boxes.push(...set);
  }
  const apart = boxes.some(({ rows }) => rows.length > 1);
  return boxes.flatMap(({ rows }, index) => [...(apart && index > 0 ? [""] : []), ...rows.map((text) => text.trimEnd())]);
}
