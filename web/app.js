// app.js - the cloud version of people-memory.
//
//   Browser (this file) ──login + data──► Supabase (free: Postgres + Auth)
//          │
//          └──(optional)──► your PC helper over Tailscale: Whisper voice + local AI names
//
// Everything about who-sees-what is enforced by the database (Row Level Security),
// so this file only has to call it. Text is always inserted with textContent (never
// innerHTML), so a note containing "<script>" is shown, not run.

import { affiliationByRules, matchKnown, nameByRules } from "./names.js?v=8";
import { decideByAnswer, decideByRules, findCandidates, firstName, nameTaken } from "./filing.js?v=8";

const cfg = window.PM_CONFIG || {};
const $ = (id) => document.getElementById(id);
const views = ["auth", "recover", "home", "person", "settings"];

if (!cfg.supabaseUrl || !cfg.supabaseKey) {
  document.querySelector("main").textContent =
    "Setup needed: put your Supabase Project URL and anon key in config.js.";
  throw new Error("missing config");
}
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
let user = null;
let knownNames = [];

// ---------- small helpers ----------
function show(view) {
  for (const v of views) $(`view-${v}`).hidden = v !== view;
  $("settings-link").hidden = !user;
}
function flash(msg) {
  const el = $("flash");
  el.textContent = msg;
  el.hidden = !msg;
  if (msg) setTimeout(() => (el.hidden = true), 5000);
}
function friendly(err) {
  const m = (err && err.message) || String(err);
  return m;
}

// Supabase hides the real reason a sign-up failed behind "Database error saving new user".
// It can mean the account cap was hit OR that this email already signed up, so say both.
function signupError(err) {
  const m = (err && err.message) || String(err);
  if (/Database error saving new user|already registered/i.test(m)) {
    return "Couldn't create that account. If you already signed up with this email, check your " +
      "inbox for the confirmation link and then sign in. Otherwise sign-ups may be full (free plan).";
  }
  return m;
}
const pcUrl = () => (localStorage.getItem("pm_pc_url") || "").replace(/\/+$/, "");
const nowIso = () => new Date().toISOString();

// ---------- Undo ----------
// Every change shows a bar for 10 seconds: "Deleted Sarah · Undo". The undo function is
// remembered until the bar disappears or another change replaces it. Deletes are "soft"
// (the database only stamps deleted_at), so undoing just clears the stamp.
let undoFn = null, toastTimer = null;
function offerUndo(message, fn) {
  undoFn = fn;
  $("toast-msg").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; undoFn = null; }, 10000);
}
$("toast-undo").onclick = async () => {
  const fn = undoFn;
  undoFn = null;
  $("toast").hidden = true;
  if (!fn) return;
  try { await fn(); flash("Undone."); } catch (err) { flash("Couldn't undo: " + friendly(err)); }
  route();
};
async function check(promise) {          // turn a Supabase {error} into a thrown error
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

async function withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, rej) => (t = setTimeout(() => rej(new Error("timeout")), ms)));
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(t); }
}

// ---------- routing: #/  #/person/12  #/settings ----------
async function route() {
  if (!user) { $("inbox").hidden = true; $("flag-badge").hidden = true; return show("auth"); }
  loadPending();                           // the red flags show on every page
  const hash = location.hash || "#/";
  if (hash.startsWith("#/person/")) return showPerson(Number(hash.split("/")[2]));
  if (hash === "#/settings") return showSettings();
  show("home");
  await loadPeople($("q").value.trim());
}
window.addEventListener("hashchange", route);

// ---------- auth ----------
let signingUp = false;
$("auth-toggle").onclick = (e) => {
  e.preventDefault();
  signingUp = !signingUp;
  $("auth-title").textContent = signingUp ? "Create an account" : "Sign in";
  $("auth-submit").textContent = signingUp ? "Create account" : "Sign in";
  $("auth-toggle").textContent = signingUp ? "Have an account? Sign in" : "New here? Create an account";
  $("password").autocomplete = signingUp ? "new-password" : "current-password";
};
$("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  const password = $("password").value;
  $("auth-submit").disabled = true;            // stops a double click from signing up twice
  try {
    const { data, error } = signingUp
      ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } })
      : await sb.auth.signInWithPassword({ email, password });
    if (error) return flash(signingUp ? signupError(error) : friendly(error));
    if (signingUp && !data.session) flash("Check your email to confirm your account, then sign in.");
  } finally { $("auth-submit").disabled = false; }
};
$("auth-forgot").onclick = async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  if (!email) return flash("Type your email above first.");
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  flash(error ? friendly(error) : "If that email has an account, a reset link is on its way.");
};
$("recover-form").onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.updateUser({ password: $("new-password").value });
  if (error) return flash(friendly(error));
  flash("Password updated.");
  location.hash = "#/";
  route();
};
$("sign-out").onclick = async () => { await sb.auth.signOut(); location.hash = "#/"; };

sb.auth.onAuthStateChange((event, session) => {
  user = session ? session.user : null;
  if (event === "PASSWORD_RECOVERY") return show("recover");
  route();
});

// ---------- people list + search ----------
const searchField = () => document.querySelector('input[name="field"]:checked').value;

async function loadPeople(q = "") {
  const { data, error } = await sb.rpc("search_people", { q, field: searchField() });
  if (error) return flash(friendly(error));
  if (!q) knownNames = data.map((p) => p.name);
  const ul = $("people");
  ul.replaceChildren();
  for (const p of data) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#/person/${p.id}`;
    const name = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = p.name;
    name.append(strong);
    if (p.affiliation) {
      const aff = document.createElement("span");
      aff.className = "aff";
      aff.textContent = p.affiliation;
      name.append(aff);
    }
    const meta = document.createElement("span");
    meta.className = "muted";
    meta.textContent = `${p.note_count} note${p.note_count === 1 ? "" : "s"}` +
      (p.last_seen ? ` · last ${new Date(p.last_seen).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "");
    a.append(name, meta);
    li.append(a);
    ul.append(li);
  }
  $("people-empty").hidden = data.length > 0;
  $("people-empty").textContent = q ? "No matches." : "No people yet. Add your first note above.";
}
$("search-form").onsubmit = (e) => { e.preventDefault(); loadPeople($("q").value.trim()); };
document.querySelectorAll('input[name="field"]').forEach((r) => (r.onchange = () => loadPeople($("q").value.trim())));
// ---------- who is this note about, and where are they from? ----------
async function detectDetails(note, names) {
  let ai = {};
  if (pcUrl()) {                       // ask the PC's local AI (Ollama) if it's reachable
    try {
      const res = await withTimeout(fetch(pcUrl() + "/api/extract-name", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, known: names }),
      }), 8000);
      if (res.ok) ai = await res.json();
    } catch { /* PC is off or unreachable: use the rules */ }
  }
  const fresh = ai.name || nameByRules(note);
  let name = matchKnown(note, names) || fresh;
  // You have a "Sarah" and the note says "Sarah Kim": keep the fuller name, it may be someone new.
  if (fresh && name && fresh.toLowerCase().startsWith(name.toLowerCase() + " ")) name = fresh;
  const affiliation = ai.affiliation || affiliationByRules(note, name);
  return { name, affiliation };
}

// ---------- auto-filing ----------
// 1. Work out the name in the note (and affiliation).
// 2. Find everyone saved with that first name ("candidates").
// 3. Simple rules decide if it's clear (filing.js). If not, ask the PC's local AI (Ollama).
// 4. Still not sure? Don't guess: park the note under a red flag and ask you.

// Everyone you've saved who isn't in the trash: [{id, name, affiliation}]
const allPeople = () => check(sb.from("people_summary").select("id, name, affiliation"));

// Ask the PC's local AI which candidate it is. null = PC or Ollama off (then the flag asks you).
async function askAiWhich(note, name, candidates, clues = "") {
  if (!pcUrl() || !candidates.length) return null;
  try {
    // Give the AI a few earlier notes per candidate so it can tell two Sarahs apart.
    const withNotes = await check(sb.from("people")
      .select("id, name, affiliation, notes(text, created_at)")
      .in("id", candidates.map((c) => c.id))
      .is("notes.deleted_at", null)
      .order("created_at", { referencedTable: "notes", ascending: false })
      .limit(3, { referencedTable: "notes" }));
    const res = await withTimeout(fetch(pcUrl() + "/api/match-person", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note, name, clues, candidates: withNotes.map((p) => ({
        id: p.id, name: p.name, affiliation: p.affiliation, notes: p.notes.map((n) => n.text) })) }),
    }), 30000);
    if (!res.ok) return null;
    const v = await res.json();
    if (v.sure && candidates.some((c) => c.id === v.person_id)) return { sure: true, personId: v.person_id };
    if (v.sure && v.new_person) return { sure: true, newPerson: true, name: v.name || name };
    return { sure: false, question: v.question };
  } catch { return null; }
}

// Turns "a new person called Sarah" into "not sure" when you already have a Sarah.
function guardNewName(verdict, people) {
  if (verdict.sure && verdict.newPerson && nameTaken(verdict.name, people)) {
    return { sure: false, question: `You already have a ${verdict.name}. Is it them, or someone new? ` +
      "Add a last name, affiliation, or how you met." };
  }
  return verdict;
}

async function whoIsIt(note, typedName, typedAff) {
  const people = await allPeople();
  let name = typedName, affiliation = typedAff;
  if (!name || !affiliation) {
    const found = await detectDetails(note, people.map((p) => p.name));
    name = name || found.name;
    affiliation = affiliation || found.affiliation;
  }
  const candidates = findCandidates(name, people);
  let verdict = decideByRules({ name, affiliation, candidates });
  if (!verdict.sure && candidates.length) {
    const ai = await askAiWhich(note, name, candidates);
    if (ai) verdict = ai.sure ? ai : { sure: false, question: ai.question || verdict.question };
  }
  return { verdict: guardNewName(verdict, people), name, affiliation, candidates, people };
}

// Undo for any saved note: remove the note; a brand-new person goes away again, an
// existing one gets their old affiliation back. `after` runs extra steps (e.g. re-flag it).
function offerSavedUndo(data, message, after) {
  const { person_id, note_id, affiliation_before, new_person } = data;
  offerUndo(message, async () => {
    await check(sb.from("notes").update({ deleted_at: nowIso() }).eq("id", note_id));
    await check(sb.from("people").update(new_person ? { deleted_at: nowIso() } : { affiliation: affiliation_before })
      .eq("id", person_id));
    if (after) await after();
    if (new_person) location.hash = "#/";
  });
}

// Save from the home page. Returns the person's id, "flagged", or null on error.
async function fileNote(note, typedName, typedAff) {
  try {
    const { verdict, name, affiliation, candidates, people } = await whoIsIt(note, typedName, typedAff);
    if (!verdict.sure) {
      await check(sb.from("pending_notes").insert({
        text: note, guess_name: name || null, guess_affiliation: affiliation || null,
        candidate_ids: candidates.slice(0, 20).map((c) => c.id), question: verdict.question,
      }));
      flash("⚑ Not sure who that's about, so I didn't guess. Answer the red flag to file it.");
      await loadPending();
      return "flagged";
    }
    const data = verdict.newPerson
      ? await check(sb.rpc("add_note", { p_name: verdict.name, p_text: note, p_affiliation: affiliation || null }))
      : await check(sb.rpc("add_note_to", { p_person_id: verdict.personId, p_text: note, p_affiliation: affiliation || null }));
    const who = verdict.newPerson ? verdict.name : people.find((p) => p.id === verdict.personId).name;
    offerSavedUndo(data, `Filed under ${who}${data.new_person ? " (new)" : ""}.`);
    return data.person_id;
  } catch (err) { flash(friendly(err)); return null; }
}

$("note-form").onsubmit = async (e) => {
  e.preventDefault();
  $("save-btn").disabled = true;
  $("save-btn").textContent = "Filing…";
  try {
    const id = await fileNote($("note").value.trim(), $("note-name").value.trim(), $("note-aff").value.trim());
    if (id) { $("note").value = ""; $("note-name").value = ""; $("note-aff").value = ""; }
    if (id && id !== "flagged") location.hash = `#/person/${id}`;
  } finally { $("save-btn").disabled = false; $("save-btn").textContent = "Save note"; }
};

// ---------- "Needs clarifying": the red flags ----------
let pending = [];
async function loadPending() {
  if (!user) return;
  const { data, error } = await sb.from("pending_notes").select("*").order("created_at");
  if (error) return;                        // e.g. the database hasn't been updated yet
  pending = data;
  const ids = [...new Set(data.flatMap((p) => p.candidate_ids))];
  const people = ids.length
    ? await check(sb.from("people_summary").select("id, name, affiliation").in("id", ids)) : [];
  renderPending(people);
}

function el(tag, props = {}, ...children) {   // tiny helper: el("p", {className: "x"}, "text")
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function renderPending(people) {
  $("inbox").hidden = pending.length === 0;
  $("flag-badge").hidden = pending.length === 0;
  $("flag-badge").textContent = `⚑ ${pending.length}`;
  $("inbox-count").textContent = pending.length;
  const list = $("inbox-list");
  list.replaceChildren();
  for (const pend of pending) {
    const choices = el("div", { className: "choices" });
    for (const id of pend.candidate_ids) {
      const p = people.find((x) => x.id === id);
      if (!p) continue;                                 // deleted since
      const b = el("button", { type: "button", className: "secondary" },
        p.name, ...(p.affiliation ? [el("span", { className: "aff" }, p.affiliation)] : []));
      b.onclick = () => resolvePending(pend, { personId: p.id }, p.name);
      choices.append(b);
    }
    // "New person": a small form with the name filled in, so you can add a last name.
    const newForm = el("form", { className: "search", hidden: true });
    const newName = el("input", { value: pend.guess_name || "", placeholder: "Full name, e.g. Sarah Kim" });
    newForm.append(newName, el("button", { type: "submit" }, "Create"));
    newForm.onsubmit = (e) => {
      e.preventDefault();
      if (newName.value.trim()) resolvePending(pend, { newName: newName.value.trim() }, newName.value.trim());
    };
    const newBtn = el("button", { type: "button", className: "secondary" }, "+ New person");
    newBtn.onclick = () => { newForm.hidden = false; newName.focus(); };
    choices.append(newBtn);

    // Or just answer in your own words: "Chen", "from PDS", "the one I met at the hackathon".
    const answerForm = el("form", { className: "search" });
    const answer = el("input", { placeholder: "Last name, affiliation, or how you met" });
    const go = el("button", { type: "submit" }, "Answer");
    answerForm.append(answer, go);
    answerForm.onsubmit = async (e) => {
      e.preventDefault();
      if (!answer.value.trim()) return;
      go.disabled = true; go.textContent = "…";
      try { await answerFlag(pend, answer.value.trim()); } finally { go.disabled = false; go.textContent = "Answer"; }
    };

    const del = el("button", { type: "button", className: "link" }, "delete this note");
    del.onclick = async () => {
      try { await check(sb.from("pending_notes").delete().eq("id", pend.id)); } catch (err) { return flash(friendly(err)); }
      const { id, user_id, created_at, ...copy } = pend;
      offerUndo("Note deleted.", () => check(sb.from("pending_notes").insert(copy)));
      loadPending();
    };

    list.append(el("div", { className: "flag" },
      el("p", { className: "flag-q" }, "⚑ " + (pend.question || "Who is this note about?")),
      el("blockquote", {}, pend.text),
      ...(pend.clues ? [el("p", { className: "muted" }, "You said: " + pend.clues)] : []),
      choices, newForm, answerForm, del));
  }
}

// File a flagged note under a person you picked (personId) or a new person (newName).
async function resolvePending(pend, choice, label) {
  try {
    const data = await check(sb.rpc("file_pending_note", {
      p_pending_id: pend.id, p_person_id: choice.personId ?? null, p_new_name: choice.newName ?? null }));
    const { id, user_id, created_at, ...copy } = pend;
    // Undo puts the red flag back, exactly as it was.
    offerSavedUndo(data, `Filed under ${label}.`, () => check(sb.from("pending_notes").insert(copy)));
  } catch (err) { flash(friendly(err)); }
  await loadPending();
  if (!$("view-home").hidden) loadPeople($("q").value.trim());
}

// Your typed answer to a flag. Clear answer -> filed. Still unclear -> the flag stays, updated.
async function answerFlag(pend, answer) {
  const people = await allPeople();
  const clues = [pend.clues, answer].filter(Boolean).join("; ").slice(0, 600);
  const looksLikeName = /^[\p{L}'-]+(\s+[\p{L}'-]+){0,2}$/u.test(answer);
  const titled = answer.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  let name = pend.guess_name;
  if (!name) {                     // the flag asked "who is this?": your answer is the name
    name = looksLikeName ? titled : (await detectDetails(answer, people.map((p) => p.name))).name;
  }
  const candidates = findCandidates(name, people);
  let verdict;
  if (!pend.guess_name || (looksLikeName && answer.includes(" ") && firstName(answer) === firstName(name))) {
    // You typed a name ("Sarah Kim"): it's that person if saved, otherwise someone new.
    const full = pend.guess_name ? titled : name;
    const exact = candidates.filter((c) => c.name.toLowerCase().split(/\s+/).join(" ") === full.toLowerCase());
    if (exact.length === 1) verdict = { sure: true, personId: exact[0].id };
    else if (full.includes(" ") && !nameTaken(full, people)) verdict = { sure: true, newPerson: true, name: full };
    else verdict = decideByRules({ name: full, affiliation: pend.guess_affiliation, candidates });
  } else {
    verdict = decideByAnswer(answer, candidates);            // "Chen", "PDS"...
  }
  if (!verdict.sure && candidates.length) {
    const ai = await askAiWhich(pend.text, name, candidates, clues);
    if (ai) verdict = ai.sure ? ai : { sure: false, question: ai.question };
  }
  verdict = guardNewName(verdict, people);
  if (verdict.sure) {
    const label = verdict.newPerson ? verdict.name : people.find((p) => p.id === verdict.personId).name;
    return resolvePending(pend, verdict.newPerson ? { newName: verdict.name } : { personId: verdict.personId }, label);
  }
  try {
    await check(sb.from("pending_notes").update({
      guess_name: name || null, candidate_ids: candidates.slice(0, 20).map((c) => c.id), clues,
      question: verdict.question || "Still not sure. Tap the right person below, or “+ New person”.",
    }).eq("id", pend.id));
  } catch (err) { flash(friendly(err)); }
  await loadPending();
}

$("flag-badge").onclick = () => $("inbox").scrollIntoView({ behavior: "smooth" });

// ---------- one person ----------
let currentPerson = null;
async function showPerson(id) {
  const { data, error } = await sb.from("people")
    .select("id, name, affiliation, notes(id, text, created_at)")
    .eq("id", id)
    .is("deleted_at", null)                               // person not in the trash
    .is("notes.deleted_at", null)                         // only notes not in the trash
    .order("created_at", { referencedTable: "notes", ascending: false })
    .maybeSingle();
  if (error) return flash(friendly(error));
  if (!data) { location.hash = "#/"; return; }
  currentPerson = data;
  show("person");
  $("person-name").textContent = data.name;
  $("person-aff").value = data.affiliation || "";
  $("person-note").placeholder = `Add another note about ${data.name}`;
  if (!data.notes.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No notes yet.";
    $("person-notes").replaceChildren(p);
    return;
  }
  const box = $("person-notes");
  box.replaceChildren();
  for (const n of data.notes) {
    const div = document.createElement("div");
    div.className = "note";
    const when = document.createElement("div");
    when.className = "muted";
    when.textContent = new Date(n.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const p = document.createElement("p");
    p.textContent = n.text;
    const del = document.createElement("button");
    del.className = "link";
    del.textContent = "delete";
    del.onclick = async () => {
      try {
        await check(sb.from("notes").update({ deleted_at: nowIso() }).eq("id", n.id));
      } catch (err) { return flash(friendly(err)); }
      offerUndo("Note deleted.", () => check(sb.from("notes").update({ deleted_at: null }).eq("id", n.id)));
      showPerson(id);
    };
    div.append(when, p, del);
    box.append(div);
  }
}
// On a person's page there's nothing to work out: the note goes to this exact person.
$("person-form").onsubmit = async (e) => {
  e.preventDefault();
  const p = currentPerson, note = $("person-note").value.trim();
  try {
    const data = await check(sb.rpc("add_note_to",
      { p_person_id: p.id, p_text: note, p_affiliation: affiliationByRules(note, p.name) }));
    offerSavedUndo(data, `Saved under ${p.name}.`);
  } catch (err) { return flash(friendly(err)); }
  $("person-note").value = "";
  showPerson(p.id);
};

$("aff-form").onsubmit = async (e) => {
  e.preventDefault();
  const p = currentPerson, before = p.affiliation || "", after = $("person-aff").value.trim();
  if (after === before) return;
  try {
    await check(sb.from("people").update({ affiliation: after }).eq("id", p.id));
  } catch (err) { return flash(friendly(err)); }
  offerUndo("Affiliation saved.", () => check(sb.from("people").update({ affiliation: before }).eq("id", p.id)));
  showPerson(p.id);
};

$("delete-person").onclick = async () => {
  const p = currentPerson;
  try {
    await check(sb.from("people").update({ deleted_at: nowIso() }).eq("id", p.id));
  } catch (err) { return flash(friendly(err)); }
  offerUndo(`Deleted ${p.name}.`, async () => {
    await check(sb.from("people").update({ deleted_at: null }).eq("id", p.id));
    location.hash = `#/person/${p.id}`;
  });
  location.hash = "#/";
};

// ---------- settings ----------
function showSettings() {
  show("settings");
  $("who").textContent = user.email;
  $("pc-url").value = pcUrl();
}
$("pc-save").onclick = () => {
  localStorage.setItem("pm_pc_url", $("pc-url").value.trim());
  $("pc-status").textContent = "Saved.";
};
$("pc-test").onclick = async () => {
  const url = $("pc-url").value.trim().replace(/\/+$/, "");
  $("pc-status").textContent = "Checking…";
  try {
    const res = await withTimeout(fetch(url + "/health"), 5000);
    $("pc-status").textContent = res.ok ? "✅ Your PC is reachable." : `PC answered with an error (${res.status}).`;
  } catch {
    $("pc-status").textContent = "❌ Can't reach it. Is the PC on, with people-memory and Tailscale running?";
  }
};

// ---------- voice ----------
// The Talk button tries, in order:
//   1. Your PC helper (if set in settings and switched on): record here, transcribe on the
//      PC with Whisper. Free and private: the audio only goes to your own PC.
//   2. The browser's built-in speech-to-text (Chrome, Edge, Safari). Free, no key needed.
//      Chrome and Edge send the audio to Google/Microsoft to turn it into text.
//   3. A tip for this device's own dictation shortcut.
let recorder = null, chunks = [], speech = null;

const addToNote = (text) => {
  text = text.trim();
  if (text) $("note").value = ($("note").value.trim() ? $("note").value.trim() + " " : "") + text;
};
const setMicButton = (on) => {
  $("mic").textContent = on ? "■ Stop" : "🎙 Talk";
  $("mic").classList.toggle("recording", on);
};
function dictationTip() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|Android/i.test(ua)) return "Tap the 🎤 on your keyboard to dictate.";
  if (/Mac/i.test(ua)) return "Use Mac dictation: click in the note box, then press Fn (🌐) twice.";
  if (/Windows/i.test(ua)) return "Use Windows dictation: click in the note box, then press Windows key + H.";
  return "Use your device's dictation feature to type by voice.";
}
async function pcReachable() {
  try { return (await withTimeout(fetch(pcUrl() + "/health"), 3000)).ok; } catch { return false; }
}

// Option 2: speech-to-text built into the browser.
function startBrowserSpeech() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return false;
  const status = $("mic-status");
  const before = $("note").value;
  let finalText = "";
  speech = new Recognition();
  speech.lang = navigator.language || "en-US";
  speech.continuous = true;          // keep listening through pauses until you press Stop
  speech.interimResults = true;      // show words as you speak
  speech.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalText += e.results[i][0].transcript + " ";
      else interim += e.results[i][0].transcript;
    }
    $("note").value = before;
    addToNote(finalText + interim);
  };
  speech.onerror = (e) => {
    status.textContent = e.error === "not-allowed"
      ? "The browser blocked the microphone. Allow it (lock icon in the address bar) and try again."
      : `Speech-to-text stopped (${e.error}). ${dictationTip()}`;
  };
  speech.onend = () => {
    speech = null;
    setMicButton(false);
    if (!/blocked|stopped/.test(status.textContent)) status.textContent = "Check the text, then Save note.";
  };
  speech.start();
  setMicButton(true);
  status.textContent = "Listening… speak, then press Stop.";
  return true;
}

$("mic").onclick = async () => {
  const status = $("mic-status");
  if (recorder && recorder.state === "recording") return recorder.stop();
  if (speech) return speech.stop();
  if (!pcUrl() || !(await pcReachable())) {
    if (startBrowserSpeech()) return;
    status.textContent = dictationTip();
    $("note").focus();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setMicButton(false);
      status.textContent = "Transcribing on your PC…";
      const blob = new Blob(chunks, { type: recorder.mimeType });
      const form = new FormData();
      form.append("audio", blob, "note" + (blob.type.includes("mp4") ? ".mp4" : ".webm"));
      try {
        const res = await withTimeout(fetch(pcUrl() + "/api/transcribe", { method: "POST", body: form }), 120000);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.status);
        addToNote(data.text);
        status.textContent = "Check the text, then Save note.";
      } catch (err) {
        status.textContent = "Couldn't reach your PC for transcription. " + dictationTip();
      }
    };
    recorder.start();
    setMicButton(true);
    status.textContent = "Listening (Whisper on your PC)… press Stop when you're done.";
  } catch (err) {
    status.textContent = err.name === "NotAllowedError"
      ? "The browser blocked the microphone. Allow it (lock icon in the address bar) and try again."
      : "Mic error: " + err.message + ". " + dictationTip();
  }
};

// ---------- installable app + offline page ----------
// When an update is published, the new service worker takes over and the page reloads
// once by itself, so you never get stuck on an old copy of the app.
// (Files load as app.js?v=8 etc.: bump that number in index.html, app.js and sw.js on each release.)
if ("serviceWorker" in navigator) {
  const hadWorker = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadWorker && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
}
