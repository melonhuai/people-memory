# How people-memory works (plain English)

A guide to the code, one version at a time. Read it with the files open next to it.

---

## v1: the web app

### The big picture

```
you type a note in the browser
        │  (the browser sends it to the PC: "POST /add")
        ▼
app.py        receives it, asks parser.py "who is this about?"
parser.py     answers "Sarah" (known names → Ollama AI → simple rules)
db.py         saves (Sarah, the note, today's date) into data/people.db
        │
        ▼
the browser is sent to Sarah's page, which lists all her notes
```

### `db.py`: storing things

- **SQLite** is a database that lives in a single file. Python includes it (`import sqlite3`), so there's nothing to install.
- There are **two tables**, like two spreadsheets:
  - `people`: one row per person (`id`, `name`)
  - `notes`: one row per note (`id`, `person_id`, `text`, `created_at`)
  - `person_id` says which person a note belongs to. This link is called a *foreign key*. Splitting the data this way means "Sarah" is stored once, however many notes she has.
- `COLLATE NOCASE` means "sarah" and "Sarah" count as the same name.
- **The `?` placeholders** in SQL (`WHERE name = ?`) matter. Never glue user text into SQL with an f-string. A note containing `'); DROP TABLE notes; --` would then run as a command. That attack is called *SQL injection*.
- `connect()` is a **context manager**, which is what lets you write `with connect() as conn:`. It opens the database, and when the `with` block ends it saves (commits) and closes it, or undoes the changes (rollback) if something crashed.
  - We found a real bug here. Python's own `with sqlite3.connect(...)` commits but does **not** close the connection. The tests caught it as `ResourceWarning: unclosed database`, which is why we wrote our own.

### `parser.py`: finding the name

It tries three things in order, cheapest first:

1. **Known names.** If the note says "sarah got into UCSF" and Sarah is already saved, use her. No AI needed. (Another bug the tests caught: without this step, "UCSF" confused the rules.)
2. **Ollama.** It sends the note to a local AI model (`qwen2.5:7b`) on your GPU with a prompt asking for JSON like `{"name": "Sarah"}`.
   - `"format": "json"` makes Ollama return valid JSON.
   - `temperature: 0` gives the same answer every time, with no creativity.
   - A sanity check follows: if the model returns a name that isn't actually in the note, we ignore it, because AI models sometimes make things up.
3. **Rules (regular expressions).** These handle `Name: ...`, "met X / talked to X / with X", and otherwise take the first capitalized word that isn't a common word.

If all three fail, the page asks you to type the name.

`try: ... except: pass` around the Ollama call means "if Ollama is off, quietly move on to the rules." The app still works without the AI.

### `app.py`: the web server

- **Flask** maps URLs to Python functions. `@app.get("/")` means "when the browser asks for `/`, run `home()`."
- **GET vs POST.** GET reads things (viewing a page, searching). POST changes things (saving or deleting a note).
- After saving, we **redirect** to the person's page. That way, refreshing the browser doesn't save the note twice. This pattern is called *Post/Redirect/Get*.
- `flash("Saved under Sarah.")` shows a message once, on the next page.
- The `/api/...` routes return **JSON** instead of HTML. JSON is data for programs rather than people. v4 is built on these.

### `templates/` and `static/`

- Templates are HTML with gaps that **Jinja** fills in: `{{ person.name }}` inserts a value and `{% for n in person.notes %}` repeats a block. `base.html` is the shared frame, and the other pages "extend" it.
- Jinja **escapes** text automatically, so a note containing `<script>` is shown as text instead of being run. That protects against an attack called *XSS*.
- `style.css` is plain CSS. `@media (prefers-color-scheme: dark)` gives you dark mode for free.

### `tests/test_basic.py`

- Automated checks. Run them with `py -m unittest discover tests`.
- They use a **temporary database**, so your real notes are never touched.
- They point Ollama at a dead address so the tests run fast and give the same result every time.

**Best practices from v1:** use parameterized SQL (`?`), always close what you open (context managers), and write tests that catch bugs before you do.

---

## v2: using it from your Mac and iPhone

### Why Tailscale and not "just open a port"?

- The app listens on `127.0.0.1`, which means *only this PC*. If it listened on `0.0.0.0` instead, anyone on the same dorm or café Wi-Fi could open your notes.
- **Tailscale** builds a private, encrypted network between *your own* devices, wherever they are.
- `tailscale serve --bg 5000` says: "on my private network, serve `https://my-pc.....ts.net` and forward it to this PC's port 5000." The app stays private, and you get **HTTPS**, which v3 needs (phones only allow the mic on https pages).

### What changed in the code

- `waitress`: Flask's built-in server is meant for testing. Waitress is a small, sturdier server for running it day to day.
- `manifest.json`, the `apple-touch-icon` tag and the `icon-*.png` files let the iPhone's "Add to Home Screen" give the app a real icon and open it full-screen like an app.
- `scripts/make_icon.py` draws the icon **pixel by pixel** using only the standard library. A PNG is a header, then compressed rows of RGB pixels, then an end marker. It's a fun look at how image files work.
- `scripts/start.ps1` is a one-click start: it runs `tailscale serve`, then starts the app.

**Best practice:** expose the smallest surface you can. The app listens only on localhost, and a trusted tool (Tailscale) handles the network.

---

## v3: voice

### The flow

```
iPhone/Mac browser                      PC
───────────────────                     ──────────────────────────
tap 🎙 → MediaRecorder records
tap ■  → upload audio  ───────────────► /api/transcribe (app.py)
                                         transcribe.py → Whisper on GPU
note box gets the text ◄─────────────── {"text": "Met Jason at ..."}
you fix typos, tap Save  ─────────────► the same save as v1
```

### `static/voice.js` (JavaScript runs in the browser, not on the PC)

- `navigator.mediaDevices.getUserMedia({audio: true})` asks for the mic.
- `MediaRecorder` records it. Chrome records `webm` and Safari records `mp4`, and `pickType()` chooses what this browser supports.
- `fetch("/api/transcribe", {method: "POST", body: form})` uploads the recording and waits for the text.
- It **fills the box instead of saving right away**, because speech-to-text sometimes mishears names, and you get to fix them first.

### `transcribe.py`

- **faster-whisper** is OpenAI's open-source Whisper, re-packaged to run about 4× faster. It's free and works offline after the first model download.
- **Loads once, keeps it in memory.** Loading takes a few seconds. After that, each note takes about a second on the 1080 Ti.
- **int8 on the GPU.** The GTX 10-series is slow at "float16" math but fast at "int8", so we ask for int8 when the card supports it.
- `os.add_dll_directory(...)` is a Windows detail. The CUDA libraries installed by pip sit in folders Windows doesn't search, so we point Windows at them.
- If the GPU fails, it **falls back to the CPU**. It's slower, but it never crashes.
- `threading.Lock()`: if two recordings arrive at once, they take turns, because they share the GPU's memory.
- Recordings are written to a temp file, transcribed, then **deleted**.

### Bugs we hit along the way

1. The model download froze at 0 bytes. The download library got stuck while the plain `curl` command worked, so we downloaded the file with curl into the cache folder.
2. `open() got an unexpected keyword argument 'metadata_errors'`. The newest PyAV (the audio decoder) changed its API, and faster-whisper hadn't caught up. The fix is to pin `av<16` in `requirements.txt`. **Lesson:** "pin" versions that are known to work, so an update somewhere else doesn't break your app.

---

## v4: MCP, letting other AIs use your notes

### What MCP is

**MCP (Model Context Protocol)** is a standard "plug" for AI apps. A program lists **tools**, each with a name, a description and inputs. An AI app (Claude Desktop, Claude Code, Cursor, ...) reads that list and calls the tools when they're useful.

### `mcp_server.py`

- `@server.tool()` on a normal Python function turns it into a tool. The function's **docstring becomes the description the AI reads**, and its **type hints** (`name: str`) become the inputs. Write docstrings as if you were explaining the tool to a new teammate.
- The three tools are `search_people`, `get_person` and `add_note`.
- It **calls the web app's `/api` routes** over HTTP instead of opening the database directly. That means:
  - one place (the web app) owns the database, so there are no two programs writing to it at once
  - it works from the Mac too: set `PM_URL` to the Tailscale address.
- **stdio transport.** The AI app starts this script and they talk through its input and output streams, like a text conversation in the terminal.
- `instructions=` tells the AI *when* to use the tools: look someone up before you talk to them, and add notes only when asked.
- The import tries the new name (`MCPServer`, mcp 2.x) and falls back to the old one (`FastMCP`, mcp 1.x), so it works with either.

**Best practice:** build one solid API, then put different front ends on top: the web page, the phone, and an AI assistant all go through the same routes.

---

## Making it an app (shortcuts + PWA)

- **`scripts/launcher.pyw`** is what the icon runs. Files ending in `.pyw` run with `pythonw.exe`, which means **no black console window**. It:
  1. asks `http://127.0.0.1:5000/health` "are you running?"
  2. if not, starts the server hidden in the background (`subprocess.Popen` with Windows' "no window" flag) and waits until it answers
  3. opens Edge or Chrome with `--app=URL`, which gives a window with no tabs or address bar, so it looks like a normal app.
- **`scripts/install_shortcuts.ps1`** creates Windows `.lnk` shortcuts through the `WScript.Shell` COM object. The one in the **Startup** folder runs the launcher with `--background` at every login, so the server is always up.
- **`static/sw.js`**, the **service worker**, is a script the browser keeps alive for the site. It's what makes browsers offer "Install app". Ours does one job: if loading a page fails (the PC is off), it shows the saved `/offline` page instead of an error. It never stores your notes.
  - It's served from `/sw.js` and not `/static/sw.js`, because a service worker can only control pages at or below its own address.
- **`make_icon.py`** now also writes `icon.ico`. An `.ico` file is a small table of contents followed by images, and since Windows Vista those images can simply be PNGs.

**A real-world gotcha:** pip couldn't install into a deep folder because Windows limits paths to 260 characters. The fix was to put the virtual environment at a short path (`~\.people-memory\venv`).

## v5: the cloud version with login

### The new shape

```
any device ──► web/ (static site, free host) ──login + data──► Supabase (free)
                    │                                          Postgres + Auth
                    └── optional ──► your PC (Whisper, Ollama) over Tailscale
```

Before v5, the PC was the server. Now the cloud holds the data, and the PC is just a helper that makes voice and names smarter when it's on.

### `supabase/schema.sql`: the database rules

- **`user_id` on every row** says who owns it. `default auth.uid()` fills it in automatically with the signed-in user.
- **Row Level Security (RLS)** is the most important idea here. `create policy "own notes" ... using (user_id = auth.uid())` tells *Postgres itself*: only show or change rows whose owner is the person asking. The web page can't bypass that, even with a bug or someone poking at it in the browser console. That's why the "anon key" in `config.js` can be public: it only lets people *knock on the door*, and RLS decides what they see.
- **Caps as triggers.** A trigger is code the database runs automatically before an insert. `enforce_user_cap` counts accounts and raises an error once there are `max_users`. Because it runs inside the database, no one can skip it.
  - `security definer` means "run with the function owner's rights". The cap functions need it to read `app_limits`, which normal users can't see.
- **`add_note` as a database function** (called with `sb.rpc("add_note", …)`) finds-or-creates the person and inserts the note *in one step*, so you never get a person without a note.
- **`security invoker`** on `search_people`, `add_note` and the `people_summary` view means "run as the caller", so RLS still applies.

### `web/`: the app in the browser

- `supabase.createClient(url, key)` creates the client. `sb.auth.signUp`, `signInWithPassword`, `resetPasswordForEmail` and `onAuthStateChange` (fires on sign in/out) handle login. Supabase keeps you logged in by storing a token in the browser.
- **Hash routing:** `#/person/12` shows one person, `#/settings` the settings. The page never reloads; `route()` swaps which `<section>` is visible.
- **Only `textContent`, never `innerHTML`**, for anything you typed. That way notes can never inject code (XSS).
- `names.js` is the Python name rules translated to JavaScript, so names work with no AI. If the PC helper is reachable, it's asked first.

### The PC helper and CORS

Browsers stop `people-memory.pages.dev` from calling `my-pc.ts.net` unless the PC answers "this website is allowed". That answer is a set of `Access-Control-Allow-*` headers, called **CORS**. We add them **only** to `/api/transcribe`, `/api/extract-name` and `/health`, never to routes that read your notes (there's a test for exactly that).

### MCP cloud mode

`cloud.py` signs in through Supabase's `/auth/v1/token` endpoint, gets a token that's valid for an hour, and sends it with each `/rest/v1/...` request. RLS applies just as it does for the web app.

## Git, in three commands

```powershell
git add -A                 # stage: "these are the changes I want to save"
git commit -m "message"    # save a snapshot with a description
git push                   # upload the snapshots to GitHub
```

Each version is also **tagged** (`v1`, `v2`, `v3`, `v4`). To look at an old version: `git checkout v2`. To go back to the latest: `git checkout main`.

## v5 part 2: affiliations, delete, undo

- **Affiliation detection** (`parser.py`, `web/names.js`): one Ollama call now asks for *both* the name and the affiliation as JSON. Without the AI, a rule looks for `at / from / of` followed by Capitalized words: "at the **PDS** mixer" gives PDS, but "at the career fair" gives nothing because "career" is lowercase.
- **Soft delete**: deleting doesn't erase the row. It just writes the time into `deleted_at`. Every query says "only rows where deleted_at is empty". Undo sets it back to empty. That's how Gmail's Undo works too. `add_note` empties anything in the trash for over 7 days.
- **Undo bar** (`offerUndo` in `app.js`): every change hands it a small function that reverses that change. The function is stored in a variable (`undoFn`). Clicking Undo runs it; after 10 seconds it's thrown away. In JavaScript, functions are values you can store and pass around, just like numbers.
- **Search by field**: `search_people(q, field)` in SQL checks the name, the affiliation, or (for "Everything") the note text too.

## v6: auto-filing and the red flags

The goal: put each note under the right person, and **never guess** when it isn't clear.

1. **Candidates** (`web/filing.js`, `findCandidates`): everyone saved with the same first name. "Sarah" → Sarah Chen, Sarah Kim.
2. **Rules first** (`decideByRules`): cheap and predictable. Nobody with that first name → new person. Exact full name → that person. Only one Sarah and nothing in the note contradicts her → her. The note's affiliation fits only one → that one. Anything else is "not sure".
3. **Then the local AI** (`match_person` in `parser.py`, route `/api/match-person`): the browser sends the note and each candidate's last few notes to Ollama on your PC. Small models are confident even when they shouldn't be. In testing it filed "had lunch with sarah today" under a Sarah for no reason. So `read_match_answer` double-checks: the person it picked must share real words with the note (not just the first name), and more of them than any other Sarah does. If not → "not sure". A lesson worth keeping: **check an AI's answer with plain code before you act on it.**
4. **Not sure → red flag**: the note goes into a separate table, `pending_notes`, instead of `notes`. The panel shows it with buttons for each candidate. Your answer goes through the same steps again, with your words added as "clues".
5. **Filing a flag** (`file_pending_note` in SQL) does two things *together*: it saves the note and removes the flag. Inside one database function, either both happen or neither does, so a note can't end up filed twice or lost.
