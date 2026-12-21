// filing.js - auto-filing: decide WHICH saved person a note is about.
//
// The golden rule: never guess. Each check below answers with one of
//   { sure: true, personId }            -> file it under that person
//   { sure: true, newPerson: true, name } -> make a new person
//   { sure: false, question }           -> don't file it; show a red flag and ask you
//
// These are plain rules (no AI). app.js asks your PC's local AI (Ollama) only when the
// rules aren't sure, and if the AI isn't sure either, you get the red flag.

const words = (s) => (s || "").toLowerCase().match(/[\p{L}\p{N}&'.-]+/gu) || [];
export const firstName = (name) => words(name)[0] || "";
const sameName = (a, b) => words(a).join(" ") === words(b).join(" ");

// Do two affiliations share a word? "PDS" vs "PDS, UCSF" -> yes; "PDS" vs "Stanford" -> no.
export function affiliationsOverlap(a, b) {
  const bw = new Set(words(b));
  return words(a).some((w) => w.length > 1 && bw.has(w));
}

// Everyone the note COULD mean: same first name ("Sarah" -> Sarah Chen, Sarah Kim).
export function findCandidates(name, people) {
  const f = firstName(name);
  return f ? people.filter((p) => firstName(p.name) === f) : [];
}

// Is there someone saved under exactly this name already? (Two people can't share one.)
export const nameTaken = (name, people) => people.some((p) => sameName(p.name, name));

export function decideByRules({ name, affiliation, candidates }) {
  if (!name) {
    return { sure: false, question: "Who is this note about? Type their name." };
  }
  if (candidates.length === 0) {
    return { sure: true, newPerson: true, name };          // nobody else with that first name
  }
  const exact = candidates.filter((p) => sameName(p.name, name));
  // A full name that matches exactly ("Sarah Chen") is clear enough.
  if (exact.length === 1 && words(name).length > 1) return { sure: true, personId: exact[0].id };
  // "Sarah Kim" when you only have "Sarah Chen": a different person. (But if you have a plain
  // "Sarah" with no last name saved, she might BE Sarah Kim, so that one gets asked.)
  if (exact.length === 0 && words(name).length > 1 && candidates.every((p) => words(p.name).length > 1)) {
    return { sure: true, newPerson: true, name };
  }
  // Only one "Sarah" and nothing in the note contradicts what we know about her.
  if (exact.length === 1 && candidates.length === 1) {
    const p = exact[0];
    if (!affiliation || !p.affiliation || affiliationsOverlap(affiliation, p.affiliation)) {
      return { sure: true, personId: p.id };
    }
    return { sure: false, question: `Is this the ${p.name} from ${p.affiliation}, or someone new? ` +
      "Add a last name, affiliation, or how you met." };
  }
  // Several Sarahs, but the note's affiliation fits exactly one of them.
  if (affiliation) {
    const fits = candidates.filter((p) => affiliationsOverlap(affiliation, p.affiliation));
    if (fits.length === 1) return { sure: true, personId: fits[0].id };
  }
  return { sure: false, question: `Which ${firstName(name).replace(/^./, (c) => c.toUpperCase())} ` +
    "do you mean? Add their last name, affiliation, or how you met." };
}

// Your answer to a red flag, e.g. "Chen", "the one from PDS", "UCSF".
// Sure only if the answer points at exactly one of the candidates.
export function decideByAnswer(answer, candidates) {
  const aw = new Set(words(answer).filter((w) => w.length > 1));
  const hits = candidates.filter((p) =>
    words(p.name).slice(1).some((w) => aw.has(w)) ||      // a last name you typed
    words(p.affiliation).some((w) => w.length > 1 && aw.has(w)));  // an affiliation you typed
  return hits.length === 1 ? { sure: true, personId: hits[0].id } : { sure: false };
}
