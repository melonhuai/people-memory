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
from .parser import extract_details, extract_name, match_person

app = Flask(__name__)
# Flask needs a secret key to show one-time "flash" messages. Not a password; just random bytes.
app.secret_key = os.environ.get("PM_SECRET_KEY", os.urandom(16).hex())
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024   # refuse uploads over 25 MB (~20 min of voice)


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


@app.post("/api/transcribe")
def api_transcribe():
    """v3: receive a voice recording, return the words. The page then puts the text in
    the note box so you can fix any mistakes before saving."""
    audio = request.files.get("audio")
    if not audio:
        return jsonify({"error": "no audio uploaded"}), 400
    try:
        from .transcribe import transcribe_bytes
    except ImportError:
        return jsonify({"error": "voice needs faster-whisper: py -m pip install faster-whisper"}), 501
    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    text = transcribe_bytes(audio.read(), suffix=suffix)
    return jsonify({"text": text})


# ---------- v5: PC helper for the cloud app ----------
# The cloud web app (on another website) can ask this PC to do the two jobs that need its
# GPU: transcribe voice (Whisper) and detect names (Ollama). Browsers block one website
# from calling another unless the second one says it's OK: that's CORS. We only say OK
# for these helper routes, never for the routes that read or change your local notes.
HELPER_PATHS = {"/api/transcribe", "/api/extract-name", "/api/match-person", "/health"}
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("PM_CLOUD_ORIGINS", "*").split(",") if o.strip()]


def _origin_ok(origin):
    return origin and ("*" in ALLOWED_ORIGINS or origin in ALLOWED_ORIGINS)


@app.before_request
def cors_preflight():
    # Before a cross-site POST with JSON, the browser first sends an OPTIONS "may I?" request.
    if request.method == "OPTIONS" and request.path in HELPER_PATHS:
        return app.make_default_options_response()


@app.after_request
def cors_headers(resp):
    origin = request.headers.get("Origin")
    if request.path in HELPER_PATHS and _origin_ok(origin):
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Access-Control-Allow-Private-Network"] = "true"  # Chrome: public site -> PC
        resp.headers["Vary"] = "Origin"
    return resp


@app.post("/api/extract-name")
def api_extract_name():
    """Return who a note is about, using the local AI. Body: {"note": "...", "known": [names]}."""
    data = request.get_json(force=True, silent=True) or {}
    note = (data.get("note") or "").strip()[:2000]
    known = [str(n) for n in (data.get("known") or [])][:5000]
    if not note:
        return jsonify({"error": "no note"}), 400
    return jsonify(extract_details(note, known))   # {"name", "affiliation", "method"}


@app.post("/api/match-person")
def api_match_person():
    """Auto-filing: which saved person is this note about? The cloud app sends the note and
    the few people it could be (with a couple of their earlier notes). Nothing is stored here.
    Body: {"note", "name", "clues", "candidates": [{"id", "name", "affiliation", "notes": [...]}]}"""
    data = request.get_json(force=True, silent=True) or {}
    note = str(data.get("note") or "").strip()[:2000]
    candidates = []
    for c in (data.get("candidates") or [])[:10]:
        if not isinstance(c, dict) or isinstance(c.get("id"), bool) or not isinstance(c.get("id"), int):
            continue
        candidates.append({
            "id": c["id"],
            "name": str(c.get("name") or "")[:80],
            "affiliation": str(c.get("affiliation") or "")[:200],
            "notes": [str(t)[:300] for t in (c.get("notes") or [])[:3]],
        })
    if not note or not candidates:
        return jsonify({"error": "need a note and at least one candidate"}), 400
    result = match_person(note, str(data.get("name") or "")[:80], candidates,
                          str(data.get("clues") or "")[:600])
    if result is None:
        return jsonify({"error": "the local AI (Ollama) isn't running"}), 503
    return jsonify(result)


@app.get("/sw.js")
def service_worker():
    """Served from the site root (not /static/) so it is allowed to handle every page.
    A service worker can only control URLs at or below where its file lives."""
    resp = app.send_static_file("sw.js")
    resp.headers["Cache-Control"] = "no-cache"   # pick up updates to the worker right away
    return resp


@app.get("/offline")
def offline():
    return render_template("offline.html")


@app.get("/health")
def health():
    """Tiny 'are you alive?' check, handy when testing from your phone."""
    return {"ok": True}


def main():
    # 127.0.0.1 = only this PC can reach the app directly. Your Mac and iPhone reach it
    # through `tailscale serve`, which forwards private, encrypted HTTPS traffic to this port.
    # (So the app is never exposed to the dorm/café Wi-Fi.)
    host = os.environ.get("PM_HOST", "127.0.0.1")
    port = int(os.environ.get("PM_PORT", "5000"))
    try:
        from waitress import serve   # a sturdier server than Flask's built-in test server
        print(f"people-memory running on http://{host}:{port}")
        serve(app, host=host, port=port)
    except ImportError:
        app.run(host=host, port=port, debug=False)


if __name__ == "__main__":
    main()
