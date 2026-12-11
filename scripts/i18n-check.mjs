// Keeps the seven languages saying the same things: every language must have exactly the
// keys English has — no missing keys (English leaks through), no extras (dead weight), no
// duplicates (a key listed twice in one file silently keeps only the last value).
//
//   npm run i18n:check
//
// Run before committing anything that touched translations. Exits 1 when something's off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LANGS = ["en", "de", "es", "fr", "it", "pl", "tr"];
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lib", "i18n");

/** Top-level keys of one dictionary file, in order, with duplicates. */
function keysOf(lang) {
  const text = readFileSync(join(dir, `${lang}.ts`), "utf8");
  const keys = [];
  for (const [i, line] of text.split("\n").entries()) {
    const m = line.match(/^  "((?:[^"\\]|\\.)+)":/);
    if (m) keys.push({ key: m[1], line: i + 1 });
  }
  return keys;
}

let problems = 0;
const seen = {};
for (const lang of LANGS) {
  const keys = keysOf(lang);
  seen[lang] = new Set();
  const dups = new Set();
  for (const { key, line } of keys) {
    if (seen[lang].has(key)) {
      console.log(`${lang}.ts:${line}: duplicate key "${key}"`);
      problems++;
    }
    seen[lang].add(key);
  }
}

const en = seen.en;
const others = LANGS.slice(1);
for (const lang of others) {
  const missing = [...en].filter((k) => !seen[lang].has(k));
  const extra = [...seen[lang]].filter((k) => !en.has(k));
  for (const key of missing) {
    console.log(`${lang}.ts: missing "${key}"`);
    problems++;
  }
  for (const key of extra) {
    console.log(`${lang}.ts: not in en.ts: "${key}"`);
    problems++;
  }
}

if (problems === 0) console.log(`i18n: all ${LANGS.length} languages in sync (${en.size} keys)`);
process.exit(problems ? 1 : 0);
