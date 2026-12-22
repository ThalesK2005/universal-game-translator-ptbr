#!/usr/bin/env node
/**
 * Tradutor Universal de Jogos PT-BR (UGT)
 *
 * Basta informar o caminho da pasta do jogo! Ele:
 *   1. Detecta automaticamente o motor (RPG Maker MV/MZ, Ren'Py, BGI, LucaSystem, TyranoScript, JSON/PO/CSV/INI)
 *   2. Extrai todo o texto traduzível protegendo códigos do motor
 *   3. Traduz localmente na sua GPU via Ollama (TranslateGemma / HY-MT / Qwen2.5) ou via Gemini / OpenAI / OpenRouter
 *   4. Salva progresso continuamente (retomável a qualquer momento!)
 *   5. Faz backup original SHA-256 e aplica a tradução no jogo!
 *
 * Comandos:
 *   node ugt.mjs setup-ai [--model translategemma:4b]   — Instala Ollama + modelo local grátis automaticamente
 *   node ugt.mjs "<pasta>"                              — Detecta, traduz e aplica no jogo em 1 comando
 *   node ugt.mjs scan      "<pasta>"                    — Analisa o motor e conta linhas sem alterar nada
 *   node ugt.mjs translate "<pasta>"                    — Extrai + Traduz + Aplica no jogo
 *   node ugt.mjs apply     "<pasta>"                    — Reaplica traduções já salvas em cache
 *   node ugt.mjs restore   "<pasta>"                    — Restaura 100% os arquivos originais do jogo
 *   node ugt.mjs status    "<pasta>"                    — Mostra progresso salvo para esse jogo
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECOMMENDED_LOCAL_MODELS, setupLocalOllama, UniversalTranslatorAI } from './lib/ai.mjs';
import { createBackupSession, loadReceipt, restoreBackup } from './lib/backup.mjs';
import { detectEngine } from './lib/detector.mjs';
import * as bgiEngine from './lib/engines/bgi.mjs';
import * as genericEngine from './lib/engines/generic.mjs';
import * as lucaEngine from './lib/engines/lucasystem.mjs';
import * as renpyEngine from './lib/engines/renpy.mjs';
import * as rpgmakerEngine from './lib/engines/rpgmaker.mjs';
import * as tyranoEngine from './lib/engines/tyrano.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS_DIR = path.join(__dirname, 'projects');

const ENGINES = {
  rpgmaker: rpgmakerEngine,
  renpy: renpyEngine,
  bgi: bgiEngine,
  lucasystem: lucaEngine,
  tyrano: tyranoEngine,
  generic: genericEngine,
};

function slugifyGame(gameDir) {
  const name = path.basename(path.resolve(gameDir)).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  const hash = crypto.createHash('sha1').update(path.resolve(gameDir).toLowerCase()).digest('hex').slice(0, 8);
  return `${name || 'game'}_${hash}`;
}

function getProjectDir(gameDir) {
  const dir = path.join(PROJECTS_DIR, slugifyGame(gameDir));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      if (eq !== -1) args[t.slice(2, eq)] = t.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) args[t.slice(2)] = argv[++i];
      else args[t.slice(2)] = true;
    } else args._.push(t);
  }
  return args;
}

function resolveCommandAndGameDir(args) {
  const known = new Set(['setup-ai', 'scan', 'translate', 'apply', 'restore', 'status', 'help']);
  const first = args._[0];
  if (!first || first === 'help' || args.help) return { cmd: 'help', gameDir: null };
  if (known.has(first.toLowerCase())) {
    return { cmd: first.toLowerCase(), gameDir: args._[1] ? path.resolve(args._[1]) : null };
  }
  return { cmd: 'translate', gameDir: path.resolve(first) };
}

function cmdScan(gameDir) {
  const gameName = path.basename(gameDir);
  const detection = detectEngine(gameDir);

  console.log(`\n=== Tradutor Universal de Jogos — Análise ===`);
  console.log(`Jogo:    ${gameName}`);
  console.log(`Pasta:   ${gameDir}`);
  console.log(`Motor:   ${detection.label} (${detection.engine})`);
  console.log(`Suporte: ${detection.supported ? 'SIM (pronto para traduzir!)' : 'NÃO DIRETAMENTE'}`);
  console.log(`Acentos: ${detection.accents ? 'PT-BR completo (UTF-8 nativo)' : 'ASCII limpo (limitação do motor)'}`);
  console.log(`Notas:   ${detection.notes}`);

  if (!detection.supported) {
    console.log('');
    return { detection, groups: [], totalLines: 0 };
  }

  const adapter = ENGINES[detection.engine];
  const groups = adapter.extract(gameDir, detection);
  const totalLines = groups.reduce((acc, g) => acc + g.entries.length, 0);
  const estMin = (totalLines / 10 / 60).toFixed(1);

  console.log(`Arquivos com texto: ${groups.length}`);
  console.log(`Linhas traduzíveis: ${totalLines.toLocaleString('pt-BR')}`);
  console.log(`Tempo estimado na GPU local: ~${estMin} min`);
  if (groups.length > 0) {
    console.log('\nAmostra de arquivos encontrados:');
    for (const g of groups.slice(0, 8)) {
      console.log(`  - ${g.relFile} (${g.entries.length} linhas)`);
    }
    if (groups.length > 8) console.log(`  ... e mais ${groups.length - 8} arquivo(s).`);
  }
  console.log('');
  return { detection, groups, totalLines };
}

async function cmdTranslate(gameDir, args) {
  const gameName = path.basename(gameDir);
  const detection = detectEngine(gameDir);
  if (!detection.supported) {
    throw new Error(`${detection.label}: ${detection.notes}`);
  }

  const adapter = ENGINES[detection.engine];
  console.log(`\n=== Tradutor Universal de Jogos PT-BR ===`);
  console.log(`Jogo:  ${gameName}`);
  console.log(`Motor: ${detection.label}`);

  console.log('Extraindo textos do jogo...');
  const groups = adapter.extract(gameDir, detection);
  const totalLines = groups.reduce((acc, g) => acc + g.entries.length, 0);
  if (totalLines === 0) {
    throw new Error('Nenhuma linha traduzível encontrada nesta pasta.');
  }

  const projDir = getProjectDir(gameDir);
  const cachePath = path.join(projDir, 'translations.json');
  const force = Boolean(args.force);
  const dryRun = Boolean(args['dry-run']);

  const cache = (!force && fs.existsSync(cachePath))
    ? JSON.parse(fs.readFileSync(cachePath, 'utf8'))
    : {
        gameName,
        gameDir,
        engine: detection.engine,
        createdAt: new Date().toISOString(),
        translations: {},
      };

  let doneCount = 0;
  const dedupMap = new Map();
  for (const g of groups) {
    for (const e of g.entries) {
      const existing = cache.translations[e.id];
      if (typeof existing === 'string' && existing.length > 0) {
        doneCount++;
        if (e.kind !== 'dialogue' || e.text.length <= 28) {
          dedupMap.set(`${e.kind}|${e.speaker || ''}|${e.text}`, existing);
        }
      }
    }
  }

  console.log(`Encontrados ${groups.length} arquivo(s) e ${totalLines.toLocaleString('pt-BR')} linhas (${doneCount.toLocaleString('pt-BR')} já em cache).`);

  if (doneCount < totalLines) {
    const ai = new UniversalTranslatorAI({
      provider: args.provider,
      model: args.model,
      apiKey: args['api-key'],
      llamaServer: args['llama-server'],
      ggufModel: args['gguf-model'],
      parallel: args.parallel,
      gameName,
      targetLang: args.lang || 'Portuguese (Brazil)',
    });

    console.log(`Provedor IA: ${ai.provider} (${ai.model}) | Workers: ${ai.parallel}`);
    await ai.start();

    const startMs = Date.now();
    const startDone = doneCount;

    try {
      for (let gIdx = 0; gIdx < groups.length; gIdx++) {
        const group = groups[gIdx];
        const entries = group.entries;
        const pending = [];
        for (let i = 0; i < entries.length; i++) {
          if (force || !cache.translations[entries[i].id]) pending.push(i);
        }
        if (pending.length === 0) continue;

        let cursor = 0;
        let unsaved = 0;

        const worker = async () => {
          while (true) {
            const p = cursor++;
            if (p >= pending.length) break;
            const idx = pending[p];
            const entry = entries[idx];

            const dedupKey = (entry.kind !== 'dialogue' || entry.text.length <= 28)
              ? `${entry.kind}|${entry.speaker || ''}|${entry.text}`
              : null;

            let pt;
            if (!force && dedupKey && dedupMap.has(dedupKey)) {
              pt = dedupMap.get(dedupKey);
            } else {
              const prevLines = entries.slice(Math.max(0, idx - 4), idx).map(x => (x.speaker ? `${x.speaker}: ` : '') + x.text);
              const nextLines = entries.slice(idx + 1, idx + 2).map(x => (x.speaker ? `${x.speaker}: ` : '') + x.text);

              pt = await ai.translateLine({
                text: entry.text,
                speaker: entry.speaker,
                kind: entry.kind,
                prevLines,
                nextLines,
              });
              if (dedupKey) dedupMap.set(dedupKey, pt);
            }

            cache.translations[entry.id] = pt;
            doneCount++;
            unsaved++;

            if (unsaved >= 60) {
              unsaved = 0;
              cache.updatedAt = new Date().toISOString();
              writeJsonAtomic(cachePath, cache);
              const elapsed = (Date.now() - startMs) / 1000;
              const speed = (doneCount - startDone) / Math.max(0.1, elapsed);
              const pct = ((doneCount / totalLines) * 100).toFixed(1);
              const etaMin = speed > 0 ? ((totalLines - doneCount) / speed / 60).toFixed(1) : '?';
              console.log(`PROGRESS|${doneCount}|${totalLines}|${pct}|${speed.toFixed(1)}|${etaMin}|${group.name}`);
            }
          }
        };

        await Promise.all(Array.from({ length: Math.min(ai.parallel, pending.length) }, () => worker()));

        cache.updatedAt = new Date().toISOString();
        writeJsonAtomic(cachePath, cache);

        const elapsed = (Date.now() - startMs) / 1000;
        const speed = (doneCount - startDone) / Math.max(0.1, elapsed);
        const pct = ((doneCount / totalLines) * 100).toFixed(1);
        const etaMin = speed > 0 ? ((totalLines - doneCount) / speed / 60).toFixed(1) : '?';
        console.log(`PROGRESS|${doneCount}|${totalLines}|${pct}|${speed.toFixed(1)}|${etaMin}|${group.name}`);
        console.log(`[${gIdx + 1}/${groups.length}] ${group.name} OK | Total: ${doneCount.toLocaleString('pt-BR')}/${totalLines.toLocaleString('pt-BR')} (${pct}%) | ${speed.toFixed(1)} l/s | ETA: ${etaMin} min`);
      }
    } finally {
      ai.stop();
    }
  } else {
    console.log('Todas as linhas já estavam traduzidas em cache! Pulando direto para aplicação...');
  }

  if (dryRun) {
    console.log('\n[DRY-RUN] Nenhum arquivo do jogo foi alterado.\n');
    return;
  }

  console.log('\nAplicando tradução no jogo (com backup automático SHA-256)...');
  const transMap = new Map(Object.entries(cache.translations));
  const backup = createBackupSession(gameDir, detection.engine);
  const res = adapter.apply(gameDir, detection, groups, transMap, backup);
  backup.commit();

  console.log(`\n=== CONCLUÍDO! ===`);
  console.log(`Arquivos traduzidos: ${res.patchedFiles} | Linhas aplicadas: ${res.patchedLines.toLocaleString('pt-BR')}`);
  console.log(`Backup original salvo em: ${path.join(gameDir, '.ugt-ptbr-backup')}`);
  console.log(`Para restaurar o jogo original: node ugt.mjs restore "${gameDir}"\n`);
}

function cmdApply(gameDir) {
  const detection = detectEngine(gameDir);
  if (!detection.supported) throw new Error(`${detection.label}: ${detection.notes}`);
  const projDir = getProjectDir(gameDir);
  const cachePath = path.join(projDir, 'translations.json');
  if (!fs.existsSync(cachePath)) throw new Error('Nenhuma tradução em cache para este jogo. Rode translate primeiro.');

  const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  const adapter = ENGINES[detection.engine];
  const groups = adapter.extract(gameDir, detection);
  const backup = createBackupSession(gameDir, detection.engine);
  const res = adapter.apply(gameDir, detection, groups, new Map(Object.entries(cache.translations || {})), backup);
  backup.commit();

  console.log(`\nTradução aplicada: ${res.patchedFiles} arquivo(s), ${res.patchedLines.toLocaleString('pt-BR')} linhas.\n`);
}

function cmdRestore(gameDir) {
  const res = restoreBackup(gameDir);
  console.log(`\n${res.message}\n`);
}

function cmdStatus(gameDir) {
  const detection = detectEngine(gameDir);
  const receipt = loadReceipt(gameDir);
  const cachePath = path.join(getProjectDir(gameDir), 'translations.json');
  const cached = fs.existsSync(cachePath) ? Object.keys(JSON.parse(fs.readFileSync(cachePath, 'utf8')).translations || {}).length : 0;

  console.log(`\nJogo:     ${path.basename(gameDir)}`);
  console.log(`Motor:    ${detection.label}`);
  console.log(`Aplicado: ${receipt ? `SIM (em ${receipt.updatedAt})` : 'NÃO'}`);
  console.log(`Em cache: ${cached.toLocaleString('pt-BR')} linhas traduzidas\n`);
}

function printHelp() {
  console.log(`
Tradutor Universal de Jogos PT-BR (UGT)

Primeiro uso (instala Ollama + modelo de traducao gratuito na sua GPU automaticamente):
  node ugt.mjs setup-ai
  node ugt.mjs setup-ai --model ali6parmak/hy-mt1.5:1.8b   (ultrarrapido, 1.3 GB VRAM)

Uso rapido (1 comando — detecta o motor, traduz na sua GPU e aplica com backup!):
  node ugt.mjs "E:\\SteamLibrary\\steamapps\\common\\Nome do Jogo"

Comandos:
  setup-ai              Instala Ollama + baixa o modelo de traducao local automaticamente
  scan      "<pasta>"   Detecta o motor e mostra quantas linhas existem (nao altera nada)
  translate "<pasta>"   Extrai, traduz com contexto e aplica no jogo (retoma se pausar!)
  apply     "<pasta>"   Reaplica as traducoes ja salvas em cache
  restore   "<pasta>"   Restaura 100% os arquivos originais do jogo pelo backup SHA-256
  status    "<pasta>"   Mostra status da traducao desse jogo

Opcoes:
  --provider <nome>     ollama (padrao: GPU local gratis!) | local-gguf | gemini | openai | openrouter
  --model <modelo>      Padroes Ollama: ${RECOMMENDED_LOCAL_MODELS.balanced}, ${RECOMMENDED_LOCAL_MODELS.fast}, ${RECOMMENDED_LOCAL_MODELS.literary}
  --parallel <N>        Workers simultaneos (padrao: 4 no Ollama, 12 no local-gguf)
  --lang "<idioma>"     Idioma alvo (padrao: "Portuguese (Brazil)")
  --dry-run             Traduz no cache sem modificar arquivos do jogo
  --force               Retraduz tudo ignorando o cache
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { cmd, gameDir } = resolveCommandAndGameDir(args);

  if (cmd === 'help') {
    printHelp();
    return;
  }

  try {
    if (cmd === 'setup-ai') {
      const model = typeof args.model === 'string' ? args.model : RECOMMENDED_LOCAL_MODELS.balanced;
      await setupLocalOllama(model);
      return;
    }
    if (!gameDir) {
      printHelp();
      return;
    }
    if (cmd === 'scan') cmdScan(gameDir);
    else if (cmd === 'translate') await cmdTranslate(gameDir, args);
    else if (cmd === 'apply') cmdApply(gameDir);
    else if (cmd === 'restore') cmdRestore(gameDir);
    else if (cmd === 'status') cmdStatus(gameDir);
    else printHelp();
  } catch (err) {
    console.error(`\n[ERRO] ${err.message}\n`);
    process.exit(1);
  }
}

main();
