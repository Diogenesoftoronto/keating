// One window with one page in it, for a program that asks instead of being called back.
//
// Whatever the system reports becomes an event in a queue, and the program fetches the events one
// at a time with kw_next. Nothing is decided here: where the page may go, which permissions it gets
// and what a key does are questions, and the program answers them.
//
// Only kw_wake may be called from any thread. Everything else belongs to the thread that called
// kw_open. Text is UTF-8 with a length and needs no zero at its end. No name in this file belongs to
// one system's window library, so that another system can be given the same functions.
#pragma once
#include <stddef.h>
#include <stdint.h>

enum {
	KW_NOTHING = 0,    // the time was up before anything happened
	KW_WOKEN = 1,      // kw_wake was called
	KW_MESSAGE = 2,    // text: what the program's own script posted
	KW_VISIT = 3,      // question: may a frame go to this address? flags: KW_BY_PERSON, KW_REDIRECTED
	KW_POPUP = 4,      // text: an address the page wanted in a new window. None was opened.
	KW_ARRIVED = 5,    // text: the address of the document that is now in the window
	KW_FAILED = 6,     // text: an address the window did not get to. flags: KW_STOPPED
	KW_PERMISSION = 7, // question: text is the page's address, flags say what it wants
	KW_SAVE = 8,       // question: text is a file name. "Yes" lets the person choose the place.
	KW_KEY = 9,        // text: one of the keys named in kw_keys
	KW_CRASHED = 10,   // the process that draws the page is gone
	KW_CLOSE = 11,     // the person or the system wants the program to end. The window stays until kw_hide.
};
enum { KW_BY_PERSON = 1, KW_REDIRECTED = 2 }; // a click or a key asked for it; a server sent the frame on
enum { KW_STOPPED = 1 }; // the program itself refused this address, or something newer replaced it
enum { KW_MICROPHONE = 1, KW_CAMERA = 2, KW_SCREEN = 4, KW_OTHER = 8 };

// Opens an empty window. `id` is the name the desktop knows the program by. `data` and `cache` are
// folders for what the page stores. Returns 0, or 1 when there is no screen to open it on.
int32_t kw_open(const uint8_t *id, size_t id_len, const uint8_t *title, size_t title_len,
	const uint8_t *data, size_t data_len, const uint8_t *cache, size_t cache_len, int32_t width, int32_t height);
// Takes the window off the screen. Its page goes on.
void kw_hide(void);
void kw_close(void);

// Waits at most `timeout_ms` for an event, or for as long as it takes when that is negative.
// `len` is the length of the event's text, which kw_text copies until the next call.
int32_t kw_next(int32_t timeout_ms, uint64_t *id, uint32_t *flags, uint64_t *len);
uint64_t kw_text(uint8_t *out, size_t cap);
void kw_answer(uint64_t id, int32_t yes);
void kw_wake(void);

// Runs `script` in the top frame of every document, before the document's own scripts. With `apart`
// it runs in a world of its own: it shares the document with the page, but no variable. Only there
// does `webkit.messageHandlers.keating` exist.
void kw_script(const uint8_t *script, size_t len, int32_t apart);
// Compiles rules for what the page may load, in the content blocker format of WebKit, and applies
// them. Returns 0, or 1 when they were refused; nothing should be shown then.
int32_t kw_rules(const uint8_t *rules, size_t len);
// The keys that become KW_KEY instead of reaching the page, one a line, as in "Ctrl+Shift+R".
void kw_keys(const uint8_t *names, size_t len);

void kw_go(const uint8_t *address, size_t len);
void kw_page(const uint8_t *html, size_t len);
void kw_reload(void);
// Calls the page's function `name` with one text.
void kw_call(const uint8_t *name, size_t name_len, const uint8_t *text, size_t text_len);

void kw_zoom(int32_t percent);
void kw_full_screen(int32_t on);
void kw_raise(void);
// Tells the size the window has now. Returns 1 when it fills the screen.
int32_t kw_size(int32_t *width, int32_t *height);
void kw_fill(void);
