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
