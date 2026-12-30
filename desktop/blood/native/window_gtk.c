// window.h for Linux, on GTK 4.
#include "code_gtk.h"
#include "window.h"
#include <fontconfig/fontconfig.h>
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <math.h>
#include <string.h>

static const char look[] = {
#embed "look.css"
	, 0
};

typedef struct {
	int32_t kind;
	uint32_t part;
	double number;
	GBytes *text;
} Event;

typedef struct {
	uint32_t id;
	int32_t kind;
	GtkWidget *widget; // what stands in its place
	GtkWidget *inside; // what holds its parts, its words or what is drawn
	GtkWidget *hint;   // what an empty editor says
	gboolean loose;    // made, and not placed yet
	char *words, *marks, *shapes;
	double least, most, step, value;
	int columns, x, y;
	gboolean chosen, stays, at_end, sends, listens;
} Part;

static GtkWindow *window;
static GtkCssProvider *sheet, *colours;
static GHashTable *parts;     // number to Part
static GHashTable *colour_of; // name to GdkRGBA
static char *code_ground;
static char **keys;
static guint held; // the key that is down
static gboolean homeless; // the part that had the keyboard was dropped
static GQueue events = G_QUEUE_INIT;
static GBytes *current; // the text of the event fetched last
static gint woken;
static const int endings[] = { SIGTERM, SIGINT, SIGHUP };
static guint watched[G_N_ELEMENTS(endings)];
static GDBusConnection *bus;
static guint settings_watch;

static char *text_of(const uint8_t *bytes, size_t len) { return g_strndup((const char *)bytes, len); }

static void drop_event(gpointer event) {
	if (((Event *)event)->text) g_bytes_unref(((Event *)event)->text);
	g_free(event);
}

static void tell(int32_t kind, uint32_t part, double number, const char *text) {
	// Only what a field says last counts.
	Event *last = g_queue_peek_tail(&events);
	if (last && (kind == KW_CHANGED || kind == KW_MOVED) && last->kind == kind && last->part == part) drop_event(g_queue_pop_tail(&events));
	Event *event = g_new(Event, 1);
	*event = (Event){ kind, part, number, text ? g_bytes_new(text, strlen(text)) : NULL };
	g_queue_push_tail(&events, event);
}

static Part *part_of(uint32_t id) { return parts ? g_hash_table_lookup(parts, GUINT_TO_POINTER(id)) : NULL; }

static const GdkRGBA *colour(const char *name) {
	static const GdkRGBA black = { 0, 0, 0, 1 };
	const GdkRGBA *found = colour_of ? g_hash_table_lookup(colour_of, name) : NULL;
	return found ? found : &black;
}

// ---- A widget that only holds others ----

typedef struct { GtkWidget parent; } KwBox;
typedef struct { GtkWidgetClass parent; } KwBoxClass;
G_DEFINE_TYPE(KwBox, kw_box, GTK_TYPE_WIDGET)

static void let_children_go(GtkWidget *widget) {
	GtkWidget *child;
	while ((child = gtk_widget_get_first_child(widget))) gtk_widget_unparent(child);
}

static void kw_box_dispose(GObject *object) {
	let_children_go(GTK_WIDGET(object));
	G_OBJECT_CLASS(kw_box_parent_class)->dispose(object);
}

// Only a part that is told to grow does, not the ones around it.
static void grow_by_itself(GtkWidget *widget, gboolean *across, gboolean *down) { *across = *down = FALSE; }

static void kw_box_class_init(KwBoxClass *class) {
	G_OBJECT_CLASS(class)->dispose = kw_box_dispose;
	GTK_WIDGET_CLASS(class)->compute_expand = grow_by_itself;
	gtk_widget_class_set_css_name(GTK_WIDGET_CLASS(class), "box");
}

static void kw_box_init(KwBox *self) {}

static GtkWidget *new_box(GtkLayoutManager *layout) { return g_object_new(kw_box_get_type(), "layout-manager", layout, NULL); }

// ---- What everything stands in ----

// Letters reach a little over the place that GTK reckons for them, so specks stay behind when words go. An unseen
// colour that is another one after every change makes GTK draw the whole window again.

typedef struct { KwBox parent; } KwRoot;
typedef struct { KwBoxClass parent; } KwRootClass;
G_DEFINE_TYPE(KwRoot, kw_root, kw_box_get_type())
static gboolean stale, turn;

static void draw_all(void) {
	stale = TRUE;
	Part *root = part_of(0);
	if (root) gtk_widget_queue_draw(root->widget);
}

static void kw_root_snapshot(GtkWidget *widget, GtkSnapshot *snapshot) {
	if (stale) turn = !turn;
	stale = FALSE;
	gtk_snapshot_append_color(snapshot, &(GdkRGBA){ turn, turn, turn, 0 }, &GRAPHENE_RECT_INIT(0, 0, gtk_widget_get_width(widget), gtk_widget_get_height(widget)));
	GTK_WIDGET_CLASS(kw_root_parent_class)->snapshot(widget, snapshot);
}

static void kw_root_class_init(KwRootClass *class) { GTK_WIDGET_CLASS(class)->snapshot = kw_root_snapshot; }

static void kw_root_init(KwRoot *self) {}

static GtkSizeRequestMode height_for_width(GtkLayoutManager *layout, GtkWidget *widget) { return GTK_SIZE_REQUEST_HEIGHT_FOR_WIDTH; }

static GskTransform *moved(double x, double y) { return gsk_transform_translate(NULL, &GRAPHENE_POINT_INIT(x, y)); }

// ---- One part in the middle, never wider than told ----

typedef struct { GtkLayoutManager parent; int widest; } KwMiddle;
typedef struct { GtkLayoutManagerClass parent; } KwMiddleClass;
G_DEFINE_TYPE(KwMiddle, kw_middle, GTK_TYPE_LAYOUT_MANAGER)

static int middle_width(KwMiddle *self, GtkWidget *child, int width) {
	int least;
	gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &least, NULL, NULL, NULL);
	return MIN(width, MAX(least, self->widest));
}

static void kw_middle_measure(GtkLayoutManager *layout, GtkWidget *widget, GtkOrientation way, int other, int *least, int *best, int *least_line, int *best_line) {
	GtkWidget *child = gtk_widget_get_first_child(widget);
	*least = *best = 0;
	if (!child) return;
	if (way == GTK_ORIENTATION_VERTICAL && other >= 0) other = middle_width((KwMiddle *)layout, child, other);
	gtk_widget_measure(child, way, other, least, best, NULL, NULL);
	if (way == GTK_ORIENTATION_HORIZONTAL) *best = MAX(*least, MIN(*best, ((KwMiddle *)layout)->widest));
}

static void kw_middle_allocate(GtkLayoutManager *layout, GtkWidget *widget, int width, int height, int line) {
	GtkWidget *child = gtk_widget_get_first_child(widget);
	if (!child) return;
	int own = middle_width((KwMiddle *)layout, child, width);
	gtk_widget_allocate(child, own, height, line, moved((width - own) / 2, 0));
}

static void kw_middle_class_init(KwMiddleClass *class) {
	GtkLayoutManagerClass *layout = GTK_LAYOUT_MANAGER_CLASS(class);
	layout->get_request_mode = height_for_width;
	layout->measure = kw_middle_measure;
	layout->allocate = kw_middle_allocate;
}

static void kw_middle_init(KwMiddle *self) { self->widest = 720; }

// ---- A row that starts new lines ----

typedef struct { GtkLayoutManager parent; int across, down, columns; } KwWrap;
typedef struct { GtkLayoutManagerClass parent; } KwWrapClass;
G_DEFINE_TYPE(KwWrap, kw_wrap, GTK_TYPE_LAYOUT_MANAGER)

typedef struct { GtkWidget *child; int x, y, width, line; } Standing;

// How wide all children are in a wrap with columns: as many stand side by side as have room.
static int column_width(KwWrap *self, GtkWidget *widget, int width) {
	int widest = 1;
	for (GtkWidget *child = gtk_widget_get_first_child(widget); child; child = gtk_widget_get_next_sibling(child)) {
		int least;
		if (!gtk_widget_should_layout(child)) continue;
		gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &least, NULL, NULL, NULL);
		widest = MAX(widest, least);
	}
	int fitting = CLAMP((width + self->across) / (widest + self->across), 1, self->columns);
	return (width - (fitting - 1) * self->across) / fitting;
}

// Finds the place of every child and the height of every line, and returns the height of all of them.
static int wrap_lines(KwWrap *self, GtkWidget *widget, int width, GArray *places, GArray *heights) {
	int x = 0, y = 0, tall = 0, column = self->columns ? column_width(self, widget, width) : 0;
	for (GtkWidget *child = gtk_widget_get_first_child(widget); child; child = gtk_widget_get_next_sibling(child)) {
		if (!gtk_widget_should_layout(child)) continue;
		int least, best, high;
		gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &least, &best, NULL, NULL);
		int own = column ? column : MAX(least, MIN(best, width));
		gtk_widget_measure(child, GTK_ORIENTATION_VERTICAL, own, NULL, &high, NULL, NULL);
		if (x > 0 && x + own > width) {
			g_array_append_val(heights, tall);
			y += tall + self->down;
			x = tall = 0;
		}
		Standing at = { child, x, y, own, heights->len };
		g_array_append_val(places, at);
		x += own + self->across;
		tall = MAX(tall, high);
	}
	g_array_append_val(heights, tall);
	return y + tall;
}

static void kw_wrap_measure(GtkLayoutManager *layout, GtkWidget *widget, GtkOrientation way, int other, int *least, int *best, int *least_line, int *best_line) {
	*least = *best = 0;
	for (GtkWidget *child = gtk_widget_get_first_child(widget); child; child = gtk_widget_get_next_sibling(child)) {
		int child_least, child_best;
		if (!gtk_widget_should_layout(child)) continue;
		gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &child_least, &child_best, NULL, NULL);
		*least = MAX(*least, child_least);
		*best += child_best + (*best ? ((KwWrap *)layout)->across : 0);
	}
	if (way == GTK_ORIENTATION_HORIZONTAL) return;
	g_autoptr(GArray) places = g_array_new(FALSE, FALSE, sizeof(Standing));
	g_autoptr(GArray) heights = g_array_new(FALSE, FALSE, sizeof(int));
	*least = *best = wrap_lines((KwWrap *)layout, widget, other >= 0 ? other : *best, places, heights);
}

static void kw_wrap_allocate(GtkLayoutManager *layout, GtkWidget *widget, int width, int height, int line) {
	g_autoptr(GArray) places = g_array_new(FALSE, FALSE, sizeof(Standing));
	g_autoptr(GArray) heights = g_array_new(FALSE, FALSE, sizeof(int));
	wrap_lines((KwWrap *)layout, widget, width, places, heights);
	for (guint i = 0; i < places->len; i++) {
		Standing *at = &g_array_index(places, Standing, i);
		gtk_widget_allocate(at->child, at->width, g_array_index(heights, int, at->line), -1, moved(at->x, at->y));
	}
}

static void kw_wrap_class_init(KwWrapClass *class) {
	GtkLayoutManagerClass *layout = GTK_LAYOUT_MANAGER_CLASS(class);
	layout->get_request_mode = height_for_width;
	layout->measure = kw_wrap_measure;
	layout->allocate = kw_wrap_allocate;
}

static void kw_wrap_init(KwWrap *self) { self->across = self->down = 6; }

// ---- One part as wide as it likes to be ----

// Inside of a sideways scroll there is no width to fit in. Without this, words would be measured at their narrowest
// and ask for the height that belongs to that.

typedef struct { GtkLayoutManager parent; } KwLoose;
typedef struct { GtkLayoutManagerClass parent; } KwLooseClass;
G_DEFINE_TYPE(KwLoose, kw_loose, GTK_TYPE_LAYOUT_MANAGER)

static void kw_loose_measure(GtkLayoutManager *layout, GtkWidget *widget, GtkOrientation way, int other, int *least, int *best, int *least_line, int *best_line) {
	GtkWidget *child = gtk_widget_get_first_child(widget);
	*least = *best = 0;
	if (!child) return;
	int width;
	gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, NULL, &width, NULL, NULL);
	if (way == GTK_ORIENTATION_HORIZONTAL) *least = *best = width;
	else gtk_widget_measure(child, way, MAX(width, other), least, best, NULL, NULL);
}

static void kw_loose_allocate(GtkLayoutManager *layout, GtkWidget *widget, int width, int height, int line) {
	GtkWidget *child = gtk_widget_get_first_child(widget);
	if (child) gtk_widget_allocate(child, width, height, line, NULL);
}

static void kw_loose_class_init(KwLooseClass *class) {
	GTK_LAYOUT_MANAGER_CLASS(class)->get_request_mode = height_for_width;
	GTK_LAYOUT_MANAGER_CLASS(class)->measure = kw_loose_measure;
	GTK_LAYOUT_MANAGER_CLASS(class)->allocate = kw_loose_allocate;
}

static void kw_loose_init(KwLoose *self) {}

// ---- Drawings ----

// What KW_SHAPES says is in window.h.
typedef struct { GtkWidget parent; Part *part; } KwDrawing;
typedef struct { GtkWidgetClass parent; } KwDrawingClass;
G_DEFINE_TYPE(KwDrawing, kw_drawing, GTK_TYPE_WIDGET)

// A part that was given a width does not get wider for its words: they break into lines.
static void best_size(GtkWidget *child, int *width, int *height) {
	int least, own;
	gtk_widget_get_size_request(child, &own, NULL);
	gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &least, width, NULL, NULL);
	if (own > 0) *width = least;
	gtk_widget_measure(child, GTK_ORIENTATION_VERTICAL, *width, NULL, height, NULL, NULL);
}

static void kw_drawing_measure(GtkWidget *widget, GtkOrientation way, int other, int *least, int *best, int *least_line, int *best_line) {
	Part *own = ((KwDrawing *)widget)->part;
	int width = 0, height = 0;
	double wanted, tall;
	if (own && own->kind != KW_ICON && own->shapes && sscanf(own->shapes, "size %lf %lf", &wanted, &tall) == 2) width = ceil(wanted), height = ceil(tall);
	for (GtkWidget *child = gtk_widget_get_first_child(widget); child; child = gtk_widget_get_next_sibling(child)) {
		Part *part = g_object_get_data(G_OBJECT(child), "part");
		int wide, high;
		best_size(child, &wide, &high);
		width = MAX(width, part->x + wide);
		height = MAX(height, part->y + high);
	}
	*least = *best = way == GTK_ORIENTATION_HORIZONTAL ? width : height;
}

static void kw_drawing_size_allocate(GtkWidget *widget, int width, int height, int line) {
	for (GtkWidget *child = gtk_widget_get_first_child(widget); child; child = gtk_widget_get_next_sibling(child)) {
		Part *part = g_object_get_data(G_OBJECT(child), "part");
		int wide, high;
		best_size(child, &wide, &high);
		gtk_widget_allocate(child, wide, high, -1, moved(part->x, part->y));
	}
}

static void draw_path(GtkSnapshot *snapshot, const char *text, const GdkRGBA *with, double thickness, gboolean dashes) {
	g_autoptr(GskPath) path = gsk_path_parse(text);
	if (!path) return;
	if (thickness <= 0) {
		gtk_snapshot_append_fill(snapshot, path, GSK_FILL_RULE_EVEN_ODD, with);
		return;
	}
	g_autoptr(GskStroke) stroke = gsk_stroke_new(thickness);
	const float gaps[] = { 4, 5 };
	if (dashes) gsk_stroke_set_dash(stroke, gaps, 2);
	gtk_snapshot_append_stroke(snapshot, path, stroke, with);
}

// `side` is where x stands in the words. Without one, y is the line they stand on.
static void draw_words(GtkWidget *widget, GtkSnapshot *snapshot, const char *text, const GdkRGBA *with, double size, double x, double y, const char *side) {
	g_autoptr(PangoLayout) layout = gtk_widget_create_pango_layout(widget, text);
	PangoFontDescription *font = pango_font_description_copy(pango_context_get_font_description(pango_layout_get_context(layout)));
	pango_font_description_set_absolute_size(font, size * PANGO_SCALE);
	pango_layout_set_font_description(layout, font);
	pango_font_description_free(font);
	int width, height;
	pango_layout_get_pixel_size(layout, &width, &height);
	if (side && g_str_equal(side, "middle")) x -= width / 2.0;
	if (side && g_str_equal(side, "end")) x -= width;
	gtk_snapshot_save(snapshot);
	gtk_snapshot_translate(snapshot, &GRAPHENE_POINT_INIT(x, side ? y - height / 2.0 : y - pango_layout_get_baseline(layout) / (double)PANGO_SCALE));
	gtk_snapshot_append_layout(snapshot, layout, with);
	gtk_snapshot_restore(snapshot);
}

static void draw_glyph(GtkWidget *widget, GtkSnapshot *snapshot, const char *face, const GdkRGBA *with, double size, double x, double y, unsigned number) {
	PangoFontDescription *wanted = pango_font_description_new();
	pango_font_description_set_family(wanted, face);
	pango_font_description_set_absolute_size(wanted, size * PANGO_SCALE);
	g_autoptr(PangoFont) font = pango_context_load_font(gtk_widget_get_pango_context(widget), wanted);
	pango_font_description_free(wanted);
	if (!font) return;
	PangoGlyphString *one = pango_glyph_string_new();
	pango_glyph_string_set_size(one, 1);
	one->glyphs[0] = (PangoGlyphInfo){ .glyph = number, .attr.is_cluster_start = 1 };
	g_autoptr(GskRenderNode) node = gsk_text_node_new(font, one, with, &GRAPHENE_POINT_INIT(x, y));
	pango_glyph_string_free(one);
	if (node) gtk_snapshot_append_node(snapshot, node);
}

static void draw_shape(GtkWidget *widget, GtkSnapshot *snapshot, const char *line, const char **face) {
	char name[32], side[8];
	unsigned number;
	double thickness, size, x, y;
	int rest = 0;
	if (sscanf(line, "fill %31s %n", name, &rest) == 1 && rest) draw_path(snapshot, line + rest, colour(name), 0, FALSE);
	else if (sscanf(line, "line %31s %lf %n", name, &thickness, &rest) == 2 && rest) draw_path(snapshot, line + rest, colour(name), thickness, FALSE);
	else if (sscanf(line, "dashes %31s %lf %n", name, &thickness, &rest) == 2 && rest) draw_path(snapshot, line + rest, colour(name), thickness, TRUE);
	else if (sscanf(line, "words %31s %lf %lf %lf %7s %n", name, &size, &x, &y, side, &rest) == 5 && rest)
		draw_words(widget, snapshot, line + rest, colour(name), size, x, y, side);
	else if (sscanf(line, "base %31s %lf %lf %lf %n", name, &size, &x, &y, &rest) == 4 && rest) draw_words(widget, snapshot, line + rest, colour(name), size, x, y, NULL);
	else if (sscanf(line, "glyph %31s %lf %lf %lf %u", name, &size, &x, &y, &number) == 5) draw_glyph(widget, snapshot, *face, colour(name), size, x, y, number);
	else if (g_str_has_prefix(line, "face ")) *face = line + 5;
}

static void kw_drawing_snapshot(GtkWidget *widget, GtkSnapshot *snapshot) {
	Part *part = ((KwDrawing *)widget)->part;
	if (part && part->shapes && part->kind == KW_ICON) {
		GdkRGBA own;
		gtk_widget_get_color(widget, &own);
		double width = gtk_widget_get_width(widget), height = gtk_widget_get_height(widget), size = MIN(width, height);
		gtk_snapshot_save(snapshot);
		gtk_snapshot_translate(snapshot, &GRAPHENE_POINT_INIT((width - size) / 2, (height - size) / 2));
		gtk_snapshot_scale(snapshot, size / 24, size / 24);
		g_auto(GStrv) lines = g_strsplit(part->shapes, "\n", -1);
		// A small icon needs a stronger line to look the same.
		for (char **line = lines; *line; line++) draw_path(snapshot, **line == '=' ? *line + 1 : *line, &own, **line == '=' ? 0 : size <= 13 ? 2.1 : size <= 16 ? 1.9 : 1.8, FALSE);
		gtk_snapshot_restore(snapshot);
	} else if (part && part->shapes) {
		g_auto(GStrv) lines = g_strsplit(part->shapes, "\n", -1);
		const char *face = "sans";
		for (char **line = lines; *line; line++) draw_shape(widget, snapshot, *line, &face);
	}
	GTK_WIDGET_CLASS(kw_drawing_parent_class)->snapshot(widget, snapshot);
}

static void kw_drawing_dispose(GObject *object) {
	let_children_go(GTK_WIDGET(object));
	G_OBJECT_CLASS(kw_drawing_parent_class)->dispose(object);
}

static void kw_drawing_class_init(KwDrawingClass *class) {
	G_OBJECT_CLASS(class)->dispose = kw_drawing_dispose;
	GTK_WIDGET_CLASS(class)->measure = kw_drawing_measure;
	GTK_WIDGET_CLASS(class)->size_allocate = kw_drawing_size_allocate;
	GTK_WIDGET_CLASS(class)->snapshot = kw_drawing_snapshot;
	GTK_WIDGET_CLASS(class)->compute_expand = grow_by_itself;
	gtk_widget_class_set_css_name(GTK_WIDGET_CLASS(class), "drawing");
}

static void kw_drawing_init(KwDrawing *self) {}

// ---- Words with marks ----

static const struct { char letter; const char *colour; } code_colours[] = {
	{ 'k', "codeKeyword" }, { 't', "codeText" }, { 'n', "codeNumber" }, { 'r', "codeRemark" }, { 'f', "codeFunction" }, { 'y', "codeType" },
};

static void open_mark(GString *out, char letter) {
	if (letter == 'b') g_string_append(out, "<span weight=\"600\">");
	else if (letter == 'i') g_string_append(out, "<i>");
	else if (letter == 's') g_string_append(out, "<s>");
	else if (letter == 'u') g_string_append(out, "<u>");
	else if (letter == 'c') g_string_append_printf(out, "<span font_family=\"JetBrains Mono, monospace\" size=\"92%%\" background=\"%s\">", code_ground ? code_ground : "#ffffff");
	else for (guint i = 0; i < G_N_ELEMENTS(code_colours); i++) {
		if (code_colours[i].letter != letter) continue;
		const GdkRGBA *with = colour(code_colours[i].colour);
		g_string_append_printf(out, "<span foreground=\"#%02x%02x%02x\">", (int)round(with->red * 255), (int)round(with->green * 255), (int)round(with->blue * 255));
	}
}

static void close_mark(GString *out, char letter) {
	if (letter == 'i' || letter == 's' || letter == 'u') g_string_append_printf(out, "</%c>", letter);
	else if (letter && strchr("bcktnrfy", letter)) g_string_append(out, "</span>");
}

static void write_plain(GString *out, const char *from, size_t len) {
	g_autofree char *safe = g_markup_escape_text(from, len);
	g_string_append(out, safe);
}

static void write_words(Part *part) {
	const char *words = part->words ? part->words : "";
	if (!part->marks || !*part->marks) {
		gtk_label_set_text(GTK_LABEL(part->inside), words);
		return;
	}
	size_t len = strlen(words), at = 0;
	g_autoptr(GString) out = g_string_new(NULL);
	g_auto(GStrv) lines = g_strsplit(part->marks, "\n", -1);
	for (char **line = lines; *line; line++) {
		unsigned long start, size;
		char letters[16];
		int rest = 0;
		if (sscanf(*line, "%lu %lu %15s %n", &start, &size, letters, &rest) < 3) continue;
		if (start < at || start > len || size > len - start) continue;
		if ((words[start] & 0xC0) == 0x80 || (words[start + size] & 0xC0) == 0x80) continue;
		write_plain(out, words + at, start - at);
		gboolean link = strchr(letters, 'l') && rest && (*line)[rest];
		if (link) {
			g_autofree char *address = g_markup_escape_text(*line + rest, -1);
			g_string_append_printf(out, "<a href=\"%s\">", address);
		}
		for (char *letter = letters; *letter; letter++) open_mark(out, *letter);
		write_plain(out, words + start, size);
		for (char *letter = letters + strlen(letters); letter > letters; letter--) close_mark(out, letter[-1]);
		if (link) g_string_append(out, "</a>");
		at = start + size;
	}
	write_plain(out, words + at, len - at);
	gtk_label_set_markup(GTK_LABEL(part->inside), out->str);
}

static gboolean on_link(GtkLabel *label, const char *address, gpointer data) {
	tell(KW_LINK, ((Part *)data)->id, 0, address);
	return TRUE;
}

// ---- What a person does ----

static void on_pressed(GtkButton *button, gpointer data) { tell(KW_PRESSED, ((Part *)data)->id, 0, NULL); }

static void on_field(GtkEditable *field, gpointer data) { tell(KW_CHANGED, ((Part *)data)->id, 0, gtk_editable_get_text(field)); }

static void on_field_sent(GtkEntry *entry, gpointer data) { tell(KW_SENT, ((Part *)data)->id, 0, NULL); }

static char *editor_text(Part *part) {
	GtkTextBuffer *buffer = gtk_text_view_get_buffer(GTK_TEXT_VIEW(part->inside));
	GtkTextIter start, end;
	gtk_text_buffer_get_bounds(buffer, &start, &end);
	return gtk_text_buffer_get_text(buffer, &start, &end, FALSE);
}

static void on_editor(GtkTextBuffer *buffer, gpointer data) {
	Part *part = data;
	g_autofree char *text = editor_text(part);
	gtk_widget_set_visible(part->hint, !*text);
	tell(KW_CHANGED, part->id, 0, text);
}

static gboolean is_enter(guint key) { return key == GDK_KEY_Return || key == GDK_KEY_KP_Enter || key == GDK_KEY_ISO_Enter; }

static gboolean on_enter(GtkEventControllerKey *from, guint key, guint code, GdkModifierType state, gpointer data) {
	Part *part = data;
	if (!part->sends || (state & (GDK_SHIFT_MASK | GDK_CONTROL_MASK | GDK_ALT_MASK))) return FALSE;
	if (!is_enter(key)) return FALSE;
	// An input method that is composing gets the key first.
	if (gtk_text_view_im_context_filter_keypress(GTK_TEXT_VIEW(part->inside), gtk_event_controller_get_current_event(GTK_EVENT_CONTROLLER(from)))) return TRUE;
	tell(KW_SENT, part->id, 0, NULL);
	return TRUE;
}

static void on_picked(int first, int last, gpointer data) {
	g_autofree char *lines = g_strdup_printf("%d %d", first, last);
	tell(KW_PICKED, ((Part *)data)->id, 0, lines);
}

static void on_chosen(GObject *from, GAsyncResult *result, gpointer data) {
	g_autoptr(GFile) folder = gtk_file_dialog_select_folder_finish(GTK_FILE_DIALOG(from), result, NULL);
	g_autofree char *path = folder ? g_file_get_path(folder) : NULL;
	tell(KW_CHOSE, 0, 0, path ? path : "");
}

void kw_choose(void) {
	g_autoptr(GtkFileDialog) dialog = gtk_file_dialog_new();
	gtk_file_dialog_select_folder(dialog, window, NULL, on_chosen, NULL);
}

static void on_moved(GtkRange *range, gpointer data) { tell(KW_MOVED, ((Part *)data)->id, gtk_range_get_value(range), NULL); }

// The part that KW_LISTENS for a key pressed where the focus is, unless something there takes the key for itself.
static Part *listener(guint key) {
	GtkWidget *at = gtk_window_get_focus(window);
	if (!at || GTK_IS_EDITABLE(at) || GTK_IS_TEXT_VIEW(at) || GTK_IS_RANGE(at)) return NULL;
	Part *own = g_object_get_data(G_OBJECT(at), "part");
	if (own && own->kind == KW_BUTTON && is_enter(key)) return NULL;
	for (; at; at = gtk_widget_get_parent(at)) {
		Part *part = g_object_get_data(G_OBJECT(at), "part");
		if (part && part->listens) return part;
	}
	return NULL;
}

static gboolean on_key(GtkEventControllerKey *from, guint key, guint code, GdkModifierType state, gpointer data) {
	if (!keys) return FALSE;
	guint32 letter = gdk_keyval_to_unicode(key);
	g_autoptr(GString) name = g_string_new(NULL);
	if (state & GDK_CONTROL_MASK) g_string_append(name, "Ctrl+");
	if (state & GDK_ALT_MASK) g_string_append(name, "Alt+");
	if ((state & GDK_SHIFT_MASK) && (!letter || g_unichar_isalpha(letter))) g_string_append(name, "Shift+");
	if (is_enter(key)) g_string_append(name, "Return");
	else if (letter > ' ') g_string_append_unichar(name, g_unichar_toupper(letter));
	else g_string_append(name, gdk_keyval_name(key) ? gdk_keyval_name(key) : "");
	gboolean again = held == code;
	held = code;
	if (g_strv_contains((const char *const *)keys, name->str)) {
		tell(KW_KEY, 0, 0, name->str);
		return TRUE;
	}
	g_string_prepend_c(name, '?');
	Part *part = g_strv_contains((const char *const *)keys, name->str) ? listener(key) : NULL;
	// Somebody who holds Enter down does not mean to go through everything.
	if (part && !again) tell(KW_KEY, part->id, 0, name->str + 1);
	return part != NULL;
}

static void on_key_up(GtkEventControllerKey *from, guint key, guint code, GdkModifierType state, gpointer data) {
	if (held == code) held = 0;
}

static gboolean on_close(GtkWindow *from, gpointer data) {
	tell(KW_CLOSE, 0, 0, NULL);
	return TRUE; // it stays until the program says otherwise
}

static gboolean on_ending(gpointer data) {
	tell(KW_CLOSE, 0, 0, NULL);
	return G_SOURCE_CONTINUE;
}

static void on_scrolled(GtkAdjustment *way, gpointer data) {
	((Part *)data)->at_end = gtk_adjustment_get_value(way) + gtk_adjustment_get_page_size(way) >= gtk_adjustment_get_upper(way) - 24;
}

static gboolean on_settled(GtkWidget *widget, GdkFrameClock *clock, gpointer data) {
	gtk_widget_queue_allocate(gtk_widget_get_first_child(widget));
	return G_SOURCE_REMOVE;
}

static void on_longer(GtkAdjustment *way, gpointer data) {
	Part *part = data;
	if (!part->stays || !part->at_end) return;
	gtk_adjustment_set_value(way, gtk_adjustment_get_upper(way) - gtk_adjustment_get_page_size(way));
	// The words were given their place just before, and stay there until somebody asks again.
	gtk_widget_add_tick_callback(part->widget, on_settled, NULL, NULL);
}

// ---- Light or dark ----

static void say_theme(GVariant *value) {
	GVariant *inner = g_variant_ref(value);
	while (g_variant_is_of_type(inner, G_VARIANT_TYPE_VARIANT)) {
		GVariant *next = g_variant_get_variant(inner);
		g_variant_unref(inner);
		inner = next;
	}
	if (g_variant_is_of_type(inner, G_VARIANT_TYPE_UINT32)) tell(KW_THEME, 0, g_variant_get_uint32(inner) == 1, NULL);
	g_variant_unref(inner);
}

static void on_setting(GDBusConnection *from, const char *sender, const char *path, const char *interface, const char *signal, GVariant *of, gpointer data) {
	const char *space, *name;
	g_autoptr(GVariant) value = NULL;
	if (!g_variant_is_of_type(of, G_VARIANT_TYPE("(ssv)"))) return;
	g_variant_get(of, "(&s&sv)", &space, &name, &value);
	if (g_str_equal(space, "org.freedesktop.appearance") && g_str_equal(name, "color-scheme")) say_theme(value);
}

static void on_scheme(GObject *from, GAsyncResult *result, gpointer data) {
	g_autoptr(GVariant) answer = g_dbus_connection_call_finish(G_DBUS_CONNECTION(from), result, NULL);
	if (!answer || !window) return;
	g_autoptr(GVariant) value = g_variant_get_child_value(answer, 0);
	say_theme(value);
}

static void watch_theme(void) {
	static const char name[] = "org.freedesktop.portal.Desktop", path[] = "/org/freedesktop/portal/desktop", settings[] = "org.freedesktop.portal.Settings";
	bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
	if (!bus) return;
	settings_watch = g_dbus_connection_signal_subscribe(bus, name, settings, "SettingChanged", path, "org.freedesktop.appearance", G_DBUS_SIGNAL_FLAGS_NONE, on_setting, NULL, NULL);
	g_dbus_connection_call(bus, name, path, settings, "Read", g_variant_new("(ss)", "org.freedesktop.appearance", "color-scheme"), G_VARIANT_TYPE("(v)"),
		G_DBUS_CALL_FLAGS_NONE, 5000, NULL, on_scheme, NULL);
}

// ---- The window ----

static void end_part(gpointer data) {
	Part *part = data;
	if (parts && part_of(part->id) == part) g_hash_table_remove(parts, GUINT_TO_POINTER(part->id));
	g_free(part->words);
	g_free(part->marks);
	g_free(part->shapes);
	g_free(part);
}

static void keep_part(Part *part) {
	g_object_set_data_full(G_OBJECT(part->widget), "part", part, end_part);
	g_hash_table_insert(parts, GUINT_TO_POINTER(part->id), part);
}

void kw_font(const uint8_t *path, size_t len) {
	g_autofree char *file = text_of(path, len);
	FcConfigAppFontAddFile(NULL, (const FcChar8 *)file);
}

int32_t kw_open(const uint8_t *id, size_t id_len, const uint8_t *title, size_t title_len, int32_t width, int32_t height) {
	g_autofree char *name = text_of(id, id_len);
	g_autofree char *words = text_of(title, title_len);
	g_set_prgname(name);
	if (!gtk_init_check()) return 1;
	g_object_set(gtk_settings_get_default(), "gtk-label-select-on-focus", FALSE, NULL);
	parts = g_hash_table_new(NULL, NULL);
	sheet = gtk_css_provider_new();
	gtk_css_provider_load_from_string(sheet, look);
	gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(sheet), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
	window = GTK_WINDOW(gtk_window_new());
	gtk_window_set_title(window, words);
	gtk_window_set_icon_name(window, name);
	gtk_window_set_default_size(window, width, height);
	Part *root = g_new0(Part, 1);
	root->widget = root->inside = g_object_new(kw_root_get_type(), "layout-manager", gtk_bin_layout_new(), NULL);
	gtk_window_set_child(window, root->widget);
	keep_part(root);
	GtkEventController *ear = gtk_event_controller_key_new();
	gtk_event_controller_set_propagation_phase(ear, GTK_PHASE_CAPTURE);
	g_signal_connect(ear, "key-pressed", G_CALLBACK(on_key), NULL);
	g_signal_connect(ear, "key-released", G_CALLBACK(on_key_up), NULL);
	gtk_widget_add_controller(GTK_WIDGET(window), ear);
	g_signal_connect(window, "close-request", G_CALLBACK(on_close), NULL);
	for (guint i = 0; i < G_N_ELEMENTS(endings); i++) watched[i] = g_unix_signal_add(endings[i], on_ending, NULL);
	watch_theme();
	gtk_window_present(window);
	return 0;
}

void kw_title(const uint8_t *title, size_t len) {
	g_autofree char *words = text_of(title, len);
	gtk_window_set_title(window, words);
}

void kw_hide(void) { gtk_widget_set_visible(GTK_WIDGET(window), FALSE); }

void kw_close(void) {
	if (!window) return;
	for (guint i = 0; i < G_N_ELEMENTS(watched); i++) g_source_remove(watched[i]);
	if (settings_watch) g_dbus_connection_signal_unsubscribe(bus, settings_watch);
	g_clear_object(&bus);
	GtkWindow *old = window;
	window = NULL;
	gtk_window_destroy(old);
	while (g_main_context_iteration(NULL, FALSE)) {}
	g_clear_pointer(&parts, g_hash_table_unref);
	g_clear_object(&sheet);
	g_clear_object(&colours);
	g_queue_clear_full(&events, drop_event);
	g_clear_pointer(&current, g_bytes_unref);
}

void kw_raise(void) { gtk_window_present(window); }

void kw_full_screen(int32_t on) {
	if (on) gtk_window_fullscreen(window);
	else gtk_window_unfullscreen(window);
}

int32_t kw_size(int32_t *width, int32_t *height) {
	gtk_window_get_default_size(window, width, height);
	return gtk_window_is_maximized(window) || gtk_window_is_fullscreen(window);
}

void kw_fill(void) { gtk_window_maximize(window); }

void kw_colours(const uint8_t *text, size_t len, int32_t dark) {
	g_autofree char *all = text_of(text, len);
	g_auto(GStrv) lines = g_strsplit(all, "\n", -1);
	g_clear_pointer(&colour_of, g_hash_table_unref);
	colour_of = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
	g_autoptr(GString) css = g_string_new(":root{");
	for (char **line = lines; *line; line++) {
		char *value = strchr(*line, ' ');
		GdkRGBA parsed;
		if (!value) continue;
		*value++ = 0;
		if (!gdk_rgba_parse(&parsed, value)) continue;
		g_string_append_printf(css, "--%s:%s;", *line, value);
		if (g_str_equal(*line, "codeGround")) {
			g_free(code_ground);
			code_ground = g_strndup(value, 7);
		}
		g_hash_table_insert(colour_of, g_strdup(*line), g_memdup2(&parsed, sizeof parsed));
	}
	g_string_append(css, "}");
	if (!colours) {
		colours = gtk_css_provider_new();
		gtk_style_context_add_provider_for_display(gdk_display_get_default(), GTK_STYLE_PROVIDER(colours), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
	}
	gtk_css_provider_load_from_string(colours, css->str);
	g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme", dark != 0, NULL);
	GHashTableIter each;
	Part *part;
	g_hash_table_iter_init(&each, parts);
	while (g_hash_table_iter_next(&each, NULL, (gpointer *)&part)) {
		if (part->kind == KW_TEXT && part->marks) write_words(part);
		if (part->kind == KW_CANVAS || part->kind == KW_PICTURE) gtk_widget_queue_draw(part->inside);
		if (part->kind == KW_CODE) code_dress(part->widget);
	}
}

void kw_keys(const uint8_t *names, size_t len) {
	g_autofree char *lines = text_of(names, len);
	g_strfreev(keys);
	keys = g_strsplit(lines, "\n", -1);
}

void kw_copy(const uint8_t *text, size_t len) {
	g_autofree char *words = text_of(text, len);
	gdk_clipboard_set_text(gtk_widget_get_clipboard(GTK_WIDGET(window)), words);
}

void kw_announce(const uint8_t *text, size_t len) {
	g_autofree char *words = text_of(text, len);
	gtk_accessible_announce(GTK_ACCESSIBLE(window), words, GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_MEDIUM);
}

// ---- Events ----

static gboolean on_time(gpointer passed) {
	*(gboolean *)passed = TRUE;
	return G_SOURCE_REMOVE;
}

int32_t kw_next(int32_t timeout_ms, uint32_t *part, double *number, uint64_t *len) {
	homeless = FALSE;
	gboolean passed = timeout_ms == 0;
	guint timer = timeout_ms > 0 ? g_timeout_add(timeout_ms, on_time, &passed) : 0;
	g_clear_pointer(&current, g_bytes_unref);
	*part = 0;
	*number = 0;
	*len = 0;
	int32_t kind = KW_NOTHING;
	// The window is drawn even when the program keeps asking.
	while (g_main_context_iteration(NULL, FALSE) && g_queue_is_empty(&events)) {}
	for (;;) {
		Event *event = g_queue_pop_head(&events);
		if (event) {
			kind = event->kind;
			*part = event->part;
			*number = event->number;
			current = event->text;
			*len = current ? g_bytes_get_size(current) : 0;
			g_free(event);
			break;
		}
		if (g_atomic_int_compare_and_exchange(&woken, 1, 0)) {
			kind = KW_WOKEN;
			break;
		}
		if (passed) break;
		g_main_context_iteration(NULL, TRUE);
	}
	if (timer && !passed) g_source_remove(timer);
	draw_all();
	return kind;
}

uint64_t kw_text(uint8_t *out, size_t cap) {
	if (!current) return 0;
	gsize len;
	const void *bytes = g_bytes_get_data(current, &len);
	len = MIN(len, cap);
	if (len) memcpy(out, bytes, len);
	return len;
}

void kw_wake(void) {
	g_atomic_int_set(&woken, 1);
	g_main_context_wakeup(NULL);
}

// ---- Parts ----

static GtkWidget *new_button(Part *part, GtkAccessibleRole role) {
	GtkWidget *button = g_object_new(GTK_TYPE_BUTTON, "accessible-role", role, NULL);
	part->inside = new_box(gtk_bin_layout_new());
	gtk_button_set_child(GTK_BUTTON(button), part->inside);
	g_signal_connect(button, "clicked", G_CALLBACK(on_pressed), part);
	return button;
}

static GtkWidget *new_scroll(Part *part, gboolean down) {
	GtkWidget *scroll = gtk_scrolled_window_new();
	part->inside = new_box(down ? gtk_bin_layout_new() : g_object_new(kw_loose_get_type(), NULL));
	gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroll), down ? GTK_POLICY_NEVER : GTK_POLICY_AUTOMATIC, down ? GTK_POLICY_AUTOMATIC : GTK_POLICY_NEVER);
	gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), part->inside);
	if (down) {
		GtkAdjustment *way = gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(scroll));
		part->at_end = TRUE;
		g_signal_connect(way, "value-changed", G_CALLBACK(on_scrolled), part);
		g_signal_connect(way, "changed", G_CALLBACK(on_longer), part);
	} else gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(scroll), TRUE);
	return scroll;
}

static GtkWidget *new_editor(Part *part) {
	GtkWidget *pile = new_box(gtk_bin_layout_new());
	GtkWidget *scroll = gtk_scrolled_window_new();
	part->inside = gtk_text_view_new();
	gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(part->inside), GTK_WRAP_WORD_CHAR);
	gtk_text_view_set_accepts_tab(GTK_TEXT_VIEW(part->inside), FALSE);
	gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
	gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(scroll), TRUE);
	gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), part->inside);
	part->hint = gtk_label_new(NULL);
	gtk_label_set_xalign(GTK_LABEL(part->hint), 0);
	gtk_label_set_ellipsize(GTK_LABEL(part->hint), PANGO_ELLIPSIZE_END);
	gtk_widget_set_valign(part->hint, GTK_ALIGN_START);
	gtk_widget_set_can_target(part->hint, FALSE);
	gtk_widget_add_css_class(part->hint, "hint");
	gtk_widget_set_parent(scroll, pile);
	gtk_widget_set_parent(part->hint, pile);
	g_signal_connect(gtk_text_view_get_buffer(GTK_TEXT_VIEW(part->inside)), "changed", G_CALLBACK(on_editor), part);
	GtkEventController *listener = gtk_event_controller_key_new();
	gtk_event_controller_set_propagation_phase(listener, GTK_PHASE_CAPTURE);
	g_signal_connect(listener, "key-pressed", G_CALLBACK(on_enter), part);
	gtk_widget_add_controller(part->inside, listener);
	return pile;
}

static GtkWidget *new_text(Part *part) {
	GtkWidget *label = gtk_label_new(NULL);
	gtk_label_set_xalign(GTK_LABEL(label), 0);
	gtk_label_set_wrap(GTK_LABEL(label), TRUE);
	gtk_label_set_wrap_mode(GTK_LABEL(label), PANGO_WRAP_WORD_CHAR);
	g_signal_connect(label, "activate-link", G_CALLBACK(on_link), part);
	return label;
}

static GtkWidget *new_field(Part *part, gboolean secret) {
	GtkWidget *field = gtk_entry_new();
	if (secret) {
		gtk_entry_set_visibility(GTK_ENTRY(field), FALSE);
		gtk_entry_set_input_purpose(GTK_ENTRY(field), GTK_INPUT_PURPOSE_PASSWORD);
	}
	g_signal_connect(field, "changed", G_CALLBACK(on_field), part);
	g_signal_connect(field, "activate", G_CALLBACK(on_field_sent), part);
	return field;
}

static GtkWidget *new_slider(Part *part) {
	GtkWidget *slider = gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, 0, 100, 1);
	part->most = 100;
	part->step = 1;
	gtk_scale_set_draw_value(GTK_SCALE(slider), FALSE);
	g_signal_connect(slider, "value-changed", G_CALLBACK(on_moved), part);
	return slider;
}

static GtkWidget *new_busy(void) {
	static const char *const names[] = { "first", "second", "third" };
	GtkWidget *row = new_box(gtk_box_layout_new(GTK_ORIENTATION_HORIZONTAL));
	for (guint i = 0; i < G_N_ELEMENTS(names); i++) {
		GtkWidget *dot = new_box(NULL);
		gtk_widget_add_css_class(dot, names[i]);
		gtk_widget_set_parent(dot, row);
	}
	return row;
}

static GtkWidget *new_drawing(Part *part) {
	KwDrawing *drawing = g_object_new(kw_drawing_get_type(), "accessible-role",
		part->kind == KW_ICON ? GTK_ACCESSIBLE_ROLE_PRESENTATION : part->kind == KW_PICTURE ? GTK_ACCESSIBLE_ROLE_IMG : GTK_ACCESSIBLE_ROLE_GROUP, NULL);
	drawing->part = part;
	return GTK_WIDGET(drawing);
}

static GtkWidget *new_widget(Part *part) {
	switch (part->kind) {
	case KW_ROW: return new_box(gtk_box_layout_new(GTK_ORIENTATION_HORIZONTAL));
	case KW_WRAP: return new_box(g_object_new(kw_wrap_get_type(), NULL));
	case KW_PILE: return new_box(gtk_bin_layout_new());
	case KW_TABLE: return new_box(gtk_grid_layout_new());
	case KW_MIDDLE: return new_box(g_object_new(kw_middle_get_type(), NULL));
	case KW_SCROLL: return new_scroll(part, TRUE);
	case KW_SIDEWAYS: return new_scroll(part, FALSE);
	case KW_TEXT: return new_text(part);
	case KW_BUTTON: return new_button(part, GTK_ACCESSIBLE_ROLE_BUTTON);
	case KW_RADIO: return new_button(part, GTK_ACCESSIBLE_ROLE_RADIO);
	case KW_CHECK: return new_button(part, GTK_ACCESSIBLE_ROLE_CHECKBOX);
	case KW_FIELD: return new_field(part, FALSE);
	case KW_SECRET: return new_field(part, TRUE);
	case KW_EDITOR: return new_editor(part);
	case KW_SLIDER: return new_slider(part);
	case KW_ICON:
	case KW_CANVAS:
	case KW_PICTURE: return new_drawing(part);
	case KW_BUSY: return new_busy();
	case KW_METER: return gtk_progress_bar_new();
	case KW_CODE: {
		GtkWidget *code = code_new(colour, on_picked, part);
		part->inside = code_text(code);
		return code;
	}
	default: return new_box(gtk_box_layout_new(GTK_ORIENTATION_VERTICAL));
	}
}

// The names a part has by its kind, so that the style sheet can speak of it.
static const char *own_name(Part *part) {
	if (part->kind == KW_EDITOR) return "editor";
	if (part->kind == KW_BUSY) return "busy";
	if (part->kind == KW_CODE) return "program";
	return NULL;
}

static void set_look(Part *part, const char *text) {
	g_auto(GStrv) names = g_strsplit(text, " ", -1);
	g_autoptr(GPtrArray) all = g_ptr_array_new();
	for (char **name = names; *name; name++) if (**name) g_ptr_array_add(all, *name);
	if (own_name(part)) g_ptr_array_add(all, (gpointer)own_name(part));
	if (part->chosen) g_ptr_array_add(all, "chosen");
	g_ptr_array_add(all, NULL);
	gtk_widget_set_css_classes(part->widget, (const char **)all->pdata);
}

void kw_make(uint32_t id, int32_t kind) {
	Part *part = g_new0(Part, 1);
	part->id = id;
	part->kind = kind;
	part->widget = new_widget(part);
	if (!part->inside) part->inside = part->widget;
	part->loose = TRUE;
	g_object_ref_sink(part->widget);
	keep_part(part);
	set_look(part, "");
}

static void set_cells(Part *table) {
	GtkLayoutManager *layout = gtk_widget_get_layout_manager(table->inside);
	int at = 0;
	for (GtkWidget *child = gtk_widget_get_first_child(table->inside); child; child = gtk_widget_get_next_sibling(child), at++) {
		GtkGridLayoutChild *place = GTK_GRID_LAYOUT_CHILD(gtk_layout_manager_get_layout_child(layout, child));
		gtk_grid_layout_child_set_column(place, at % MAX(table->columns, 1));
		gtk_grid_layout_child_set_row(place, at / MAX(table->columns, 1));
	}
}

void kw_place(uint32_t id, uint32_t into, uint32_t after) {
	Part *part = part_of(id), *holder = part_of(into), *before = after ? part_of(after) : NULL;
	if (!part || !holder || part == holder) return;
	GtkWidget *old = gtk_widget_get_parent(part->widget);
	g_object_ref(part->widget);
	if (old && old != holder->inside) gtk_widget_unparent(part->widget);
	gtk_widget_insert_after(part->widget, holder->inside, before ? before->widget : NULL);
	if (part->loose) {
		part->loose = FALSE;
		g_object_unref(part->widget);
	}
	g_object_unref(part->widget);
	if (holder->kind == KW_TABLE) set_cells(holder);
}

void kw_drop(uint32_t id) {
	Part *part = part_of(id);
	if (!part || !id) return;
	// GTK gives the keyboard to whatever is near, so this has to be asked before.
	GtkWidget *at = gtk_window_get_focus(window);
	if (at && (at == part->widget || gtk_widget_is_ancestor(at, part->widget))) homeless = TRUE;
	if (part->loose) g_object_unref(part->widget);
	else gtk_widget_unparent(part->widget);
}

static void set_words(Part *part, const char *text) {
	if (part->kind == KW_TEXT) {
		g_free(part->words);
		part->words = g_strdup(text);
		write_words(part);
	} else if (part->kind == KW_FIELD || part->kind == KW_SECRET) {
		if (g_str_equal(gtk_editable_get_text(GTK_EDITABLE(part->inside)), text)) return;
		g_signal_handlers_block_by_func(part->inside, on_field, part);
		gtk_editable_set_text(GTK_EDITABLE(part->inside), text);
		gtk_editable_set_position(GTK_EDITABLE(part->inside), -1);
		g_signal_handlers_unblock_by_func(part->inside, on_field, part);
	} else if (part->kind == KW_EDITOR) {
		g_autofree char *now = editor_text(part);
		if (g_str_equal(now, text)) return;
		GtkTextBuffer *buffer = gtk_text_view_get_buffer(GTK_TEXT_VIEW(part->inside));
		g_signal_handlers_block_by_func(buffer, on_editor, part);
		gtk_text_buffer_set_text(buffer, text, -1);
		gtk_widget_set_visible(part->hint, !*text);
		g_signal_handlers_unblock_by_func(buffer, on_editor, part);
	} else if (part->kind == KW_CODE) code_write(part->widget, text);
}

static void set_hint(Part *part, const char *text) {
	if (part->kind == KW_FIELD || part->kind == KW_SECRET) gtk_entry_set_placeholder_text(GTK_ENTRY(part->inside), text);
	else if (part->kind == KW_EDITOR) gtk_label_set_text(GTK_LABEL(part->hint), text);
	else gtk_widget_set_tooltip_text(part->widget, *text ? text : NULL);
}

static void set_name(Part *part, const char *text) {
	GtkWidget *named = part->kind == KW_EDITOR || part->kind == KW_CODE ? part->inside : part->widget;
	if (part->kind <= KW_MIDDLE && !gtk_widget_get_realized(named)) g_object_set(named, "accessible-role", GTK_ACCESSIBLE_ROLE_GROUP, NULL);
	gtk_accessible_update_property(GTK_ACCESSIBLE(named), GTK_ACCESSIBLE_PROPERTY_LABEL, text, -1);
}

void kw_say(uint32_t id, int32_t what, const uint8_t *bytes, size_t len) {
	Part *part = part_of(id);
	if (!part) return;
	g_autofree char *text = text_of(bytes, len);
	switch (what) {
	case KW_WORDS: set_words(part, text); break;
	case KW_MARKS:
		g_free(part->marks);
		part->marks = g_strdup(text);
		if (part->kind == KW_TEXT) write_words(part);
		if (part->kind == KW_CODE) code_mark(part->widget, text);
		break;
	case KW_LOOK: set_look(part, text); break;
	case KW_NAME: set_name(part, text); break;
	case KW_HINT: set_hint(part, text); break;
	case KW_SHAPES:
		g_free(part->shapes);
		part->shapes = g_strdup(text);
		gtk_widget_queue_resize(part->inside);
		gtk_widget_queue_draw(part->inside);
		break;
	}
}

static GtkAlign side(int number) {
	static const GtkAlign sides[] = { GTK_ALIGN_FILL, GTK_ALIGN_START, GTK_ALIGN_CENTER, GTK_ALIGN_END };
	return sides[number & 3];
}

static void set_chosen(Part *part, gboolean on) {
	part->chosen = on;
	if (on) gtk_widget_add_css_class(part->widget, "chosen");
	else gtk_widget_remove_css_class(part->widget, "chosen");
	GtkAccessibleTristate state = on ? GTK_ACCESSIBLE_TRISTATE_TRUE : GTK_ACCESSIBLE_TRISTATE_FALSE;
	if (part->kind == KW_RADIO || part->kind == KW_CHECK) gtk_accessible_update_state(GTK_ACCESSIBLE(part->widget), GTK_ACCESSIBLE_STATE_CHECKED, state, -1);
	else if (part->kind == KW_BUTTON) gtk_accessible_update_state(GTK_ACCESSIBLE(part->widget), GTK_ACCESSIBLE_STATE_PRESSED, state, -1);
}

static void set_range(Part *part) {
	if (part->kind == KW_CODE) code_light(part->widget, part->least, part->most);
	if (part->kind != KW_SLIDER || part->step <= 0) return;
	g_signal_handlers_block_by_func(part->inside, on_moved, part);
	gtk_range_set_range(GTK_RANGE(part->inside), part->least, MAX(part->most, part->least + part->step));
	gtk_range_set_increments(GTK_RANGE(part->inside), part->step, part->step * 10);
	gtk_range_set_round_digits(GTK_RANGE(part->inside), part->step >= 1 ? 0 : MIN(6, (int)ceil(-log10(part->step))));
	g_signal_handlers_unblock_by_func(part->inside, on_moved, part);
}

static void set_meter(Part *part) {
	if (part->kind == KW_METER) gtk_progress_bar_set_fraction(GTK_PROGRESS_BAR(part->inside), part->most > 0 ? CLAMP(part->value / part->most, 0, 1) : 0);
}

static void set_value(Part *part, double number) {
	if (part->kind != KW_SLIDER || gtk_range_get_value(GTK_RANGE(part->inside)) == number) return;
	g_signal_handlers_block_by_func(part->inside, on_moved, part);
	gtk_range_set_value(GTK_RANGE(part->inside), number);
	g_signal_handlers_unblock_by_func(part->inside, on_moved, part);
}

static void set_space(Part *part) {
	if (part->kind == KW_WRAP) {
		KwWrap *wrap = (KwWrap *)gtk_widget_get_layout_manager(part->inside);
		wrap->across = part->x;
		wrap->down = part->y;
		wrap->columns = part->columns;
	}
	gtk_widget_queue_resize(part->widget);
}

static void set_least_size(Part *part, int width, int height) {
	int old_width, old_height;
	gtk_widget_get_size_request(part->widget, &old_width, &old_height);
	gtk_widget_set_size_request(part->widget, width < 0 ? old_width : width ? width : -1, height < 0 ? old_height : height ? height : -1);
}

// How words break. `lines` is 0 for as many as they need.
static void set_lines(GtkLabel *label, int lines, gboolean whole, gboolean grows) {
	gtk_label_set_ellipsize(label, lines && !whole ? PANGO_ELLIPSIZE_END : PANGO_ELLIPSIZE_NONE);
	gtk_label_set_lines(label, lines ? lines : -1);
	gtk_label_set_wrap(label, lines != 1 && !whole);
	// A line that takes the width that is left must not ask for all the width it could use.
	gtk_label_set_max_width_chars(label, lines == 1 && !whole && grows ? 8 : -1);
}

static void set_text(Part *part, int32_t what, int number) {
	GtkLabel *label = GTK_LABEL(part->inside);
	if (what == KW_ACROSS) {
		gtk_label_set_xalign(label, number == KW_CENTRE ? 0.5 : number == KW_END ? 1 : 0);
		gtk_label_set_justify(label, number == KW_CENTRE ? GTK_JUSTIFY_CENTER : number == KW_END ? GTK_JUSTIFY_RIGHT : GTK_JUSTIFY_LEFT);
	} else if (what == KW_LEVEL) {
		if (!gtk_widget_get_realized(part->widget)) g_object_set(part->widget, "accessible-role", GTK_ACCESSIBLE_ROLE_HEADING, NULL);
		gtk_accessible_update_property(GTK_ACCESSIBLE(part->widget), GTK_ACCESSIBLE_PROPERTY_LEVEL, number, -1);
	} else if (what == KW_SELECTS) gtk_label_set_selectable(label, number);
	else if (what == KW_WIDEST) gtk_label_set_max_width_chars(label, number ? number : -1);
	else if (what == KW_LINES) set_lines(label, number, !gtk_label_get_wrap(label) && gtk_label_get_ellipsize(label) == PANGO_ELLIPSIZE_NONE, gtk_widget_get_hexpand(part->widget));
	else if (what == KW_WHOLE) set_lines(label, MAX(gtk_label_get_lines(label), 0), number, gtk_widget_get_hexpand(part->widget));
}

void kw_set(uint32_t id, int32_t what, double number) {
	Part *part = part_of(id);
	if (!part) return;
	int whole = (int)number;
	if (part->kind == KW_TEXT) set_text(part, what, whole);
	switch (what) {
	case KW_OFF: gtk_widget_set_sensitive(part->widget, !whole); break;
	case KW_CHOSEN: set_chosen(part, whole); break;
	case KW_GROWS:
		gtk_widget_set_hexpand(part->widget, whole & 1);
		gtk_widget_set_vexpand(part->widget, whole & 2);
		break;
	case KW_ACROSS: gtk_widget_set_halign(part->widget, side(whole)); break;
	case KW_DOWN: gtk_widget_set_valign(part->widget, side(whole)); break;
	case KW_WIDEST:
		if (part->kind == KW_MIDDLE) ((KwMiddle *)gtk_widget_get_layout_manager(part->inside))->widest = whole;
		if (part->kind == KW_FIELD) {
			gtk_editable_set_width_chars(GTK_EDITABLE(part->inside), whole ? whole : -1);
			gtk_editable_set_max_width_chars(GTK_EDITABLE(part->inside), whole ? whole : -1);
		}
		gtk_widget_queue_resize(part->inside);
		break;
	case KW_WIDTH: set_least_size(part, whole, -1); break;
	case KW_HEIGHT: set_least_size(part, -1, whole); break;
	case KW_TALLEST:
		if (part->kind == KW_EDITOR) gtk_scrolled_window_set_max_content_height(GTK_SCROLLED_WINDOW(gtk_widget_get_parent(part->inside)), whole ? whole : -1);
		break;
	case KW_COLUMNS:
		part->columns = whole;
		if (part->kind == KW_TABLE) set_cells(part);
		if (part->kind == KW_WRAP) set_space(part);
		break;
	case KW_STAYS: part->stays = whole; break;
	case KW_SENDS: part->sends = whole; break;
	case KW_LEAST: part->least = number; set_range(part); break;
	case KW_MOST: part->most = number; set_range(part); set_meter(part); break;
	case KW_STEP: part->step = number; set_range(part); break;
	case KW_VALUE: part->value = number; set_value(part, number); set_meter(part); break;
	case KW_X: part->x = whole; set_space(part); break;
	case KW_Y: part->y = whole; set_space(part); break;
	case KW_LISTENS: part->listens = whole; break;
	case KW_SILENT: gtk_accessible_update_state(GTK_ACCESSIBLE(part->widget), GTK_ACCESSIBLE_STATE_HIDDEN, whole != 0, -1); break;
	}
}

static gboolean on_seen(GtkWidget *widget, GdkFrameClock *clock, gpointer frames) {
	// A new part has its place only after a frame has been laid out.
	int *left = frames;
	if ((*left)-- > 0) return G_SOURCE_CONTINUE;
	if (GTK_IS_SCROLLED_WINDOW(widget)) {
		GtkAdjustment *way = gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(widget));
		gtk_adjustment_set_value(way, gtk_adjustment_get_upper(way));
		return G_SOURCE_REMOVE;
	}
	GtkWidget *view = gtk_widget_get_ancestor(widget, GTK_TYPE_VIEWPORT);
	if (view) gtk_viewport_scroll_to(GTK_VIEWPORT(view), widget, NULL);
	return G_SOURCE_REMOVE;
}

static void show_soon(GtkWidget *widget) {
	int *frames = g_new(int, 1);
	*frames = 1;
	gtk_widget_add_tick_callback(widget, on_seen, frames, g_free);
}

void kw_focus(uint32_t id, int32_t lost) {
	Part *part = part_of(id);
	if (!part || (lost && !homeless && gtk_window_get_focus(window))) return;
	GtkWidget *target = gtk_widget_get_focusable(part->inside) ? part->inside : part->widget;
	gtk_widget_grab_focus(target);
	// A page follows the keyboard by itself, but only to a part that has its place already.
	show_soon(target);
}

void kw_show(uint32_t id) {
	Part *part = part_of(id);
	if (!part) return;
	if (part->kind == KW_CODE) {
		code_light(part->widget, part->least, part->most);
		return;
	}
	part->at_end = TRUE;
	// Whoever is shown a part of a scroll wants to see that part, and not the end.
	for (GtkWidget *at = gtk_widget_get_parent(part->widget); at; at = gtk_widget_get_parent(at)) {
		Part *around = g_object_get_data(G_OBJECT(at), "part");
		if (around) around->at_end = FALSE;
	}
	show_soon(part->widget);
}
