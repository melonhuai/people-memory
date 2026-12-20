# people-memory

Save quick notes about people you meet, then pull them up before you talk to them again.

Type `met Sarah at the PDS mixer, pre-dent, loves matcha` and it files the note under **Sarah** with today's date. Search "Sarah" (or "matcha") later to see everything.

Everything runs on your own computer. Notes are stored in a local SQLite file (`data/people.db`), and the optional AI name-detection uses a free local model through [Ollama](https://ollama.com). No paid APIs and no cloud.

## Run it (Windows)

```powershell
py -m pip install -r requirements.txt
py -m people_memory.app
```

Then open http://127.0.0.1:5000.

### Optional: smarter name detection with Ollama

Without Ollama, the app uses simple rules ("met X", "X: ...", a capitalized word, or a name you've already saved). With Ollama it asks a local model instead:

```powershell
winget install Ollama.Ollama
ollama pull qwen2.5:7b
```

Change the model with the `PM_OLLAMA_MODEL` environment variable (for example `llama3.2:3b` for a smaller one).

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `PM_DATA_DIR` | `./data` | Folder holding `people.db` |
| `PM_HOST` | `127.0.0.1` | Who can reach the app |
| `PM_PORT` | `5000` | Port |
| `PM_OLLAMA_URL` | `http://localhost:11434` | Ollama address |
| `PM_OLLAMA_MODEL` | `qwen2.5:7b` | Model for name detection |

## Privacy

`data/`, all `.db` files and audio recordings are in `.gitignore`, so your notes never end up on GitHub.

## Tests

```powershell
py -m unittest discover tests
```

## Project layout

```
people_memory/
  app.py        web routes (Flask) + JSON API
  db.py         SQLite storage
  parser.py     figures out who a note is about
  templates/    HTML pages
  static/       CSS
tests/          automated checks
```

## Roadmap

- [x] v1: web app on the PC, SQLite, auto name detection
- [ ] v2: use it from Mac and iPhone over Tailscale
- [ ] v3: voice notes, transcribed locally with Whisper
- [ ] v4: MCP server so other AI assistants can read and add notes

## Progress log

- 2026-12-20: v1 works. Add notes, auto-detect names (Ollama or rules), search, delete.

---

Built with AI help; idea, design and decisions are mine.

MIT licensed.
