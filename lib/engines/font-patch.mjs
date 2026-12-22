import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Custom TrueType (.ttf) font remapper for Steam's Shift-JIS BGI.exe (Wonderful Everyday).
 *
 * Strategy:
 * - Maps all 24 Brazilian Portuguese accented characters (+ ü, Ü, º, ª, —, –, ñ, Ñ)
 *   into 32 safe single-byte slots (0xB1..0xD0) that are NEVER Shift-JIS lead bytes
 *   and NEVER Shift-JIS punctuation.
 * - Remaps BOTH CP1252 (U+00B1..U+00D0) AND CP932 half-width katakana (U+FF71..U+FF90)
 *   in the TTF's Unicode cmap to the exact native Portuguese glyphs from Windows' Consolas!
 * - Sets both CP1252 (bit 0) and CP932 (bit 17) in OS/2.ulCodePageRange1.
 * - Uses exact 8-character family name "WEPtBr01" so "Consolas" (8 chars) in system.arc -> ipl._bp
 *   can be patched in-place with zero byte shifts!
 */

export const CUSTOM_FONT_NAME = 'WEPtBr01'; // Must be exactly 8 ASCII chars (matches "Consolas")
export const DEFAULT_SOURCE_TTF = 'C:\\Windows\\Fonts\\consola.ttf';

// 32 single-byte slots strictly inside 0xB1..0xDF (safe in both CP932 and CP1252)
export const PTBR_FONT_MAP = [
  ['á', 0xb1], ['à', 0xb2], ['â', 0xb3], ['ã', 0xb4],
  ['é', 0xb5], ['ê', 0xb6], ['í', 0xb7],
  ['ó', 0xb8], ['ô', 0xb9], ['õ', 0xba],
  ['ú', 0xbb], ['ç', 0xbc],
  ['Á', 0xbd], ['À', 0xbe], ['Â', 0xbf], ['Ã', 0xc0],
  ['É', 0xc1], ['Ê', 0xc2], ['Í', 0xc3],
  ['Ó', 0xc4], ['Ô', 0xc5], ['Õ', 0xc6],
  ['Ú', 0xc7], ['Ç', 0xc8],
  ['—', 0xc9], ['ü', 0xca], ['Ü', 0xcb],
  ['º', 0xcc], ['ª', 0xcd], ['–', 0xce],
  ['ñ', 0xcf], ['Ñ', 0xd0],
];

export const PTBR_CHAR_TO_BYTE = new Map(PTBR_FONT_MAP);

function calcTableChecksum(buf) {
  let sum = 0;
  const paddedLen = (buf.length + 3) & ~3;
  for (let i = 0; i < paddedLen; i += 4) {
    const b0 = i < buf.length ? buf[i] : 0;
    const b1 = i + 1 < buf.length ? buf[i + 1] : 0;
    const b2 = i + 2 < buf.length ? buf[i + 2] : 0;
    const b3 = i + 3 < buf.length ? buf[i + 3] : 0;
    const word = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
    sum = (sum + word) >>> 0;
  }
  return sum;
}

function parseSfntTables(ttfBuf) {
  const sfntVersion = ttfBuf.readUInt32BE(0);
  const numTables = ttfBuf.readUInt16BE(4);
  const tables = new Map();
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    const tag = ttfBuf.subarray(o, o + 4).toString('ascii');
    const offset = ttfBuf.readUInt32BE(o + 8);
    const length = ttfBuf.readUInt32BE(o + 12);
    tables.set(tag, Buffer.from(ttfBuf.subarray(offset, offset + length)));
  }
  return { sfntVersion, tables };
}

function parseCmapFormat4(cmapBuf) {
  const numSub = cmapBuf.readUInt16BE(2);
  let subOffset = -1;
  for (let i = 0; i < numSub; i++) {
    const so = 4 + i * 8;
    const plat = cmapBuf.readUInt16BE(so);
    const enc = cmapBuf.readUInt16BE(so + 2);
    const off = cmapBuf.readUInt32BE(so + 4);
    if (plat === 3 && enc === 1 && cmapBuf.readUInt16BE(off) === 4) {
      subOffset = off;
      break;
    }
  }
  if (subOffset === -1) {
    throw new Error('Subtabela cmap Format 4 (Platform 3, Encoding 1) não encontrada na fonte.');
  }

  const segCount = cmapBuf.readUInt16BE(subOffset + 6) / 2;
  const endCodeOff = subOffset + 14;
  const startCodeOff = endCodeOff + segCount * 2 + 2;
  const idDeltaOff = startCodeOff + segCount * 2;
  const idRangeOffsetOff = idDeltaOff + segCount * 2;

  const map = new Map();
  for (let s = 0; s < segCount; s++) {
    const endCode = cmapBuf.readUInt16BE(endCodeOff + s * 2);
    const startCode = cmapBuf.readUInt16BE(startCodeOff + s * 2);
    if (startCode === 0xffff && endCode === 0xffff) continue;
    const idDelta = cmapBuf.readInt16BE(idDeltaOff + s * 2);
    const idRangeOffset = cmapBuf.readUInt16BE(idRangeOffsetOff + s * 2);

    for (let cp = startCode; cp <= endCode; cp++) {
      let gid = 0;
      if (idRangeOffset === 0) {
        gid = (cp + idDelta) & 0xffff;
      } else {
        const roAddr = idRangeOffsetOff + s * 2 + idRangeOffset + (cp - startCode) * 2;
        if (roAddr + 2 <= cmapBuf.length) {
          const rawGid = cmapBuf.readUInt16BE(roAddr);
          gid = rawGid !== 0 ? (rawGid + idDelta) & 0xffff : 0;
        }
      }
      if (gid !== 0) map.set(cp, gid);
    }
  }
  return map;
}

function buildCmapTable(cpToGid) {
  // Group sorted codepoints into contiguous segments
  const sortedCps = [...cpToGid.keys()].filter(cp => cp >= 0 && cp < 0xffff).sort((a, b) => a - b);
  const segments = [];
  let i = 0;
  while (i < sortedCps.length) {
    const start = sortedCps[i];
    let end = start;
    const gids = [cpToGid.get(start)];
    while (i + 1 < sortedCps.length && sortedCps[i + 1] === end + 1) {
      i++;
      end = sortedCps[i];
      gids.push(cpToGid.get(end));
    }
    // Check if segment has constant delta (gid - cp)
    const firstDelta = (gids[0] - start) & 0xffff;
    const isConstDelta = gids.every((g, idx) => ((start + idx + firstDelta) & 0xffff) === g);
    segments.push({ start, end, gids, isConstDelta, delta: firstDelta });
    i++;
  }
  // Required sentinel segment
  segments.push({ start: 0xffff, end: 0xffff, gids: [0], isConstDelta: true, delta: 1 });

  const segCount = segments.length;
  const segCountX2 = segCount * 2;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = (1 << entrySelector) * 2;
  const rangeShift = segCountX2 - searchRange;

  const glyphIdArray = [];
  const endCodes = [];
  const startCodes = [];
  const idDeltas = [];
  const idRangeOffsets = [];

  for (let s = 0; s < segCount; s++) {
    const seg = segments[s];
    endCodes.push(seg.end);
    startCodes.push(seg.start);
    if (seg.isConstDelta) {
      idDeltas.push(seg.delta);
      idRangeOffsets.push(0);
    } else {
      idDeltas.push(0);
      // Offset in bytes from this idRangeOffset entry to the start of its entries in glyphIdArray
      const remainingSegs = segCount - s;
      const byteOffset = (remainingSegs + glyphIdArray.length) * 2;
      idRangeOffsets.push(byteOffset);
      for (const g of seg.gids) glyphIdArray.push(g);
    }
  }

  const subLen = 16 + segCount * 8 + glyphIdArray.length * 2;
  const sub = Buffer.alloc(subLen);
  let p = 0;
  sub.writeUInt16BE(4, p); p += 2;            // format = 4
  sub.writeUInt16BE(subLen, p); p += 2;       // length
  sub.writeUInt16BE(0, p); p += 2;            // language = 0
  sub.writeUInt16BE(segCountX2, p); p += 2;
  sub.writeUInt16BE(searchRange, p); p += 2;
  sub.writeUInt16BE(entrySelector, p); p += 2;
  sub.writeUInt16BE(rangeShift, p); p += 2;

  for (const v of endCodes) { sub.writeUInt16BE(v, p); p += 2; }
  sub.writeUInt16BE(0, p); p += 2;            // reservedPad
  for (const v of startCodes) { sub.writeUInt16BE(v, p); p += 2; }
  for (const v of idDeltas) { sub.writeUInt16BE(v & 0xffff, p); p += 2; }
  for (const v of idRangeOffsets) { sub.writeUInt16BE(v, p); p += 2; }
  for (const v of glyphIdArray) { sub.writeUInt16BE(v, p); p += 2; }

  // Header with 2 encoding records (Platform 0/3 + Platform 3/1) sharing the same Format 4 subtable
  const headerLen = 4 + 2 * 8;
  const header = Buffer.alloc(headerLen);
  header.writeUInt16BE(0, 0);          // version
  header.writeUInt16BE(2, 2);          // numTables
  // Record 0: Unicode BMP (0, 3)
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(3, 6);
  header.writeUInt32BE(headerLen, 8);
  // Record 1: Windows Unicode BMP (3, 1)
  header.writeUInt16BE(3, 12);
  header.writeUInt16BE(1, 14);
  header.writeUInt32BE(headerLen, 16);

  return Buffer.concat([header, sub]);
}

function encodeUtf16BE(str) {
  const buf = Buffer.alloc(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    buf.writeUInt16BE(str.charCodeAt(i), i * 2);
  }
  return buf;
}

function buildNameTable(fontName) {
  const entries = [
    [1, fontName],                      // Font Family
    [2, 'Regular'],                     // Subfamily
    [3, `${fontName}-PTBR-1.00`],       // Unique ID
    [4, fontName],                      // Full Font Name
    [5, 'Version 1.00'],                // Version
    [6, fontName],                      // PostScript Name
  ];

  const records = [];
  const strings = [];
  let strOffset = 0;

  // Platform 1 (Macintosh Roman)
  for (const [nameId, val] of entries) {
    const b = Buffer.from(val, 'latin1');
    records.push({ platformId: 1, encodingId: 0, languageId: 0, nameId, length: b.length, offset: strOffset });
    strings.push(b);
    strOffset += b.length;
  }
  // Platform 3 (Windows Unicode BMP, en-US 0x0409)
  for (const [nameId, val] of entries) {
    const b = encodeUtf16BE(val);
    records.push({ platformId: 3, encodingId: 1, languageId: 0x0409, nameId, length: b.length, offset: strOffset });
    strings.push(b);
    strOffset += b.length;
  }

  const headerSize = 6 + records.length * 12;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16BE(0, 0);                 // format = 0
  header.writeUInt16BE(records.length, 2);    // count
  header.writeUInt16BE(headerSize, 4);        // stringOffset

  let p = 6;
  for (const r of records) {
    header.writeUInt16BE(r.platformId, p); p += 2;
    header.writeUInt16BE(r.encodingId, p); p += 2;
    header.writeUInt16BE(r.languageId, p); p += 2;
    header.writeUInt16BE(r.nameId, p); p += 2;
    header.writeUInt16BE(r.length, p); p += 2;
    header.writeUInt16BE(r.offset, p); p += 2;
  }

  return Buffer.concat([header, ...strings]);
}

function assembleSfnt(sfntVersion, tablesMap) {
  const tags = [...tablesMap.keys()].sort();
  const numTables = tags.length;
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = (1 << entrySelector) * 16;
  const rangeShift = numTables * 16 - searchRange;

  // Zero head.checkSumAdjustment before computing checksums
  const headBuf = Buffer.from(tablesMap.get('head'));
  headBuf.writeUInt32BE(0, 8);
  tablesMap.set('head', headBuf);

  const dirSize = 12 + numTables * 16;
  const dir = Buffer.alloc(dirSize);
  dir.writeUInt32BE(sfntVersion, 0);
  dir.writeUInt16BE(numTables, 4);
  dir.writeUInt16BE(searchRange, 6);
  dir.writeUInt16BE(entrySelector, 8);
  dir.writeUInt16BE(rangeShift, 10);

  const paddedChunks = [];
  let offset = dirSize;
  let headOffsetInFile = -1;

  for (let i = 0; i < numTables; i++) {
    const tag = tags[i];
    const data = tablesMap.get(tag);
    const csum = calcTableChecksum(data);
    const padLen = (4 - (data.length % 4)) % 4;

    const recOff = 12 + i * 16;
    dir.write(tag, recOff, 4, 'ascii');
    dir.writeUInt32BE(csum, recOff + 4);
    dir.writeUInt32BE(offset, recOff + 8);
    dir.writeUInt32BE(data.length, recOff + 12);

    if (tag === 'head') headOffsetInFile = offset;

    paddedChunks.push(data);
    if (padLen > 0) paddedChunks.push(Buffer.alloc(padLen));
    offset += data.length + padLen;
  }

  const fullFont = Buffer.concat([dir, ...paddedChunks]);
  const wholeSum = calcTableChecksum(fullFont);
  const checkSumAdjustment = (0xb1b0afba - wholeSum) >>> 0;
  fullFont.writeUInt32BE(checkSumAdjustment, headOffsetInFile + 8);
  return fullFont;
}

/**
 * Generates a customized TrueType font derived from Windows' local Consolas (consola.ttf)
 * with Portuguese accented glyphs mapped into safe Shift-JIS/CP1252 single-byte slots.
 */
export function buildPtBrFont(sourceTtfPath = DEFAULT_SOURCE_TTF, fontName = CUSTOM_FONT_NAME) {
  if (!fs.existsSync(sourceTtfPath)) {
    throw new Error(`Fonte base não encontrada: ${sourceTtfPath}`);
  }
  if (fontName.length !== 8) {
    throw new Error(`O nome da fonte precisa ter exatamente 8 caracteres (recebido: "${fontName}").`);
  }

  const raw = fs.readFileSync(sourceTtfPath);
  const { sfntVersion, tables } = parseSfntTables(raw);

  // Drop digital signature table since we are modifying the font
  tables.delete('DSIG');

  // 1. Parse cmap and remap BOTH CP1252 (0xB1..0xD0) AND CP932 half-width katakana (U+FF71..U+FF90)
  const cpToGid = parseCmapFormat4(tables.get('cmap'));
  for (const [char, byteSlot] of PTBR_FONT_MAP) {
    const srcCp = char.codePointAt(0);
    const gid = cpToGid.get(srcCp);
    if (!gid) {
      throw new Error(`Glifo ausente na fonte base para '${char}' (U+${srcCp.toString(16)})`);
    }
    // Map CP1252 single-byte Unicode codepoint
    cpToGid.set(byteSlot, gid);
    // Map CP932 half-width katakana Unicode codepoint (0xA1 -> U+FF61, so byteSlot -> U+FF61 + (byteSlot - 0xA1))
    cpToGid.set(0xff61 + (byteSlot - 0xa1), gid);
  }
  tables.set('cmap', buildCmapTable(cpToGid));

  // 2. Patch OS/2 ulCodePageRange1 to advertise BOTH CP1252 (bit 0) and CP932/Shift-JIS (bit 17)
  if (tables.has('OS/2')) {
    const os2 = Buffer.from(tables.get('OS/2'));
    if (os2.length >= 86) {
      const cp1 = os2.readUInt32BE(78);
      os2.writeUInt32BE((cp1 | (1 << 0) | (1 << 17)) >>> 0, 78);
      tables.set('OS/2', os2);
    }
  }

  // 3. Rebuild name table cleanly with our 8-char font family name
  tables.set('name', buildNameTable(fontName));

  return assembleSfnt(sfntVersion, tables);
}

/**
 * Installs the generated TTF into the current Windows user's Fonts directory (no admin required)
 * and immediately notifies GDI so BGI.exe can use it without rebooting.
 */
export function installUserFontWindows(ttfBuffer, fontName = CUSTOM_FONT_NAME) {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const userFontsDir = path.join(localAppData, 'Microsoft', 'Windows', 'Fonts');
  fs.mkdirSync(userFontsDir, { recursive: true });

  const destPath = path.join(userFontsDir, `${fontName}.ttf`);
  let needWrite = true;
  if (fs.existsSync(destPath)) {
    try {
      const existing = fs.readFileSync(destPath);
      if (existing.equals(ttfBuffer)) {
        needWrite = false;
      }
    } catch {}
  }

  if (needWrite) {
    try {
      fs.writeFileSync(destPath, ttfBuffer);
    } catch (err) {
      // If Windows GDI already has the exact font loaded/locked, reuse it gracefully
      if ((err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES') && fs.existsSync(destPath)) {
        // Already installed and active in GDI
      } else {
        throw err;
      }
    }
  }

  // Register in HKCU Fonts + call AddFontResourceW + broadcast WM_FONTCHANGE
  const psScript = `
$fontPath = '${destPath.replace(/'/g, "''")}'
$regPath = 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'
if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }
Set-ItemProperty -Path $regPath -Name '${fontName} (TrueType)' -Value $fontPath -Type String
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class FontHelper {
  [DllImport("gdi32.dll", CharSet = CharSet.Unicode)]
  public static extern int AddFontResourceW(string lpFileName);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
}
"@
$added = [FontHelper]::AddFontResourceW($fontPath)
$res = [UIntPtr]::Zero
[void][FontHelper]::SendMessageTimeout([IntPtr]0xffff, 0x001D, [UIntPtr]::Zero, [IntPtr]::Zero, 2, 1000, [ref]$res)
Write-Output "AddFontResourceW=$added Path=$fontPath"
`;

  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
    encoding: 'utf8',
    timeout: 15000,
  }).trim();

  return { destPath, detail: out };
}

/**
 * Patches ipl._bp in-place, replacing "Consolas\0" with "<fontName>\0" (both 8 chars).
 */
export function patchIplFont(iplBuf, fontName = CUSTOM_FONT_NAME) {
  const src = Buffer.from('Consolas\0', 'ascii');
  const dst = Buffer.from(`${fontName}\0`, 'ascii');
  if (src.length !== dst.length) {
    throw new Error('Nome da fonte deve ter exatamente 8 caracteres.');
  }
  const out = Buffer.from(iplBuf);
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = out.indexOf(src, pos);
    if (idx === -1) break;
    dst.copy(out, idx);
    count++;
    pos = idx + dst.length;
  }
  if (count === 0) {
    throw new Error('String "Consolas" não encontrada em ipl._bp.');
  }
  return { buffer: out, replacements: count };
}
