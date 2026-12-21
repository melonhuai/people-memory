"""parser.py - figure out WHO a note is about.

Input:  "met Sarah at the PDS mixer, pre-dent, loves matcha"
Output: "Sarah"

Two strategies, tried in order:
  1. Ask a free local AI model through Ollama (runs on your GPU, no API key, nothing leaves your PC).
  2. If Ollama isn't running, fall back to simple rules (regular expressions).
If both fail we return None and the web page asks you to type the name.
"""

import json
import os
import re

import requests

OLLAMA_URL = os.environ.get("PM_OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = os.environ.get("PM_OLLAMA_MODEL", "qwen2.5:7b")

PROMPT = """You read a short personal note the user wrote about someone they met.
Extract:
- "name": the person the note is about (first name, or full name if given). Never the user ("I", "me").
- "affiliation": the club, school, company, program or group that person belongs to or was met through,
  written exactly as in the note (e.g. "PDS", "UCSF", "Google"). null if none is mentioned.
Reply with JSON only, like {{"name": "Sarah", "affiliation": "PDS"}}. Use null for anything missing.

Note: {note}"""


def _in_note(value, note):
    """Sanity check: the model must not invent things that aren't in the note."""
    return isinstance(value, str) and value.strip() and value.split()[0].lower() in note.lower()


def ask_ollama(note):
    """Ask the local model once for both. Returns (name, affiliation); (None, None) if Ollama
    is off or unsure."""
    try:
        resp = requests.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": OLLAMA_MODEL,
                "prompt": PROMPT.format(note=note),
                "format": "json",      # Ollama forces the model to output valid JSON
                "stream": False,       # give us the whole answer at once
                "options": {"temperature": 0},  # 0 = same answer every time, no creativity
            },
            timeout=60,
        )
        resp.raise_for_status()
        answer = json.loads(resp.json()["response"])
        name, aff = answer.get("name"), answer.get("affiliation")
        name = name.strip() if _in_note(name, note) else None
        if name and name.islower():
            name = name.title()
        aff = aff.strip() if _in_note(aff, note) else None
        return name, aff
    except (requests.RequestException, ValueError, KeyError, AttributeError):
        return None, None  # Ollama not installed/running, or a weird reply -> use the rules


def extract_name_ollama(note):
    """Ask the local model. Returns a name, or None if Ollama is unavailable / unsure."""
    return ask_ollama(note)[0]


# Words that are capitalized but are NOT names.
NOT_NAMES = {
    "I", "Met", "Talked", "Saw", "Ran", "Spoke", "Chatted", "The", "A", "An", "At", "In", "On",
    "Today", "Yesterday", "Tonight", "She", "He", "They", "We", "My", "Her", "His", "Their",
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Also", "And",
}

# Patterns like "met Sarah", "talked to Sarah Chen", "with Sarah". Names may be lowercase.
VERB_PATTERN = re.compile(
    r"\b(?:met|meet|meeting|talked to|talked with|spoke to|spoke with|chatted with|ran into|saw|with)\s+"
    r"([A-Za-z][a-z'\-]+(?:\s+[A-Z][a-z'\-]+)?)",
    re.IGNORECASE,
)


def extract_name_rules(note):
    """Very simple fallback: look for 'Name:' / 'met Name' / first capitalized word."""
    # 1) "Sarah: loves matcha"
    m = re.match(r"\s*([A-Za-z][\w'\- ]{0,40}?)\s*[:\-]\s", note)
    if m:
        return m.group(1).strip().title()
    # 2) "met sarah at ..."
    for m in VERB_PATTERN.finditer(note):
        words = m.group(1).split()
        name = words[0].capitalize()
        if name in NOT_NAMES:          # "met at PDS": "at" isn't a name, try the next match
            continue
        # keep the second word only if it was capitalized (e.g. a last name)
        if len(words) > 1 and words[1][0].isupper() and words[1].capitalize() not in NOT_NAMES:
            name += " " + words[1]
        return name
    # 3) first Capitalized word that isn't a common word
    for word in re.findall(r"\b[A-Z][a-z'\-]+\b", note):
        if word not in NOT_NAMES:
            return word
    return None


def match_known(note, names):
    """If the note mentions someone already saved (as a whole word), return that name."""
    for name in names:
        if re.search(rf"\b{re.escape(name)}\b", note, re.IGNORECASE):
            return name
    return None


# "at the PDS mixer" -> PDS, "from UCSF dental" -> UCSF, "of Google X" -> Google X.
# Only Capitalized/ACRONYM words count, so "at the career fair" gives nothing.
AFF_PATTERN = re.compile(r"\b(?:at|from|of|into)\s+(?:the\s+)?((?:[A-Z][\w&'.\-]*)(?:\s+[A-Z][\w&'.\-]*)*)")
NOT_AFFILIATIONS = NOT_NAMES | {"Lunch", "Dinner", "Coffee", "Breakfast", "Party", "Mixer", "Event"}


def extract_affiliation_rules(note, name=None):
    for m in AFF_PATTERN.finditer(note):
        words = [w for w in m.group(1).split() if w not in NOT_AFFILIATIONS]
        aff = " ".join(words).strip(" .,'")
        if aff and (not name or aff.lower() != name.lower()):
            return aff
    return None


def extract_details(note, names=()):
    """Main entry point. Returns {"name", "affiliation", "method"}.

    Order, cheapest first: a name you've already saved -> local AI (Ollama) -> rules.
    `names` = people already saved, so 'sarah got into UCSF' stays with your Sarah.
    """
    ai_name, ai_aff = ask_ollama(note)
    name, method = match_known(note, names), "known"
    if not name:
        name, method = ai_name, "ollama"
    if not name:
        name, method = extract_name_rules(note), "rules"
    if not name:
        method = None
    affiliation = ai_aff if ai_aff and (not name or ai_aff.lower() != name.lower()) else \
        extract_affiliation_rules(note, name)
    return {"name": name, "affiliation": affiliation, "method": method}


def extract_name(note, names=()):
    """Returns (name or None, which method found it). Kept for older callers."""
    d = extract_details(note, names)
    return d["name"], d["method"]


# ---------- auto-filing: WHICH saved person is this note about? ----------
# The web app only calls this when its simple rules aren't sure, e.g. you have two Sarahs,
# or one Sarah from PDS and the note says "Sarah from Stanford".

MATCH_PROMPT = """You file notes into the right contact in a personal address book.
The note mentions "{name}". These saved contacts might be that person:

{contacts}

Note: {note}{clues}

Which contact is the note about? Two different people can share a first name. A first name
alone is NOT enough: only pick a contact if the note (or what the user added) shares a specific
detail with what is known about them, like a last name, school, club, job, or topic.
Reply with JSON only, in exactly one of these forms:
{{"match": <contact number>, "sure": true, "evidence": "<the exact words from the note that match that contact>"}}
{{"match": 0, "sure": true, "name": "<the new person's full first AND last name, copied exactly from the note>"}}
{{"match": null, "sure": false, "ask": "<ONE short question about their last name, affiliation or how the user met them>"}}"""

STOPWORDS = set("""a an the and or but of at in on to for with from by about is was are were be been
my me i we you he she they her his their them it its this that these those met meet saw had has have
today yesterday tonight said says told again also just really very lol so then""".split())


def _key_words(text):
    """Meaningful words only: 'had lunch with Sarah at PDS' -> {'lunch', 'sarah', 'pds'}."""
    return {w for w in re.findall(r"[\w&'-]+", (text or "").lower()) if len(w) > 2 and w not in STOPWORDS}


def _overlap(text, contact):
    """How many meaningful words the note shares with what's known about this contact
    (last name, affiliation, earlier notes). The shared first name doesn't count."""
    first = (contact["name"].split() or [""])[0].lower()
    known = _key_words(" ".join([contact["name"], contact.get("affiliation") or "", *contact.get("notes", [])]))
    return len((_key_words(text) & known) - {first})


def _contact_lines(candidates):
    lines = []
    for i, c in enumerate(candidates, start=1):
        line = f"{i}. {c['name']}"
        if c.get("affiliation"):
            line += f" ({c['affiliation']})"
        if c.get("notes"):
            line += ". Earlier notes: " + "; ".join(f'"{t}"' for t in c["notes"])
        lines.append(line)
    return "\n".join(lines)


def match_person(note, name, candidates, clues=""):
    """Ask the local model which candidate the note is about.

    candidates: [{"id", "name", "affiliation", "notes": [recent note texts]}]
    Returns {"person_id", "new_person", "name", "sure", "question"}, or None if Ollama is off.
    Anything odd in the model's reply counts as "not sure": we never guess.
    """
    prompt = MATCH_PROMPT.format(
        name=name or "someone", contacts=_contact_lines(candidates), note=note,
        clues=f"\nWhat the user added when asked: {clues}" if clues else "")
    try:
        resp = requests.post(
            f"{OLLAMA_URL}/api/generate",
            json={"model": OLLAMA_MODEL, "prompt": prompt, "format": "json",
                  "stream": False, "options": {"temperature": 0}},
            timeout=60,
        )
        resp.raise_for_status()
        answer = json.loads(resp.json()["response"])
    except (requests.RequestException, ValueError, KeyError):
        return None
    return read_match_answer(answer, candidates, note + " " + (clues or ""))


def read_match_answer(answer, candidates, text):
    """Turn the model's JSON into a safe decision. Separate so it can be tested without Ollama."""
    unsure = {"person_id": None, "new_person": False, "name": None, "sure": False, "question": None}
    if not isinstance(answer, dict):
        return unsure
    ask = answer.get("ask")
    if isinstance(ask, str) and ask.strip():
        unsure["question"] = ask.strip()[:200]
    match, sure = answer.get("match"), answer.get("sure") is True
    if not sure or isinstance(match, bool) or not isinstance(match, int):
        return unsure
    if 1 <= match <= len(candidates):
        # Small models sometimes pick on the first name alone, or pick the wrong one. So we
        # double-check: the chosen contact must share real words (not the first name) with
        # your note + answers, and MORE of them than any other contact. Otherwise: not sure.
        scores = [_overlap(text, c) for c in candidates]
        best = scores[match - 1]
        if best > 0 and all(s < best for i, s in enumerate(scores) if i != match - 1):
            return {**unsure, "person_id": candidates[match - 1]["id"], "sure": True, "question": None}
        return unsure
    if match == 0:
        # "Someone new" only counts with a full name that's really in the note, written as one
        # phrase (so "Sarah ... Stanford" can't become "Sarah Stanford"), that isn't already saved.
        new_name = answer.get("name")
        if (isinstance(new_name, str) and len(new_name.split()) >= 2
                and re.search(rf"\b{re.escape(new_name.strip())}\b", text, re.IGNORECASE)
                and all(new_name.strip().lower() != c["name"].lower() for c in candidates)):
            return {**unsure, "new_person": True, "name": new_name.strip()[:80], "sure": True, "question": None}
        return unsure
    return unsure
