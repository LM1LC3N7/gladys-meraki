// Mutation checks of the guards: each mutant breaks one guard in a copy of the
// repository and must make a test fail (never hang: the whole process group is
// killed at the deadline). One at a time. Usage, from the repository:
//   memcap node scripts/mutants.mjs "$(mktemp -d)" [name filter]
// The directory given is the agent's own; it is emptied of each copy after use.
// node_modules is copied (never linked) into each copy.

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const REPO = resolve(new URL('..', import.meta.url).pathname);
const A = 'test/app.test.js';
const M = 'test/meraki.test.js';
const G = 'test/config.test.js';
const C = 'test/realclock.test.js';
const ALL = [A, M, G, C, 'test/manifest.test.js', 'test/encoding.test.js'];
const APP = 'src/app.js';
const API = 'src/meraki.js';
const MODEL = 'src/model.js';
const STORE = 'src/store.js';

/** [name, file, from (found exactly once), to, test files]. */
export const MUTANTS = [
  ['read only: four routes', API, 'if (!allowedPath(path)) throw', 'if (false) throw', [M]],
  ['GET only', API, "method: 'GET',", "method: 'POST',", [M]],
  [
    'redirect to another domain refused',
    API,
    'if (!sameHost && !sameDomain) return undefined;',
    'if (false) return undefined;',
    [M],
  ],
  [
    'next page on the same path only',
    API,
    'nextUrl.pathname !== answered.pathname ||',
    'false ||',
    [M],
  ],
  [
    'pages bounded',
    API,
    'if (page >= LIMITS.pages) return { items, complete: false };',
    '',
    [M, A],
  ],
  ['size while streaming', API, 'if (size > LIMITS.pageBytes) throw', 'if (false) throw', [M]],
  ['idle cut', API, '    arm();\n    try {', '    try {', [M]],
  ['spacing of the requests', APP, 'if (wait > 0) {', 'if (false) {', [A, C]],
  [
    'refusal only on /organizations 401',
    APP,
    "if (err?.kind === 'unauth') throw new MerakiError('denied', 'API key refused');",
    '',
    [A],
  ],
  [
    'a secondary 401 is no refusal',
    APP,
    "if (err?.kind === 'denied') {",
    "if (err?.kind === 'denied' || err?.kind === 'unauth' || err?.kind === 'org-missing') {",
    [A],
  ],
  [
    'refusal kept at restart',
    APP,
    'return marks.a === r.a && marks.b === r.b;',
    'return false;',
    [A],
  ],
  [
    'another key always tried in this process',
    APP,
    'if (this.refusedKey !== undefined) this.blocked = !c.error && c.key === this.refusedKey;',
    'if (this.refusedKey !== undefined) this.blocked = true;',
    [A],
  ],
  [
    'no read while refused',
    APP,
    'if (this.config.error || (this.blocked && !test)) {',
    'if (this.config.error) {',
    [A],
  ],
  [
    'refusal erased at success',
    APP,
    'if (this.blocked || this.memory.refused || this.refusedKey !== undefined) this.clearRefusal();',
    '',
    [A],
  ],
  [
    'pause on 429/5xx',
    APP,
    'if (this.paused()) {\n      await this.showStatus();',
    'if (false) {\n      await this.showStatus();',
    [A],
  ],
  ['pause of a secondary 429', APP, 'if (pausing(err)) this.pause(err);', '', [A]],
  ['the cycle ends on a pause', APP, 'if (ends(nets.error)) return read;', '', [A]],
  [
    'pause minimum',
    APP,
    'TIMINGS.rateLimitMin,\n        TIMINGS.rateLimitMax,',
    '0,\n        TIMINGS.rateLimitMax,',
    [A],
  ],
  ['never sooner than the interval', APP, 'if (early > 0 && !test) {', 'if (false) {', [A]],
  ['away only from complete lists', APP, 'if (!lists.complete) return undefined;', '', [A]],
  [
    'away only after the delay',
    APP,
    'if (seen !== undefined) return now - seen < delay ? 1 : 0;',
    'if (seen !== undefined) return 0;',
    [A],
  ],
  [
    'never seen: a full delay first',
    APP,
    'return now - this.firstClientsAt >= delay ? 0 : undefined;',
    'return 0;',
    [A],
  ],
  [
    'a network typed missing makes the lists incomplete',
    APP,
    'complete: missing.length === 0,',
    'complete: true,',
    [A],
  ],
  [
    'more than 10 networks: incomplete',
    APP,
    'selection: { complete: false, tooMany: wireless.length },',
    'selection: { complete: true, tooMany: wireless.length },',
    [A],
  ],
  [
    'an unreadable client entry: incomplete',
    APP,
    'complete: got.value.complete && list.unreadable === 0,',
    'complete: got.value.complete,',
    [A],
  ],
  [
    'only Online counts',
    MODEL,
    "if (item.status === 'Online')",
    "if (item.status !== 'Offline')",
    [M, A],
  ],
  [
    '/data unreadable is not empty',
    APP,
    "this.memoryState = 'unreadable';",
    "this.memoryState = 'loaded';",
    [A],
  ],
  ['shutdown ends the gates', APP, '      gate.resolve();', '', [A, C]],
  // Review r1.
  [
    'Link too long: an error',
    API,
    "typeof header !== 'string' || header.length > LIMITS.linkLength",
    "typeof header !== 'string'",
    [M, A],
  ],
  [
    'Link rel read as tokens',
    API,
    "if (!tokens.includes('next')) continue;",
    "if (tokens.join(' ') !== 'next') continue;",
    [M, A],
  ],
  [
    'a rel next without a link: an error',
    API,
    'if ((named?.length ?? 0) !== usable) throw unreadable();',
    '',
    [M, A],
  ],
  [
    'a next link unusable: an error',
    API,
    "if (url.trim() === '' || /\\s/.test(url.trim())) throw unreadable();",
    '',
    [M],
  ],
  [
    'Link cut at <>, not at commas',
    API,
    'header.matchAll(/<([^<>]*)>([^<]*)/g)',
    "header.split(',').map((p) => /^\\s*<([^<>]*)>(.*)$/.exec(p) ?? ['', '', ''])",
    [M, A],
  ],
  ['redirect host anchored at the start', API, '`^n\\\\d{1,6}', '`n\\\\d{1,6}', [M]],
  ['redirect host anchored at the end', API, "'\\\\$&')}$`", "'\\\\$&')}`", [M]],
  ['redirect shard: digits only', API, '\\\\d{1,6}', '\\\\w{1,6}', [M]],
  [
    'redirect: no port',
    API,
    'shard.test(url.hostname) && !url.port',
    'shard.test(url.hostname)',
    [M],
  ],
  [
    'redirect: no userinfo',
    API,
    'url.protocol !== root.protocol || url.username || url.password || url.hash',
    'url.protocol !== root.protocol || url.hash',
    [M],
  ],
  [
    'redirect: no fragment',
    API,
    'url.protocol !== root.protocol || url.username || url.password || url.hash',
    'url.protocol !== root.protocol || url.username || url.password',
    [M],
  ],
  [
    'redirect: same protocol',
    API,
    'url.protocol !== root.protocol || url.username',
    'url.username',
    [M],
  ],
  [
    'content-type JSON checked',
    API,
    'if (!/^application\\/json\\b/i.test(type)) {',
    'if (false) {',
    [M],
  ],
  [
    'device counts: list complete',
    APP,
    'if (!d || !d.complete || d.unnamed > 0) return undefined;',
    'if (!d || d.unnamed > 0) return undefined;',
    [A],
  ],
  [
    'device counts: every entry named',
    APP,
    'if (!d || !d.complete || d.unnamed > 0) return undefined;',
    'if (!d || !d.complete) return undefined;',
    [A],
  ],
  [
    'missing device = 0 only in a complete list',
    APP,
    'else if (d.complete && d.unnamed === 0) add(id, 0);',
    'else if (d.unnamed === 0) add(id, 0);',
    [A],
  ],
  [
    'missing device = 0 only when every entry is named',
    APP,
    'else if (d.complete && d.unnamed === 0) add(id, 0);',
    'else if (d.complete) add(id, 0);',
    [A],
  ],
  [
    'other networks: nobody seen',
    APP,
    '        this.lastSeen.clear();\n        this.firstClientsAt = undefined;',
    '        this.firstClientsAt = undefined;',
    [A],
  ],
  [
    'the region in the key marks',
    STORE,
    '${label}\\n${salt}\\n${region}\\n${key}',
    '${label}\\n${salt}\\n${key}',
    [A],
  ],
];

/** Equivalent mutants, with the reason (no test can tell them apart). */
export const EQUIVALENT = [
  [
    'redirect HTTPS check of the shard',
    API,
    "redirect && url.protocol === 'https:' &&",
    'the protocol of the target equals the base protocol (checked first, https for every region)',
  ],
  [
    'later() bounded',
    APP,
    'clamp(ms, 0, TIMINGS.rateLimitMax)',
    'every caller passes a bounded delay: pauses at most 6 h, the other timings are fixed constants',
  ],
];

function run(dir, tests, ms) {
  return new Promise((done) => {
    const { NODE_TEST_CONTEXT: _drop, ...env } = process.env;
    const child = spawn(process.execPath, ['--test', '--test-timeout=60000', ...tests], {
      cwd: dir,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
      done({ code: 'TIMEOUT', out });
    }, ms);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

async function main() {
  const base = process.argv[2];
  const filter = process.argv[3];
  if (!base) throw new Error('give your own temporary directory (mktemp -d)');
  const modules = join(base, 'node_modules');
  cpSync(join(REPO, 'node_modules'), modules, { recursive: true });
  // The unmodified suite first: a red baseline makes every mutant look killed.
  {
    const dir = mkdtempSync(join(base, 'baseline-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const { code } = await run(dir, ALL, 300_000);
      if (code !== 0) {
        console.log('baseline FAILED');
        rmSync(modules, { recursive: true, force: true });
        process.exitCode = 1;
        return;
      }
      console.log('baseline ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  let survived = 0;
  for (const [name, file, from, to, tests] of MUTANTS) {
    if (filter && !name.includes(filter)) continue;
    const dir = mkdtempSync(join(base, 'm-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const path = join(dir, file);
      const text = readFileSync(path, 'utf8');
      const n = text.split(from).length - 1;
      if (n !== 1) {
        console.log(`??       ${name}: ${n} matches`);
        survived += 1;
        continue;
      }
      writeFileSync(path, text.replace(from, to));
      const { code } = await run(dir, tests, 150_000);
      const killed = code !== 0 && code !== 'TIMEOUT';
      if (!killed) survived += 1;
      console.log(`${killed ? 'killed  ' : code === 'TIMEOUT' ? 'HANGS   ' : 'SURVIVED'} ${name}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  rmSync(modules, { recursive: true, force: true });
  for (const [name, , , why] of EQUIVALENT) console.log(`equiv.   ${name}: ${why}`);
  process.exitCode = survived > 0 ? 1 : 0;
}

if (process.argv[1] === new URL(import.meta.url).pathname) await main();
