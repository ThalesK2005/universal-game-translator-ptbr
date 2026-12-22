import fs from 'node:fs';
import path from 'node:path';
import { getCleanSourcePath } from '../backup.mjs';

/**
 * Ren'Py engine adapter.
 * Supports:
 * - Direct .rpy script files inside game/
 * - Existing Ren'Py translation templates inside game/tl/<lang>/*.rpy
 * Preserves {tags}, [variables], indentation, speaker tags, and Ren'Py string escaping.
 */

function walkRpyFiles(dir) {
  const results = [];
  function walk(cur) {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'cache') continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.toLowerCase().endsWith('.rpy')) results.push(full);
    }
  }
  walk(dir);
  return results.sort();
}

function unescapeRenpy(str) {
  return str.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function escapeRenpy(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isNaturalLine(s) {
  const t = s.trim();
  if (!t || !/[A-Za-z]/.test(t)) return false;
  if (/^[a-z0-9_./-]+\.(?:png|jpg|ogg|mp3|wav|webm|ttf|otf)$/i.test(t)) return false;
  return true;
}

// Match standard Ren'Py dialogue, narration, menu choices, or tl old/new lines
const RE_TL_OLD = /^(\s*)old\s+"((?:\\.|[^"\\])*)"\s*$/;
const RE_TL_NEW = /^(\s*)new\s+"((?:\\.|[^"\\])*)"\s*$/;
const RE_MENU_CHOICE = /^(\s*)"((?:\\.|[^"\\])*)"(\s*(?:if\s+[^:]+)?\s*:\s*)$/;
const RE_DIALOGUE = /^(\s*)([A-Za-z_][A-Za-z0-9_]*\s+)?(")((?:\\.|[^"\\])*)(")(\s*(?:with\s+.*)?)$/;

const NON_SPEAKER_KEYWORDS = new Set([
  'define', 'default', 'init', 'python', 'label', 'jump', 'call', 'return',
  'scene', 'show', 'hide', 'play', 'stop', 'queue', 'voice', 'window',
  'if', 'elif', 'else', 'while', 'for', 'image', 'screen', 'style',
  'transform', 'translate', 'old', 'new', 'text', 'textbutton', 'action',
]);

export function extract(gameDir, detection) {
  const rpyDir = detection.dataDir;
  const rpyFiles = walkRpyFiles(rpyDir);

  if (rpyFiles.length === 0) {
    throw new Error(
      `Nenhum arquivo .rpy solto encontrado em ${rpyDir}. ` +
      `Este jogo Ren'Py tem scripts compilados dentro de .rpa/.rpyc — descompacte com UnRPA/UnRPYC (ou gere game/tl/portuguese/ pelo Ren'Py SDK) e rode novamente!`
    );
  }

  const groups = [];
  for (const fullPath of rpyFiles) {
    const rel = path.relative(gameDir, fullPath).replace(/\\/g, '/');
    const cleanPath = getCleanSourcePath(gameDir, rel);
    const content = fs.readFileSync(cleanPath, 'utf8');
    const lines = content.split(/\r?\n/);
    const entries = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      // 1. Ren'Py translation file pair (old "..." followed by new "...")
      const mOld = line.match(RE_TL_OLD);
      if (mOld && i + 1 < lines.length) {
        const mNew = lines[i + 1].match(RE_TL_NEW);
        if (mNew) {
          const text = unescapeRenpy(mOld[2]);
          if (isNaturalLine(text)) {
            entries.push({
              id: `${rel}|L${i + 1}`,
              file: rel,
              lineIndex: i + 1, // patch the `new "..."` line!
              mode: 'tl_new',
              kind: 'ui_or_dialogue',
              speaker: null,
              text,
            });
          }
          i++;
          continue;
        }
      }

      // 2. Menu choice: "Choice text":
      const mChoice = line.match(RE_MENU_CHOICE);
      if (mChoice) {
        const text = unescapeRenpy(mChoice[2]);
        if (isNaturalLine(text)) {
          entries.push({
            id: `${rel}|L${i}`,
            file: rel,
            lineIndex: i,
            mode: 'menu',
            kind: 'choice',
            speaker: null,
            text,
          });
        }
        continue;
      }

      // 3. Dialogue / narration: [speaker] "text"
      const mDlg = line.match(RE_DIALOGUE);
      if (mDlg) {
        const spk = mDlg[2] ? mDlg[2].trim() : null;
        if (spk && NON_SPEAKER_KEYWORDS.has(spk)) continue;
        const text = unescapeRenpy(mDlg[4]);
        if (isNaturalLine(text)) {
          entries.push({
            id: `${rel}|L${i}`,
            file: rel,
            lineIndex: i,
            mode: 'dialogue',
            kind: spk ? 'dialogue' : 'narration',
            speaker: spk,
            text,
          });
        }
      }
    }

    if (entries.length > 0) {
      groups.push({ name: path.basename(rel), relFile: rel, entries });
    }
  }

  return groups;
}

export function apply(gameDir, detection, groups, translationsById, backupSession) {
  let patchedFiles = 0;
  let patchedLines = 0;

  for (const group of groups) {
    const cleanPath = getCleanSourcePath(gameDir, group.relFile);
    const raw = fs.readFileSync(cleanPath, 'utf8');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    let fileChanged = 0;

    for (const entry of group.entries) {
      const pt = translationsById.get(entry.id);
      if (typeof pt !== 'string' || !pt.length || pt === entry.text) continue;

      const line = lines[entry.lineIndex];
      const escaped = escapeRenpy(pt);

      if (entry.mode === 'tl_new') {
        const m = line.match(RE_TL_NEW);
        if (m) {
          lines[entry.lineIndex] = `${m[1]}new "${escaped}"`;
          fileChanged++; patchedLines++;
        }
      } else if (entry.mode === 'menu') {
        const m = line.match(RE_MENU_CHOICE);
        if (m) {
          lines[entry.lineIndex] = `${m[1]}"${escaped}"${m[3]}`;
          fileChanged++; patchedLines++;
        }
      } else if (entry.mode === 'dialogue') {
        const m = line.match(RE_DIALOGUE);
        if (m) {
          lines[entry.lineIndex] = `${m[1]}${m[2] || ''}"${escaped}"${m[6]}`;
          fileChanged++; patchedLines++;
        }
      }
    }

    if (fileChanged > 0) {
      backupSession.backupAndWrite(group.relFile, Buffer.from(lines.join(eol), 'utf8'));
      patchedFiles++;
    }
  }

  return { patchedFiles, patchedLines };
}
