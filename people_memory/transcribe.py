"""transcribe.py - turn a voice recording into text, for free, on this PC.

We use faster-whisper: OpenAI's open-source Whisper model, re-packaged to run faster.
The model downloads once (~500 MB for "small") and then works offline.

GPU vs CPU: it tries your NVIDIA GPU first (much faster) and falls back to the CPU
if the CUDA libraries aren't found. Either way, the audio never leaves your PC.
"""

import glob
import os
import site
import sys
import tempfile
import threading

MODEL_SIZE = os.environ.get("PM_WHISPER_MODEL", "small")   # tiny/base/small/medium/large-v3
_model = None
_lock = threading.Lock()   # only one recording is transcribed at a time (GPU memory is shared)


def _add_cuda_dll_dirs():
    """On Windows, pip's nvidia-* packages put their DLLs in folders Python doesn't search.
    os.add_dll_directory tells Windows where to look for them."""
    if sys.platform != "win32":
        return
    roots = site.getsitepackages() + [site.getusersitepackages()]
    for root in roots:
        for bin_dir in glob.glob(os.path.join(root, "nvidia", "*", "bin")):
            os.add_dll_directory(bin_dir)
            os.environ["PATH"] = bin_dir + os.pathsep + os.environ["PATH"]


def _load_model():
    """Load Whisper once and keep it in memory (loading takes a few seconds)."""
    global _model
    if _model is not None:
        return _model
    _add_cuda_dll_dirs()
    import ctranslate2
    from faster_whisper import WhisperModel

    if ctranslate2.get_cuda_device_count() > 0:
        try:
            # GTX 10-series cards are fast at int8 but not at float16, so prefer int8.
            supported = ctranslate2.get_supported_compute_types("cuda")
            compute = "int8" if "int8" in supported else "float32"
            _model = WhisperModel(MODEL_SIZE, device="cuda", compute_type=compute)
            _model.device_used = f"cuda/{compute}"
            return _model
        except Exception as e:  # missing DLLs, out of GPU memory, ...
            print("GPU Whisper failed, using CPU instead:", e)
    _model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
    _model.device_used = "cpu/int8"
    return _model


def transcribe_file(path):
    """Transcribe an audio file (wav, mp3, m4a, webm, ...). Returns the text."""
    with _lock:
        model = _load_model()
        # vad_filter skips silence; beam_size 5 = slightly slower, more accurate.
        segments, _info = model.transcribe(path, language="en", vad_filter=True, beam_size=5)
        return " ".join(s.text.strip() for s in segments).strip()


def transcribe_bytes(data, suffix=".webm"):
    """Save uploaded bytes to a temporary file, transcribe it, then delete the file
    (recordings are not kept)."""
    fd, path = tempfile.mkstemp(suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        return transcribe_file(path)
    finally:
        os.remove(path)


def device():
    return getattr(_model, "device_used", "not loaded yet")
