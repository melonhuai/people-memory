// names.js - figure out who a note is about, right in the browser (no AI needed).
// Same ideas as people_memory/parser.py, translated to JavaScript:
//   1. a name you've already saved ("sarah got into UCSF" -> Sarah)
//   2. patterns like "Name: ...", "met X", "talked to X", "with X"
//   3. the first Capitalized word that isn't a common word
// If your PC helper is on, app.js asks its local AI model first.

const NOT_NAMES = new Set(("I Met Talked Saw Ran Spoke Chatted The A An At In On Today Yesterday " +
  "Tonight She He They We My Her His Their Monday Tuesday Wednesday Thursday Friday Saturday " +
  "Sunday Also And").split(" "));

const VERB = /\b(?:met|meet|meeting|talked to|talked with|spoke to|spoke with|chatted with|ran into|saw|with)\s+([A-Za-z][a-z'\-]+(?:\s+[A-Z][a-z'\-]+)?)/gi;

const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchKnown(note, names) {
  // Longest names first, so "Sarah Chen" wins over "Sarah".
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    if (new RegExp(`\\b${escapeRe(name)}\\b`, "i").test(note)) return name;
  }
  return null;
}

// "at the PDS mixer" -> PDS, "from UCSF dental" -> UCSF. Only Capitalized/ACRONYM words
// count, so "at the career fair" gives nothing.
const AFF = /\b(?:at|from|of|into)\s+(?:the\s+)?((?:[A-Z][\w&'.\-]*)(?:\s+[A-Z][\w&'.\-]*)*)/g;
const NOT_AFF = new Set([...NOT_NAMES, "Lunch", "Dinner", "Coffee", "Breakfast", "Party", "Mixer", "Event"]);

export function affiliationByRules(note, name) {
  for (const m of note.matchAll(AFF)) {
    const aff = m[1].split(/\s+/).filter((w) => !NOT_AFF.has(w)).join(" ").replace(/^[ .,']+|[ .,']+$/g, "");
    if (aff && (!name || aff.toLowerCase() !== name.toLowerCase())) return aff;
  }
  return null;
}

export function nameByRules(note) {
  let m = note.match(/^\s*([A-Za-z][\w'\- ]{0,40}?)\s*[:\-]\s/);
  if (m) return m[1].trim().split(/\s+/).map(cap).join(" ");
  for (const v of note.matchAll(VERB)) {
    const words = v[1].split(/\s+/);
    let name = cap(words[0]);
    if (NOT_NAMES.has(name)) continue;      // "met at PDS": "at" isn't a name, try the next match
    if (words[1] && /^[A-Z]/.test(words[1]) && !NOT_NAMES.has(cap(words[1]))) name += " " + words[1];
    return name;
  }
  for (const w of note.match(/\b[A-Z][a-z'\-]+\b/g) || []) {
    if (!NOT_NAMES.has(w)) return w;
  }
  return null;
}
