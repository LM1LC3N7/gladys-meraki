// -----------------------------------------------------------------------------
// What must survive a restart, in /data (the only writable place of the
// container), in one small JSON file readable by the container user only:
//   - a key refused by the Dashboard, as two 8-bit salted marks only (two
//     labels: 1 chance in 65 536 that another key matches both; they can
//     never tell the key), erased at the next success;
//   - the end of a 429 / 5xx pause, the time of the last read.
// No key, no MAC address, no name.
//
// `load()` tells "no file" (null) from "a file that cannot be read" (throws):
// an unreadable /data is never taken for an empty one. A special file (FIFO,
// device, directory) is refused without opening it. Writes go one at a time
// (temporary file, then rename).
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { lstat, readFile, rename, writeFile } from 'node:fs/promises';
import { REGIONS, TIMINGS } from './constants.js';

export const STATE_FILE = '/data/meraki-state.json';
const MAX_SIZE = 16 * 1024;

export function fileStore(path = STATE_FILE) {
  let chain = Promise.resolve();
  return {
    async load() {
      let info;
      try {
        info = await lstat(path);
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw new Error(`state file unreadable (${err?.code ?? 'error'})`, { cause: err });
      }
      if (!info.isFile()) throw new Error('state file unreadable (not a regular file)');
      if (info.size > MAX_SIZE) throw new Error('state file too large');
      let text;
      try {
        text = await readFile(path, 'utf8');
      } catch (err) {
        throw new Error(`state file unreadable (${err?.code ?? 'error'})`, { cause: err });
      }
      if (text.length > MAX_SIZE) throw new Error('state file too large');
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('state file not JSON');
      }
    },
    save(data) {
      const text = JSON.stringify(data);
      const write = chain.then(async () => {
        if (text.length > MAX_SIZE) throw new Error('state too large');
        const temporary = `${path}.tmp`;
        await writeFile(temporary, text, { mode: 0o600 });
        await rename(temporary, path);
      });
      chain = write.catch(() => {});
      return write;
    },
  };
}

/** For the tests: the same JSON round trip; `failLoad`, `failSave`, `hang`, `hangLoad` break it. */
export function memoryStore(initial = null) {
  return {
    data: initial === null ? null : JSON.parse(JSON.stringify(initial)),
    saves: 0,
    failLoad: false,
    failSave: false,
    hang: false,
    hangLoad: false,
    async load() {
      if (this.hangLoad) return new Promise(() => {});
      if (this.failLoad) throw new Error('state file unreadable (EIO)');
      return this.data === null ? null : JSON.parse(JSON.stringify(this.data));
    },
    async save(data) {
      if (this.hang) return new Promise(() => {});
      if (this.failSave) throw new Error('EROFS');
      this.data = JSON.parse(JSON.stringify(data));
      this.saves += 1;
    },
  };
}

/** One 8-bit mark (0 to 255) of a key, with a salt and a label. */
export const keyMark = (salt, label, region, key) =>
  createHash('sha256').update(`${label}\n${salt}\n${region}\n${key}`, 'utf8').digest()[0];

/** The two marks of a refused key. */
export const keyMarks = (salt, region, key) => ({
  a: keyMark(salt, 'a', region, key),
  b: keyMark(salt, 'b', region, key),
});

export const newSalt = () => randomBytes(8).toString('hex');

/** An empty memory. */
export const emptyMemory = () => ({ refused: null, pausedUntil: null, lastReadAt: null });

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isMark = (v) => Number.isInteger(v) && v >= 0 && v < 256;

/**
 * The persisted state, repaired and bounded. A date in the future is not
 * trusted: the last read counts as now, a pause is at most 6 h from now.
 */
export function normalizeMemory(raw, now) {
  const data = isObject(raw) ? raw : {};
  const out = emptyMemory();
  const r = data.refused;
  if (
    isObject(r) &&
    Object.hasOwn(REGIONS, r.region) &&
    typeof r.salt === 'string' &&
    /^[0-9a-f]{16}$/.test(r.salt) &&
    isMark(r.a) &&
    isMark(r.b)
  ) {
    out.refused = { region: r.region, salt: r.salt, a: r.a, b: r.b };
  }
  if (Number.isFinite(data.pausedUntil) && data.pausedUntil > now) {
    out.pausedUntil = Math.min(data.pausedUntil, now + TIMINGS.rateLimitMax);
  }
  if (Number.isFinite(data.lastReadAt)) out.lastReadAt = Math.min(data.lastReadAt, now);
  return out;
}
