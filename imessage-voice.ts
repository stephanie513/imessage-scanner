/**
 * Voice message transcription helper for iMessage Scanner
 *
 * Finds .caf voice message files, converts to .wav via ffmpeg,
 * transcribes via mlx_whisper, and returns the text.
 *
 * This is optional — the scanner works fine without it.
 * Requires: brew install ffmpeg && pip install mlx_whisper
 */

import { spawnSync } from "child_process";
import {
  existsSync,
  readdirSync,
  statSync,
  mkdirSync,
  unlinkSync,
  readFileSync,
} from "fs";
import { join, basename } from "path";
import { tmpdir, homedir } from "os";

const FFMPEG = "/opt/homebrew/bin/ffmpeg";
const MLX_WHISPER = "/opt/homebrew/bin/mlx_whisper";
const WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo";
const ATTACHMENTS_DIR = join(homedir(), "Library/Messages/Attachments");

function log(msg: string) {
  console.log(`[${new Date().toISOString()}] [voice] ${msg}`);
}

/** Find .caf files modified within the last `hours` hours */
export function findRecentVoiceFiles(hours: number): string[] {
  if (!existsSync(ATTACHMENTS_DIR)) {
    log("Attachments directory not found — skipping voice messages");
    return [];
  }

  const cutoffMs = Date.now() - hours * 60 * 60 * 1000;
  const results: string[] = [];

  function scanDir(dir: string) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      let stat;
      try {
        stat = statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.endsWith(".caf") && stat.mtimeMs >= cutoffMs) {
        results.push(fullPath);
      }
    }
  }

  scanDir(ATTACHMENTS_DIR);
  log(`Found ${results.length} .caf voice file(s) in last ${hours}h`);
  return results;
}

/** Convert a .caf file to .wav at 16kHz mono, return path to .wav */
function convertToWav(cafPath: string): string | null {
  const tmpDir = join(tmpdir(), "imessage-voice");
  if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true });

  const wavPath = join(tmpDir, `${basename(cafPath, ".caf")}.wav`);

  if (!existsSync(FFMPEG)) {
    log("ffmpeg not found at /opt/homebrew/bin/ffmpeg");
    return null;
  }

  const result = spawnSync(
    FFMPEG,
    ["-y", "-i", cafPath, "-ar", "16000", "-ac", "1", wavPath],
    { encoding: "utf-8", stdio: "pipe" }
  );

  if (result.status !== 0) {
    log(`ffmpeg failed for ${cafPath}: ${result.stderr?.slice(0, 200)}`);
    return null;
  }

  return wavPath;
}

/** Transcribe a .wav file via mlx_whisper, return transcript text */
function transcribeWav(wavPath: string): string | null {
  if (!existsSync(MLX_WHISPER)) {
    log("mlx_whisper not found at /opt/homebrew/bin/mlx_whisper");
    return null;
  }

  const outputDir = join(tmpdir(), "imessage-whisper-out");
  if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true });

  const wavStem = basename(wavPath, ".wav");
  const expectedTxt = join(outputDir, `${wavStem}.txt`);

  const result = spawnSync(
    MLX_WHISPER,
    [
      wavPath,
      "--model",
      WHISPER_MODEL,
      "--output-format",
      "txt",
      "--output-dir",
      outputDir,
    ],
    { encoding: "utf-8", stdio: "pipe", timeout: 120_000 }
  );

  if (result.status !== 0) {
    log(`mlx_whisper failed for ${wavPath}: ${result.stderr?.slice(0, 200)}`);
    return null;
  }

  if (existsSync(expectedTxt)) {
    const text = readFileSync(expectedTxt, "utf-8").trim();
    try {
      unlinkSync(expectedTxt);
    } catch {}
    return text || null;
  }

  log(`mlx_whisper ran but no output file at ${expectedTxt}`);
  return null;
}

/** Transcribe a single .caf voice message file. Returns text or null. */
export async function transcribeVoiceMessage(
  cafPath: string
): Promise<string | null> {
  log(`Transcribing: ${basename(cafPath)}`);

  const wavPath = convertToWav(cafPath);
  if (!wavPath) return null;

  const text = transcribeWav(wavPath);

  try {
    unlinkSync(wavPath);
  } catch {}

  if (text) {
    log(`Transcribed ${basename(cafPath)}: "${text.slice(0, 80)}"`);
  }
  return text;
}

/** Check if the voice message tools are available on this machine */
export function voiceToolsAvailable(): boolean {
  return existsSync(FFMPEG) && existsSync(MLX_WHISPER);
}
