/**
 * iMessage Task Scanner
 *
 * Reads your iMessages, sends conversations to Claude AI, extracts
 * actionable items, and saves them to a local SQLite database.
 *
 * Usage:
 *   npx tsx imessage-tasks.ts              # last 24 hours (dry run)
 *   npx tsx imessage-tasks.ts --hours=48   # last 48 hours
 *   npx tsx imessage-tasks.ts --dry-run    # preview only, no DB writes
 */

import { execSync } from "child_process";
import { existsSync, writeFileSync, unlinkSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { config } from "dotenv";
import Anthropic from "@anthropic-ai/sdk";
import Database from "better-sqlite3";
import {
  findRecentVoiceFiles,
  transcribeVoiceMessage,
  voiceToolsAvailable,
} from "./imessage-voice.js";

// Load env vars
config({ path: ".env.local" });

// ─── Config ──────────────────────────────────────────────────────

const IMESSAGE_DB = join(homedir(), "Library/Messages/chat.db");
const TRACKING_DB = join(homedir(), ".imessage-scanner-tracking.db");
const TASKS_DB = join(__dirname, "tasks.db");

const args = process.argv.slice(2);
const hours = parseInt(
  (args.find((a) => a.startsWith("--hours=")) || "--hours=24").split("=")[1],
  10
);
const dryRun = args.includes("--dry-run");

// ─── Types ───────────────────────────────────────────────────────

interface RawMessage {
  ROWID: number;
  text: string;
  apple_date: number;
  is_from_me: number;
  contact_id: string | null;
  chat_identifier: string;
  display_name: string | null;
  chat_rowid: number;
}

interface Conversation {
  chatRowId: number;
  chatIdentifier: string;
  displayName: string | null;
  contactId: string | null;
  messages: RawMessage[];
}

interface ExtractedTask {
  title: string;
  description: string;
  priority: "low" | "medium" | "high" | "urgent";
  category: string;
}

// ─── Logging ─────────────────────────────────────────────────────

function log(msg: string) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ─── Apple Timestamp Conversion ──────────────────────────────────

/** Apple CoreData timestamps: nanoseconds since 2001-01-01 */
function appleToDate(appleTimestamp: number): Date {
  return new Date((appleTimestamp / 1_000_000_000 + 978_307_200) * 1000);
}

function dateToAppleTimestamp(date: Date): number {
  return (date.getTime() / 1000 - 978_307_200) * 1_000_000_000;
}

// ─── SQLite via CLI (for reading iMessage DB — read-only) ────────
// We use the sqlite3 CLI to read the iMessage database because
// better-sqlite3 can't open it (macOS SIP protection).
// We write SQL to a temp file to avoid shell quoting issues.

function writeSqlFile(sql: string): string {
  const path = join(tmpdir(), `imessage-scan-${Date.now()}.sql`);
  writeFileSync(path, sql, "utf-8");
  return path;
}

function sqliteCliQuery<T>(dbPath: string, sql: string, quiet = false): T[] {
  const sqlFile = writeSqlFile(sql);
  try {
    const result = execSync(`sqlite3 -json "${dbPath}" < "${sqlFile}"`, {
      encoding: "utf-8",
      maxBuffer: 50 * 1024 * 1024,
      shell: "/bin/bash",
    });
    if (!result.trim()) return [];
    return JSON.parse(result) as T[];
  } catch (err) {
    const msg = (err as Error).message || "";
    if (
      msg.includes("authorization denied") ||
      msg.includes("unable to open database")
    ) {
      log(
        `FATAL: Cannot access ${dbPath} — macOS Full Disk Access required.`
      );
      log(
        "Fix: System Settings → Privacy & Security → Full Disk Access → add Terminal (or your terminal app)"
      );
      process.exit(2);
    }
    if (!quiet) {
      log(`SQLite error on ${dbPath}: ${msg.slice(0, 200)}`);
    }
    return [];
  } finally {
    try {
      unlinkSync(sqlFile);
    } catch {}
  }
}

// ─── Tracking DB (prevents re-processing) ────────────────────────

function initTrackingDb(): Database.Database {
  const db = new Database(TRACKING_DB);
  db.exec(`
    CREATE TABLE IF NOT EXISTS processed_messages (
      message_rowid INTEGER PRIMARY KEY,
      processed_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  return db;
}

function getProcessedRowIds(trackingDb: Database.Database): Set<number> {
  const rows = trackingDb
    .prepare("SELECT message_rowid FROM processed_messages")
    .all() as { message_rowid: number }[];
  return new Set(rows.map((r) => r.message_rowid));
}

function markMessagesProcessed(
  trackingDb: Database.Database,
  rowIds: number[]
): void {
  if (rowIds.length === 0) return;
  const insert = trackingDb.prepare(
    "INSERT OR IGNORE INTO processed_messages (message_rowid) VALUES (?)"
  );
  const tx = trackingDb.transaction((ids: number[]) => {
    for (const id of ids) insert.run(id);
  });
  tx(rowIds);
}

// ─── Tasks DB (where extracted tasks are stored) ─────────────────

function initTasksDb(): Database.Database {
  const db = new Database(TASKS_DB);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT,
      priority TEXT DEFAULT 'medium',
      category TEXT DEFAULT 'other',
      status TEXT DEFAULT 'todo',
      source TEXT DEFAULT 'imessage',
      contact_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT
    )
  `);
  return db;
}

// ─── iMessage Queries ─────────────────────────────────────────────

function fetchRecentMessages(sinceDate: Date): RawMessage[] {
  const appleTs = dateToAppleTimestamp(sinceDate);

  const sql = `
    SELECT
      m.ROWID,
      m.text,
      m.date as apple_date,
      m.is_from_me,
      h.id as contact_id,
      c.chat_identifier,
      COALESCE(c.display_name, '') as display_name,
      c.ROWID as chat_rowid
    FROM message m
    JOIN chat_message_join cmj ON m.ROWID = cmj.message_id
    JOIN chat c ON cmj.chat_id = c.ROWID
    LEFT JOIN handle h ON m.handle_id = h.ROWID
    WHERE m.date > ${appleTs}
      AND m.text IS NOT NULL
      AND m.text != ''
    ORDER BY c.ROWID, m.date ASC
  `;

  return sqliteCliQuery<RawMessage>(IMESSAGE_DB, sql);
}

/** Group flat message rows by conversation (chat_rowid) */
function groupByConversation(messages: RawMessage[]): Conversation[] {
  const map = new Map<number, Conversation>();

  for (const msg of messages) {
    if (!map.has(msg.chat_rowid)) {
      map.set(msg.chat_rowid, {
        chatRowId: msg.chat_rowid,
        chatIdentifier: msg.chat_identifier,
        displayName: msg.display_name || null,
        contactId: msg.contact_id || null,
        messages: [],
      });
    }
    map.get(msg.chat_rowid)!.messages.push(msg);
  }

  return Array.from(map.values());
}

// ─── Contact Name Resolution ──────────────────────────────────────

function resolveContactName(conv: Conversation): string {
  if (conv.displayName && conv.displayName.trim()) {
    return conv.displayName.trim();
  }
  if (conv.contactId) return conv.contactId;
  return conv.chatIdentifier;
}

// ─── Claude Extraction ────────────────────────────────────────────
//
// *** CUSTOMIZE THIS PROMPT FOR YOUR LIFE/WORK ***
// Change the context description to match what you do.
// Change the categories to match your workflow.
//

const EXTRACTION_PROMPT = `You are analyzing iMessage conversations to extract actionable tasks.

Extract actionable items from this conversation. For each item, provide:
- title: short task description (imperative, e.g. "Schedule call with John Smith")
- description: context from the conversation that explains why this is needed
- priority: low|medium|high|urgent
- category: one of: scheduling, follow_up, introduction, errand, family, work, health, other

Only extract REAL action items that require action. Ignore:
- Casual conversation, greetings, thanks
- Items that are clearly already completed in the conversation
- Information sharing that doesn't require action

Conversation with: {CONTACT_NAME} ({CONTACT_ID})
---
{MESSAGES}
---

Respond with a JSON array only (no markdown, no code fences):
[{ "title": "...", "description": "...", "priority": "...", "category": "..." }]

If no action items exist, respond with: []`;

async function extractTasksFromConversation(
  anthropic: Anthropic,
  conv: Conversation,
  contactName: string
): Promise<ExtractedTask[]> {
  const formatted = conv.messages
    .map((msg) => {
      const sender = msg.is_from_me ? "Me" : contactName;
      const time = appleToDate(msg.apple_date)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
      return `[${time}] ${sender}: ${msg.text}`;
    })
    .join("\n");

  const prompt = EXTRACTION_PROMPT.replace("{CONTACT_NAME}", contactName)
    .replace("{CONTACT_ID}", conv.contactId || conv.chatIdentifier)
    .replace("{MESSAGES}", formatted);

  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-5",
    max_tokens: 1024,
    messages: [{ role: "user", content: prompt }],
  });

  const text =
    response.content[0].type === "text" ? response.content[0].text.trim() : "";

  if (!text || text === "[]") return [];

  // Strip markdown code fences if Claude wraps the response
  const cleaned = text
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "");

  try {
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t) =>
        t &&
        typeof t.title === "string" &&
        typeof t.description === "string" &&
        typeof t.priority === "string" &&
        typeof t.category === "string"
    ) as ExtractedTask[];
  } catch {
    log(
      `Failed to parse Claude response for ${contactName}: ${text.slice(0, 200)}`
    );
    return [];
  }
}

// ─── Task Creation ────────────────────────────────────────────────

function createTask(
  tasksDb: Database.Database,
  task: ExtractedTask,
  contactName: string,
  isDryRun: boolean
): void {
  if (isDryRun) {
    log(
      `  [DRY RUN] Would create: "${task.title}" (${task.priority}, ${task.category})`
    );
    log(`            ${task.description.slice(0, 120)}`);
    return;
  }

  tasksDb
    .prepare(
      `INSERT INTO tasks (title, description, priority, category, contact_name)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      task.title,
      `[iMessage: ${contactName}] ${task.description}`,
      task.priority,
      task.category,
      contactName
    );
  log(`  Created task: "${task.title}" (${task.priority})`);
}

// ─── Main ─────────────────────────────────────────────────────────

async function main() {
  log(`iMessage Task Scanner starting`);
  log(`Time window: last ${hours} hour(s)${dryRun ? " — DRY RUN" : ""}`);

  if (!existsSync(IMESSAGE_DB)) {
    log(`iMessage database not found at ${IMESSAGE_DB}`);
    log(
      "Grant Full Disk Access to Terminal in System Settings > Privacy & Security"
    );
    process.exit(1);
  }

  // Init tracking database
  const trackingDb = initTrackingDb();
  const processedIds = getProcessedRowIds(trackingDb);
  log(
    `Tracking DB initialized. ${processedIds.size} previously processed messages.`
  );

  // Validate API key
  if (!process.env.ANTHROPIC_API_KEY) {
    log("ANTHROPIC_API_KEY not set. Create a .env.local file with your key.");
    process.exit(1);
  }
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  // Init tasks database (skip in dry-run)
  let tasksDb: Database.Database | null = null;
  if (!dryRun) {
    tasksDb = initTasksDb();
    log(`Tasks DB: ${TASKS_DB}`);
  }

  // Fetch and filter messages
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  log(`Fetching messages since ${since.toISOString()}`);

  const allMessages = fetchRecentMessages(since);
  const newMessages = allMessages.filter((m) => !processedIds.has(m.ROWID));

  log(
    `Found ${allMessages.length} messages (${newMessages.length} new, ${allMessages.length - newMessages.length} already processed)`
  );

  if (newMessages.length === 0) {
    log("No new messages to process.");
    trackingDb.close();
    tasksDb?.close();
    return;
  }

  // Process voice messages if tools are available
  if (voiceToolsAvailable()) {
    const voiceFiles = findRecentVoiceFiles(hours);
    if (voiceFiles.length > 0) {
      let transcribed = 0;
      for (const cafPath of voiceFiles) {
        const text = await transcribeVoiceMessage(cafPath);
        if (text) transcribed++;
      }
      if (transcribed > 0) {
        log(`Transcribed ${transcribed} voice message(s)`);
      }
    }
  } else {
    log(
      "Voice tools (ffmpeg/mlx_whisper) not available — skipping voice messages"
    );
  }

  // Group by conversation
  const conversations = groupByConversation(newMessages);
  log(`Processing ${conversations.length} conversation(s)`);

  let totalTasks = 0;
  const allNewRowIds: number[] = [];

  for (const conv of conversations) {
    const contactName = resolveContactName(conv);
    const rowIds = conv.messages.map((m) => m.ROWID);
    allNewRowIds.push(...rowIds);

    log(
      `\nConversation: ${contactName} (${conv.messages.length} message(s))`
    );

    let tasks: ExtractedTask[] = [];
    try {
      tasks = await extractTasksFromConversation(anthropic, conv, contactName);
    } catch (err) {
      log(
        `  Claude API error for ${contactName}: ${(err as Error).message}`
      );
      continue;
    }

    if (tasks.length === 0) {
      log(`  No action items found`);
      continue;
    }

    log(`  Found ${tasks.length} action item(s)`);

    for (const task of tasks) {
      try {
        createTask(tasksDb!, task, contactName, dryRun);
        totalTasks++;
      } catch (err) {
        log(
          `  Failed to create task "${task.title}": ${(err as Error).message}`
        );
      }
    }
  }

  // Mark all new messages as processed
  if (!dryRun && allNewRowIds.length > 0) {
    markMessagesProcessed(trackingDb, allNewRowIds);
    log(`\nMarked ${allNewRowIds.length} messages as processed`);
  } else if (dryRun) {
    log("\n[DRY RUN] No messages marked as processed");
  }

  log(
    `\nDone. Processed ${conversations.length} conversation(s), created ${totalTasks} task(s).`
  );

  trackingDb.close();
  tasksDb?.close();
}

main().catch((err) => {
  log(`Fatal error: ${err.message}`);
  console.error(err);
  process.exit(1);
});
