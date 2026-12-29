// window.h for Linux, on GTK 3 and WebKitGTK 4.1.
#include "window.h"
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <string.h>
#include <webkit2/webkit2.h>

static const char HANDLER[] = "keating";
static const char WORLD[] = "keating";

typedef struct {
	int32_t kind;
	uint32_t flags;
	uint64_t id;
	GBytes *text;
} Event;

static GtkWidget *window;
static WebKitWebView *view;
static WebKitUserContentManager *content;
static char *rules_folder;
static char **keys;
static GQueue events = G_QUEUE_INIT;
static GBytes *current; // the text of the event fetched last
static GHashTable *questions; // id to the object that waits for the answer
static guint64 last_question;
static gint woken;
static const int endings[] = { SIGTERM, SIGINT, SIGHUP };
static guint watched[G_N_ELEMENTS(endings)];

static char *text_of(const uint8_t *bytes, size_t len) { return g_strndup((const char *)bytes, len); }

static void tell(int32_t kind, uint32_t flags, uint64_t id, GBytes *text) {
	Event *event = g_new(Event, 1);
	*event = (Event){ kind, flags, id, text };
	g_queue_push_tail(&events, event);
}

static void tell_text(int32_t kind, uint32_t flags, const char *text) {
	tell(kind, flags, 0, g_bytes_new(text ? text : "", text ? strlen(text) : 0));
}

static void ask(int32_t kind, uint32_t flags, gpointer waiting, const char *text) {
	guint64 id = ++last_question;
	g_hash_table_insert(questions, g_memdup2(&id, sizeof id), g_object_ref(waiting));
	tell(kind, flags, id, g_bytes_new(text ? text : "", text ? strlen(text) : 0));
}

static void on_message(WebKitUserContentManager *manager, WebKitJavascriptResult *result, gpointer data) {
	JSCValue *value = webkit_javascript_result_get_js_value(result);
	if (jsc_value_is_string(value)) tell(KW_MESSAGE, 0, 0, jsc_value_to_string_as_bytes(value));
}

static uint32_t cause(WebKitNavigationAction *action) {
	gboolean clicked = webkit_navigation_action_get_navigation_type(action) == WEBKIT_NAVIGATION_TYPE_LINK_CLICKED;
	return (clicked || webkit_navigation_action_is_user_gesture(action) ? KW_BY_PERSON : 0)
		| (webkit_navigation_action_is_redirect(action) ? KW_REDIRECTED : 0);
}

static const char *destination(WebKitNavigationAction *action) {
	return webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
}

static gboolean on_decide(WebKitWebView *from, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type, gpointer data) {
	// WebKit itself shows what it can show and saves what a server sends as an attachment.
	if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) return FALSE;
	WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(decision));
	if (type == WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) {
		tell_text(KW_POPUP, cause(action), destination(action));
		webkit_policy_decision_ignore(decision);
	} else ask(KW_VISIT, cause(action), decision, destination(action));
	return TRUE;
}

static GtkWidget *on_popup(WebKitWebView *from, WebKitNavigationAction *action, gpointer data) {
	tell_text(KW_POPUP, cause(action), destination(action));
	return NULL;
}

static void on_load(WebKitWebView *from, WebKitLoadEvent event, gpointer data) {
	if (event == WEBKIT_LOAD_COMMITTED) tell_text(KW_ARRIVED, 0, webkit_web_view_get_uri(from));
}

static gboolean on_failed(WebKitWebView *from, WebKitLoadEvent event, const char *address, GError *error, gpointer data) {
	gboolean stopped = g_error_matches(error, WEBKIT_NETWORK_ERROR, WEBKIT_NETWORK_ERROR_CANCELLED)
		|| g_error_matches(error, WEBKIT_POLICY_ERROR, WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE);
	tell_text(KW_FAILED, stopped ? KW_STOPPED : 0, address);
	return TRUE; // no error page of WebKit's own
}

static gboolean on_permission(WebKitWebView *from, WebKitPermissionRequest *request, gpointer data) {
	uint32_t wants = 0;
	if (WEBKIT_IS_USER_MEDIA_PERMISSION_REQUEST(request)) {
		WebKitUserMediaPermissionRequest *media = WEBKIT_USER_MEDIA_PERMISSION_REQUEST(request);
		if (webkit_user_media_permission_is_for_audio_device(media)) wants |= KW_MICROPHONE;
		if (webkit_user_media_permission_is_for_video_device(media)) wants |= KW_CAMERA;
		if (webkit_user_media_permission_is_for_display_device(media)) wants |= KW_SCREEN;
	}
	ask(KW_PERMISSION, wants ? wants : KW_OTHER, request, webkit_web_view_get_uri(from));
	return TRUE;
}

static void on_crash(WebKitWebView *from, WebKitWebProcessTerminationReason reason, gpointer data) {
	tell_text(KW_CRASHED, 0, NULL);
}

static gboolean on_where(WebKitDownload *download, const char *name, gpointer data) {
	ask(KW_SAVE, 0, download, name);
	return TRUE;
}

static void on_download(WebKitWebContext *context, WebKitDownload *download, gpointer data) {
	g_signal_connect(download, "decide-destination", G_CALLBACK(on_where), NULL);
}

// Leaves what helps with text, pictures and links. Going back, reloading and new windows are not for a menu here.
static gboolean on_menu(WebKitWebView *from, WebKitContextMenu *menu, GdkEvent *event, WebKitHitTestResult *hit, gpointer data) {
	GList *items = g_list_copy(webkit_context_menu_get_items(menu));
	for (GList *at = items; at; at = at->next) {
		switch (webkit_context_menu_item_get_stock_action(at->data)) {
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_LINK:
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_LINK_IN_NEW_WINDOW:
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_IMAGE_IN_NEW_WINDOW:
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_FRAME_IN_NEW_WINDOW:
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_VIDEO_IN_NEW_WINDOW:
		case WEBKIT_CONTEXT_MENU_ACTION_OPEN_AUDIO_IN_NEW_WINDOW:
		case WEBKIT_CONTEXT_MENU_ACTION_GO_BACK:
		case WEBKIT_CONTEXT_MENU_ACTION_GO_FORWARD:
		case WEBKIT_CONTEXT_MENU_ACTION_STOP:
		case WEBKIT_CONTEXT_MENU_ACTION_RELOAD:
		case WEBKIT_CONTEXT_MENU_ACTION_INSPECT_ELEMENT:
			webkit_context_menu_remove(menu, at->data);
			break;
		default:
			break;
		}
	}
	g_list_free(items);
	WebKitContextMenuItem *last = webkit_context_menu_last(menu);
	while (last && webkit_context_menu_item_is_separator(last)) {
		webkit_context_menu_remove(menu, last);
		last = webkit_context_menu_last(menu);
	}
	return webkit_context_menu_get_n_items(menu) == 0;
}

static gboolean on_key(GtkWidget *from, GdkEventKey *event, gpointer data) {
	if (!keys) return FALSE;
	guint32 letter = gdk_keyval_to_unicode(event->keyval);
	GString *name = g_string_new(NULL);
	if (event->state & GDK_CONTROL_MASK) g_string_append(name, "Ctrl+");
	if (event->state & GDK_MOD1_MASK) g_string_append(name, "Alt+");
	if ((event->state & GDK_SHIFT_MASK) && (!letter || g_unichar_isalpha(letter))) g_string_append(name, "Shift+");
	if (letter > ' ') g_string_append_unichar(name, g_unichar_toupper(letter));
	else g_string_append(name, gdk_keyval_name(event->keyval) ? gdk_keyval_name(event->keyval) : "");
	gboolean ours = g_strv_contains((const char *const *)keys, name->str);
	if (ours) tell_text(KW_KEY, 0, name->str);
	g_string_free(name, TRUE);
	return ours;
}

static gboolean on_close(GtkWidget *from, GdkEvent *event, gpointer data) {
	tell_text(KW_CLOSE, 0, NULL);
	return TRUE; // it stays until the program says otherwise
}

static gboolean on_ending(gpointer data) {
	tell_text(KW_CLOSE, 0, NULL);
	return G_SOURCE_CONTINUE;
}

int32_t kw_open(const uint8_t *id, size_t id_len, const uint8_t *title, size_t title_len,
	const uint8_t *data, size_t data_len, const uint8_t *cache, size_t cache_len, int32_t width, int32_t height) {
	g_autofree char *name = text_of(id, id_len);
	g_autofree char *shown = text_of(title, title_len);
	g_autofree char *data_folder = text_of(data, data_len);
	g_autofree char *cache_folder = text_of(cache, cache_len);
	g_set_prgname(name);
	g_set_application_name(shown);
	if (!gtk_init_check(NULL, NULL)) return 1;
	questions = g_hash_table_new_full(g_int64_hash, g_int64_equal, g_free, g_object_unref);
	rules_folder = g_build_filename(cache_folder, "rules", NULL);

	g_autoptr(WebKitWebsiteDataManager) storage = webkit_website_data_manager_new(
		"base-data-directory", data_folder, "base-cache-directory", cache_folder, NULL);
	g_autoptr(WebKitWebContext) context = webkit_web_context_new_with_website_data_manager(storage);
	webkit_web_context_set_cache_model(context, WEBKIT_CACHE_MODEL_DOCUMENT_BROWSER);
	webkit_web_context_set_sandbox_enabled(context, TRUE); // the page's process sees no files of the person
	webkit_web_context_set_spell_checking_enabled(context, TRUE);
	g_signal_connect(context, "download-started", G_CALLBACK(on_download), NULL);

	content = webkit_user_content_manager_new();
	g_signal_connect(content, "script-message-received::keating", G_CALLBACK(on_message), NULL);
	webkit_user_content_manager_register_script_message_handler_in_world(content, HANDLER, WORLD);

	g_autoptr(WebKitSettings) settings = webkit_settings_new_with_settings(
		"enable-media-stream", TRUE,
		"enable-webrtc", TRUE,
		"media-playback-requires-user-gesture", FALSE,
		// Otherwise a window that opens after an answer from the network is dropped without a word.
		"javascript-can-open-windows-automatically", TRUE,
		"enable-developer-extras", FALSE, NULL);
	view = g_object_new(WEBKIT_TYPE_WEB_VIEW, "web-context", context, "user-content-manager", content, "settings", settings, NULL);
	g_signal_connect(view, "decide-policy", G_CALLBACK(on_decide), NULL);
	g_signal_connect(view, "create", G_CALLBACK(on_popup), NULL);
	g_signal_connect(view, "load-changed", G_CALLBACK(on_load), NULL);
	g_signal_connect(view, "load-failed", G_CALLBACK(on_failed), NULL);
	g_signal_connect(view, "permission-request", G_CALLBACK(on_permission), NULL);
	g_signal_connect(view, "web-process-terminated", G_CALLBACK(on_crash), NULL);
	g_signal_connect(view, "context-menu", G_CALLBACK(on_menu), NULL);

	window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
	gtk_window_set_title(GTK_WINDOW(window), shown);
	gtk_window_set_icon_name(GTK_WINDOW(window), name);
	gtk_window_set_default_size(GTK_WINDOW(window), width, height);
	g_signal_connect(window, "delete-event", G_CALLBACK(on_close), NULL);
	g_signal_connect(window, "key-press-event", G_CALLBACK(on_key), NULL);
	gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
	gtk_widget_show_all(window);
	gtk_widget_grab_focus(GTK_WIDGET(view));
	for (guint i = 0; i < G_N_ELEMENTS(endings); i++) watched[i] = g_unix_signal_add(endings[i], on_ending, NULL);
	return 0;
}

void kw_hide(void) { gtk_widget_hide(window); }

static void drop(gpointer event) {
	g_bytes_unref(((Event *)event)->text);
	g_free(event);
}

void kw_close(void) {
	if (!window) return;
	for (guint i = 0; i < G_N_ELEMENTS(watched); i++) g_source_remove(watched[i]);
	g_hash_table_remove_all(questions);
	gtk_widget_destroy(window);
	window = NULL;
	view = NULL;
	g_clear_object(&content);
	while (g_main_context_iteration(NULL, FALSE)) { }
	g_queue_clear_full(&events, drop);
	g_clear_pointer(&questions, g_hash_table_unref);
	g_clear_pointer(&current, g_bytes_unref);
	g_clear_pointer(&keys, g_strfreev);
	g_clear_pointer(&rules_folder, g_free);
}

static gboolean on_time(gpointer up) {
	*(gboolean *)up = TRUE;
	return G_SOURCE_REMOVE;
}

int32_t kw_next(int32_t timeout_ms, uint64_t *id, uint32_t *flags, uint64_t *len) {
	gboolean up = FALSE;
	guint timer = timeout_ms < 0 ? 0 : g_timeout_add((guint)timeout_ms, on_time, &up);
	while (g_queue_is_empty(&events) && !g_atomic_int_get(&woken) && !up) g_main_context_iteration(NULL, TRUE);
	if (timer && !up) g_source_remove(timer);
	*id = 0;
	*flags = 0;
	*len = 0;
	if (g_atomic_int_compare_and_exchange(&woken, 1, 0)) return KW_WOKEN;
	g_autofree Event *event = g_queue_pop_head(&events);
	if (!event) return KW_NOTHING;
	g_clear_pointer(&current, g_bytes_unref);
	current = event->text;
	*id = event->id;
	*flags = event->flags;
	*len = g_bytes_get_size(current);
	return event->kind;
}

uint64_t kw_text(uint8_t *out, size_t cap) {
	if (!current) return 0;
	gsize size;
	const void *bytes = g_bytes_get_data(current, &size);
	if (size > cap) size = cap;
	if (size) memcpy(out, bytes, size);
	return size;
}

void kw_wake(void) {
	g_atomic_int_set(&woken, 1);
	g_main_context_wakeup(NULL);
}

static void on_place(GtkNativeDialog *dialog, int response, gpointer waiting) {
	g_autoptr(WebKitDownload) download = waiting;
	if (response == GTK_RESPONSE_ACCEPT) {
		g_autofree char *uri = gtk_file_chooser_get_uri(GTK_FILE_CHOOSER(dialog));
		webkit_download_set_allow_overwrite(download, TRUE); // the dialog has asked
		webkit_download_set_destination(download, uri);
	} else webkit_download_cancel(download);
	g_object_unref(dialog);
}

static void choose_place(WebKitDownload *download) {
	WebKitURIResponse *response = webkit_download_get_response(download);
	const char *suggested = response ? webkit_uri_response_get_suggested_filename(response) : NULL;
	g_autofree char *name = g_path_get_basename(suggested && *suggested ? suggested : "download");
	GtkFileChooserNative *dialog = gtk_file_chooser_native_new(NULL, GTK_WINDOW(window), GTK_FILE_CHOOSER_ACTION_SAVE, NULL, NULL);
	const char *folder = g_get_user_special_dir(G_USER_DIRECTORY_DOWNLOAD);
	if (folder) gtk_file_chooser_set_current_folder(GTK_FILE_CHOOSER(dialog), folder);
	gtk_file_chooser_set_current_name(GTK_FILE_CHOOSER(dialog), name);
	gtk_file_chooser_set_do_overwrite_confirmation(GTK_FILE_CHOOSER(dialog), TRUE);
	gtk_native_dialog_set_modal(GTK_NATIVE_DIALOG(dialog), TRUE);
	g_signal_connect(dialog, "response", G_CALLBACK(on_place), g_object_ref(download));
	gtk_native_dialog_show(GTK_NATIVE_DIALOG(dialog));
}

void kw_answer(uint64_t id, int32_t yes) {
	GObject *waiting = questions ? g_hash_table_lookup(questions, &id) : NULL;
	if (!waiting) return;
	if (WEBKIT_IS_POLICY_DECISION(waiting)) {
		if (yes) webkit_policy_decision_use(WEBKIT_POLICY_DECISION(waiting));
		else webkit_policy_decision_ignore(WEBKIT_POLICY_DECISION(waiting));
	} else if (WEBKIT_IS_PERMISSION_REQUEST(waiting)) {
		if (yes) webkit_permission_request_allow(WEBKIT_PERMISSION_REQUEST(waiting));
		else webkit_permission_request_deny(WEBKIT_PERMISSION_REQUEST(waiting));
	} else if (yes) choose_place(WEBKIT_DOWNLOAD(waiting));
	else webkit_download_cancel(WEBKIT_DOWNLOAD(waiting));
	g_hash_table_remove(questions, &id);
}

void kw_script(const uint8_t *script, size_t len, int32_t apart) {
	g_autofree char *source = text_of(script, len);
	WebKitUserScript *added = apart
		? webkit_user_script_new_for_world(source, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, WORLD, NULL, NULL)
		: webkit_user_script_new(source, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL);
	webkit_user_content_manager_add_script(content, added);
	webkit_user_script_unref(added);
}

typedef struct {
	gboolean done;
	WebKitUserContentFilter *filter;
} Compiled;

static void on_compiled(GObject *store, GAsyncResult *result, gpointer to) {
	Compiled *compiled = to;
	compiled->filter = webkit_user_content_filter_store_save_finish(WEBKIT_USER_CONTENT_FILTER_STORE(store), result, NULL);
	compiled->done = TRUE;
}

int32_t kw_rules(const uint8_t *rules, size_t len) {
	g_autoptr(WebKitUserContentFilterStore) store = webkit_user_content_filter_store_new(rules_folder);
	g_autoptr(GBytes) source = g_bytes_new(rules, len);
	Compiled compiled = { 0 };
	webkit_user_content_filter_store_save(store, "keating", source, NULL, on_compiled, &compiled);
	while (!compiled.done) g_main_context_iteration(NULL, TRUE);
	if (!compiled.filter) return 1;
	webkit_user_content_manager_remove_all_filters(content);
	webkit_user_content_manager_add_filter(content, compiled.filter);
	webkit_user_content_filter_unref(compiled.filter);
	return 0;
}

void kw_keys(const uint8_t *names, size_t len) {
	g_autofree char *lines = text_of(names, len);
	g_strfreev(keys);
	keys = g_strsplit(lines, "\n", -1);
}

void kw_go(const uint8_t *address, size_t len) {
	g_autofree char *uri = text_of(address, len);
	webkit_web_view_load_uri(view, uri);
}

void kw_page(const uint8_t *html, size_t len) {
	g_autofree char *text = text_of(html, len);
	webkit_web_view_load_html(view, text, NULL);
}

void kw_reload(void) { webkit_web_view_reload(view); }

void kw_call(const uint8_t *name, size_t name_len, const uint8_t *text, size_t text_len) {
	g_autofree char *function = text_of(name, name_len);
	g_autofree char *argument = text_of(text, text_len);
	GVariantDict arguments;
	g_variant_dict_init(&arguments, NULL);
	g_variant_dict_insert(&arguments, "name", "s", function);
	g_variant_dict_insert(&arguments, "text", "s", argument);
	webkit_web_view_call_async_javascript_function(view, "window[name]?.(text)", -1, g_variant_dict_end(&arguments), NULL, NULL, NULL, NULL, NULL);
}

void kw_zoom(int32_t percent) { webkit_web_view_set_zoom_level(view, percent / 100.0); }

void kw_full_screen(int32_t on) {
	if (on) gtk_window_fullscreen(GTK_WINDOW(window));
	else gtk_window_unfullscreen(GTK_WINDOW(window));
}

void kw_raise(void) {
	gtk_window_deiconify(GTK_WINDOW(window));
	gtk_window_present_with_time(GTK_WINDOW(window), (guint32)(g_get_monotonic_time() / 1000));
}

int32_t kw_size(int32_t *width, int32_t *height) {
	gtk_window_get_size(GTK_WINDOW(window), width, height);
	return gtk_window_is_maximized(GTK_WINDOW(window)) ? 1 : 0;
}

void kw_fill(void) { gtk_window_maximize(GTK_WINDOW(window)); }
