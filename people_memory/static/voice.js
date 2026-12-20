// voice.js - v3: tap "Talk", speak, tap "Stop". The recording goes to the PC, Whisper
// turns it into text, and the text lands in the note box for you to check and save.
// Uses the browser's MediaRecorder API (works in Chrome, Edge, and Safari on iPhone/Mac).
// The mic only works on https:// pages or on localhost, so use the Tailscale https address.

const micBtn = document.getElementById("mic");
const status = document.getElementById("mic-status");
const noteBox = document.getElementById("note");
let recorder = null;
let chunks = [];

function pickType() {
  // Each browser records in a different format: Chrome/Edge -> webm, Safari -> mp4.
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

async function start() {
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    status.textContent = "This page can't use the mic. Open it via the https:// Tailscale address.";
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const type = pickType();
  recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());          // turn the mic light off
    await upload(new Blob(chunks, { type: recorder.mimeType }));
  };
  recorder.start();
  micBtn.textContent = "■ Stop";
  micBtn.classList.add("recording");
  status.textContent = "Listening… tap Stop when you're done.";
}

async function upload(blob) {
  micBtn.disabled = true;
  status.textContent = "Transcribing on your PC…";
  const ext = blob.type.includes("mp4") ? ".mp4" : ".webm";
  const form = new FormData();
  form.append("audio", blob, "note" + ext);
  try {
    const res = await fetch("/api/transcribe", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    noteBox.value = (noteBox.value ? noteBox.value + " " : "") + data.text;
    status.textContent = data.text ? "Check the text, then Save note." : "Didn't catch anything. Try again?";
    noteBox.focus();
  } catch (err) {
    status.textContent = "Transcription failed: " + err.message;
  } finally {
    micBtn.disabled = false;
    micBtn.textContent = "🎙 Talk";
    micBtn.classList.remove("recording");
  }
}

micBtn?.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") recorder.stop();
  else start().catch((e) => (status.textContent = "Mic error: " + e.message));
});
