# iMessage Scanner

Automatically scans your Mac's iMessages, sends conversations to Claude AI, and extracts actionable tasks (scheduling, follow-ups, introductions, etc.).

Runs on a schedule via macOS LaunchAgents — fully autonomous once set up.

## How It Works

1. A TypeScript script reads your Mac's local iMessage database (`~/Library/Messages/chat.db`)
2. Groups messages by conversation from the last N hours
3. Sends each conversation to Claude, which extracts action items with priority and category
4. Saves tasks to your database (or prints them in dry-run mode)
5. Tracks which messages were already processed so nothing gets duplicated
6. (Optional) Transcribes voice messages via ffmpeg + mlx_whisper

## Requirements

- **macOS** with iMessage enabled and syncing
- **Full Disk Access** for Terminal — this is the critical step:
  - System Settings > Privacy & Security > Full Disk Access > add your Terminal app
  - Without this, the script cannot read the iMessage database
- **Node.js** (v18+) + npm
- **Anthropic API key** — get one at https://console.anthropic.com

### Optional (for voice messages)
- `brew install ffmpeg`
- `pip install mlx_whisper` (Apple Silicon only)

## Quick Start

```bash
# 1. Clone or copy this folder somewhere
cd imessage-scanner-for-alexi

# 2. Install dependencies
npm install

# 3. Create your .env.local file
cp .env.example .env.local
# Edit .env.local and add your ANTHROPIC_API_KEY

# 4. Test it (dry run — no database writes)
npx tsx imessage-tasks.ts --dry-run

# 5. Try different time windows
npx tsx imessage-tasks.ts --dry-run --hours=48
```

## What You'll See

```
[2026-04-03T12:00:00.000Z] iMessage Task Scanner starting
[2026-04-03T12:00:00.000Z] Time window: last 24 hour(s) — DRY RUN
[2026-04-03T12:00:00.000Z] Fetching messages since 2026-04-02T12:00:00.000Z
[2026-04-03T12:00:00.000Z] Found 47 messages (47 new, 0 already processed)
[2026-04-03T12:00:00.000Z] Processing 12 conversation(s)

Conversation: Mom (8 message(s))
  Found 2 action item(s)
  [DRY RUN] Would create: "Call dentist for Asher's appointment" (high, scheduling)
  [DRY RUN] Would create: "Send Mom the camp registration link" (medium, follow_up)

Conversation: +1 (512) 555-1234 (3 message(s))
  No action items found
```

## Saving Tasks to a Database

By default, the scanner just prints tasks in dry-run mode. To actually save them, you need a database. Two options:

### Option A: Local SQLite (simplest)
The script can write to a local SQLite file. Set in `.env.local`:
```
DATABASE_URL=file:./tasks.db
```
Note: You'll need to create a simple tasks table first (see `schema.sql`).

### Option B: Turso (cloud SQLite)
If you want tasks accessible from a web app:
```
TURSO_DATABASE_URL=libsql://your-db.turso.io
TURSO_AUTH_TOKEN=your-token
```

## Running on a Schedule

### Option 1: macOS LaunchAgent (recommended)
```bash
# Install the LaunchAgent (runs daily at 9am)
chmod +x setup-launchagent.sh
./setup-launchagent.sh
```

### Option 2: Run manually whenever you want
```bash
npx tsx imessage-tasks.ts --hours=24
```

## Customization

### Change the extraction prompt
Edit the `EXTRACTION_PROMPT` in `imessage-tasks.ts` to match your life/work context. The default is tuned for a membership community operator — you'll want to change the context description to match what you do.

### Change categories
The default categories are: `scheduling`, `follow_up`, `introduction`, `report`, `member_request`, `operations`, `other`. Edit the prompt to use whatever categories make sense for you.

### Change the Claude model
The script uses `claude-sonnet-4-5` by default. You can change this in the `extractTasksFromConversation` function.

## Files

| File | What it does |
|------|-------------|
| `imessage-tasks.ts` | Main scanner script |
| `imessage-voice.ts` | Voice message transcription helper |
| `setup-launchagent.sh` | Installs macOS LaunchAgent for automatic scheduling |
| `cron-wrapper.sh` | Shell wrapper that sets up environment for scheduled runs |
| `.env.example` | Template for environment variables |
| `schema.sql` | Simple SQLite schema if you want local task storage |
| `package.json` | Node.js dependencies |

## Troubleshooting

### "authorization denied" or "unable to open database"
You need to grant Full Disk Access to your terminal app:
System Settings > Privacy & Security > Full Disk Access > add Terminal (or iTerm2, etc.)

### "ANTHROPIC_API_KEY not set"
Create a `.env.local` file with your API key. See `.env.example`.

### No messages found
- Make sure iMessage is set up and syncing on your Mac
- Try a longer time window: `--hours=72`
- Check that you have recent messages in the Messages app

### Voice transcription not working
Voice support requires Apple Silicon Mac + ffmpeg + mlx_whisper. It's optional — the scanner works fine without it, just skipping voice messages.
