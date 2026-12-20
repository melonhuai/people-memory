// app.js - the cloud version of people-memory.
//
//   Browser (this file) ──login + data──► Supabase (free: Postgres + Auth)
//          │
//          └──(optional)──► your PC helper over Tailscale: Whisper voice + local AI names
//
// Everything about who-sees-what is enforced by the database (Row Level Security),
// so this file only has to call it. Text is always inserted with textContent (never
// innerHTML), so a note containing "<script>" is shown, not run.

import { matchKnown, nameByRules } from "./names.js";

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
  // Supabase hides trigger messages on sign-up behind a generic error.
  if (/Database error saving new user/i.test(m)) return "Sign-ups are full right now (free plan). Sorry!";
  return m;
}
const pcUrl = () => (localStorage.getItem("pm_pc_url") || "").replace(/\/+$/, "");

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
  await loadPeople($("q").value);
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
  const { data, error } = signingUp
    ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } })
    : await sb.auth.signInWithPassword({ email, password });
  if (error) return flash(friendly(error));
  if (signingUp && !data.session) flash("Check your email to confirm your account, then sign in.");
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
async function loadPeople(q = "") {
  const { data, error } = await sb.rpc("search_people", { q });
  if (error) return flash(friendly(error));
  if (!q) knownNames = data.map((p) => p.name);
  const ul = $("people");
  ul.replaceChildren();
  for (const p of data) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#/person/${p.id}`;
    const name = document.createElement("strong");
    name.textContent = p.name;
    const meta = document.createElement("span");
    meta.className = "muted";
    meta.textContent = `${p.note_count} note${p.note_count === 1 ? "" : "s"}` +
      (p.last_seen ? ` · last ${p.last_seen.slice(0, 10)}` : "");
    a.append(name, meta);
    li.append(a);
    ul.append(li);
  }
  $("people-empty").hidden = data.length > 0;
  $("people-empty").textContent = q ? "No matches." : "No people yet. Add your first note above.";
}
$("search-form").onsubmit = (e) => { e.preventDefault(); loadPeople($("q").value.trim()); };

// ---------- who is this note about? ----------
async function detectName(note) {
  const known = matchKnown(note, knownNames);
  if (known) return known;
  if (pcUrl()) {                       // ask the PC's local AI (Ollama) if it's reachable
    try {
      const res = await withTimeout(fetch(pcUrl() + "/api/extract-name", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, known: knownNames }),
      }), 8000);
      if (res.ok) { const { name } = await res.json(); if (name) return name; }
    } catch { /* PC is off or unreachable: fall through to the rules */ }
  }
  return nameByRules(note);
}

async function saveNote(note, name) {
  name = name || (await detectName(note));
  if (!name) {
    flash("I couldn't tell who this note is about. Type their name and save again.");
    $("note-name").required = true;
    $("note-name").focus();
    return null;
  }
  const { data: personId, error } = await sb.rpc("add_note", { p_name: name, p_text: note });
  if (error) { flash(friendly(error)); return null; }
  flash(`Saved under ${name}.`);
  return personId;
}

$("note-form").onsubmit = async (e) => {
  e.preventDefault();
  $("save-btn").disabled = true;
  try {
    const id = await saveNote($("note").value.trim(), $("note-name").value.trim());
    if (id) {
      $("note").value = ""; $("note-name").value = ""; $("note-name").required = false;
      location.hash = `#/person/${id}`;
    }
  } finally { $("save-btn").disabled = false; }
};

// ---------- one person ----------
let currentPerson = null;
async function showPerson(id) {
  const { data, error } = await sb.from("people")
    .select("id, name, notes(id, text, created_at)")
    .eq("id", id)
    .order("created_at", { referencedTable: "notes", ascending: false })
    .maybeSingle();
  if (error) return flash(friendly(error));
  if (!data) { location.hash = "#/"; return; }
  currentPerson = data;
  show("person");
  $("person-name").textContent = data.name;
  $("person-note").placeholder = `Add another note about ${data.name}`;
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
      if (!confirm("Delete this note?")) return;
      const { error } = await sb.from("notes").delete().eq("id", n.id);
      if (error) return flash(friendly(error));
      showPerson(id);  // the database removes the person if this was their last note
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
// With a PC helper: record here, transcribe on the PC with Whisper (free, private).
// Without one: use the microphone key on your phone's keyboard (also free).
let recorder = null, chunks = [];
$("mic").onclick = async () => {
  const status = $("mic-status");
  if (recorder && recorder.state === "recording") return recorder.stop();
  if (!pcUrl()) {
    status.textContent = "Tip: tap the 🎤 on your keyboard to dictate. (Or add your PC helper in settings for Whisper.)";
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
      $("mic").textContent = "🎙 Talk"; $("mic").classList.remove("recording");
      status.textContent = "Transcribing on your PC…";
      const blob = new Blob(chunks, { type: recorder.mimeType });
      const form = new FormData();
      form.append("audio", blob, "note" + (blob.type.includes("mp4") ? ".mp4" : ".webm"));
      try {
        const res = await withTimeout(fetch(pcUrl() + "/api/transcribe", { method: "POST", body: form }), 120000);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.status);
        $("note").value = ($("note").value ? $("note").value + " " : "") + data.text;
        status.textContent = "Check the text, then Save note.";
      } catch (err) {
        status.textContent = "Couldn't reach your PC for transcription. Try the keyboard 🎤 instead.";
      }
    };
    recorder.start();
    $("mic").textContent = "■ Stop"; $("mic").classList.add("recording");
    status.textContent = "Listening… tap Stop when you're done.";
  } catch (err) {
    status.textContent = "Mic error: " + err.message;
  }
};

// ---------- installable app + offline page ----------
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
