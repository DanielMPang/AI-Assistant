import hashlib
import json
import os
import re
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, File, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from faster_whisper import WhisperModel

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
STORAGE_DIR = BASE_DIR / "storage"
AUDIO_DIR = STORAGE_DIR / "audio"
TX_DIR = STORAGE_DIR / "transcripts"

for d in (AUDIO_DIR, TX_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI()

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

MODEL_NAME = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE)

def safe_name(name: str) -> str:
    name = name or "audio"
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name)
    return name[:120]

def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

@app.get("/", response_class=HTMLResponse)
def index():
    return FileResponse(str(STATIC_DIR / "index.html"))

@app.get("/healthz")
def healthz():
    return {"ok": True, "model": MODEL_NAME, "device": DEVICE, "compute_type": COMPUTE_TYPE}

@app.post("/api/transcribe")
async def transcribe(file: UploadFile = File(...)):
    try:
        ts = datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")
        original = safe_name(file.filename)
        audio_path = AUDIO_DIR / f"{ts}_{original}"

        data = await file.read()
        if not data:
            return JSONResponse({"error": "Empty upload"}, status_code=400)

        audio_path.write_bytes(data)
        audio_hash = sha256_file(audio_path)

        segments_iter, info = model.transcribe(
            str(audio_path),
            beam_size=5,
            vad_filter=True,
        )

        segments = []
        text_parts = []
        for s in segments_iter:
            seg = {
                "start": float(s.start),
                "end": float(s.end),
                "text": s.text.strip(),
            }
            segments.append(seg)
            if seg["text"]:
                text_parts.append(seg["text"])

        full_text = " ".join(text_parts).strip()
        base_id = f"{ts}_{audio_hash[:12]}"

        txt_path = TX_DIR / f"{base_id}.txt"
        json_path = TX_DIR / f"{base_id}.json"

        txt_path.write_text(full_text + ("\n" if full_text else ""), encoding="utf-8")

        payload = {
            "id": base_id,
            "created_utc": ts,
            "model": MODEL_NAME,
            "device": DEVICE,
            "compute_type": COMPUTE_TYPE,
            "language": getattr(info, "language", None),
            "language_probability": getattr(info, "language_probability", None),
            "source_filename": file.filename,
            "stored_audio_path": str(audio_path.relative_to(BASE_DIR)),
            "audio_sha256": audio_hash,
            "text": full_text,
            "segments": segments,
        }
        json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        return {
            "id": base_id,
            "text": full_text,
            "saved": {
                "txt": str(txt_path.relative_to(BASE_DIR)),
                "json": str(json_path.relative_to(BASE_DIR)),
            },
        }
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=500)


# Allow edits to text to save
from fastapi import Body

@app.post("/api/save_edit")
async def save_edit(payload: dict = Body(...)):
    tid = payload.get("id")
    text = payload.get("text", "")
    if not tid:
        return JSONResponse({"error": "Missing id"}, status_code=400)

    p = TX_DIR / f"{tid}.edited.txt"
    p.write_text(text + ("\n" if text else ""), encoding="utf-8")
    return {"ok": True, "saved": str(p.relative_to(BASE_DIR))}
