// A program to read, for window_gtk.c: lines with their numbers, which can be marked and lit but not changed.
#pragma once
#include <gtk/gtk.h>

// Gives a colour by its name in kw_colours.
typedef const GdkRGBA *(*CodeColour)(const char *name);
// The first and the last line of what a person has marked, both 0 when nothing is.
typedef void (*CodePicked)(int first, int last, gpointer data);

GtkWidget *code_new(CodeColour colour, CodePicked picked, gpointer data);
void code_write(GtkWidget *code, const char *text);
// Marks as KW_MARKS writes them. Only the letters for code count.
void code_mark(GtkWidget *code, const char *marks);
// Lights lines and scrolls to them. 0 lights none.
void code_light(GtkWidget *code, int first, int last);
// To be called when the colours have changed.
void code_dress(GtkWidget *code);
// What has the keyboard and the words.
GtkWidget *code_text(GtkWidget *code);
