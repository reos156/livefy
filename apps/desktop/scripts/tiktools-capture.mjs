#!/usr/bin/env node
/**
 * Capture raw TikTools LIVE event frames to a local NDJSON file.
 *
 * One-off spike script (same pattern as tiktok-qr-spike.mjs). It records what the
 * vendor WebSocket actually sends so the fixtures used by the ingest tests come
 * from real frames instead of invented shapes.
 *
 * The API key is read from the environment and never printed, never written to
 * the output file, and scrubbed from any frame that echoes it back.
 *
 * Usage:
 *   TIKTOOLS_API_KEY=... node scripts/tiktools-capture.mjs --unique-id aljazeera --seconds 120
 *
 * Options:
 *   --unique-id <handle>  TikTok handle without @ (default: $TIKTOOLS_UNIQUE_ID)
 *   --seconds <n>         Capture window in seconds (default: 120)
 *   --out <path>          NDJSON destination (default: a file under $TMPDIR)
 *
 * Exit codes:
 *   0  captured a session (at least the roomInfo handshake)
 *   1  usage or transport error
 *   2  the channel has no live stream (NOT_LIVE)
 */

import { createWriteStream } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WS_BASE = 'wss://api.tik.tools';

/** TikTools close codes that describe a session outcome rather than a transport fault. */
const CLOSE_CODE_MEANING = {
  4005: 'stream ended',
  4006: 'no messages timeout',
  4400: 'invalid options',
  4401: 'invalid auth',
  4404: 'not live',
  4429: 'too many connections',
};

function parseArgs(argv) {
  const args = {
    uniqueId: process.env.TIKTOOLS_UNIQUE_ID ?? '',
    seconds: 120,
    out: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--unique-id') {
      args.uniqueId = value ?? '';
      i += 1;
    } else if (flag === '--seconds') {
      args.seconds = Number(value);
      i += 1;
    } else if (flag === '--out') {
      args.out = value ?? '';
      i += 1;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  if (!args.uniqueId) throw new Error('Missing --unique-id (or TIKTOOLS_UNIQUE_ID)');
  if (!Number.isFinite(args.seconds) || args.seconds <= 0) throw new Error('--seconds must be a positive number');
  return args;
}

/** Replace every occurrence of the key so a vendor echo cannot leak it into the capture file. */
function scrubKey(text, key) {
  return key ? text.split(key).join('<redacted-api-key>') : text;
}

async function main() {
  const apiKey = process.env.TIKTOOLS_API_KEY;
  if (!apiKey) throw new Error('Missing TIKTOOLS_API_KEY in the environment');

  const args = parseArgs(process.argv.slice(2));
  const out = args.out || join(mkdtempSync(join(tmpdir(), 'tiktools-capture-')), `${args.uniqueId}.ndjson`);

  const counts = new Map();
  let frames = 0;
  let roomInfo = null;
  let closeInfo = null;
  let transportError = null;

  const sink = createWriteStream(out, { flags: 'w' });
  const write = (line) =>
    new Promise((resolve) => {
      sink.write(`${line}\n`, resolve);
    });

  const url = `${WS_BASE}?uniqueId=${encodeURIComponent(args.uniqueId)}&apiKey=${encodeURIComponent(apiKey)}`;
  const socket = new WebSocket(url);

  const done = new Promise((resolve) => {
    const finish = () => resolve({ roomInfo, closeInfo, transportError, counts, frames, out });

    socket.addEventListener('message', async (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data);
      frames += 1;
      let eventName = 'unparsed';
      try {
        const parsed = JSON.parse(raw);
        eventName = typeof parsed.event === 'string' ? parsed.event : 'unnamed';
        if (eventName === 'roomInfo') roomInfo = parsed;
      } catch {
        eventName = 'unparsed';
      }
      counts.set(eventName, (counts.get(eventName) ?? 0) + 1);
      await write(
        JSON.stringify({
          receivedAt: new Date().toISOString(),
          event: eventName,
          raw: scrubKey(raw, apiKey),
        }),
      );
    });

    socket.addEventListener('close', (event) => {
      closeInfo = {
        code: event.code,
        reason: scrubKey(event.reason ?? '', apiKey),
        meaning: CLOSE_CODE_MEANING[event.code] ?? 'unknown',
      };
      finish();
    });

    socket.addEventListener('error', () => {
      // The WebSocket 'error' event carries no payload; the close event that follows does.
      transportError = { kind: 'socket-error' };
    });

    const timer = setTimeout(() => {
      socket.close();
    }, args.seconds * 1000);
    timer.unref?.();
  });

  const result = await done;
  await new Promise((resolve) => sink.end(resolve));

  console.log(`channel: @${args.uniqueId}`);
  console.log(`frames:  ${result.frames}`);
  console.log(`file:    ${result.out}`);
  console.log('counts per event type:');
  const sorted = [...result.counts.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length === 0) console.log('  (none)');
  for (const [name, count] of sorted) console.log(`  ${name.padEnd(12)} ${count}`);
  if (result.roomInfo) console.log(`roomInfo: roomId=${result.roomInfo.roomId ?? '?'} uniqueId=${result.roomInfo.uniqueId ?? '?'}`);
  if (result.closeInfo) {
    console.log(`closed:   code=${result.closeInfo.code} meaning="${result.closeInfo.meaning}" reason="${result.closeInfo.reason}"`);
  }
  if (result.transportError) console.log(`transport error observed: ${result.transportError.kind}`);

  if (result.closeInfo?.code === 4404) process.exitCode = 2;
  else if (!result.roomInfo && result.closeInfo?.code !== 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`capture failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});