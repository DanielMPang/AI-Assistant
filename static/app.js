const fileInput = document.getElementById("file");
const btn = document.getElementById("btn");
const recBtn = document.getElementById("recBtn");
const saveBtn = document.getElementById("saveBtn");
const copyBtn = document.getElementById("copyBtn");
const clearBtn = document.getElementById("clearBtn");

const filenameEl = document.getElementById("filename");
const statusEl = document.getElementById("status");
const timerEl = document.getElementById("timer");
const savedEl = document.getElementById("saved");
const editSavedEl = document.getElementById("editSaved");
const outEl = document.getElementById("out");

function setStatus(s) { statusEl.textContent = s; }
function fmtTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

let currentId = null;

let recording = false;
let mediaRecorder = null;
let stream = null;
let chunks = [];
let tick = null;
let startTs = 0;

function startTimer() {
  startTs = Date.now();
  timerEl.textContent = "00:00";
  tick = setInterval(() => {
    timerEl.textContent = fmtTime(Date.now() - startTs);
  }, 250);
}

function stopTimer() {
  if (tick) clearInterval(tick);
  tick = null;
  timerEl.textContent = "00:00";
}

function pickMimeType() {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4",
    ""
  ];
  for (const t of candidates) {
    if (!t) return "";
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

function resetForNewTranscript() {
  currentId = null;
  saveBtn.disabled = true;
  editSavedEl.textContent = "—";
  savedEl.textContent = "—";
  outEl.value = "";
}

async function ensureRecorder() {
  if (mediaRecorder) return;
  stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = pickMimeType();
  mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  mediaRecorder.onstop = async () => {
    const type = mediaRecorder.mimeType || "audio/webm";
    const blob = new Blob(chunks, { type });
    chunks = [];
    await transcribeBlob(blob, type);

    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    mediaRecorder = null;
  };
}

async function transcribeFormData(fd) {
  recBtn.disabled = true;
  btn.disabled = true;
  saveBtn.disabled = true;

  try {
    setStatus("Transcribing...");
    const resp = await fetch("/api/transcribe", { method: "POST", body: fd });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);

    currentId = data.id || null;
    outEl.value = (data.text || "").trim();
    savedEl.textContent = data.saved ? `${data.saved.txt} , ${data.saved.json}` : "—";
    editSavedEl.textContent = "—";
    saveBtn.disabled = !currentId;
    setStatus("Done");
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  } finally {
    recBtn.disabled = false;
    btn.disabled = false;
  }
}

async function transcribeBlob(blob, mimeType) {
  resetForNewTranscript();

  const fd = new FormData();
  const ext =
    mimeType.includes("mp4") ? "m4a" :
    mimeType.includes("ogg") ? "ogg" :
    "webm";
  fd.append("file", blob, `recording.${ext}`);

  await transcribeFormData(fd);
}

async function saveEdits() {
  if (!currentId) {
    setStatus("No transcript id to save");
    return;
  }

  const payload = { id: currentId, text: outEl.value || "" };

  recBtn.disabled = true;
  btn.disabled = true;
  saveBtn.disabled = true;

  try {
    setStatus("Saving edits...");
    const resp = await fetch("/api/save_edit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);

    editSavedEl.textContent = data.saved || "Saved";
    setStatus("Edits saved");
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  } finally {
    recBtn.disabled = false;
    btn.disabled = false;
    saveBtn.disabled = !currentId;
  }
}

async function startRecording() {
  if (recording) return;
  resetForNewTranscript();
  await ensureRecorder();

  recording = true;
  recBtn.classList.add("recording");
  setStatus("Recording");
  startTimer();
  mediaRecorder.start();
}

async function stopRecording() {
  if (!recording) return;
  recording = false;
  recBtn.classList.remove("recording");
  stopTimer();
  setStatus("Uploading...");
  try {
    mediaRecorder.stop();
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  }
}

recBtn.addEventListener("click", async () => {
  try {
    if (!recording) await startRecording();
    else await stopRecording();
  } catch (e) {
    setStatus(`Error: ${e.message}`);
  }
});

btn.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", async () => {
  const f = fileInput.files && fileInput.files[0];
  if (!f) return;

  resetForNewTranscript();
  filenameEl.textContent = f.name;
  setStatus("Uploading...");

  const fd = new FormData();
  fd.append("file", f, f.name);

  await transcribeFormData(fd);
});

saveBtn.addEventListener("click", saveEdits);

copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(outEl.value || "");
    setStatus("Copied");
  } catch {
    setStatus("Copy failed");
  }
});

clearBtn.addEventListener("click", () => {
  outEl.value = "";
  setStatus("Cleared");
});
