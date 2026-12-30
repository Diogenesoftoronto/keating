// A window made of parts, for a program that asks instead of being called back.
//
// The program makes parts under numbers of its own choosing, puts them into one another and says what
// is in them. Whatever a person or the system does becomes an event in a queue, and the program fetches
// the events one at a time with kw_next. Nothing is decided here.
//
// Only kw_wake may be called from any thread. Everything else belongs to the thread that called
// kw_open. Text is UTF-8 with a length and needs no zero at its end. No name in this file belongs to
// one system's window library, so that another system can be given the same functions.
#pragma once
#include <stddef.h>
#include <stdint.h>

// ---- The window ----

// Opens an empty window. `id` is the name the desktop knows the program by. Returns 0, or 1 when there
// is no screen to open it on.
int32_t kw_open(const uint8_t *id, size_t id_len, const uint8_t *title, size_t title_len, int32_t width, int32_t height);
void kw_title(const uint8_t *title, size_t len);
// Takes the window off the screen.
void kw_hide(void);
void kw_close(void);
void kw_raise(void);
void kw_full_screen(int32_t on);
// Tells the size the window has now. Returns 1 when it fills the screen.
int32_t kw_size(int32_t *width, int32_t *height);
void kw_fill(void);

// Adds a font file that came with the program. To be called before kw_open.
void kw_font(const uint8_t *path, size_t len);
// The colours, one "name #rrggbb" or "name #rrggbbaa" a line. `dark` tells which kind of theme they make.
void kw_colours(const uint8_t *lines, size_t len, int32_t dark);
// The keys that become KW_KEY instead of reaching a part, one a line, as in "Ctrl+Shift+R". One behind a "?" counts only
// inside of a part that KW_LISTENS, and not where the person writes or moves a slider: "?A", "?Left". "?Return" also leaves
// plain buttons alone, which Enter presses.
void kw_keys(const uint8_t *names, size_t len);
void kw_copy(const uint8_t *text, size_t len);
// Lets a screen reader say something that nobody has the focus on.
void kw_announce(const uint8_t *text, size_t len);

// ---- Events ----

enum {
	KW_NOTHING = 0,  // the time was up before anything happened
	KW_WOKEN = 1,    // kw_wake was called
	KW_PRESSED = 2,  // a button
	KW_CHANGED = 3,  // text: what is now written in a field or an editor
	KW_SENT = 4,     // Enter in a field, or in an editor that sends
	KW_MOVED = 5,    // number: where the slider is now
	KW_LINK = 6,     // text: the address of a link in a text
	KW_KEY = 7,      // text: one of the keys named in kw_keys, without its "?". Then the part is the one that KW_LISTENS.
	KW_THEME = 8,    // number: 1 when the person's desktop is dark now, 0 when it is light
	KW_CLOSE = 9,    // the person or the system wants the program to end. The window stays until kw_hide.
	KW_PICKED = 10,  // text: the first and the last line that are marked in a program, "0 0" when none is
	KW_CHOSE = 11,   // text: the folder that the person chose after kw_choose, empty when they did not
};

// Waits at most `timeout_ms` for an event, or for as long as it takes when that is negative. `part` is
// the part it happened to. `len` is the length of the event's text, which kw_text copies until the next call.
int32_t kw_next(int32_t timeout_ms, uint32_t *part, double *number, uint64_t *len);
uint64_t kw_text(uint8_t *out, size_t cap);
void kw_wake(void);

// ---- Parts ----

enum {
	KW_COLUMN = 1,   // its parts from top to bottom
	KW_ROW = 2,      // its parts from left to right
	KW_WRAP = 3,     // like a row, and what does not fit starts a new line
	KW_PILE = 4,     // its parts over each other, the last one on top
	KW_TABLE = 5,    // its parts in KW_COLUMNS columns, row by row
	KW_MIDDLE = 6,   // one part in the middle, never wider than KW_WIDEST
	KW_SCROLL = 7,   // one part that may be taller than the place for it
	KW_SIDEWAYS = 8, // one part that may be wider than the place for it
	KW_TEXT = 9,
	KW_BUTTON = 10,  // a button with one part in it
	KW_RADIO = 11,   // one of several, of which one can be chosen
	KW_CHECK = 12,   // can be chosen by itself
	KW_FIELD = 13,   // one line to write in
	KW_SECRET = 14,  // the same, and nobody can read what is written
	KW_EDITOR = 15,  // several lines to write in
	KW_SLIDER = 16,
	KW_ICON = 17,    // KW_SHAPES has paths, as in SVG, in a square of 24, one a line. They are drawn as lines, or filled behind a "=".
	KW_CANVAS = 18,  // KW_SHAPES is a list, drawn behind the parts, which stand at KW_X and KW_Y
	KW_BUSY = 19,    // something goes on
	KW_PICTURE = 20, // like a canvas, without parts. A screen reader takes it for one thing, with KW_NAME.
	KW_CODE = 21,    // a program to read, with numbered lines. KW_LEAST and KW_MOST are the first and the last line that is lit, 0 for none.
	KW_METER = 22,   // a bar that shows how much of KW_MOST the KW_VALUE is
};

// The root is part 0. It is there from the start and holds one part.
void kw_make(uint32_t part, int32_t kind);
// Puts a part into another one, behind the part `after`, or first when that is 0. It may have been elsewhere.
void kw_place(uint32_t part, uint32_t into, uint32_t after);
// Ends a part and everything in it.
void kw_drop(uint32_t part);

enum {
	KW_WORDS = 1,  // what is written in it
	KW_MARKS = 2,  // how the words look: "start length letters[ address]" a line, in bytes
	KW_LOOK = 3,   // names from the style sheet, apart by spaces
	KW_NAME = 4,   // what a screen reader calls it
	KW_HINT = 5,   // what an empty field says, or what stands beside the pointer over a button
	KW_SHAPES = 6,
};
// The letters in KW_MARKS: b strong, i emphasis, c code, s struck out, u underlined, l a link to the address,
// and the colours of code: k keyword, t text, n number, r remark, f function, y type. Marks come in the
// order of their starts and do not overlap. One that does not fit the words is left out.
// The shapes of a canvas, one a line, with the names of colours and paths as in SVG:
//   size <width> <height>
//   fill <colour> <path>
//   line <colour> <thickness> <path>
//   dashes <colour> <thickness> <path>
//   words <colour> <size> <x> <y> <start, middle or end> <text to the end of the line>    y is their middle
//   base <colour> <size> <x> <y> <text to the end of the line>    y is the line they stand on
//   face <name>    the typeface of the glyphs that follow
//   glyph <colour> <size> <x> <y> <its number in the typeface>    y is the line it stands on
void kw_say(uint32_t part, int32_t what, const uint8_t *text, size_t len);

enum {
	KW_OFF = 1,      // 1 when it cannot be used
	KW_CHOSEN = 2,   // 1 when it is the one, or one of those, that count
	KW_GROWS = 3,    // 1 takes the width that is left, 2 the height, 3 both
	KW_ACROSS = 4,   // where it stands when its place is wider: one of the sides below
	KW_DOWN = 5,     // the same for a higher place
	KW_WIDEST = 6,   // for KW_MIDDLE in pixels, for words in letters: they would rather break into lines than be wider. A field is this many letters wide.
	KW_WIDTH = 7,    // at least this
	KW_HEIGHT = 8,   // at least this
	KW_TALLEST = 9,  // an editor grows with its text up to this
	KW_COLUMNS = 10, // of a KW_TABLE. In a KW_WRAP all parts become equally wide, and at most so many stand side by side.
	KW_LEVEL = 11,   // of a heading, 1 to 6
	KW_STAYS = 12,   // 1 for a scroll that stays at its end when more arrives
	KW_SENDS = 13,   // 1 for an editor in which Enter sends and Shift+Enter starts a line
	KW_LEAST = 14,
	KW_MOST = 15,
	KW_STEP = 16,
	KW_VALUE = 17,
	KW_X = 18,       // where a part of a canvas stands. For KW_WRAP the space between the parts of a line,
	KW_Y = 19,       // and between its lines
	KW_SELECTS = 20, // 1 for words that a person can mark and copy
	KW_LINES = 21,   // words are cut off after this many lines. A single line asks for its whole width, unless KW_GROWS says it takes what is left.
	KW_LISTENS = 22, // 1 for a part in which the keys with a "?" count
	KW_SILENT = 23,  // 1 for a part that a screen reader passes over, because its words stand elsewhere too
	KW_WHOLE = 24,   // 1 for words on one line that are never cut off: what stands beside them makes room
};
enum { KW_ALL = 0, KW_START = 1, KW_CENTRE = 2, KW_END = 3 };
void kw_set(uint32_t part, int32_t what, double number);

// With `lost`, only when the part that had the keyboard was dropped since the last kw_next, or none has it.
void kw_focus(uint32_t part, int32_t lost);
// Lets the person choose a folder. KW_CHOSE tells which.
void kw_choose(void);
// Scrolls so that the part can be seen. A scroll itself goes to its end, and stays there when it is one that stays.
// A program goes to the lines that are lit.
void kw_show(uint32_t part);
