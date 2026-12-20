"""db.py - everything that talks to the SQLite database lives here.

SQLite is a database stored in ONE file on your disk (data/people.db).
Python has SQLite built in (the `sqlite3` module), so nothing to install.

We use two tables:
  people: one row per person          (id, name)
  notes:  one row per note you saved  (id, person_id, text, created_at)
`person_id` in notes points at a row in people. That link is called a "foreign key".
"""

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

# Where the database file lives. You can override it with an environment variable.
DATA_DIR = os.environ.get("PM_DATA_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"))
DB_PATH = os.path.join(DATA_DIR, "people.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE   -- NOCASE: 'sarah' and 'Sarah' are the same person
);
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL                    -- ISO date-time string, e.g. 2026-12-20T14:03:00
);
"""


@contextmanager
def connect():
    """Open the database, hand it to the `with` block, then commit and CLOSE it.

    Gotcha: `with sqlite3.connect(...)` on its own commits but does NOT close the file.
    This little wrapper (a "context manager") does both, so we never leak connections.
    """
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row          # lets us write row["name"] instead of row[1]
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    try:
        yield conn
        conn.commit()                       # everything worked -> save
    except Exception:
        conn.rollback()                     # something crashed -> undo the half-done work
        raise
    finally:
        conn.close()


def known_names():
    """All saved names, longest first (so 'Sarah Chen' is checked before 'Sarah')."""
    with connect() as conn:
        rows = conn.execute("SELECT name FROM people").fetchall()
    return sorted((r["name"] for r in rows), key=len, reverse=True)


def get_or_create_person(conn, name):
    """Return the id for `name`, adding the person if they're new."""
    row = conn.execute("SELECT id FROM people WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    cur = conn.execute("INSERT INTO people (name) VALUES (?)", (name,))
    return cur.lastrowid


def add_note(name, text, when=None):
    """Save one note under a person's name. Returns the person's id."""
    when = when or datetime.now().isoformat(timespec="seconds")
    with connect() as conn:
        person_id = get_or_create_person(conn, name.strip())
        # The ? placeholders keep user text from being run as SQL (prevents "SQL injection").
        conn.execute(
            "INSERT INTO notes (person_id, text, created_at) VALUES (?, ?, ?)",
            (person_id, text.strip(), when),
        )
    return person_id


def search_people(query):
    """Find people whose name OR any note matches the query. Returns a list of dicts."""
    like = f"%{query.strip()}%"
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.name, COUNT(n.id) AS note_count, MAX(n.created_at) AS last_seen
            FROM people p LEFT JOIN notes n ON n.person_id = p.id
            WHERE p.name LIKE ?
               OR p.id IN (SELECT person_id FROM notes WHERE text LIKE ?)
            GROUP BY p.id
            ORDER BY last_seen DESC
            """,
            (like, like),
        ).fetchall()
    return [dict(r) for r in rows]


def all_people():
    return search_people("")


def get_person(person_id=None, name=None):
    """Return {'id', 'name', 'notes': [...]} or None if not found."""
    with connect() as conn:
        if person_id is not None:
            p = conn.execute("SELECT id, name FROM people WHERE id = ?", (person_id,)).fetchone()
        else:
            p = conn.execute("SELECT id, name FROM people WHERE name = ?", (name,)).fetchone()
        if not p:
            return None
        notes = conn.execute(
            "SELECT id, text, created_at FROM notes WHERE person_id = ? ORDER BY created_at DESC",
            (p["id"],),
        ).fetchall()
    return {"id": p["id"], "name": p["name"], "notes": [dict(n) for n in notes]}


def delete_note(note_id):
    with connect() as conn:
        conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        # Remove people who no longer have any notes.
        conn.execute("DELETE FROM people WHERE id NOT IN (SELECT person_id FROM notes)")
