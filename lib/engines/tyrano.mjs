import fs from 'node:fs';
import path from 'node:path';
import { getCleanSourcePath } from '../backup.mjs';

/**
 * TyranoScript / KiriKiri (*.ks) scenario adapter.
 * Preserves comments (;), labels (*), @command lines, and inline [tags] while translating prose/dialogue.
 */

function walkKsFiles(dir) {
  const res = [];
  function walk(cur) {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.toLowerCase().endsWith('.ks')) res.push(full);
    }
  }
  walk(dir);
  return res.sort();
}

export function extract(gameDir, detection) {
  const files = walkKsFiles(detection.dataDir);
  const groups = [];

  for (const fullPath of files) {
    const rel = path.relative(gameDir, fullPath).replace(/\\/g, '/');
    const cleanPath = getCleanSourcePath(gameDir, rel);
    const lines = fs.readFileSync(cleanPath, 'utf8').split(/\r?\n/);
    const entries = [];
    let currentSpeaker = null;
    let inScriptBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t || t.startsWith(';') || t.startsWith('*')) continue;
      if (/^\[(?:iscript|macro)\b|^@(?:iscript|macro)\b/i.test(t)) { inScriptBlock = true; continue; }
      if (/^\[(?:endscript|endmacro)\b|^@(?:endscript|endmacro)\b/i.test(t)) { inScriptBlock = false; continue; }
      if (inScriptBlock) continue;

      if (t.startsWith('#')) {
        currentSpeaker = t.slice(1).trim() || null;
        continue;
      }
      if (t.startsWith('@')) continue;

      // Strip inline [tags] to see if actual readable text remains
      const stripped = t.replace(/\[[^\]]*\]/g, '').trim();
      if (!stripped || !/[A-Za-z]{2,}/.test(stripped)) continue;

      entries.push({
        id: `${rel}|L${i}`,
        file: rel,
        lineIndex: i,
        kind: currentSpeaker ? 'dialogue' : 'narration',
        speaker: currentSpeaker,
        text: line,
      });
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
      if (typeof pt === 'string' && pt.length > 0 && pt !== entry.text) {
        lines[entry.lineIndex] = pt;
        fileChanged++;
        patchedLines++;
      }
    }

    if (fileChanged > 0) {
      backupSession.backupAndWrite(group.relFile, Buffer.from(lines.join(eol), 'utf8'));
      patchedFiles++;
    }
  }

  return { patchedFiles, patchedLines };
}
