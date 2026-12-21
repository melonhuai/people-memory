# people-memory

Save quick notes about people you meet, then pull them up before you talk to them again.

Type `met Sarah at the PDS mixer, pre-dent, loves matcha` and it files the note under **Sarah** with today's date. Search "Sarah" (or "matcha") later to see everything.

Everything runs on your own computer. Notes are stored in a local SQLite file (`data/people.db`), and the optional AI name-detection uses a free local model through [Ollama](https://ollama.com). No paid APIs and no cloud.

New to the code? [LEARNING.md](LEARNING.md) explains how every part works, in plain English.

## Run it (Windows)

```powershell
py -m pip install -r requirements.txt
py -m people_memory.app
```

Then open http://127.0.0.1:5000.

### Make it an app (shortcuts)

```powershell
py -m venv $env:USERPROFILE\.people-memory\venv
& "$env:USERPROFILE\.people-memory\venv\Scripts\python.exe" -m pip install -r requirements.txt
powershell -ExecutionPolicy Bypass -File scripts\install_shortcuts.ps1
```

This adds a **People Memory** icon to the Desktop and Start menu. Clicking it starts the server if it isn't already running (with no console window) and opens the app in its own window. A Startup shortcut also starts the server quietly when you log in, so your phone can reach it whenever the PC is on. Remove them with `install_shortcuts.ps1 -Remove`.

The venv sits in a short path on purpose: Windows' 260-character path limit breaks pip inside deeply nested folders.

On iPhone: Safari → Share → **Add to Home Screen**. On Mac: Safari → File → **Add to Dock**, or Chrome/Edge → **Install app**. The app has a service worker, so if the PC is off you get a "can't reach your PC" page instead of an error.

### Optional: smarter name detection with Ollama

Without Ollama, the app uses simple rules ("met X", "X: ...", a capitalized word, or a name you've already saved). With Ollama it asks a local model instead:

```powershell
winget install Ollama.Ollama
ollama pull qwen2.5:7b
```

Change the model with the `PM_OLLAMA_MODEL` environment variable (for example `llama3.2:3b` for a smaller one).

## Use it from your Mac and iPhone (Tailscale)

The notes stay on the PC, and your other devices open the PC's web page over [Tailscale](https://tailscale.com), a free private network that connects only your own devices. The app itself listens only on `127.0.0.1`, so nobody on the same Wi-Fi can reach it. `tailscale serve` forwards encrypted HTTPS from your tailnet to it. (HTTPS also matters for v3: iPhone Safari only allows the microphone on HTTPS pages.)

One-time setup:

1. Install Tailscale on the PC, the Mac and the iPhone (https://tailscale.com/download, or the App Store), and sign in with the same account on all three.
2. In the Tailscale admin console, under DNS, turn on **MagicDNS** and **HTTPS Certificates** (needed by `tailscale serve`).
3. On the PC, from the project folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\start.ps1
   ```

   It runs `tailscale serve --bg 5000` and starts the app. It prints an address like `https://my-pc.tailXXXX.ts.net`.
4. Open that address on the Mac or iPhone. On iPhone: Share → **Add to Home Screen** to get an app icon.

All devices share the same notes, since there's only one database (on the PC). The PC has to be on and running the app.

## Voice notes (local Whisper)

Tap **🎙 Talk**, say your note, tap **Stop**. The recording goes to the PC, where [faster-whisper](https://github.com/SYSTRAN/faster-whisper) turns it into text on the GPU. The text lands in the note box so you can fix any mistakes, then you save it as usual. Recordings are deleted right after transcription.

- The first transcription downloads the Whisper model (~480 MB for `small`). After that it works offline.
- NVIDIA GPU: install the CUDA libraries with `py -m pip install nvidia-cublas-cu12 nvidia-cudnn-cu12` and it runs on the GPU (a GTX 1080 Ti does a short note in about a second). Without them it runs on the CPU, which is slower but works.
- Pick a different model size with `PM_WHISPER_MODEL` (`base` is faster, `medium` is more accurate).
- Browsers only allow the mic on `https://` pages or on `localhost`, so on the iPhone use the Tailscale `https://` address.

## Cloud version with login (v5)

`web/` is a version that lives online: sign in from any device and your notes are there, even when the PC is off. It uses only free plans and is built to **refuse rather than ever cost money**.

- **Database + login:** [Supabase](https://supabase.com) free plan, which has no card and never bills.
- **Hosting:** GitHub Pages, free for public repos. `.github/workflows/pages.yml` publishes `web/` on every push to `main`. Live at **https://melonhuai.github.io/people-memory/**. `web/` is plain HTML/JS with no build step, so any free static host works.
- **Privacy:** Row Level Security in the database means each account can only ever see its own notes.
- **Caps** (in `supabase/schema.sql`, table `app_limits`): 25 accounts, 2,000 people and 10,000 notes per account, 2,000 characters per note. When a cap is hit, the app says so and refuses. Change them with e.g. `update app_limits set max_users = 50;`.
- **Affiliations:** each person can have an affiliation (club, school, company). It's picked up from the note ("met Sarah at the **PDS** mixer") or typed in, and new ones are added on ("PDS, UCSF"). Search by **Everything**, **Name** or **Affiliation**.
- **Auto-filing:** type or dictate a note and it's filed under the right person. If you know two Sarahs and the note doesn't make clear which one, it doesn't guess: the note waits under a red **⚑ Needs clarifying** flag (a side panel on wide screens). Tap the right person, add a new one, or answer in your own words ("Chen", "the one from UCSF", "met her at the hackathon") and it tries again. With the PC helper on, the local Ollama model helps decide; its pick only counts if the note shares real details with that person.
- **Delete + Undo:** delete a note or a whole person. Every save, edit and delete shows an **Undo** bar for 10 seconds. Deleted things go to a hidden trash and are removed for good after 7 days.
- **Your PC as a helper (optional):** in the app's settings, enter your PC's Tailscale address. While the PC is on, voice notes use its Whisper and names use its Ollama. When it's off, typing, the Talk button (using the browser's own speech-to-text) and rule-based names still work. Note: in Chrome and Edge, that speech-to-text sends the audio to Google or Microsoft; the PC helper keeps it on your own devices.

### Setup

1. Create a free Supabase project. In **SQL Editor**, paste all of `supabase/schema.sql` and click **Run**.
2. In **Authentication → URL Configuration**, set **Site URL** to where you'll host the app (e.g. `https://<you>.github.io/people-memory/`).
3. Put the **Project URL** and the **anon / publishable key** in `web/config.js`. These two are public by design. Never put the `service_role` / secret key anywhere in `web/`.
4. Deploy the `web/` folder. On GitHub: **Settings → Pages → Source: GitHub Actions**, then push; the included workflow does the rest.
5. Open the site, create your account and confirm the email.

Free-plan note: Supabase pauses free projects after about a week with no activity. Using the app counts as activity. If it does pause, click **Restore** in the Supabase dashboard; nothing is lost.

### MCP in cloud mode

Set these four variables and the MCP server signs in as you and uses your cloud notes:

```json
"env": {
  "PM_SUPABASE_URL": "https://abcdefgh.supabase.co",
  "PM_SUPABASE_KEY": "<anon key>",
  "PM_EMAIL": "you@example.com",
  "PM_PASSWORD": "<your people-memory password>"
}
```

## Let other AI assistants use it (MCP server)

`people_memory/mcp_server.py` is an [MCP](https://modelcontextprotocol.io) server. Any MCP-capable AI app (Claude Desktop, Claude Code, Cursor, ...) can then use three tools:

| Tool | What it does |
|---|---|
| `search_people(query)` | Find people by name or anything in their notes. Empty query lists everyone. |
| `get_person(name)` | All notes about one person, newest first |
| `add_note(note, name?)` | Save a note. The name is detected if you leave it out. |

The MCP server talks to the web app's JSON API, so the web app has to be running. On another device, point it at the Tailscale address with `PM_URL`.

**On the PC, Claude Desktop** (`%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "people-memory": {
      "command": "py",
      "args": ["C:\\path\\to\\people-memory\\people_memory\\mcp_server.py"]
    }
  }
}
```

**On the Mac, Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json`). Clone the repo on the Mac and run `python3 -m pip install mcp requests` first:

```json
{
  "mcpServers": {
    "people-memory": {
      "command": "python3",
      "args": ["/Users/you/people-memory/people_memory/mcp_server.py"],
      "env": { "PM_URL": "https://my-pc.tailXXXX.ts.net" }
    }
  }
}
```

**Claude Code:**

```powershell
claude mcp add people-memory -- py C:\path\to\people-memory\people_memory\mcp_server.py
```

Then ask things like "what do I know about Sarah?" or "remember that Jason plays tennis".

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `PM_DATA_DIR` | `./data` | Folder holding `people.db` |
| `PM_HOST` | `127.0.0.1` | Who can reach the app |
| `PM_PORT` | `5000` | Port |
| `PM_OLLAMA_URL` | `http://localhost:11434` | Ollama address |
| `PM_OLLAMA_MODEL` | `qwen2.5:7b` | Model for name detection |
| `PM_WHISPER_MODEL` | `small` | Whisper model size for voice notes |
| `PM_URL` | `http://127.0.0.1:5000` | Where the MCP server finds the web app |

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
  transcribe.py voice -> text with local Whisper (v3)
  mcp_server.py tools for other AI assistants (v4)
  templates/    HTML pages
  static/       CSS
tests/          automated checks
```

## Roadmap

- [x] v1: web app on the PC, SQLite, auto name detection
- [x] v2: use it from Mac and iPhone over Tailscale
- [x] v3: voice notes, transcribed locally with Whisper
- [x] v4: MCP server so other AI assistants can read and add notes
- [x] v5: cloud version with login (Supabase free plan, hard caps), affiliations, delete + undo
- [x] v6: auto-filing with a red "needs clarifying" panel (never guesses which person)

## Progress log

- 2026-12-20: v1 works. Add notes, auto-detect names (Ollama or rules), search, delete.
- 2026-12-20: v2. Tailscale serve setup, start script, waitress server, iPhone home-screen icon.
- 2026-12-20: v3. Voice notes: record in the browser, transcribe with faster-whisper on the GPU, review, save.
- 2026-12-20: v4. MCP server with search_people, get_person and add_note tools.
- 2026-12-20: App shortcuts (Desktop, Start menu, start at login), service worker and offline page.
- 2026-12-20: v5 (built, not yet deployed). Cloud version: Supabase login + database with RLS and hard free-plan caps, static web app, PC as optional AI helper, MCP cloud mode.
- 2026-12-20: v5 (part 2). Affiliations (auto-detected by rules or Ollama), search by name or affiliation, delete person, Undo for every change (soft delete, 7-day trash).
- 2026-12-20: v5 live on Supabase. Tested on a real account: save, affiliation detection and append, search by everything/name/affiliation, delete person, delete note, Undo for each. Fixed: 'met at PDS' read as a name, 'got into UCSF' not seen as an affiliation, stale app files after updates, misleading sign-up error, UTC dates. Locked the cap functions. Tailscale HTTPS on.
- 2026-12-20: Repo public, site on GitHub Pages, v1-v5 published as GitHub Releases. Talk button works without the PC: falls back to the browser's own speech-to-text, then to a dictation tip for the device.
- 2026-12-21: v6. Auto-filing: rules, then the PC's local Ollama, decide which person a note is about; anything unclear gets a red "Needs clarifying" flag you answer in a side panel. Ollama's picks are double-checked against the note so it can't guess on a first name alone.

---

Built with AI help; idea, design and decisions are mine.

MIT licensed.
