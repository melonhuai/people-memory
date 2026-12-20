"""mcp_server.py - let other AI assistants (Claude Desktop, Claude Code, Cursor, ...)
read and add notes through MCP, the Model Context Protocol.

MCP in one sentence: a standard way for an AI app to discover "tools" a program offers
(name + description + inputs) and call them. Here the tools are search/get/add notes.

Two modes, picked by environment variables:
  CLOUD (v5): PM_SUPABASE_URL + PM_SUPABASE_KEY + PM_EMAIL + PM_PASSWORD are set
      -> signs in to your Supabase cloud account and uses your cloud notes.
  LOCAL (v4): otherwise
      -> calls the PC web app's /api routes at PM_URL (default http://127.0.0.1:5000).

Run it directly to check it starts:  py people_memory/mcp_server.py
"""

import os
import sys

import requests

try:                                   # mcp 2.x
    from mcp.server.mcpserver import MCPServer as Server
except ImportError:                    # mcp 1.x called it FastMCP
    from mcp.server.fastmcp import FastMCP as Server

# Allow `py path/to/mcp_server.py` (not just `-m`): make the package importable.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from people_memory.parser import extract_details  # noqa: E402

TIMEOUT = 120


# ---------- backends: same three methods, two places the notes can live ----------
class LocalBackend:
    """The PC-only app (v1-v4) has no affiliations, so `field` and `affiliation` are ignored."""
    def __init__(self, base_url):
        self.base = base_url.rstrip("/")

    def search_people(self, q, field="all"):
        r = requests.get(f"{self.base}/api/people", params={"q": q}, timeout=TIMEOUT)
        r.raise_for_status()
        return r.json()

    def get_person(self, name):
        r = requests.get(f"{self.base}/api/people/{requests.utils.quote(name)}", timeout=TIMEOUT)
        return r.json() if r.status_code == 200 else None

    def add_note(self, note, name, affiliation=""):
        r = requests.post(f"{self.base}/api/notes", json={"note": note, "name": name}, timeout=TIMEOUT)
        if r.status_code == 400:
            return None
        r.raise_for_status()
        return r.json()["name"]


class CloudBackend:
    def __init__(self):
        from people_memory.cloud import Cloud
        self.cloud = Cloud(os.environ["PM_SUPABASE_URL"], os.environ["PM_SUPABASE_KEY"],
                           os.environ["PM_EMAIL"], os.environ["PM_PASSWORD"])

    def search_people(self, q, field="all"):
        return self.cloud.search_people(q, field)

    def get_person(self, name):
        return self.cloud.get_person(name)

    def add_note(self, note, name, affiliation=""):
        if not name or not affiliation:
            known = [p["name"] for p in self.cloud.search_people("")]
            found = extract_details(note, known)   # known names -> local Ollama (if on) -> rules
            name = name or found["name"]
            affiliation = affiliation or found["affiliation"]
            if not name:
                return None
        self.cloud.add_note(name, note, affiliation or None)
        return name + (f" ({affiliation})" if affiliation else "")


backend = CloudBackend() if os.environ.get("PM_SUPABASE_URL") else \
    LocalBackend(os.environ.get("PM_URL", "http://127.0.0.1:5000"))

server = Server(
    "people-memory",
    instructions=(
        "Personal notes about people the user has met. Before the user talks to someone, "
        "use get_person or search_people to recall what they know about them. Use add_note "
        "only when the user asks to remember something about a person."
    ),
)


def _label(p):
    return p["name"] + (f" [{p['affiliation']}]" if p.get("affiliation") else "")


@server.tool()
def search_people(query: str = "", search_in: str = "all") -> str:
    """Find people. search_in: 'all' (name, affiliation and note text, e.g. 'matcha'),
    'name', or 'affiliation' (club, school, company, e.g. 'PDS' or 'UCSF').
    Leave query empty to list everyone."""
    if search_in not in ("all", "name", "affiliation"):
        search_in = "all"
    people = backend.search_people(query, search_in) or []
    if not people:
        return "No matching people."
    return "\n".join(
        f"- {_label(p)} ({p['note_count']} notes, last {str(p['last_seen'])[:10]})" for p in people
    )


@server.tool()
def get_person(name: str) -> str:
    """Get every note about one person, newest first. Name matching ignores upper/lower case."""
    p = backend.get_person(name)
    if not p:
        matches = backend.search_people(name) or []
        hint = ", ".join(m["name"] for m in matches[:5])
        return f"No one named {name!r}." + (f" Did you mean: {hint}?" if hint else "")
    lines = [f"# {_label(p)}"] + [f"- {n['created_at'][:10]}: {n['text']}" for n in p["notes"]]
    return "\n".join(lines)


@server.tool()
def add_note(note: str, name: str = "", affiliation: str = "") -> str:
    """Save a note about a person, dated today. If name/affiliation are empty, it works them
    out (e.g. 'met Sarah at the PDS mixer, loves matcha' -> Sarah, PDS)."""
    saved_as = backend.add_note(note, name, affiliation)
    if not saved_as:
        return "Couldn't tell who this is about. Call add_note again with the name."
    return f"Saved under {saved_as}."


def main():
    server.run()   # stdio: the AI app starts this program and talks over stdin/stdout


if __name__ == "__main__":
    main()
