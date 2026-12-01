#!/usr/bin/env node
/**
 * Turn a raw TikTools capture into versioned, sanitized fixtures.
 *
 * The capture holds real people: `uniqueId`, `nickname`, `avatarUrl`,
 * `profilePictureUrl`, `id` and `secUid` belong to third parties, and a comment can
 * carry someone else's `@handle` in its text. This script replaces every identity
 * value with a stable synthetic one — the same real value always maps to the same
 * synthetic value across the whole session, so relations in the fixtures survive —
 * while keeping structure, types, ordering and edge cases (emoji-only comments,
 * combining characters, emote runs, several languages) untouched.
 *
 * Two modes, one sanitizer. `session` (the default) reads a raw socket capture and
 * proves it holds the handshake and a comment; `interactions` reads the stored
 * `gift`, `member` and `like` frames of a real reading and proves it holds all three.
 * Both write the same shape — a `source` provenance block and the kept frames — and
 * both run the same leak check, so a new file cannot be weaker than the old one.
 *
 * Usage:
 *   node scripts/tiktools-fixtures.mjs --in /tmp/capture.ndjson --out fixtures/tiktools
 *   node scripts/tiktools-fixtures.mjs --mode interactions --in /tmp/stored.ndjson --out fixtures/tiktools
 *
 * Options:
 *   --mode <session|interactions>  What the input is (default: session)
 *   --max-per-event <n>  Frames kept per event type (default: chat 30 for session;
 *                        gift/member/like 6 for interactions; others 2)
 *
 * Exit codes:
 *   0  fixtures written and verified clean
 *   1  bad input, empty capture, a required frame type missing, or a leak survived
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What each mode reads and what it writes. A mode is the whole difference between the
 * two fixtures: the sanitizer, the frame shape and the leak check are shared, so the
 * interactions file cannot drift into being less careful than the session one.
 */
const MODES = {
  session: {
    output: 'session.json',
    // Frames kept per event type when nothing is passed on the command line.
    keep: { chat: 30 },
    // A capture without the handshake cannot prove what "connected" looks like, and one
    // without a single chat frame cannot prove what a comment looks like.
    required: [
      ['roomInfo', 'Capture has no roomInfo frame; re-capture from a live channel'],
      ['chat', 'Capture has no chat frame; re-capture from a busier live'],
    ],
    provenance: {
      capturedWith: 'scripts/tiktools-capture.mjs',
      note: 'Real frames from a public live channel. Every identity value, CDN asset URL and at-sign mention was replaced by a stable synthetic value; comment text, emoji, emote runs, languages and ids of messages are untouched. The opaque encoded blobs the vendor ships under extras/rawTag are removed: decoding them exposed CDN avatar URLs and real secUid values that no key-name rule can see.',
    },
  },
  interactions: {
    output: 'interactions.json',
    keep: { gift: 6, member: 6, like: 6 },
    // The three types the timeline draws: a file missing one of them cannot prove what
    // that kind of row looks like.
    required: [
      ['gift', 'Capture has no gift frame; re-capture a live where gifts were sent'],
      ['member', 'Capture has no member frame; re-capture a live where someone joined'],
      ['like', 'Capture has no like frame; re-capture a busier live'],
    ],
    provenance: {
      capturedWith: 'convex run --inline-query over the stored liveEvents of the development deployment',
      note: 'Real gift, member and like frames, read back from the transmission stored for the operator\u2019s own channel in the development deployment. Every identity value, CDN asset URL and at-sign mention was replaced by a stable synthetic value; gift names, counts, timestamps and payload structure are untouched. The opaque encoded blobs the vendor ships under extras/rawTag are removed: decoding them exposed CDN avatar URLs and real secUid values that no key-name rule can see.',
    },
  },
};

/**
 * Keys that carry a person's identity, matched as patterns rather than an exact list:
 * the vendor payload proved to use `avatarUrl` where the docs say `profilePictureUrl`,
 * and an exact list is how a value leaks. A gift frame names its people three more ways
 * than `data.user` — `anchorUserId`, `senderUserId`, `receiverUserId` — and those are
 * real numeric ids, which is what `.*UserIds?` (any key ending in `UserId`) now catches.
 * It deliberately does not widen to `.*Id`, or `giftId`, `groupId`, `msgId` and
 * `transactionId` would stop describing the gift.
 */
const IDENTITY_KEY = /^(?:id|userId|user_id|.*[Uu]serIds?|uniqueId|unique_id|nickname|displayName|secUid|sec_uid|avatar.*|profilePicture.*|profile_picture.*|.*[Aa]vatar.*)$/;

/** Replacement by the kind of identity the key holds; order matters, first match wins. */
const REPLACEMENT_KIND = [
  [/nickname|displayName/, 'nickname'],
  [/uniqueId|unique_id/, 'handle'],
  [/secUid|sec_uid/, 'secUid'],
  [/avatar|profilePicture|profile_picture/i, 'avatar'],
  [/^id$|userId|user_id/, 'id'],
];

/** Set at runtime: how many frames of each type to keep. */
let keepPerEvent = MODES.session.keep;

/**
 * Fields carried as opaque encoded blobs. The vendor ships protobuf hex here, and the
 * probe of the first capture decoded 26 CDN avatar URLs and 8 real `secUid` values out
 * of 70 blobs — personal data no key-name rule can see. The ingestor never reads them,
 * so they are removed rather than sanitized.
 */
const OPAQUE_KEYS = new Set(['extras', 'rawTag']);

/** Anything that must never appear in a committed fixture. */
const LEAK_PATTERNS = [
  { name: 'api key', pattern: /tk_[A-Za-z0-9_-]{20,}/ },
  { name: 'api key in url', pattern: /apiKey=[^&"\s]+/ },
  { name: 'tiktok cdn asset', pattern: /tiktokcdn/i },
  { name: 'unsanitized mention', pattern: /@(?!synthetic_mention_)[A-Za-z0-9._]{3,}/ },
];

/** A long run of hex or base64 is a blob that a plain text scan cannot read. */
const BLOB_PATTERN = /[0-9a-fA-F]{40,}|[A-Za-z0-9+/]{60,}={0,2}/g;

function parseArgs(argv) {
  const args = { in: '', out: '', mode: 'session', maxPerEvent: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--in') {
      args.in = value ?? '';
      i += 1;
    } else if (flag === '--out') {
      args.out = value ?? '';
      i += 1;
    } else if (flag === '--mode') {
      args.mode = value ?? '';
      i += 1;
    } else if (flag === '--max-per-event') {
      args.maxPerEvent = Number(value);
      i += 1;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  if (!args.in) throw new Error('Missing --in');
  if (!args.out) throw new Error('Missing --out');
  // A typo here would otherwise fall through to the session requirements and fail with a
  // message about a roomInfo handshake, which is not what went wrong.
  if (!Object.hasOwn(MODES, args.mode)) {
    throw new Error(`--mode must be one of ${Object.keys(MODES).join(', ')}`);
  }
  if (args.maxPerEvent !== null && (!Number.isFinite(args.maxPerEvent) || args.maxPerEvent < 1)) {
    throw new Error('--max-per-event must be a positive number');
  }
  return args;
}

/**
 * Deterministic synthetic identity per real value, assigned in first-seen order.
 * A stable map is what keeps the same person the same synthetic user in every frame.
 */
function createIdentityMap() {
  const byValue = new Map();
  const counters = { nickname: 0, handle: 0, secUid: 0, avatar: 0, id: 0, mention: 0 };

  function kindFor(key) {
    const match = REPLACEMENT_KIND.find(([pattern]) => pattern.test(key));
    return match ? match[1] : 'id';
  }

  function synthesizeValue(kind, value) {
    counters[kind] += 1;
    const n = counters[kind];
    switch (kind) {
      case 'nickname':
        return `Synthetic User ${n}`;
      case 'handle':
        return `synthetic_user_${n}`;
      case 'secUid':
        return `MS4wLjABAAAA${String(n).padStart(6, '0')}synthetic`;
      case 'avatar':
        return 'https://example.invalid/avatar/synthetic.png';
      default:
        // `id` / `userId`: numeric-looking strings, as TikTok sends them.
        return String(100000000000 + n);
    }
  }

  return {
    value(key, value) {
      const kind = kindFor(key);
      const memoryKey = `${kind}:${value}`;
      if (!byValue.has(memoryKey)) byValue.set(memoryKey, synthesizeValue(kind, value));
      return byValue.get(memoryKey);
    },
    mention(handle) {
      const memoryKey = `mention:${handle.toLowerCase()}`;
      if (!byValue.has(memoryKey)) {
        counters.mention += 1;
        byValue.set(memoryKey, `synthetic_mention_${counters.mention}`);
      }
      return byValue.get(memoryKey);
    },
  };
}

/** `@someone` inside a comment is another person's handle; replace it, keep the sentence. */
function scrubMentions(text, identities) {
  return text.replace(/@([A-Za-z0-9._]{3,})/g, (_, handle) => `@${identities.mention(handle)}`);
}

function sanitize(node, identities) {
  if (Array.isArray(node)) return node.map((item) => sanitize(item, identities));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (OPAQUE_KEYS.has(key)) continue;
      if (IDENTITY_KEY.test(key) && (typeof value === 'string' || typeof value === 'number')) {
        out[key] = identities.value(key, value);
      } else {
        out[key] = sanitize(value, identities);
      }
    }
    return out;
  }
  if (typeof node === 'string') {
    // A CDN asset URL can arrive under any key; the host is the tell, not the name.
    if (/tiktokcdn/i.test(node)) return 'https://example.invalid/avatar/synthetic.png';
    return scrubMentions(node, identities);
  }
  return node;
}

/**
 * Decode every blob-like run in the fixture and look inside it: an encoded payload
 * passes a plain text scan while carrying exactly what the scan is looking for.
 */
function findBlobLeaks(text) {
  const findings = [];
  for (const blob of text.match(BLOB_PATTERN) ?? []) {
    const decoded = /^[0-9a-fA-F]+$/.test(blob)
      ? Buffer.from(blob, 'hex').toString('latin1')
      : Buffer.from(blob, 'base64').toString('latin1');
    for (const { name, pattern } of LEAK_PATTERNS) {
      const match = decoded.match(pattern);
      if (match) findings.push(`${name} inside an encoded blob: ${match[0].slice(0, 40)}`);
    }
  }
  return findings;
}

function findLeaks(text) {
  const plain = LEAK_PATTERNS.flatMap(({ name, pattern }) => {
    const match = text.match(pattern);
    return match ? [`${name}: ${match[0].slice(0, 60)}`] : [];
  });
  return [...plain, ...findBlobLeaks(text)];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = MODES[args.mode];
  if (args.maxPerEvent !== null) {
    keepPerEvent = new Proxy({}, { get: () => args.maxPerEvent });
  } else {
    keepPerEvent = mode.keep;
  }

  const lines = readFileSync(args.in, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) throw new Error('Capture is empty');

  const identities = createIdentityMap();
  const allCounts = new Map();
  const keptCounts = new Map();
  const frames = [];

  for (const line of lines) {
    const record = JSON.parse(line);
    const envelope = JSON.parse(record.raw);
    const sanitized = sanitize(envelope, identities);
    const eventName = typeof sanitized.event === 'string' ? sanitized.event : 'unnamed';
    allCounts.set(eventName, (allCounts.get(eventName) ?? 0) + 1);

    const keep = keepPerEvent[eventName] ?? 2;
    const kept = keptCounts.get(eventName) ?? 0;
    if (kept < keep) {
      keptCounts.set(eventName, kept + 1);
      frames.push({ receivedAt: record.receivedAt, event: eventName, payload: sanitized });
    }
  }

  // Each mode requires the frames it exists to prove; the shared check below is the leak one.
  for (const [type, message] of mode.required) {
    if (!keptCounts.has(type)) throw new Error(message);
  }

  const roomInfo = frames.find((frame) => frame.event === 'roomInfo')?.payload;
  const fixture = {
    // Provenance without the person: which platform, when, how it was taken.
    source: {
      platform: 'tiktools',
      transport: 'websocket',
      endpoint: 'wss://api.tik.tools',
      capturedAt: frames[0].receivedAt,
      capturedWith: mode.provenance.capturedWith,
      sanitizedWith: 'scripts/tiktools-fixtures.mjs',
      channel: 'synthetic (real handle replaced)',
      note: mode.provenance.note,
    },
    // Null in a mode whose capture carries no handshake, which is the truth rather than a guess.
    roomId: roomInfo?.roomId ?? null,
    capturedCounts: Object.fromEntries([...allCounts.entries()].sort((a, b) => b[1] - a[1])),
    keptCounts: Object.fromEntries([...keptCounts.entries()].sort((a, b) => b[1] - a[1])),
    frames,
  };

  const serialized = `${JSON.stringify(fixture, null, 2)}\n`;
  const leaks = findLeaks(serialized);
  if (leaks.length > 0) throw new Error(`Fixture is not clean: ${leaks.join(' | ')}`);

  mkdirSync(args.out, { recursive: true });
  const fixturePath = join(args.out, mode.output);
  writeFileSync(fixturePath, serialized);

  console.log(`mode:     ${args.mode}`);
  console.log(`captured: ${lines.length} frames`);
  console.log(`kept:     ${frames.length} frames`);
  for (const [name, count] of Object.entries(fixture.keptCounts)) {
    console.log(`  ${name.padEnd(18)} ${count} of ${fixture.capturedCounts[name]}`);
  }
  console.log(`written:  ${fixturePath} (${(serialized.length / 1024).toFixed(1)} KiB)`);
  console.log('verified: no api key, no cdn asset url, no unsanitized mention');
}

try {
  main();
} catch (error) {
  console.error(`fixtures failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}