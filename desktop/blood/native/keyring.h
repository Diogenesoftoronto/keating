// The system's keyring, for a program that keeps one secret text for each name.
//
// Every entry has a kind and an owner, which tell the entries of one program from those of another,
// and a name. An empty name stands for an entry that has none.
//
// A call may take as long as the person needs who is asked to open the keyring. One thread makes
// these calls, one after the other; only kk_stop may come from another. Text is UTF-8 with a length.
#pragma once
#include <stddef.h>
#include <stdint.h>

enum {
	KK_DONE = 0,
	KK_NOTHING = 1, // there is no such entry
	KK_LOCKED = 2,  // it is there, but the keyring is locked, and nobody opened it
	KK_FAILED = 3,  // the keyring did not do what it was asked
	KK_MISSING = 4, // there is no keyring
};

// What the system may ask the person for.
enum {
	KK_UNLOCK = 1, // to open a locked keyring
	KK_MAKE = 2,   // to make one when there is none yet
};
// Whether the keyring is open, perhaps after asking for what the bits in `ask` allow.
int32_t kk_open(int32_t ask);
// Finds an entry. `len` is the length of its secret, which kk_text copies once.
int32_t kk_find(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len,
	const uint8_t *name, size_t name_len, uint64_t *len);
// Finds the names of an owner's entries, one a line, for kk_text.
int32_t kk_names(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, uint64_t *len);
uint64_t kk_text(uint8_t *out, size_t cap);
// Keeps a secret in place of the one with the same name. `label` is what the person sees in the
// system's list of secrets. It never asks: a closed keyring is KK_LOCKED.
int32_t kk_keep(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len,
	const uint8_t *name, size_t name_len, const uint8_t *label, size_t label_len, const uint8_t *secret, size_t secret_len);
// Removes an entry, or every entry of the owner when `name` is empty. Asks when the keyring is locked.
int32_t kk_remove(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, const uint8_t *name, size_t name_len);
// Ends a call that waits, and every later one. For the end of the program.
void kk_stop(void);
