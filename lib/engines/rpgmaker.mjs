import fs from 'node:fs';
import path from 'node:path';
import { getCleanSourcePath } from '../backup.mjs';

/**
 * RPG Maker MV & MZ engine adapter (www/data/*.json or data/*.json).
 * Translates Maps, CommonEvents, Troops, Items, Skills, Weapons, Armors,
 * Enemies, States, Actors, Classes, and System UI terms with 100% UTF-8 PT-BR accents.
 */

const DB_FIELD_MAP = {
  'Actors.json': ['name', 'nickname', 'profile'],
  'Classes.json': ['name'],
  'Skills.json': ['name', 'description', 'message1', 'message2'],
  'Items.json': ['name', 'description'],
  'Weapons.json': ['name', 'description'],
  'Armors.json': ['name', 'description'],
  'Enemies.json': ['name'],
  'States.json': ['name', 'message1', 'message2', 'message3', 'message4'],
};

function isTranslatableText(str) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (!trimmed || !/[A-Za-z]/.test(trimmed)) return false;
  // Skip obvious internal markers / filenames / formulas
  if (/^[a-z0-9_.-]+\.(?:png|ogg|m4a|wav|json|js|mp4)$/i.test(trimmed)) return false;
  if (/^[-=*#_+]{3,}$/.test(trimmed)) return false;
  return true;
}

function walkEventCommandList(list, relFile, basePath, entries) {
  if (!Array.isArray(list)) return;
  let currentSpeaker = null;

  for (let i = 0; i < list.length; i++) {
    const cmd = list[i];
    if (!cmd || !Array.isArray(cmd.parameters)) continue;

    if (cmd.code === 101) {
      // RPG Maker MZ stores speaker name in parameters[4]
      currentSpeaker = typeof cmd.parameters[4] === 'string' && cmd.parameters[4].trim()
        ? cmd.parameters[4].trim()
        : null;
      if (currentSpeaker && isTranslatableText(currentSpeaker)) {
        entries.push({
          id: `${relFile}|${basePath}[${i}].p4`,
          file: relFile,
          path: [...basePath, i, 'parameters', 4],
          kind: 'speaker',
          speaker: null,
          text: currentSpeaker,
        });
      }
    } else if (cmd.code === 401 || cmd.code === 405) {
      const text = cmd.parameters[0];
      if (isTranslatableText(text)) {
        entries.push({
          id: `${relFile}|${basePath.join('.')}.${i}.p0`,
          file: relFile,
          path: [...basePath, i, 'parameters', 0],
          kind: cmd.code === 405 ? 'scroll_text' : 'dialogue',
          speaker: currentSpeaker,
          text,
        });
      }
    } else if (cmd.code === 102 && Array.isArray(cmd.parameters[0])) {
      const choices = cmd.parameters[0];
      for (let c = 0; c < choices.length; c++) {
        if (isTranslatableText(choices[c])) {
          entries.push({
            id: `${relFile}|${basePath.join('.')}.${i}.c${c}`,
            file: relFile,
            path: [...basePath, i, 'parameters', 0, c],
            kind: 'choice',
            speaker: null,
            text: choices[c],
          });
        }
      }
    }
  }
}

function getRelativeDataFiles(gameDir, dataDir) {
  const relPrefix = path.relative(gameDir, dataDir).replace(/\\/g, '/');
  const all = fs.readdirSync(dataDir).filter(f => f.toLowerCase().endsWith('.json')).sort();
  const targetFiles = all.filter(f =>
    /^Map\d+\.json$/i.test(f) ||
    f === 'CommonEvents.json' ||
    f === 'Troops.json' ||
    f === 'System.json' ||
    Object.prototype.hasOwnProperty.call(DB_FIELD_MAP, f)
  );
  return targetFiles.map(f => ({ name: f, rel: `${relPrefix}/${f}` }));
}

export function extract(gameDir, detection) {
  const files = getRelativeDataFiles(gameDir, detection.dataDir);
  const groups = [];

  for (const f of files) {
    const cleanPath = getCleanSourcePath(gameDir, f.rel);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(cleanPath, 'utf8'));
    } catch {
      continue;
    }

    const entries = [];

    if (/^Map\d+\.json$/i.test(f.name)) {
      if (isTranslatableText(data.displayName)) {
        entries.push({
          id: `${f.rel}|displayName`,
          file: f.rel,
          path: ['displayName'],
          kind: 'location',
          speaker: null,
          text: data.displayName,
        });
      }
      if (Array.isArray(data.events)) {
        for (let eIdx = 0; eIdx < data.events.length; eIdx++) {
          const ev = data.events[eIdx];
          if (!ev || !Array.isArray(ev.pages)) continue;
          for (let pIdx = 0; pIdx < ev.pages.length; pIdx++) {
            const page = ev.pages[pIdx];
            if (page && Array.isArray(page.list)) {
              walkEventCommandList(page.list, f.rel, ['events', eIdx, 'pages', pIdx, 'list'], entries);
            }
          }
        }
      }
    } else if (f.name === 'CommonEvents.json' && Array.isArray(data)) {
      for (let i = 0; i < data.length; i++) {
        if (data[i] && Array.isArray(data[i].list)) {
          walkEventCommandList(data[i].list, f.rel, [i, 'list'], entries);
        }
      }
    } else if (f.name === 'Troops.json' && Array.isArray(data)) {
      for (let t = 0; t < data.length; t++) {
        const troop = data[t];
        if (!troop || !Array.isArray(troop.pages)) continue;
        for (let p = 0; p < troop.pages.length; p++) {
          if (troop.pages[p] && Array.isArray(troop.pages[p].list)) {
            walkEventCommandList(troop.pages[p].list, f.rel, [t, 'pages', p, 'list'], entries);
          }
        }
      }
    } else if (f.name === 'System.json' && data && typeof data === 'object') {
      if (isTranslatableText(data.gameTitle)) {
        entries.push({ id: `${f.rel}|gameTitle`, file: f.rel, path: ['gameTitle'], kind: 'title', speaker: null, text: data.gameTitle });
      }
      for (const arrKey of ['equipTypes', 'skillTypes', 'weaponTypes', 'armorTypes']) {
        if (!Array.isArray(data[arrKey])) continue;
        for (let i = 0; i < data[arrKey].length; i++) {
          if (isTranslatableText(data[arrKey][i])) {
            entries.push({ id: `${f.rel}|${arrKey}.${i}`, file: f.rel, path: [arrKey, i], kind: 'ui_term', speaker: null, text: data[arrKey][i] });
          }
        }
      }
      if (data.terms && typeof data.terms === 'object') {
        for (const arrKey of ['basic', 'commands', 'params']) {
          if (!Array.isArray(data.terms[arrKey])) continue;
          for (let i = 0; i < data.terms[arrKey].length; i++) {
            if (isTranslatableText(data.terms[arrKey][i])) {
              entries.push({ id: `${f.rel}|terms.${arrKey}.${i}`, file: f.rel, path: ['terms', arrKey, i], kind: 'ui_term', speaker: null, text: data.terms[arrKey][i] });
            }
          }
        }
        if (data.terms.messages && typeof data.terms.messages === 'object') {
          for (const [k, v] of Object.entries(data.terms.messages)) {
            if (isTranslatableText(v)) {
              entries.push({ id: `${f.rel}|terms.messages.${k}`, file: f.rel, path: ['terms', 'messages', k], kind: 'ui_message', speaker: null, text: v });
            }
          }
        }
      }
    } else if (DB_FIELD_MAP[f.name] && Array.isArray(data)) {
      const fields = DB_FIELD_MAP[f.name];
      for (let i = 0; i < data.length; i++) {
        const item = data[i];
        if (!item || typeof item !== 'object') continue;
        for (const field of fields) {
          if (isTranslatableText(item[field])) {
            entries.push({
              id: `${f.rel}|${i}.${field}`,
              file: f.rel,
              path: [i, field],
              kind: field === 'description' || field === 'profile' ? 'description' : 'db_term',
              speaker: null,
              text: item[field],
            });
          }
        }
      }
    }

    if (entries.length > 0) {
      groups.push({ name: f.name, relFile: f.rel, entries });
    }
  }

  return groups;
}

function setByPath(root, pathArr, value) {
  let cur = root;
  for (let i = 0; i < pathArr.length - 1; i++) {
    cur = cur[pathArr[i]];
    if (cur === undefined || cur === null) return false;
  }
  cur[pathArr[pathArr.length - 1]] = value;
  return true;
}

export function apply(gameDir, detection, groups, translationsById, backupSession) {
  let patchedFiles = 0;
  let patchedLines = 0;

  for (const group of groups) {
    const cleanPath = getCleanSourcePath(gameDir, group.relFile);
    const data = JSON.parse(fs.readFileSync(cleanPath, 'utf8'));
    let fileChanged = 0;

    for (const entry of group.entries) {
      const pt = translationsById.get(entry.id);
      if (typeof pt === 'string' && pt.length > 0 && pt !== entry.text) {
        if (setByPath(data, entry.path, pt)) {
          fileChanged++;
          patchedLines++;
        }
      }
    }

    if (fileChanged > 0) {
      const outBuf = Buffer.from(JSON.stringify(data), 'utf8');
      backupSession.backupAndWrite(group.relFile, outBuf);
      patchedFiles++;
    }
  }

  return { patchedFiles, patchedLines };
}
