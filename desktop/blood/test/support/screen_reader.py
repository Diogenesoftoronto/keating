# Tells what is in the app's window the way a screen reader sees it. Every line on the input is a question in JSON, and
# so is the answer:
#   {"pid": …}                     the parts that can be seen, from the outside in
#   {"press": number of a part}    whether that could be done
#   {"focused": true}              the part that got the keyboard last, and how often it has moved
import json
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

STATES = {name: getattr(Atspi.StateType, name.upper()) for name in ("showing", "sensitive", "checked", "pressed", "focused", "editable")}


def describe(node):
    states = node.get_state_set()
    part = {"role": node.get_role_name(), "name": node.get_name() or "", "states": [name for name, state in STATES.items() if states.contains(state)]}
    words = node.get_text_iface()
    if words:
        part["text"] = Atspi.Text.get_text(words, 0, Atspi.Text.get_character_count(words))
    value = node.get_value_iface()
    if value:
        part["value"] = Atspi.Value.get_current_value(value)
    return part


def walk(node, found, depth):
    try:
        part = describe(node)
        if depth > 1 and "showing" not in part["states"]:
            return
        found.append({"number": len(nodes), **part})
        nodes.append(node)
        for index in range(node.get_child_count()):
            child = node.get_child_at_index(index)
            if child:
                walk(child, found, depth + 1)
    except GLib.Error:
        # The part went away while we looked.
        pass


def on_focus(event):
    global keyboard, moves
    if event.detail1:
        keyboard = event.source
        moves += 1


def focused():
    waiting = GLib.MainContext.default()
    while waiting.iteration(False):
        pass
    try:
        if keyboard:
            keyboard.clear_cache()
            return {"moves": moves, "part": describe(keyboard)}
    except GLib.Error:
        pass
    return {"moves": moves, "part": None}


Atspi.init()
Atspi.set_timeout(2000, 5000)
nodes = []
keyboard = None
moves = 0
listener = Atspi.EventListener.new(on_focus)
listener.register("object:state-changed:focused")
for line in sys.stdin:
    question = json.loads(line)
    if "press" in question:
        action = nodes[question["press"]].get_action_iface()
        print(json.dumps(bool(action) and Atspi.Action.do_action(action, 0)), flush=True)
        continue
    if "focused" in question:
        print(json.dumps(focused()), flush=True)
        continue
    found = []
    nodes = []
    desktop = Atspi.get_desktop(0)
    desktop.clear_cache()
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        if app and app.get_process_id() == question["pid"]:
            app.clear_cache()
            walk(app, found, 0)
    print(json.dumps(found), flush=True)
