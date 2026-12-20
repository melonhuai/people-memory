"""app.py - the web app. Run it with:  py -m people_memory.app

Flask maps URLs ("routes") to Python functions:
  GET  /               -> home page: add-a-note box + search + list of people
  POST /add            -> save a note
  GET  /person/<id>    -> every note about one person
  POST /note/<id>/delete
  GET  /api/...        -> the same data as JSON, for other programs (used later in v4)
"""

import os

from flask import Flask, flash, jsonify, redirect, render_template, request, url_for

from . import db
from .parser import extract_name

app = Flask(__name__)
# Flask needs a secret key to show one-time "flash" messages. Not a password; just random bytes.
app.secret_key = os.environ.get("PM_SECRET_KEY", os.urandom(16).hex())


@app.get("/")
def home():
    query = request.args.get("q", "")
    people = db.search_people(query) if query else db.all_people()
    return render_template("index.html", people=people, query=query)


@app.post("/add")
def add():
    note = request.form.get("note", "").strip()
    name = request.form.get("name", "").strip()   # optional: you can type the name yourself
    if not note:
        flash("Type a note first.")
        return redirect(url_for("home"))

    if not name:
        name, method = extract_name(note, db.known_names())
        if not name:
            # Couldn't tell who it's about -> show the page again, asking for the name.
            flash("I couldn't tell who this note is about. Type their name and save again.")
            return render_template("index.html", people=db.all_people(), query="", pending_note=note)
    person_id = db.add_note(name, note)
    flash(f"Saved under {name}.")
    return redirect(url_for("person", person_id=person_id))


@app.get("/person/<int:person_id>")
def person(person_id):
    p = db.get_person(person_id=person_id)
    if not p:
        return "Person not found", 404
    return render_template("person.html", person=p)


@app.post("/note/<int:note_id>/delete")
def delete_note(note_id):
    person_id = request.form.get("person_id", type=int)
    db.delete_note(note_id)
    if person_id and db.get_person(person_id=person_id):
        return redirect(url_for("person", person_id=person_id))
    return redirect(url_for("home"))


# ---------- JSON API (for scripts, phones and the v4 MCP server) ----------

@app.get("/api/people")
def api_people():
    return jsonify(db.search_people(request.args.get("q", "")))


@app.get("/api/people/<name>")
def api_person(name):
    p = db.get_person(name=name)
    return (jsonify(p), 200) if p else (jsonify({"error": "not found"}), 404)


@app.post("/api/notes")
def api_add_note():
    data = request.get_json(force=True, silent=True) or {}
    note = (data.get("note") or "").strip()
    name = (data.get("name") or "").strip() or extract_name(note, db.known_names())[0]
    if not note or not name:
        return jsonify({"error": "need a note, and a name if it can't be detected"}), 400
    person_id = db.add_note(name, note)
    return jsonify(db.get_person(person_id=person_id)), 201


if __name__ == "__main__":
    # host 127.0.0.1 = only this PC can open it (v2 opens it up to your other devices).
    host = os.environ.get("PM_HOST", "127.0.0.1")
    port = int(os.environ.get("PM_PORT", "5000"))
    app.run(host=host, port=port, debug=False)
