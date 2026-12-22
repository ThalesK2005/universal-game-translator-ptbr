import path from 'node:path';
import { getCleanSourcePath } from '../backup.mjs';
import {
  decodeDsc,
  discoverScenarioArchives,
  extractScriptEntries,
  isBgiScript,
  patchBgiScript,
  readArc,
  rebuildArc,
} from './bgi-core.mjs';

export function extract(gameDir) {
  const archives = discoverScenarioArchives(gameDir);
  const groups = [];

  for (const arcName of archives) {
    const cleanPath = getCleanSourcePath(gameDir, arcName);
    const { members } = readArc(cleanPath);
    for (const member of members) {
      const buf = decodeDsc(member.payload);
      if (!isBgiScript(buf)) continue;
      const ext = extractScriptEntries(buf, member.name, arcName);
      if (ext.entryCount === 0) continue;
      groups.push({
        name: member.name,
        relFile: arcName,
        meta: ext,
        entries: ext.entries.map(e => ({
          id: e.id,
          kind: e.kind,
          speaker: e.speaker,
          text: e.text,
        })),
      });
    }
  }
  return groups;
}

export function apply(gameDir, detection, groups, translationsById, backupSession) {
  const byArc = new Map();
  for (const g of groups) {
    if (!byArc.has(g.relFile)) byArc.set(g.relFile, []);
    byArc.get(g.relFile).push(g);
  }

  let patchedFiles = 0;
  let patchedLines = 0;

  for (const [arcName, groupList] of byArc.entries()) {
    const cleanPath = getCleanSourcePath(gameDir, arcName);
    const { raw, members } = readArc(cleanPath);
    const memberMap = new Map(members.map(m => [m.name, m]));
    const replacements = new Map();

    for (const g of groupList) {
      const member = memberMap.get(g.name);
      if (!member) continue;
      const origBuf = decodeDsc(member.payload);
      const { buffer: patchedBuf, patchedCount } = patchBgiScript(origBuf, g.meta, translationsById, {
        encoding: 'ascii',
      });
      if (patchedCount > 0) {
        replacements.set(g.name, patchedBuf);
        patchedLines += patchedCount;
      }
    }

    if (replacements.size > 0) {
      const rebuilt = rebuildArc(raw, replacements);
      backupSession.backupAndWrite(arcName, rebuilt);
      patchedFiles++;
    }
  }

  return { patchedFiles, patchedLines };
}
