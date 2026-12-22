import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * SHA-256 verified backup and restore manager for Universal Game Translator.
 * Keeps every original modified file inside <gameDir>/.ugt-ptbr-backup/
 */

export const BACKUP_DIR_NAME = '.ugt-ptbr-backup';

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function writeFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.ugt.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

export function getBackupDir(gameDir) {
  return path.join(gameDir, BACKUP_DIR_NAME);
}

export function getReceiptPath(gameDir) {
  return path.join(getBackupDir(gameDir), 'receipt.json');
}

export function loadReceipt(gameDir) {
  const p = getReceiptPath(gameDir);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function getCleanSourcePath(gameDir, relPath) {
  const backupFile = path.join(getBackupDir(gameDir), relPath);
  if (fs.existsSync(backupFile)) return backupFile;
  return path.join(gameDir, relPath);
}

export function createBackupSession(gameDir, engineId) {
  const backupDir = getBackupDir(gameDir);
  const receiptPath = getReceiptPath(gameDir);
  fs.mkdirSync(backupDir, { recursive: true });

  const receipt = fs.existsSync(receiptPath)
    ? JSON.parse(fs.readFileSync(receiptPath, 'utf8'))
    : {
        engine: engineId,
        createdAt: new Date().toISOString(),
        files: {},
        createdFiles: [],
      };

  return {
    backupAndWrite(relPath, newBuffer) {
      const normRel = relPath.replace(/\\/g, '/');
      const targetPath = path.join(gameDir, normRel);
      const backupPath = path.join(backupDir, normRel);

      if (fs.existsSync(targetPath)) {
        if (!receipt.files[normRel]) {
          const origBuf = fs.readFileSync(targetPath);
          writeFileAtomic(backupPath, origBuf);
          receipt.files[normRel] = { originalSha256: sha256(origBuf) };
        }
      } else {
        if (!receipt.createdFiles.includes(normRel)) {
          receipt.createdFiles.push(normRel);
        }
      }

      writeFileAtomic(targetPath, newBuffer);
      if (receipt.files[normRel]) {
        receipt.files[normRel].installedSha256 = sha256(newBuffer);
      }
    },

    commit() {
      receipt.engine = engineId;
      receipt.updatedAt = new Date().toISOString();
      writeFileAtomic(receiptPath, Buffer.from(JSON.stringify(receipt, null, 2) + '\n', 'utf8'));
    },
  };
}

export function restoreBackup(gameDir) {
  const backupDir = getBackupDir(gameDir);
  const receiptPath = getReceiptPath(gameDir);
  if (!fs.existsSync(receiptPath)) {
    return { restored: 0, removed: 0, message: 'Nenhum backup encontrado — o jogo já está no estado original.' };
  }

  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  let restored = 0;
  let removed = 0;

  for (const [rel, info] of Object.entries(receipt.files || {})) {
    const savedPath = path.join(backupDir, rel);
    if (!fs.existsSync(savedPath)) {
      throw new Error(`Arquivo de backup ausente: ${savedPath}`);
    }
    const raw = fs.readFileSync(savedPath);
    if (info.originalSha256 && sha256(raw) !== info.originalSha256) {
      throw new Error(`Checksum do backup corrompido para: ${rel}`);
    }
    writeFileAtomic(path.join(gameDir, rel), raw);
    restored++;
  }

  for (const rel of receipt.createdFiles || []) {
    const p = path.join(gameDir, rel);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      removed++;
    }
  }

  fs.unlinkSync(receiptPath);
  return {
    restored,
    removed,
    message: `Restauração concluída: ${restored} arquivo(s) restaurados e ${removed} arquivo(s) criados removidos.`,
  };
}
