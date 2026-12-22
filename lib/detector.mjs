import fs from 'node:fs';
import path from 'node:path';

/**
 * Automatic game engine detector.
 * Inspects a game directory and selects the best supported translation adapter,
 * or reports clear guidance if the game uses a compiled binary pack format.
 */

function hasFile(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function findSubdirMatching(dir, predicate, maxDepth = 2) {
  function walk(cur, depth) {
    if (depth > maxDepth) return null;
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.')) continue;
      const full = path.join(cur, e.name);
      if (predicate(full, e.name)) return full;
      const nested = walk(full, depth + 1);
      if (nested) return nested;
    }
    return null;
  }
  return walk(dir, 0);
}

function countFilesWithExt(dir, exts, maxDepth = 3, limit = 50) {
  let count = 0;
  function walk(cur, depth) {
    if (depth > maxDepth || count >= limit) return;
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (exts.some(ext => e.name.toLowerCase().endsWith(ext))) count++;
    }
  }
  walk(dir, 0);
  return count;
}

export function detectEngine(gameDir) {
  if (!fs.existsSync(gameDir) || !fs.statSync(gameDir).isDirectory()) {
    throw new Error(`Pasta do jogo não encontrada: ${gameDir}`);
  }

  const rootFiles = fs.readdirSync(gameDir);

  // 1. RPG Maker MV (www/data/System.json) or MZ (data/System.json)
  if (hasFile(gameDir, 'www/data/System.json') || hasFile(gameDir, 'www/data/MapInfos.json')) {
    return {
      engine: 'rpgmaker',
      label: 'RPG Maker MV',
      supported: true,
      accents: true,
      dataDir: path.join(gameDir, 'www', 'data'),
      notes: 'Suporte completo nativo (UTF-8 com acentos e ç, diálogos, escolhas, itens, habilidades, menus).',
    };
  }
  if (hasFile(gameDir, 'data/System.json') || hasFile(gameDir, 'data/MapInfos.json')) {
    return {
      engine: 'rpgmaker',
      label: 'RPG Maker MZ',
      supported: true,
      accents: true,
      dataDir: path.join(gameDir, 'data'),
      notes: 'Suporte completo nativo (UTF-8 com acentos e ç, diálogos, escolhas, itens, habilidades, menus).',
    };
  }

  // 2. BGI / Ethornell (BGI.exe + data01*.arc)
  if (hasFile(gameDir, 'BGI.exe') && rootFiles.some(f => /^data01\d{3}\.arc$/i.test(f))) {
    return {
      engine: 'bgi',
      label: 'BGI / Ethornell',
      supported: true,
      accents: false,
      dataDir: gameDir,
      notes: 'Suporte completo para roteiros data01*.arc (BURIKO ARC20 + DSC 1.00 + bytecode BGI).',
    };
  }

  // 3. LucaSystem / Prototype (files/SCRIPT.PAK)
  if (hasFile(gameDir, 'files/SCRIPT.PAK')) {
    return {
      engine: 'lucasystem',
      label: 'LucaSystem (Prototype / Key)',
      supported: true,
      accents: true,
      dataDir: path.join(gameDir, 'files'),
      notes: 'Suporte completo para files/SCRIPT.PAK com recálculo automático de saltos e acentos nativos.',
    };
  }

  // 4. Ren'Py (renpy/ folder or nested */renpy/)
  const renpyGameDir = findSubdirMatching(gameDir, (full, name) => {
    if (name !== 'game') return false;
    const parent = path.dirname(full);
    return fs.existsSync(path.join(parent, 'renpy'));
  }, 2);
  if (renpyGameDir) {
    const rpyCount = countFilesWithExt(renpyGameDir, ['.rpy'], 3, 20);
    const rpaCount = countFilesWithExt(renpyGameDir, ['.rpa'], 2, 10);
    const rpycCount = countFilesWithExt(renpyGameDir, ['.rpyc'], 3, 20);
    return {
      engine: 'renpy',
      label: "Ren'Py Visual Novel",
      supported: true,
      accents: true,
      dataDir: renpyGameDir,
      meta: { rpyCount, rpaCount, rpycCount },
      notes: rpyCount > 0
        ? `Suporte completo nativo (UTF-8 com acentos e ç, ${rpyCount}+ arquivos .rpy encontrados).`
        : `Motor Ren'Py detectado (${rpaCount} arquivo(s) .rpa / ${rpycCount} .rpyc) — extrai .rpa automaticamente se contiver .rpy ou usa traduções em game/tl/.`,
    };
  }

  // 5. TyranoScript / KiriKiri (*.ks scripts)
  const ksCount = countFilesWithExt(gameDir, ['.ks'], 4, 10);
  if (ksCount > 0) {
    return {
      engine: 'tyrano',
      label: 'TyranoScript / KiriKiri (.ks)',
      supported: true,
      accents: true,
      dataDir: gameDir,
      notes: `Suporte completo para roteiros .ks (${ksCount}+ arquivos encontrados, UTF-8 com acentos).`,
    };
  }

  // 6. Check for loose localization files (Unity StreamingAssets, indie JSON/CSV/PO/XML/INI/YAML)
  const locExts = ['.po', '.lang', '.strings', '.csv', '.tsv', '.json', '.xml', '.ini', '.yaml', '.yml'];
  const unityData = rootFiles.find(f => f.endsWith('_Data') && fs.statSync(path.join(gameDir, f)).isDirectory());
  const scanRoot = unityData && hasFile(gameDir, path.join(unityData, 'StreamingAssets'))
    ? path.join(gameDir, unityData, 'StreamingAssets')
    : gameDir;

  const locCount = countFilesWithExt(scanRoot, locExts, 4, 50);
  if (locCount > 0) {
    return {
      engine: 'generic',
      label: unityData ? 'Unity (StreamingAssets / Textos soltos)' : 'Arquivos de Texto / Localização (JSON/CSV/PO/XML/INI)',
      supported: true,
      accents: true,
      dataDir: scanRoot,
      notes: `Encontrados ${locCount}+ arquivos de texto/localização editáveis (UTF-8 com acentos).`,
    };
  }

  // 7. Identify known packed binary engines cleanly with helpful guidance
  if (unityData) {
    return {
      engine: 'unity-packed',
      label: 'Unity (Assets compilados em resources.assets)',
      supported: false,
      notes: 'Os textos deste jogo Unity estão compilados em binary assets (não há arquivos soltos em StreamingAssets). Para jogos Unity compilados, recomendamos usar o plugin gratuito XUnity.AutoTranslator (BepInEx) ou extrair os textos com UABEA para uma pasta e apontar esta ferramenta para lá!',
    };
  }
  if (rootFiles.some(f => f.toLowerCase().endsWith('.pck'))) {
    return {
      engine: 'godot-packed',
      label: 'Godot Engine (.pck empacotado)',
      supported: false,
      notes: 'Os textos estão empacotados dentro de um arquivo .pck do Godot. Extraia o .pck com GDRE Tools (gdsdecomp) para uma pasta, traduza com esta ferramenta no modo genérico e reempacote.',
    };
  }
  if (hasFile(gameDir, 'data.win')) {
    return {
      engine: 'gamemaker',
      label: 'GameMaker Studio (data.win)',
      supported: false,
      notes: 'Os textos estão dentro do binário data.win do GameMaker. Exporte as strings com UndertaleModTool (ExportAllStrings.csx), traduza o .txt gerado com esta ferramenta e reimporte.',
    };
  }
  if (rootFiles.some(f => f.toLowerCase().endsWith('.tra')) || hasFile(gameDir, 'acsetup.cfg')) {
    return {
      engine: 'ags',
      label: 'Adventure Game Studio (.tra)',
      supported: false,
      notes: 'Motor AGS detectado (.tra). Exporte o arquivo .trs com AGSTranslator / agsutils, traduza com esta ferramenta e recompile para .tra.',
    };
  }

  return {
    engine: 'unknown',
    label: 'Motor desconhecido / sem arquivos de texto soltos',
    supported: false,
    notes: 'Nenhum motor suportado ou arquivo de localização (.json/.csv/.po/.xml/.rpy/.ks) foi encontrado diretamente nesta pasta.',
  };
}
