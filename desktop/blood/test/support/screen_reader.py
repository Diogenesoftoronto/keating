# Tells what is in the app's window the way a screen reader sees it. Every line on the input is a question in JSON, and
# so is the answer: to {"pid": …} the parts that can be seen, from the outside in, and to {"press": number of a part}
# whether that could be done.
import json
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402

STATES = {name: getattr(Atspi.StateType, name.upper()) for name in ("showing", "sensitive", "checked", "pressed", "focused", "editable")}


def walk(node, found, depth):
    try:
        states = node.get_state_set()
        if depth > 1 and not states.contains(STATES["showing"]):
            return
        role = node.get_role_name()
        part = {"number": len(nodes), "role": role, "name": node.get_name() or "", "states": [name for name, state in STATES.items() if states.contains(state)]}
        words = node.get_text_iface()
        if words:
            part["text"] = Atspi.Text.get_text(words, 0, Atspi.Text.get_character_count(words))
        value = node.get_value_iface()
        if value:
            part["value"] = Atspi.Value.get_current_value(value)
        found.append(part)
        nodes.append(node)
        for index in range(node.get_child_count()):
            child = node.get_child_at_index(index)
            if child:
                walk(child, found, depth + 1)
    except GLib.Error:
        # The part went away while we looked.
        pass


Atspi.init()
Atspi.set_timeout(2000, 5000)
nodes = []
for line in sys.stdin:
    question = json.loads(line)
    if "press" in question:
        action = nodes[question["press"]].get_action_iface()
        print(json.dumps(bool(action) and Atspi.Action.do_action(action, 0)), flush=True)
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
