// net.h over libcurl.
#include "net.h"
#include <curl/curl.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

enum { CONNECT_SECONDS = 20, SILENT_SECONDS = 300 };

typedef struct Call {
	uint64_t number;
	CURLM *all;
	CURL *one;
	struct curl_slist *headers;
	char *bytes;
	size_t len, cap;
	atomic_bool stopped;
	bool told, done;
	CURLcode result;
	struct Call *next;
} Call;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static Call *calls;
static pthread_once_t once = PTHREAD_ONCE_INIT;

static void start_curl(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }

static Call *find(uint64_t number) {
	pthread_mutex_lock(&lock);
	Call *call = calls;
	while (call && call->number != number) call = call->next;
	pthread_mutex_unlock(&lock);
	return call;
}

static char *text_of(const uint8_t *bytes, size_t len) {
	char *text = malloc(len + 1);
	if (!text) abort();
	if (len) memcpy(text, bytes, len);
	text[len] = 0;
	return text;
}

static size_t on_bytes(char *bytes, size_t size, size_t count, void *data) {
	Call *call = data;
	size_t len = size * count;
	if (call->len + len > call->cap) {
		size_t cap = (call->len + len) * 2;
		char *more = realloc(call->bytes, cap);
		if (!more) return 0;
		call->bytes = more;
		call->cap = cap;
	}
	memcpy(call->bytes + call->len, bytes, len);
	call->len += len;
	return len;
}

static void free_call(Call *call) {
	if (call->all && call->one) curl_multi_remove_handle(call->all, call->one);
	if (call->one) curl_easy_cleanup(call->one);
	if (call->all) curl_multi_cleanup(call->all);
	curl_slist_free_all(call->headers);
	free(call->bytes);
	free(call);
}

int32_t kn_begin(uint64_t number, const uint8_t *method, size_t method_len, const uint8_t *address, size_t address_len,
	const uint8_t *headers, size_t headers_len, const uint8_t *body, size_t body_len) {
	pthread_once(&once, start_curl);
	Call *call = calloc(1, sizeof *call);
	if (!call) abort();
	call->number = number;
	call->all = curl_multi_init();
	call->one = curl_easy_init();
	if (!call->all || !call->one) { free_call(call); return 1; }
	char *lines = text_of(headers, headers_len);
	for (char *rest = lines, *line; (line = strsep(&rest, "\n"));) {
		if (!*line) continue;
		struct curl_slist *more = curl_slist_append(call->headers, line);
		if (more) call->headers = more;
	}
	memset(lines, 0, headers_len);
	free(lines);
	char *to = text_of(address, address_len), *how = text_of(method, method_len);
	CURL *one = call->one;
	bool good = !curl_easy_setopt(one, CURLOPT_URL, to) && !curl_easy_setopt(one, CURLOPT_PROTOCOLS_STR, "https,http");
	if (method_len) {
		curl_easy_setopt(one, CURLOPT_POST, 1L);
		curl_easy_setopt(one, CURLOPT_CUSTOMREQUEST, how);
		curl_easy_setopt(one, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)body_len);
		good = good && !curl_easy_setopt(one, CURLOPT_COPYPOSTFIELDS, body_len ? (const char *)body : "");
	}
	curl_easy_setopt(one, CURLOPT_HTTPHEADER, call->headers);
	curl_easy_setopt(one, CURLOPT_FOLLOWLOCATION, 0L);
	curl_easy_setopt(one, CURLOPT_NOSIGNAL, 1L);
	curl_easy_setopt(one, CURLOPT_USERAGENT, "Keating");
	curl_easy_setopt(one, CURLOPT_CONNECTTIMEOUT, (long)CONNECT_SECONDS);
	curl_easy_setopt(one, CURLOPT_LOW_SPEED_LIMIT, 1L);
	curl_easy_setopt(one, CURLOPT_LOW_SPEED_TIME, (long)SILENT_SECONDS);
	curl_easy_setopt(one, CURLOPT_TCP_KEEPALIVE, 1L);
	curl_easy_setopt(one, CURLOPT_WRITEFUNCTION, on_bytes);
	curl_easy_setopt(one, CURLOPT_WRITEDATA, call);
	free(to);
	free(how);
	if (!good || curl_multi_add_handle(call->all, one)) { free_call(call); return 1; }
	pthread_mutex_lock(&lock);
	call->next = calls;
	calls = call;
	pthread_mutex_unlock(&lock);
	return 0;
}

static uint64_t reason(CURLcode code) {
	switch (code) {
	case CURLE_COULDNT_RESOLVE_HOST:
	case CURLE_COULDNT_RESOLVE_PROXY: return KN_NO_ADDRESS;
	case CURLE_COULDNT_CONNECT: return KN_NO_ANSWER;
	case CURLE_PEER_FAILED_VERIFICATION:
	case CURLE_SSL_CACERT_BADFILE:
	case CURLE_SSL_ISSUER_ERROR:
	case CURLE_SSL_CONNECT_ERROR: return KN_NOT_TRUSTED;
	default: return KN_BROKEN;
	}
}

int32_t kn_next(uint64_t number, uint64_t *value) {
	Call *call = find(number);
	*value = KN_BROKEN;
	if (!call) return KN_FAILED;
	for (;;) {
		if (atomic_load(&call->stopped)) return KN_STOPPED;
		long status = 0;
		if (!call->told && curl_easy_getinfo(call->one, CURLINFO_RESPONSE_CODE, &status) == CURLE_OK && status >= 200 && (call->len || call->done)) {
			call->told = true;
			*value = (uint64_t)status;
			return KN_STATUS;
		}
		if (call->len) {
			*value = call->len;
			return KN_BYTES;
		}
		if (call->done) {
			*value = reason(call->result);
			return call->result == CURLE_OK && call->told ? KN_END : KN_FAILED;
		}
		int running = 0;
		if (curl_multi_perform(call->all, &running) != CURLM_OK) return KN_FAILED;
		for (int left; ; ) {
			CURLMsg *message = curl_multi_info_read(call->all, &left);
			if (!message) break;
			if (message->msg == CURLMSG_DONE) {
				call->done = true;
				call->result = message->data.result;
			}
		}
		if (!call->len && !call->done) curl_multi_poll(call->all, NULL, 0, 1000, NULL);
	}
}

uint64_t kn_take(uint64_t number, uint8_t *out, size_t cap) {
	Call *call = find(number);
	if (!call) return 0;
	size_t len = call->len < cap ? call->len : cap;
	memcpy(out, call->bytes, len);
	memmove(call->bytes, call->bytes + len, call->len - len);
	call->len -= len;
	return len;
}

void kn_stop(uint64_t number) {
	// The lock keeps the request alive for as long as this takes.
	pthread_mutex_lock(&lock);
	Call *call = calls;
	while (call && call->number != number) call = call->next;
	if (call) {
		atomic_store(&call->stopped, true);
		curl_multi_wakeup(call->all);
	}
	pthread_mutex_unlock(&lock);
}

void kn_end(uint64_t number) {
	pthread_mutex_lock(&lock);
	Call **at = &calls;
	while (*at && (*at)->number != number) at = &(*at)->next;
	Call *call = *at;
	if (call) *at = call->next;
	pthread_mutex_unlock(&lock);
	if (call) free_call(call);
}
