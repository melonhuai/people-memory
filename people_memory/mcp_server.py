"""mcp_server.py - v4: let other AI assistants (Claude Desktop, Claude Code, Cursor, ...)
read and add notes through MCP, the Model Context Protocol.

MCP in one sentence: a standard way for an AI app to discover "tools" a program offers
(name + description + inputs) and call them. Here the tools are search/get/add notes.

How it connects:
  AI app  --(starts this script, talks over stdin/stdout)-->  mcp_server.py
  mcp_server.py  --(HTTP)-->  the people-memory web app's /api routes  -->  SQLite

Because it goes through the web app's API, it works on the PC (http://127.0.0.1:5000)
AND on your Mac (set PM_URL to your https://<pc>.<tailnet>.ts.net address).

Run by hand to check it starts:  py -m people_memory.mcp_server
"""

import os

import requests

try:                                   # mcp 2.x
    from mcp.server.mcpserver import MCPServer as Server
except ImportError:                    # mcp 1.x called it FastMCP
    from mcp.server.fastmcp import FastMCP as Server

BASE_URL = os.environ.get("PM_URL", "http://127.0.0.1:5000").rstrip("/")
TIMEOUT = 120   # adding a note may wait for the local AI model to find the name

server = Server(
    "people-memory",
    instructions=(
        "Personal notes about people the user has met. Before the user talks to someone, "
        "use get_person or search_people to recall what they know about them. Use add_note "
        "only when the user asks to remember something about a person."
    ),
)


def _get(path, **params):
    r = requests.get(f"{BASE_URL}{path}", params=params, timeout=TIMEOUT)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.json()


def _format_person(p):
    lines = [f"# {p['name']}"]
    for n in p["notes"]:
        lines.append(f"- {n['created_at'][:10]}: {n['text']}")
    return "\n".join(lines)


@server.tool()
def search_people(query: str = "") -> str:
    """Find people by name or by anything written in their notes (e.g. 'matcha', 'UCSF').
    Leave query empty to list everyone."""
    people = _get("/api/people", q=query) or []
    if not people:
        return "No matching people."
    return "\n".join(
        f"- {p['name']} ({p['note_count']} notes, last {str(p['last_seen'])[:10]})" for p in people
    )


@server.tool()
def get_person(name: str) -> str:
    """Get every note about one person, newest first. Name matching ignores upper/lower case."""
    p = _get(f"/api/people/{requests.utils.quote(name)}")
    if not p:
        matches = _get("/api/people", q=name) or []
        hint = ", ".join(m["name"] for m in matches[:5])
        return f"No one named {name!r}." + (f" Did you mean: {hint}?" if hint else "")
    return _format_person(p)


@server.tool()
def add_note(note: str, name: str = "") -> str:
    """Save a note about a person, dated today. If name is empty, the app works out who
    the note is about (e.g. 'met Sarah at the PDS mixer, loves matcha' -> Sarah)."""
    r = requests.post(f"{BASE_URL}/api/notes", json={"note": note, "name": name}, timeout=TIMEOUT)
    if r.status_code == 400:
        return "Couldn't tell who this is about. Call add_note again with the name."
    r.raise_for_status()
    p = r.json()
    return f"Saved under {p['name']}. They now have {len(p['notes'])} note(s)."


def main():
    server.run()   # stdio transport: the AI app starts this program and talks over stdin/stdout


if __name__ == "__main__":
    main()
