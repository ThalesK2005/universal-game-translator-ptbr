import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCleanSourcePath } from '../backup.mjs';
import {
  extractScriptEntries,
  isBytecodeScriptName,
  loadOpcodes,
  readPak,
  recompileAllScripts,
} from './luca-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPCODE_PATH = path.join(__dirname, 'LB_EN_OPCODE.txt');

export function extract(gameDir) {
  const opcodes = loadOpcodes(OPCODE_PATH);
  const cleanPath = getCleanSourcePath(gameDir, 'files/SCRIPT.PAK');
  const pakInfo = readPak(cleanPath);
  const groups = [];

  for (const member of pakInfo.members) {
    if (!isBytecodeScriptName(member.name)) continue;
    const ext = extractScriptEntries(member.payload, member.name, opcodes);
    if (ext.entryCount === 0) continue;
    groups.push({
      name: member.name,
      relFile: 'files/SCRIPT.PAK',
      entries: ext.entries.map(e => ({
        id: e.id,
        insnIndex: e.insnIndex,
        kind: e.kind,
        speaker: e.speaker,
        text: e.text,
        fullEn: e.fullEn,
      })),
    });
  }
  return groups;
}

export function apply(gameDir, detection, groups, translationsById, backupSession) {
  const opcodes = loadOpcodes(OPCODE_PATH);
  const cleanPath = getCleanSourcePath(gameDir, 'files/SCRIPT.PAK');
  const pakInfo = readPak(cleanPath);

  const byScript = new Map();
  let patchedLines = 0;

  for (const g of groups) {
    const byInsn = new Map();
    for (const e of g.entries) {
      const ptBody = translationsById.get(e.id);
      if (typeof ptBody === 'string' && ptBody.length > 0 && ptBody !== e.text) {
        const spk = e.speaker ? `\`${e.speaker}@` : '';
        byInsn.set(e.insnIndex, `${spk}${ptBody}`);
        patchedLines++;
      }
    }
    if (byInsn.size > 0) byScript.set(g.name, byInsn);
  }

  if (byScript.size === 0) return { patchedFiles: 0, patchedLines: 0 };

  const res = recompileAllScripts(pakInfo, opcodes, byScript, { hasExtendedFont: false });
  backupSession.backupAndWrite('files/SCRIPT.PAK', res.rebuiltPak);
  return { patchedFiles: 1, patchedLines };
}
