// code_gtk.h over a GtkTextView, which shows long files without laying all of them out.
#include "code_gtk.h"
#include <stdio.h>
#include <string.h>

enum { PICK_MS = 120, SPACE_BEFORE = 8, SPACE_BEHIND = 12 };

typedef struct {
	GtkWidget *scroll, *text, *numbers;
	CodeColour colour;
	CodePicked picked;
	gpointer data;
	guint waiting;
	int first, last, lit;
} Code;

static const struct { char letter[2]; const char *colour; } tags[] = {
	{ "k", "codeKeyword" }, { "t", "codeText" }, { "n", "codeNumber" }, { "r", "codeRemark" }, { "f", "codeFunction" }, { "y", "codeType" },
};

static Code *of(GtkWidget *widget) { return g_object_get_data(G_OBJECT(widget), "code"); }

static GtkTextBuffer *buffer_of(Code *code) { return gtk_text_view_get_buffer(GTK_TEXT_VIEW(code->text)); }

// ---- The numbers beside the lines ----

typedef struct { GtkWidget parent; Code *code; } KwNumbers;
typedef struct { GtkWidgetClass parent; } KwNumbersClass;
G_DEFINE_TYPE(KwNumbers, kw_numbers, GTK_TYPE_WIDGET)

static PangoLayout *number(GtkWidget *widget, int line) {
	char text[16];
	snprintf(text, sizeof text, "%d", line);
	return gtk_widget_create_pango_layout(widget, text);
}

static void kw_numbers_measure(GtkWidget *widget, GtkOrientation way, int other, int *least, int *best, int *least_line, int *best_line) {
	Code *code = ((KwNumbers *)widget)->code;
	*least = *best = 0;
	if (way == GTK_ORIENTATION_VERTICAL || !code) return;
	// A little wider than needed for short files, so that the lines do not start at another place in every file.
	g_autoptr(PangoLayout) widest = number(widget, MAX(1000, gtk_text_buffer_get_line_count(buffer_of(code))));
	pango_layout_get_pixel_size(widest, best, NULL);
	*least = *best = *best + SPACE_BEFORE + SPACE_BEHIND;
}

static void kw_numbers_snapshot(GtkWidget *widget, GtkSnapshot *snapshot) {
	Code *code = ((KwNumbers *)widget)->code;
	if (!code) return;
	GtkTextView *view = GTK_TEXT_VIEW(code->text);
	GdkRectangle seen;
	gtk_text_view_get_visible_rect(view, &seen);
	GtkTextIter line;
	int top;
	gtk_text_view_get_line_at_y(view, &line, seen.y, &top);
	const GdkRGBA *faint = code->colour("inkFaint"), *strong = code->colour("ink");
	do {
		int y, height, x, wide, high;
		gtk_text_view_get_line_yrange(view, &line, &y, &height);
		if (y > seen.y + seen.height) break;
		int at = gtk_text_iter_get_line(&line) + 1;
		g_autoptr(PangoLayout) words = number(widget, at);
		pango_layout_get_pixel_size(words, &wide, &high);
		gtk_text_view_buffer_to_window_coords(view, GTK_TEXT_WINDOW_LEFT, 0, y, &x, &y);
		GdkRectangle place;
		gtk_text_view_get_iter_location(view, &line, &place);
		gtk_snapshot_save(snapshot);
		gtk_snapshot_translate(snapshot, &GRAPHENE_POINT_INIT(gtk_widget_get_width(widget) - SPACE_BEHIND - wide, y + (place.height - high) / 2.0));
		gtk_snapshot_append_layout(snapshot, words, at >= code->first && at <= code->last ? strong : faint);
		gtk_snapshot_restore(snapshot);
	} while (gtk_text_iter_forward_line(&line));
}

static void kw_numbers_class_init(KwNumbersClass *class) {
	GTK_WIDGET_CLASS(class)->measure = kw_numbers_measure;
	GTK_WIDGET_CLASS(class)->snapshot = kw_numbers_snapshot;
	gtk_widget_class_set_css_name(GTK_WIDGET_CLASS(class), "numbers");
	// A screen reader tells the line by itself.
	gtk_widget_class_set_accessible_role(GTK_WIDGET_CLASS(class), GTK_ACCESSIBLE_ROLE_PRESENTATION);
}

static void kw_numbers_init(KwNumbers *self) {}

// ---- The program ----

static gboolean on_waited(gpointer data) {
	Code *code = data;
	code->waiting = 0;
	GtkTextIter start, end;
	int first = 0, last = 0;
	if (gtk_text_buffer_get_selection_bounds(buffer_of(code), &start, &end)) {
		first = gtk_text_iter_get_line(&start) + 1;
		last = gtk_text_iter_get_line(&end) + (gtk_text_iter_starts_line(&end) ? 0 : 1);
	}
	code->picked(first, MAX(first, last), code->data);
	return G_SOURCE_REMOVE;
}

// While somebody is marking, every letter would be news.
static void on_marked(GtkTextBuffer *buffer, GtkTextIter *at, GtkTextMark *mark, gpointer data) {
	Code *code = data;
	if (mark != gtk_text_buffer_get_insert(buffer) && mark != gtk_text_buffer_get_selection_bound(buffer)) return;
	if (code->waiting) g_source_remove(code->waiting);
	code->waiting = g_timeout_add(PICK_MS, on_waited, code);
}

static void on_scrolled(GtkAdjustment *way, gpointer data) { gtk_widget_queue_draw(((Code *)data)->numbers); }

static void on_gone(gpointer data) {
	Code *code = data;
	if (code->waiting) g_source_remove(code->waiting);
	if (code->lit) g_source_remove(code->lit);
	g_free(code);
}

GtkWidget *code_new(CodeColour colour, CodePicked picked, gpointer data) {
	Code *code = g_new0(Code, 1);
	*code = (Code){ .scroll = gtk_scrolled_window_new(), .text = gtk_text_view_new(), .numbers = g_object_new(kw_numbers_get_type(), NULL), .colour = colour, .picked = picked, .data = data };
	((KwNumbers *)code->numbers)->code = code;
	GtkTextView *view = GTK_TEXT_VIEW(code->text);
	gtk_text_view_set_editable(view, FALSE);
	gtk_text_view_set_monospace(view, TRUE);
	gtk_text_view_set_accepts_tab(view, FALSE);
	gtk_text_view_set_gutter(view, GTK_TEXT_WINDOW_LEFT, code->numbers);
	gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(code->scroll), code->text);
	g_object_set_data_full(G_OBJECT(code->scroll), "code", code, on_gone);
	for (size_t i = 0; i < G_N_ELEMENTS(tags); i++) gtk_text_buffer_create_tag(buffer_of(code), tags[i].letter, NULL);
	gtk_text_buffer_create_tag(buffer_of(code), "lit", NULL);
	code_dress(code->scroll);
	g_signal_connect(buffer_of(code), "mark-set", G_CALLBACK(on_marked), code);
	g_signal_connect(gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(code->scroll)), "value-changed", G_CALLBACK(on_scrolled), code);
	return code->scroll;
}

GtkWidget *code_text(GtkWidget *widget) { return of(widget)->text; }

void code_dress(GtkWidget *widget) {
	Code *code = of(widget);
	GtkTextTagTable *table = gtk_text_buffer_get_tag_table(buffer_of(code));
	for (size_t i = 0; i < G_N_ELEMENTS(tags); i++) g_object_set(gtk_text_tag_table_lookup(table, tags[i].letter), "foreground-rgba", code->colour(tags[i].colour), NULL);
	g_object_set(gtk_text_tag_table_lookup(table, "lit"), "paragraph-background-rgba", code->colour("accentSurface"), NULL);
	gtk_widget_queue_draw(code->numbers);
}

void code_write(GtkWidget *widget, const char *text) {
	Code *code = of(widget);
	code->first = code->last = 0;
	g_signal_handlers_block_by_func(buffer_of(code), on_marked, code);
	gtk_text_buffer_set_text(buffer_of(code), text, -1);
	GtkTextIter start;
	gtk_text_buffer_get_start_iter(buffer_of(code), &start);
	gtk_text_buffer_place_cursor(buffer_of(code), &start);
	g_signal_handlers_unblock_by_func(buffer_of(code), on_marked, code);
	gtk_widget_queue_resize(code->numbers);
}

void code_mark(GtkWidget *widget, const char *marks) {
	Code *code = of(widget);
	GtkTextBuffer *buffer = buffer_of(code);
	GtkTextIter from, to;
	gtk_text_buffer_get_bounds(buffer, &from, &to);
	g_autofree char *text = gtk_text_buffer_get_text(buffer, &from, &to, TRUE);
	for (size_t i = 0; i < G_N_ELEMENTS(tags); i++) gtk_text_buffer_remove_tag_by_name(buffer, tags[i].letter, &from, &to);
	size_t len = strlen(text), at = 0, begins = 0;
	int line = 0;
	// The marks come in the order of their starts, so the text is walked through once.
	for (const char *next = marks; next && *next; next = strchr(next, '\n'), next = next ? next + 1 : NULL) {
		unsigned long start, size;
		char letters[16];
		if (sscanf(next, "%lu %lu %15s", &start, &size, letters) != 3 || start < at || start > len || size > len - start) continue;
		if ((text[start] & 0xC0) == 0x80 || (text[start + size] & 0xC0) == 0x80 || memchr(text + start, '\n', size)) continue;
		for (; at < start; at++) if (text[at] == '\n') line++, begins = at + 1;
		letters[1] = 0;
		if (!gtk_text_tag_table_lookup(gtk_text_buffer_get_tag_table(buffer), letters)) continue;
		gtk_text_buffer_get_iter_at_line_index(buffer, &from, line, start - begins);
		gtk_text_buffer_get_iter_at_line_index(buffer, &to, line, start + size - begins);
		gtk_text_buffer_apply_tag_by_name(buffer, letters, &from, &to);
	}
}

static gboolean on_lit(gpointer data) {
	Code *code = data;
	code->lit = 0;
	GtkTextIter line;
	gtk_text_buffer_get_iter_at_line(buffer_of(code), &line, code->first - 1);
	// Whoever marks lines with the keyboard starts here.
	g_signal_handlers_block_by_func(buffer_of(code), on_marked, code);
	gtk_text_buffer_place_cursor(buffer_of(code), &line);
	g_signal_handlers_unblock_by_func(buffer_of(code), on_marked, code);
	GtkTextMark *mark = gtk_text_buffer_create_mark(buffer_of(code), NULL, &line, TRUE);
	gtk_text_view_scroll_to_mark(GTK_TEXT_VIEW(code->text), mark, 0, TRUE, 0, .22);
	gtk_text_buffer_delete_mark(buffer_of(code), mark);
	return G_SOURCE_REMOVE;
}

void code_light(GtkWidget *widget, int first, int last) {
	Code *code = of(widget);
	GtkTextIter from, to;
	gtk_text_buffer_get_bounds(buffer_of(code), &from, &to);
	gtk_text_buffer_remove_tag_by_name(buffer_of(code), "lit", &from, &to);
	code->first = first;
	code->last = last;
	gtk_widget_queue_draw(code->numbers);
	if (first <= 0 || last < first) return;
	gtk_text_buffer_get_iter_at_line(buffer_of(code), &from, first - 1);
	gtk_text_buffer_get_iter_at_line(buffer_of(code), &to, last);
	if (last >= gtk_text_buffer_get_line_count(buffer_of(code))) gtk_text_buffer_get_end_iter(buffer_of(code), &to);
	gtk_text_buffer_apply_tag_by_name(buffer_of(code), "lit", &from, &to);
	// The lines have their places only after they were laid out once.
	if (!code->lit) code->lit = g_timeout_add(30, on_lit, code);
}
