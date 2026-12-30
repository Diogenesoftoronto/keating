// Requests over HTTPS whose answers are read as they arrive.
//
// The task that begins a request is the one that asks for what comes next, and ends it. Only kn_stop may be
// called from another one. The program chooses the numbers. Certificates are always checked, and an answer that
// points elsewhere is not followed, so a key goes to nobody but the address it was given for.
#pragma once
#include <stddef.h>
#include <stdint.h>

// Begins a request. `headers` has one a line. Without a `method` it is a GET. Returns 0, or 1 when the address is
// not one that can be asked.
int32_t kn_begin(uint64_t number, const uint8_t *method, size_t method_len, const uint8_t *address, size_t address_len,
	const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len);

enum {
	KN_STATUS = 1,  // value: the status of the answer. It comes first.
	KN_BYTES = 2,   // value: how many bytes kn_take will give
	KN_END = 3,     // the answer is complete
	KN_FAILED = 4,  // value: one of the reasons below
	KN_STOPPED = 5, // somebody called kn_stop
};
enum {
	KN_NO_ADDRESS = 1, // the name of the server is not known, as without a network
	KN_NO_ANSWER = 2,  // the server cannot be reached
	KN_NOT_TRUSTED = 3, // its certificate is not good
	KN_BROKEN = 4,     // the connection ended in the middle, or was silent for too long
};
// Waits for what comes next.
int32_t kn_next(uint64_t number, uint64_t *value);
// Copies the bytes that kn_next has announced.
uint64_t kn_take(uint64_t number, uint8_t *out, size_t cap);
void kn_stop(uint64_t number);
void kn_end(uint64_t number);
