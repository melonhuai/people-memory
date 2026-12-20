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

PROMPT = """You extract the name of the person a personal note is about.
The note was written by the user about someone they met. Never return the user themself ("I", "me").
Reply with JSON only: {{"name": "<first name, or full name if given>"}}. If there is no person, reply {{"name": null}}.

Note: {note}"""


def extract_name_ollama(note):
    """Ask the local model. Returns a name, or None if Ollama is unavailable / unsure."""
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
        name = answer.get("name")
        if isinstance(name, str) and name.strip():
            name = name.strip()
            # Sanity check: the model must not invent a name that isn't in the note.
            if name.split()[0].lower() in note.lower():
                return name.title() if name.islower() else name
    except (requests.RequestException, ValueError, KeyError):
        pass  # Ollama not installed/running, or a weird reply -> use the rules instead
    return None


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
    m = VERB_PATTERN.search(note)
    if m:
        words = m.group(1).split()
        # keep the second word only if it was capitalized (e.g. a last name)
        name = words[0].capitalize()
        if len(words) > 1 and words[1][0].isupper():
            name += " " + words[1]
        if name not in NOT_NAMES:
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


def extract_name(note, names=()):
    """Main entry point. Returns (name or None, which method found it).

    `names` = people already in the database. Checking them first is fast, needs no AI,
    and keeps 'sarah got into UCSF' filed under the Sarah you already have.
    """
    name = match_known(note, names)
    if name:
        return name, "known"
    name = extract_name_ollama(note)
    if name:
        return name, "ollama"
    name = extract_name_rules(note)
    if name:
        return name, "rules"
    return None, None
