// keyring.h for systems with the Secret Service, through libsecret: GNOME Keyring, KWallet, KeePassXC.
#define _GNU_SOURCE
#include "keyring.h"
#include <libsecret/secret.h>
#include <string.h>

static GCancellable *stop; // made once, and never freed: kk_stop may come at any time
static char *held;         // what kk_text will copy
static size_t held_len;

static GCancellable *stopper(void) {
	static gsize made;
	if (g_once_init_enter(&made)) {
		stop = g_cancellable_new();
		g_once_init_leave(&made, 1);
	}
	return stop;
}

void kk_stop(void) { g_cancellable_cancel(stopper()); }

static void hold(const char *text, size_t len) {
	if (held) explicit_bzero(held, held_len);
	g_free(held);
	held = len ? g_memdup2(text, len) : NULL;
	held_len = len;
}

uint64_t kk_text(uint8_t *out, size_t cap) {
	size_t len = MIN(cap, held_len);
	if (len) memcpy(out, held, len);
	hold(NULL, 0);
	return len;
}

// What one call works with. libsecret keeps a copy of the state of what it has seen, which nobody
// updates here, so nothing but the connection outlives a call.
typedef struct {
	SecretService *service;
	SecretSchema schema;
	GHashTable *attributes;
	char *kind, *owner, *name;
	GError *error;
} Call;

static gboolean begin(Call *call, const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, const uint8_t *name, size_t name_len) {
	memset(call, 0, sizeof *call);
	call->kind = g_strndup((const char *)kind, kind_len);
	call->owner = g_strndup((const char *)owner, owner_len);
	call->name = g_strndup((const char *)name, name_len);
	call->schema = (SecretSchema){ .name = call->kind, .flags = SECRET_SCHEMA_NONE, .attributes = {
		{ "application", SECRET_SCHEMA_ATTRIBUTE_STRING }, { "name", SECRET_SCHEMA_ATTRIBUTE_STRING } } };
	call->attributes = g_hash_table_new(g_str_hash, g_str_equal);
	g_hash_table_insert(call->attributes, "application", call->owner);
	if (name_len) g_hash_table_insert(call->attributes, "name", call->name);
	call->service = secret_service_get_sync(SECRET_SERVICE_OPEN_SESSION, stopper(), &call->error);
	return call->service != NULL;
}

static int32_t end(Call *call, int32_t result) {
	g_clear_error(&call->error);
	g_clear_object(&call->service);
	g_hash_table_unref(call->attributes);
	g_free(call->kind);
	g_free(call->owner);
	g_free(call->name);
	return result;
}

static GList *search(Call *call, SecretSearchFlags flags) {
	return secret_service_search_sync(call->service, &call->schema, call->attributes, SECRET_SEARCH_ALL | flags, stopper(), &call->error);
}

int32_t kk_open(int32_t ask) {
	GError *error = NULL;
	SecretService *service = secret_service_get_sync(SECRET_SERVICE_OPEN_SESSION, stopper(), &error);
	int32_t result = service ? KK_FAILED : KK_MISSING;
	SecretCollection *place = NULL;
	if (service) place = secret_collection_for_alias_sync(service, SECRET_COLLECTION_DEFAULT, SECRET_COLLECTION_NONE, stopper(), &error);
	if (service && !error) {
		if (!place && (ask & KK_MAKE)) place = secret_collection_create_sync(service, "Default keyring", SECRET_COLLECTION_DEFAULT, SECRET_COLLECTION_CREATE_NONE, stopper(), &error);
		if (!place) result = KK_LOCKED;
		else if (!secret_collection_get_locked(place)) result = KK_DONE;
		else {
			GList objects = { .data = place };
			result = (ask & KK_UNLOCK) && secret_service_unlock_sync(service, &objects, stopper(), NULL, &error) > 0 ? KK_DONE : KK_LOCKED;
		}
	}
	g_clear_error(&error);
	g_clear_object(&place);
	g_clear_object(&service);
	return result;
}

int32_t kk_find(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, const uint8_t *name, size_t name_len, uint64_t *len) {
	hold(NULL, 0);
	*len = 0;
	Call call;
	if (!begin(&call, kind, kind_len, owner, owner_len, name, name_len)) return end(&call, KK_MISSING);
	GList *found = search(&call, SECRET_SEARCH_LOAD_SECRETS);
	int32_t result = call.error ? KK_FAILED : found ? KK_LOCKED : KK_NOTHING;
	guint64 newest = 0;
	for (GList *each = found; each; each = each->next) {
		SecretValue *value = secret_item_get_secret(each->data);
		if (!value) continue;
		if (result != KK_DONE || secret_item_get_modified(each->data) > newest) {
			gsize size;
			const char *text = secret_value_get(value, &size);
			hold(text, size);
			newest = secret_item_get_modified(each->data);
			result = KK_DONE;
		}
		secret_value_unref(value);
	}
	g_list_free_full(found, g_object_unref);
	*len = held_len;
	return end(&call, result);
}

int32_t kk_names(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, uint64_t *len) {
	hold(NULL, 0);
	*len = 0;
	Call call;
	if (!begin(&call, kind, kind_len, owner, owner_len, NULL, 0)) return end(&call, KK_MISSING);
	GList *found = search(&call, SECRET_SEARCH_NONE);
	GString *names = g_string_new(NULL);
	for (GList *each = found; each; each = each->next) {
		GHashTable *attributes = secret_item_get_attributes(each->data);
		const char *name = g_hash_table_lookup(attributes, "name");
		if (name && *name && !secret_item_get_locked(each->data)) g_string_append_printf(names, "%s%s", names->len ? "\n" : "", name);
		g_hash_table_unref(attributes);
	}
	g_list_free_full(found, g_object_unref);
	hold(names->str, names->len);
	g_string_free(names, TRUE);
	*len = held_len;
	return end(&call, call.error ? KK_FAILED : KK_DONE);
}

int32_t kk_keep(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, const uint8_t *name, size_t name_len,
	const uint8_t *label, size_t label_len, const uint8_t *secret, size_t secret_len) {
	// Storing in a closed keyring would make the system ask a person who may have said no already.
	int32_t place = kk_open(0);
	if (place != KK_DONE) return place;
	Call call;
	if (!begin(&call, kind, kind_len, owner, owner_len, name, name_len)) return end(&call, KK_MISSING);
	char *shown = g_strndup((const char *)label, label_len);
	SecretValue *value = secret_value_new((const char *)secret, secret_len, "text/plain");
	gboolean kept = secret_service_store_sync(call.service, &call.schema, call.attributes, SECRET_COLLECTION_DEFAULT, shown, value, stopper(), &call.error);
	secret_value_unref(value);
	g_free(shown);
	return end(&call, kept ? KK_DONE : call.error ? KK_FAILED : KK_LOCKED);
}

int32_t kk_remove(const uint8_t *kind, size_t kind_len, const uint8_t *owner, size_t owner_len, const uint8_t *name, size_t name_len) {
	Call call;
	if (!begin(&call, kind, kind_len, owner, owner_len, name, name_len)) return end(&call, KK_MISSING);
	GList *found = search(&call, SECRET_SEARCH_NONE);
	int32_t result = call.error ? KK_FAILED : found ? KK_DONE : KK_NOTHING;
	GList *locked = NULL;
	for (GList *each = found; each; each = each->next)
		if (secret_item_get_locked(each->data)) locked = g_list_prepend(locked, each->data);
	if (locked && secret_service_unlock_sync(call.service, locked, stopper(), NULL, &call.error) < (gint)g_list_length(locked)) result = KK_LOCKED;
	for (GList *each = found; result == KK_DONE && each; each = each->next)
		if (!secret_item_delete_sync(each->data, stopper(), &call.error)) result = KK_FAILED;
	g_list_free(locked);
	g_list_free_full(found, g_object_unref);
	return end(&call, result);
}
