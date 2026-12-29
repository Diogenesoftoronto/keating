// Asks a window to close, as a window manager does when somebody clicks the cross.
// ask_to_close <window id>
#include <X11/Xlib.h>
#include <stdlib.h>

int main(int argc, char **argv) {
	Display *display = argc == 2 ? XOpenDisplay(NULL) : NULL;
	if (!display) return 1;
	XEvent event = { 0 };
	event.xclient.type = ClientMessage;
	event.xclient.window = strtoul(argv[1], NULL, 0);
	event.xclient.message_type = XInternAtom(display, "WM_PROTOCOLS", False);
	event.xclient.format = 32;
	event.xclient.data.l[0] = (long)XInternAtom(display, "WM_DELETE_WINDOW", False);
	XSendEvent(display, event.xclient.window, False, NoEventMask, &event);
	XCloseDisplay(display);
	return 0;
}
