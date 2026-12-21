// app.js - the cloud version of people-memory.
//
//   Browser (this file) ──login + data──► Supabase (free: Postgres + Auth)
//          │
//          └──(optional)──► your PC helper over Tailscale: Whisper voice + local AI names
//
// Everything about who-sees-what is enforced by the database (Row Level Security),
// so this file only has to call it. Text is always inserted with textContent (never
// innerHTML), so a note containing "<script>" is shown, not run.

import { affiliationByRules, matchKnown, nameByRules } from "./names.js?v=7";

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
  if (!user) return show("auth");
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
async function detectDetails(note) {
  let ai = {};
  if (pcUrl()) {                       // ask the PC's local AI (Ollama) if it's reachable
    try {
      const res = await withTimeout(fetch(pcUrl() + "/api/extract-name", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, known: knownNames }),
      }), 8000);
      if (res.ok) ai = await res.json();
    } catch { /* PC is off or unreachable: use the rules */ }
  }
  const name = matchKnown(note, knownNames) || ai.name || nameByRules(note);
  const affiliation = ai.affiliation || affiliationByRules(note, name);
  return { name, affiliation };
}

// Saves a note; returns the person's id (or null). Offers Undo for the new note.
async function saveNote(note, name, affiliation) {
  if (!name || !affiliation) {
    const found = await detectDetails(note);
    name = name || found.name;
    affiliation = affiliation || found.affiliation;
  }
  if (!name) {
    flash("I couldn't tell who this note is about. Type their name and save again.");
    $("note-name").required = true;
    $("note-name").focus();
    return null;
  }
  const { data, error } = await sb.rpc("add_note",
    { p_name: name, p_text: note, p_affiliation: affiliation || null });
  if (error) { flash(friendly(error)); return null; }
  const { person_id, note_id, affiliation_before, new_person } = data;
  offerUndo(`Saved under ${name}${affiliation ? ` (${affiliation})` : ""}.`, async () => {
    await check(sb.from("notes").update({ deleted_at: nowIso() }).eq("id", note_id));
    // A brand-new person goes away again; an existing one gets their old affiliation back.
    await check(sb.from("people").update(new_person ? { deleted_at: nowIso() } : { affiliation: affiliation_before })
      .eq("id", person_id));
    if (new_person) location.hash = "#/";
  });
  return person_id;
}

$("note-form").onsubmit = async (e) => {
  e.preventDefault();
  $("save-btn").disabled = true;
  try {
    const id = await saveNote($("note").value.trim(), $("note-name").value.trim(), $("note-aff").value.trim());
    if (id) {
      $("note").value = ""; $("note-name").value = ""; $("note-aff").value = "";
      $("note-name").required = false;
      location.hash = `#/person/${id}`;
    }
  } finally { $("save-btn").disabled = false; }
};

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
$("person-form").onsubmit = async (e) => {
  e.preventDefault();
  if (await saveNote($("person-note").value.trim(), currentPerson.name)) {
    $("person-note").value = "";
    showPerson(currentPerson.id);
  }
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
// (Files load as app.js?v=7 etc.: bump that number in index.html, app.js and sw.js on each release.)
if ("serviceWorker" in navigator) {
  const hadWorker = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadWorker && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
}
