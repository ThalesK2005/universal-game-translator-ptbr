import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PTBR_CHAR_TO_BYTE } from './font-patch.mjs';

/**
 * BGI / Ethornell Engine binary utilities for Wonderful Everyday (Steam)
 * Supports:
 * - BURIKO ARC20 archive reading and rebuilding
 * - DSC FORMAT 1.00 Huffman + LZSS decompression
 * - BurikoCompiledScriptVer1.00 bytecode disassembly and safe pointer patching
 */

const ARC_MAGIC = 'BURIKO ARC20';
const DSC_MAGIC = 'DSC FORMAT 1.00\0';
const BCS_MAGIC = 'BurikoCompiledScriptVer1.00';

// Operand counts (in uint32 words after the opcode) for BGI VM instructions
const OP_ARGS = {
  0x00: 1, // push_dword
  0x01: 1, // push_offset
  0x02: 1, // push_base_offset
  0x03: 1, // push_string
  0x08: 1, // load
  0x09: 1, // move
  0x0a: 1, // move_arg
  0x10: 0, // load_base
  0x11: 0, // store_base
  0x18: 0, // jmp
  0x19: 1, // jc
  0x1a: 0, // call
  0x1b: 0, // ret
  0x1c: 0,
  0x1d: 0,
  0x1e: 0,
  0x1f: 0,
  0x20: 0, 0x21: 0, 0x22: 0, 0x23: 0, 0x24: 0, 0x25: 0, 0x26: 0, 0x27: 0,
  0x28: 0, 0x29: 0, 0x2a: 0, 0x2b: 0,
  0x30: 0, 0x31: 0, 0x32: 0, 0x33: 0, 0x34: 0, 0x35: 0, 0x36: 0, 0x37: 0,
  0x38: 0, 0x39: 0, 0x3a: 0, 0x3b: 0, 0x3c: 0, 0x3d: 0,
  0x3f: 1, // nargs
  0x7f: 2, // line(filename_str_offset, line_number)
};

// Known Shift-JIS 2-byte symbols present in Steam scripts
const SJIS_SPECIAL_DECODE = [
  { bytes: [0x81, 0x5c], text: '—' },          // Shift-JIS EM DASH (―)
  { bytes: [0x81, 0xa8], text: '→' },          // Shift-JIS RIGHT ARROW (→)
  { bytes: [0x81, 0x40], text: '\u3000' },     // Shift-JIS full-width space (　)
  { bytes: [0xef, 0x40], text: '[[GAIJI_EF40]]' }, // Custom glyph in 1-1_0716_furo
  { bytes: [0xef, 0x41], text: '[[GAIJI_EF41]]' }, // Custom glyph in 1-1_0718_dream
];

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Decompresses BGI DSC FORMAT 1.00 payloads. Returns input unchanged if not DSC.
 */
export function decodeDsc(data) {
  if (data.length < 32 || data.subarray(0, 16).toString('latin1') !== DSC_MAGIC) {
    return Buffer.from(data);
  }
  let key = data.readUInt32LE(16);
  const size = data.readUInt32LE(20);
  const count = data.readUInt32LE(24);
  const magic = (data.readUInt16LE(0) << 16) >>> 0;

  const codes = [];
  for (let sym = 0; sym < 512; sym++) {
    const val = data[32 + sym];
    const v0 = (20021 * (key & 0xffff)) >>> 0;
    const v1 = (((magic | (key >>> 16)) * 20021 + key * 346 + (v0 >>> 16)) & 0xffff) >>> 0;
    key = (((v1 << 16) + (v0 & 0xffff) + 1) >>> 0);
    const depth = (val - (v1 & 255)) & 255;
    if (depth) codes.push([depth, sym]);
  }
  codes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // Build fast lookup array per bit-depth
  const maxDepth = codes.reduce((m, c) => (c[0] > m ? c[0] : m), 0);
  const tableByDepth = Array.from({ length: maxDepth + 1 }, () => new Map());
  let code = 0;
  let prev = 0;
  for (const [depth, sym] of codes) {
    code <<= (depth - prev);
    tableByDepth[depth].set(code, sym);
    code += 1;
    prev = depth;
  }

  let bitPos = 544 * 8;
  function readBits(n) {
    let val = 0;
    for (let i = 0; i < n; i++) {
      val = (val << 1) | ((data[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
      bitPos++;
    }
    return val;
  }

  const out = Buffer.alloc(size);
  let outPos = 0;
  for (let i = 0; i < count; i++) {
    let val = 0;
    let sym;
    for (let d = 1; d <= maxDepth; d++) {
      val = (val << 1) | ((data[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
      bitPos++;
      sym = tableByDepth[d].get(val);
      if (sym !== undefined) break;
    }
    if (sym === undefined) {
      throw new Error(`DSC decode failed at symbol ${i}/${count}`);
    }
    if (sym < 256) {
      out[outPos++] = sym;
    } else {
      const offset = readBits(12) + 2;
      const length = (sym & 255) + 2;
      for (let j = 0; j < length; j++) {
        out[outPos] = out[outPos - offset];
        outPos++;
      }
    }
  }
  if (outPos !== size) {
    throw new Error(`DSC decompressed size mismatch: got ${outPos}, expected ${size}`);
  }
  return out;
}

/**
 * Reads a BURIKO ARC20 archive and returns its member list.
 */
export function readArc(arcPath) {
  const raw = fs.readFileSync(arcPath);
  if (raw.subarray(0, 12).toString('latin1') !== ARC_MAGIC) {
    throw new Error(`Arquivo ARC incompatível: ${arcPath}`);
  }
  const count = raw.readUInt32LE(12);
  const base = 16 + 128 * count;
  const members = [];
  for (let i = 0; i < count; i++) {
    const rec = raw.subarray(16 + 128 * i, 16 + 128 * (i + 1));
    const nul = rec.indexOf(0);
    const name = rec.subarray(0, nul >= 0 && nul < 96 ? nul : 96).toString('latin1');
    const offset = rec.readUInt32LE(96);
    const size = rec.readUInt32LE(100);
    const payload = raw.subarray(base + offset, base + offset + size);
    members.push({ name, offset, size, payload, record: Buffer.from(rec) });
  }
  return { raw, members };
}

/**
 * Rebuilds a BURIKO ARC20 archive replacing the specified member payloads.
 */
export function rebuildArc(raw, replacements) {
  if (raw.subarray(0, 12).toString('latin1') !== ARC_MAGIC) {
    throw new Error('Arquivo ARC incompatível ao reconstruir.');
  }
  const count = raw.readUInt32LE(12);
  const base = 16 + 128 * count;
  const entries = [];
  const found = new Set();

  for (let i = 0; i < count; i++) {
    const record = Buffer.from(raw.subarray(16 + 128 * i, 16 + 128 * (i + 1)));
    const nul = record.indexOf(0);
    const name = record.subarray(0, nul >= 0 && nul < 96 ? nul : 96).toString('latin1');
    const offset = record.readUInt32LE(96);
    const size = record.readUInt32LE(100);
    let payload = raw.subarray(base + offset, base + offset + size);
    if (replacements.has(name)) {
      payload = replacements.get(name);
      found.add(name);
    }
    entries.push({ record, payload });
  }

  for (const name of replacements.keys()) {
    if (!found.has(name)) {
      throw new Error(`Membro ausente no ARC: ${name}`);
    }
  }

  const header = Buffer.alloc(16);
  header.write(ARC_MAGIC, 0, 'latin1');
  header.writeUInt32LE(entries.length, 12);

  let dataOffset = 0;
  const records = [];
  const payloads = [];
  for (const { record, payload } of entries) {
    record.writeUInt32LE(dataOffset, 96);
    record.writeUInt32LE(payload.length, 100);
    records.push(record);
    payloads.push(payload);
    dataOffset += payload.length;
  }

  return Buffer.concat([header, ...records, ...payloads]);
}

/**
 * Decodes raw bytes of a Steam BGI script string into clean UTF-8 text with
 * reversible placeholders for any special Shift-JIS / gaiji bytes.
 */
export function decodeBgiString(rawBytes) {
  let out = '';
  for (let i = 0; i < rawBytes.length; i++) {
    const b = rawBytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      continue;
    }
    // Check known 2-byte Shift-JIS / gaiji sequences
    if (i + 1 < rawBytes.length) {
      const b2 = rawBytes[i + 1];
      const known = SJIS_SPECIAL_DECODE.find(s => s.bytes[0] === b && s.bytes[1] === b2);
      if (known) {
        out += known.text;
        i++;
        continue;
      }
      // General Shift-JIS 2-byte lead range: preserve verbatim as hex token
      if ((b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc)) {
        out += `[[RAW_${b.toString(16).padStart(2, '0')}${b2.toString(16).padStart(2, '0')}]]`;
        i++;
        continue;
      }
    }
    out += `[[RAW_${b.toString(16).padStart(2, '0')}]]`;
  }
  return out;
}

/**
 * Strips Portuguese diacritics to clean ASCII when targeting strict Shift-JIS BGI builds.
 */
export function toCleanAscii(str) {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    .replace(/–/g, '-')
    .replace(/º/g, 'o')
    .replace(/ª/g, 'a')
    .replace(/¡/g, '')
    .replace(/¿/g, '');
}

/**
 * Encodes a translated PT-BR string into bytes for BGI.exe according to the chosen mode:
 * - "ascii": ASCII + Shift-JIS special punctuation (— -> 81 5C, → -> 81 A8, etc.). Guaranteed safe on Shift-JIS BGI.exe.
 * - "cp1252": Windows-1252 single-byte Latin-1 accents + Shift-JIS special tokens.
 * - "utf8": Standard UTF-8 + Shift-JIS special tokens.
 */
export function encodeBgiString(text, encoding = 'ascii') {
  const chunks = [];
  // Tokenize special markers and known Shift-JIS punctuation first
  const tokenRe = /(\[\[GAIJI_EF40\]\]|\[\[GAIJI_EF41\]\]|\[\[RAW_[0-9a-fA-F]{2,4}\]\]|—|→|\u3000)/g;
  const parts = text.split(tokenRe);

  for (const part of parts) {
    if (!part) continue;
    if (part === '[[GAIJI_EF40]]') {
      chunks.push((encoding === 'ascii' || encoding === 'ptbr-font') ? Buffer.from('-', 'ascii') : Buffer.from([0xef, 0x40]));
      continue;
    }
    if (part === '[[GAIJI_EF41]]') {
      chunks.push((encoding === 'ascii' || encoding === 'ptbr-font') ? Buffer.from('...', 'ascii') : Buffer.from([0xef, 0x41]));
      continue;
    }
    if (part.startsWith('[[RAW_') && part.endsWith(']]')) {
      if (encoding === 'ascii' || encoding === 'ptbr-font') continue;
      const hex = part.slice(6, -2);
      chunks.push(Buffer.from(hex, 'hex'));
      continue;
    }
    if (part === '—') {
      if (encoding === 'ptbr-font') { chunks.push(Buffer.from([PTBR_CHAR_TO_BYTE.get('—')])); continue; }
      chunks.push(encoding === 'ascii' ? Buffer.from(' - ', 'ascii') : (encoding === 'utf8' ? Buffer.from('—', 'utf8') : Buffer.from([0x81, 0x5c])));
      continue;
    }
    if (part === '→') {
      chunks.push((encoding === 'ascii' || encoding === 'ptbr-font') ? Buffer.from('->', 'ascii') : (encoding === 'utf8' ? Buffer.from('→', 'utf8') : Buffer.from([0x81, 0xa8])));
      continue;
    }
    if (part === '\u3000') {
      chunks.push((encoding === 'ascii' || encoding === 'ptbr-font') ? Buffer.from(' ', 'ascii') : (encoding === 'utf8' ? Buffer.from('\u3000', 'utf8') : Buffer.from([0x81, 0x40])));
      continue;
    }

    if (encoding === 'ptbr-font') {
      const normalized = part
        .replace(/[“”«»]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/…/g, '...');
      const bytes = [];
      for (const ch of normalized) {
        const mapped = PTBR_CHAR_TO_BYTE.get(ch);
        if (mapped !== undefined) {
          bytes.push(mapped);
        } else {
          const cp = ch.codePointAt(0);
          if (cp < 0x80) {
            bytes.push(cp);
          } else {
            const fallback = toCleanAscii(ch);
            for (let k = 0; k < fallback.length; k++) {
              const c = fallback.charCodeAt(k);
              bytes.push(c < 0x80 ? c : 0x3f);
            }
          }
        }
      }
      chunks.push(Buffer.from(bytes));
    } else if (encoding === 'utf8') {
      chunks.push(Buffer.from(part, 'utf8'));
    } else if (encoding === 'cp1252') {
      const normalized = part
        .replace(/[“”«»]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/…/g, '...')
        .replace(/–/g, '-');
      const bytes = [];
      for (const ch of normalized) {
        const cp = ch.codePointAt(0);
        if (cp <= 0xff) {
          bytes.push(cp);
        } else {
          const fallback = toCleanAscii(ch);
          for (let k = 0; k < fallback.length; k++) {
            const c = fallback.charCodeAt(k);
            bytes.push(c < 0x80 ? c : 0x3f);
          }
        }
      }
      chunks.push(Buffer.from(bytes));
    } else if (encoding === 'ascii') {
      const ascii = toCleanAscii(part);
      const bytes = [];
      for (let k = 0; k < ascii.length; k++) {
        const c = ascii.charCodeAt(k);
        bytes.push(c < 0x80 ? c : 0x3f);
      }
      chunks.push(Buffer.from(bytes));
    } else {
      throw new Error(`Encoding não suportado: ${encoding}. Use ptbr-font, ascii, cp1252 ou utf8.`);
    }
  }

  return Buffer.concat(chunks);
}

function readCStringBytes(buf, absOffset) {
  const end = buf.indexOf(0, absOffset);
  return buf.subarray(absOffset, end === -1 ? buf.length : end);
}

/**
 * Checks whether a buffer is a compiled BGI scenario script.
 */
export function isBgiScript(buf) {
  return buf.length > 64 && buf.subarray(0, 27).toString('latin1') === BCS_MAGIC;
}

/**
 * Disassembles a BurikoCompiledScriptVer1.00 buffer into instructions and finds exact codeEnd.
 */
export function disassembleBgiScript(buf) {
  if (!isBgiScript(buf)) {
    throw new Error('Buffer não é um roteiro BurikoCompiledScriptVer1.00 válido.');
  }
  const hdrExtra = buf.readUInt32LE(28);
  const hdrSize = 28 + hdrExtra;
  let codeEnd = buf.length;
  let pos = hdrSize;
  const insns = [];

  while (pos < codeEnd) {
    const op = buf.readUInt32LE(pos);
    let nargs = OP_ARGS[op];
    if (nargs === undefined) {
      if (op >= 0x80 && op <= 0x3ff) {
        nargs = 0;
      } else {
        throw new Error(`Opcode BGI desconhecido 0x${op.toString(16)} no offset 0x${(pos - hdrSize).toString(16)}`);
      }
    }
    const args = [];
    for (let i = 0; i < nargs; i++) {
      args.push(buf.readUInt32LE(pos + 4 + i * 4));
    }
    if (op === 0x03 || op === 0x7f) {
      const target = hdrSize + args[0];
      if (target > pos && target < codeEnd) {
        codeEnd = target;
      }
    }
    insns.push({ off: pos, rel: pos - hdrSize, op, args });
    pos += (1 + nargs) * 4;
  }

  return { hdrSize, codeEnd, insns };
}

/**
 * Extracts all translatable dialogue, narration, NVL poetry, and chapter/date titles
 * from a BGI script, preserving rich scene context (voice IDs, BG/CG changes, line numbers).
 */
export function extractScriptEntries(buf, scriptName, arcName) {
  const { hdrSize, codeEnd, insns } = disassembleBgiScript(buf);
  const entries = [];
  let stackStrs = [];
  let currentLine = 0;
  let lastVoice = null;
  let lastBg = null;
  let lastBgm = null;
  let seq = 0;

  for (const ins of insns) {
    if (ins.op === 0x7f) {
      currentLine = ins.args[1];
      stackStrs = [];
      continue;
    }
    if (ins.op === 0x03) {
      const rawBytes = readCStringBytes(buf, hdrSize + ins.args[0]);
      stackStrs.push({
        ptrOffset: ins.off + 4,
        strRelOffset: ins.args[0],
        rawBytes,
        text: decodeBgiString(rawBytes),
      });
      continue;
    }

    // Track helpful non-translatable context cues for the LLM!
    if (ins.op === 0x1a5 && stackStrs.length >= 1) {
      lastVoice = stackStrs[stackStrs.length - 1].text;
      stackStrs = [];
      continue;
    }
    if ((ins.op === 0x280 || ins.op === 0x281 || ins.op === 0x2c0) && stackStrs.length >= 1) {
      lastBg = stackStrs[stackStrs.length - 1].text;
      stackStrs = [];
      continue;
    }
    if (ins.op === 0x180 && stackStrs.length >= 1) {
      lastBgm = stackStrs[stackStrs.length - 1].text;
      stackStrs = [];
      continue;
    }

    // 0x140: Dialogue or narration
    if (ins.op === 0x140) {
      if (stackStrs.length === 1) {
        const textItem = stackStrs[0];
        if (textItem.text.trim().length > 0) {
          seq++;
          entries.push({
            id: `${scriptName}:${seq}`,
            seq,
            kind: 'narration',
            opcode: '0x140',
            bssLine: currentLine,
            speaker: null,
            speakerPtrOffset: null,
            textPtrOffset: textItem.ptrOffset,
            text: textItem.text,
            voice: lastVoice,
            bg: lastBg,
            bgm: lastBgm,
          });
        }
      } else if (stackStrs.length === 2) {
        const spkItem = stackStrs[0];
        const textItem = stackStrs[1];
        if (textItem.text.trim().length > 0) {
          seq++;
          entries.push({
            id: `${scriptName}:${seq}`,
            seq,
            kind: 'dialogue',
            opcode: '0x140',
            bssLine: currentLine,
            speaker: spkItem.text,
            speakerPtrOffset: spkItem.ptrOffset,
            textPtrOffset: textItem.ptrOffset,
            text: textItem.text,
            voice: lastVoice,
            bg: lastBg,
            bgm: lastBgm,
          });
        }
      }
      lastVoice = null;
      stackStrs = [];
      continue;
    }

    // 0x143: Full-screen NVL / poetry text
    if (ins.op === 0x143 && stackStrs.length >= 1) {
      const textItem = stackStrs[stackStrs.length - 1];
      if (textItem.text.trim().length > 0) {
        seq++;
        entries.push({
          id: `${scriptName}:${seq}`,
          seq,
          kind: 'nvl',
          opcode: '0x143',
          bssLine: currentLine,
          speaker: null,
          speakerPtrOffset: null,
          textPtrOffset: textItem.ptrOffset,
          text: textItem.text,
          voice: lastVoice,
          bg: lastBg,
          bgm: lastBgm,
        });
      }
      lastVoice = null;
      stackStrs = [];
      continue;
    }

    // 0x118: Chapter title (save metadata / header)
    if (ins.op === 0x118 && stackStrs.length >= 1) {
      const textItem = stackStrs[stackStrs.length - 1];
      if (textItem.text.trim().length > 0) {
        seq++;
        entries.push({
          id: `${scriptName}:${seq}`,
          seq,
          kind: 'chapter_title',
          opcode: '0x118',
          bssLine: currentLine,
          speaker: null,
          speakerPtrOffset: null,
          textPtrOffset: textItem.ptrOffset,
          text: textItem.text,
          voice: null,
          bg: lastBg,
          bgm: lastBgm,
        });
      }
      stackStrs = [];
      continue;
    }

    // 0x11c: Save subtitle / date label
    if (ins.op === 0x11c && stackStrs.length >= 1) {
      const textItem = stackStrs[stackStrs.length - 1];
      if (textItem.text.trim().length > 0) {
        seq++;
        entries.push({
          id: `${scriptName}:${seq}`,
          seq,
          kind: 'date_label',
          opcode: '0x11c',
          bssLine: currentLine,
          speaker: null,
          speakerPtrOffset: null,
          textPtrOffset: textItem.ptrOffset,
          text: textItem.text,
          voice: null,
          bg: lastBg,
          bgm: lastBgm,
        });
      }
      stackStrs = [];
      continue;
    }

    // Clear tracked string stack on other syscalls or control-flow ops
    if (ins.op >= 0x80 || ins.op === 0x18 || ins.op === 0x19 || ins.op === 0x1b) {
      stackStrs = [];
    }
  }

  return {
    arc: arcName,
    script: scriptName,
    sourceSha256: sha256(buf),
    hdrSize,
    codeEnd,
    entryCount: entries.length,
    entries,
  };
}

/**
 * Safely patches a BGI script buffer by appending encoded translated strings to EOF
 * and updating ONLY the exact uint32 operands of the corresponding push_string (0x03) instructions.
 * Original bytecode layout, jumps, and non-dialogue strings remain 100% untouched.
 */
export function patchBgiScript(originalBuf, extractedMeta, translationsMap, options = {}) {
  const { encoding = 'ascii', speakerMap = null } = options;
  if (sha256(originalBuf) !== extractedMeta.sourceSha256) {
    throw new Error(`SHA-256 incompatível para ${extractedMeta.script}: o arquivo original mudou.`);
  }

  const hdrSize = extractedMeta.hdrSize;
  const output = Buffer.from(originalBuf);
  const appendedChunks = [];
  let appendCursor = output.length;

  // Deduplicate identical appended byte sequences to keep patched scripts compact
  const appendedCache = new Map();

  function allocateString(encodedBytes) {
    const key = encodedBytes.toString('hex');
    if (appendedCache.has(key)) {
      return appendedCache.get(key);
    }
    const relOffset = appendCursor - hdrSize;
    const nulTerminated = Buffer.concat([encodedBytes, Buffer.from([0x00])]);
    appendedChunks.push(nulTerminated);
    appendCursor += nulTerminated.length;
    appendedCache.set(key, relOffset);
    return relOffset;
  }

  let patchedCount = 0;

  for (const entry of extractedMeta.entries) {
    const translated = translationsMap.get(entry.id);
    if (typeof translated === 'string' && translated.length > 0 && translated !== entry.text) {
      // Safety check: confirm the opcode right before textPtrOffset is indeed 0x03 (push_string)
      const op = output.readUInt32LE(entry.textPtrOffset - 4);
      if (op !== 0x03) {
        throw new Error(`Integridade falhou em ${entry.id}: esperado opcode 0x03 antes do ponteiro ${entry.textPtrOffset}`);
      }
      const encoded = encodeBgiString(translated, encoding);
      const newRelOffset = allocateString(encoded);
      output.writeUInt32LE(newRelOffset >>> 0, entry.textPtrOffset);
      patchedCount++;
    }

    if (speakerMap && entry.speaker && entry.speakerPtrOffset && speakerMap[entry.speaker]) {
      const translatedSpeaker = speakerMap[entry.speaker];
      if (translatedSpeaker !== entry.speaker) {
        const op = output.readUInt32LE(entry.speakerPtrOffset - 4);
        if (op !== 0x03) {
          throw new Error(`Integridade falhou no falante de ${entry.id}`);
        }
        const encoded = encodeBgiString(translatedSpeaker, encoding);
        const newRelOffset = allocateString(encoded);
        output.writeUInt32LE(newRelOffset >>> 0, entry.speakerPtrOffset);
      }
    }
  }

  const finalBuf = appendedChunks.length > 0 ? Buffer.concat([output, ...appendedChunks]) : output;
  return { buffer: finalBuf, patchedCount };
}

/**
 * Discovers all BGI scenario archives (data01*.arc) in the Steam game folder.
 */
export function discoverScenarioArchives(gameDir) {
  if (!fs.existsSync(gameDir)) {
    throw new Error(`Pasta do jogo não encontrada: ${gameDir}`);
  }
  const files = fs.readdirSync(gameDir)
    .filter(f => /^data01\d{3}\.arc$/i.test(f))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new Error(`Nenhum arquivo data01*.arc encontrado em: ${gameDir}`);
  }
  return files;
}
