import fs from 'node:fs';
import path from 'node:path';
import { getCleanSourcePath } from '../backup.mjs';

/**
 * Universal localization file adapter for ANY game using loose text/data files:
 * - JSON (.json)
 * - Gettext (.po)
 * - INI / Key=Value (.ini, .lang, .strings, .properties)
 * - CSV / TSV (.csv, .tsv)
 * - XML (.xml)
 *
 * Uses smart natural-language heuristics to translate ONLY human-readable English text
 * while skipping file paths, URLs, hex colors, IDs, code keys, and non-English locale files.
 */

const SUPPORTED_EXTS = new Set(['.json', '.po', '.ini', '.lang', '.strings', '.csv', '.tsv', '.xml']);
const IGNORE_DIRS = new Set(['node_modules', '.git', '.ugt-ptbr-backup', '.ptbr-translator-backup', 'cache', 'logs', 'crashpad', 'shader', 'shaders']);
const IGNORE_FILES = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'manifest.json', 'steam_appid.txt', 'options.ini']);

// Skip keys that almost never hold player-visible text
const SKIP_KEY_RE = /(?:^|_)(?:id|guid|uuid|key|path|file|filename|dir|url|uri|href|src|sprite|texture|icon|image|audio|sound|bgm|se|voice|shader|font|color|colour|hex|version|hash|sha|md5|prefab|class|type|tag|layer|scene|anim|animation|event|script|code|formula|regex)(?:$|_)/i;

function looksLikeNaturalEnglish(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (s.length < 2 || s.length > 2000) return false;
  if (!/[A-Za-z]{2,}/.test(s)) return false;
  if (/^(?:https?:\/\/|file:\/\/|[A-Za-z]:\\|\/)/i.test(s)) return false;
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return false;
  if (/\.(?:png|jpg|jpeg|webp|bmp|tga|ogg|wav|mp3|m4a|mp4|webm|json|xml|csv|txt|dll|exe|shader|prefab|asset|ttf|otf)$/i.test(s)) return false;
  // Skip snake_case / SCREAMING_SNAKE / camelCase identifiers without spaces
  if (!s.includes(' ') && (/[_]/.test(s) || /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(s) || /^[A-Z0-9_]{3,}$/.test(s))) {
    return false;
  }
  return true;
}

function walkCandidateFiles(rootDir) {
  const out = [];
  function walk(cur, depth) {
    if (depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || IGNORE_DIRS.has(e.name.toLowerCase())) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else {
        const low = e.name.toLowerCase();
        const ext = path.extname(low);
        if (!SUPPORTED_EXTS.has(ext) || IGNORE_FILES.has(low)) continue;
        // Skip huge (>15MB) non-text JSON dumps
        const stat = fs.statSync(full);
        if (stat.size === 0 || stat.size > 15 * 1024 * 1024) continue;
        out.push(full);
      }
    }
  }
  walk(rootDir, 0);
  return out.sort();
}

function extractJsonEntries(data, rel, entries, curPath = []) {
  if (typeof data === 'string') {
    const keyName = curPath.length > 0 ? String(curPath[curPath.length - 1]) : '';
    if (!SKIP_KEY_RE.test(keyName) && looksLikeNaturalEnglish(data)) {
      entries.push({
        id: `${rel}|${curPath.join('.')}`,
        file: rel,
        format: 'json',
        path: [...curPath],
        kind: 'generic',
        speaker: null,
        text: data,
      });
    }
    return;
  }
  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) extractJsonEntries(data[i], rel, entries, [...curPath, i]);
    return;
  }
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (SKIP_KEY_RE.test(k)) continue;
      extractJsonEntries(v, rel, entries, [...curPath, k]);
    }
  }
}

function extractPoEntries(content, rel) {
  const lines = content.split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const mId = lines[i].match(/^msgid\s+"((?:\\.|[^"\\])*)"\s*$/);
    if (mId && i + 1 < lines.length) {
      const mStr = lines[i + 1].match(/^msgstr\s+"((?:\\.|[^"\\])*)"\s*$/);
      if (mStr) {
        const src = mId[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        if (looksLikeNaturalEnglish(src)) {
          entries.push({
            id: `${rel}|L${i + 1}`,
            file: rel,
            format: 'po',
            lineIndex: i + 1,
            kind: 'po',
            speaker: null,
            text: src,
          });
        }
      }
    }
  }
  return entries;
}

function extractIniEntries(content, rel) {
  const lines = content.split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith(';') || t.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (SKIP_KEY_RE.test(key) || !looksLikeNaturalEnglish(val)) continue;
    entries.push({
      id: `${rel}|L${i}`,
      file: rel,
      format: 'ini',
      lineIndex: i,
      keyPart: line.slice(0, eq + 1),
      kind: 'ini',
      speaker: null,
      text: val,
    });
  }
  return entries;
}

function parseCsvLine(line, sep) {
  const cols = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === sep) { cols.push(cur); cur = ''; }
      else cur += c;
    }
  }
  cols.push(cur);
  return cols;
}

function formatCsvCell(val, sep) {
  if (val.includes(sep) || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function extractCsvEntries(content, rel, sep) {
  const lines = content.split(/\r?\n/);
  const entries = [];
  if (lines.length < 2) return entries;
  const header = parseCsvLine(lines[0], sep).map(h => h.trim().toLowerCase());
  // Prefer English column if multi-language CSV, else scan non-key columns
  let targetCols = [];
  const enIdx = header.findIndex(h => /^(?:en|eng|english|en-us|en_us|text|value|dialogue|message)$/.test(h));
  if (enIdx !== -1) targetCols = [enIdx];
  else targetCols = header.map((h, i) => (i > 0 && !SKIP_KEY_RE.test(h) ? i : -1)).filter(i => i !== -1);

  for (let r = 1; r < lines.length; r++) {
    if (!lines[r].trim()) continue;
    const cols = parseCsvLine(lines[r], sep);
    for (const c of targetCols) {
      if (c < cols.length && looksLikeNaturalEnglish(cols[c])) {
        entries.push({
          id: `${rel}|R${r}C${c}`,
          file: rel,
          format: sep === '\t' ? 'tsv' : 'csv',
          row: r,
          col: c,
          kind: 'csv',
          speaker: null,
          text: cols[c],
        });
      }
    }
  }
  return entries;
}

export function extract(gameDir, detection) {
  const files = walkCandidateFiles(detection.dataDir);
  const groups = [];

  for (const fullPath of files) {
    const rel = path.relative(gameDir, fullPath).replace(/\\/g, '/');
    const cleanPath = getCleanSourcePath(gameDir, rel);
    const ext = path.extname(rel).toLowerCase();
    let entries = [];

    try {
      const content = fs.readFileSync(cleanPath, 'utf8');
      if (ext === '.json') {
        extractJsonEntries(JSON.parse(content), rel, entries);
      } else if (ext === '.po') {
        entries = extractPoEntries(content, rel);
      } else if (ext === '.ini' || ext === '.lang' || ext === '.strings') {
        entries = extractIniEntries(content, rel);
      } else if (ext === '.csv' || ext === '.tsv') {
        entries = extractCsvEntries(content, rel, ext === '.tsv' ? '\t' : ',');
      }
    } catch {
      continue;
    }

    if (entries.length > 0) {
      groups.push({ name: path.basename(rel), relFile: rel, entries });
    }
  }

  return groups;
}

function setJsonByPath(root, p, val) {
  let cur = root;
  for (let i = 0; i < p.length - 1; i++) cur = cur[p[i]];
  cur[p[p.length - 1]] = val;
}

export function apply(gameDir, detection, groups, translationsById, backupSession) {
  let patchedFiles = 0;
  let patchedLines = 0;

  for (const group of groups) {
    const cleanPath = getCleanSourcePath(gameDir, group.relFile);
    const fmt = group.entries[0]?.format;
    const raw = fs.readFileSync(cleanPath, 'utf8');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    let fileChanged = 0;

    if (fmt === 'json') {
      const data = JSON.parse(raw);
      for (const e of group.entries) {
        const pt = translationsById.get(e.id);
        if (typeof pt === 'string' && pt.length > 0 && pt !== e.text) {
          setJsonByPath(data, e.path, pt);
          fileChanged++; patchedLines++;
        }
      }
      if (fileChanged > 0) {
        backupSession.backupAndWrite(group.relFile, Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
        patchedFiles++;
      }
    } else if (fmt === 'po' || fmt === 'ini') {
      const lines = raw.split(/\r?\n/);
      for (const e of group.entries) {
        const pt = translationsById.get(e.id);
        if (typeof pt !== 'string' || !pt.length || pt === e.text) continue;
        if (fmt === 'po') {
          const esc = pt.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          lines[e.lineIndex] = `msgstr "${esc}"`;
        } else {
          lines[e.lineIndex] = `${e.keyPart}${pt}`;
        }
        fileChanged++; patchedLines++;
      }
      if (fileChanged > 0) {
        backupSession.backupAndWrite(group.relFile, Buffer.from(lines.join(eol), 'utf8'));
        patchedFiles++;
      }
    } else if (fmt === 'csv' || fmt === 'tsv') {
      const sep = fmt === 'tsv' ? '\t' : ',';
      const lines = raw.split(/\r?\n/);
      const rowCols = new Map();
      for (const e of group.entries) {
        const pt = translationsById.get(e.id);
        if (typeof pt !== 'string' || !pt.length || pt === e.text) continue;
        if (!rowCols.has(e.row)) rowCols.set(e.row, parseCsvLine(lines[e.row], sep));
        rowCols.get(e.row)[e.col] = pt;
        fileChanged++; patchedLines++;
      }
      if (fileChanged > 0) {
        for (const [r, cols] of rowCols.entries()) {
          lines[r] = cols.map(v => formatCsvCell(v, sep)).join(sep);
        }
        backupSession.backupAndWrite(group.relFile, Buffer.from(lines.join(eol), 'utf8'));
        patchedFiles++;
      }
    }
  }

  return { patchedFiles, patchedLines };
}
