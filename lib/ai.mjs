import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Unified AI translation engine for Universal Game Translator PT-BR.
 *
 * Supported providers:
 * - "ollama"     (default local GPU — 100% free & offline via Ollama + TranslateGemma / HY-MT / Qwen2.5)
 * - "local-gguf" (generic local llama.cpp server + any .gguf model via --llama-server & --gguf-model)
 * - "gemini"     (Google Gemini API via GEMINI_API_KEY)
 * - "openai"     (OpenAI API via OPENAI_API_KEY)
 * - "openrouter" (OpenRouter API via OPENROUTER_API_KEY)
 */

export const RECOMMENDED_LOCAL_MODELS = {
  balanced: 'translategemma:4b',           // Google TranslateGemma 4B (~3.3 GB, high quality)
  fast: 'ali6parmak/hy-mt1.5:1.8b',        // Tencent HY-MT 1.5 1.8B (~1.3 GB, ultra-fast low VRAM)
  literary: 'qwen2.5:7b',                  // Qwen 2.5 7B (~4.7 GB, rich context)
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function findOllamaExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Ollama', 'ollama.exe'),
    'C:\\Program Files\\Ollama\\ollama.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('where.exe', ['ollama'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch {}
  return null;
}

export async function isOllamaRunning(baseUrl = 'http://127.0.0.1:11434') {
  try {
    const r = await fetch(`${baseUrl}/api/tags`);
    return r.ok;
  } catch {
    return false;
  }
}

export async function ensureOllamaRunning(baseUrl = 'http://127.0.0.1:11434') {
  if (await isOllamaRunning(baseUrl)) return true;
  const exe = findOllamaExe();
  if (!exe) return false;

  const child = spawn(exe, ['serve'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  for (let i = 0; i < 30; i++) {
    await sleep(500);
    if (await isOllamaRunning(baseUrl)) return true;
  }
  return false;
}

/**
 * Automatically installs Ollama on Windows (via winget or official OllamaSetup.exe)
 * and pulls the selected local translation model.
 */
export async function setupLocalOllama(model = RECOMMENDED_LOCAL_MODELS.balanced) {
  console.log('\n=== Configuracao Automatica de IA Local (Ollama) ===');
  let exe = findOllamaExe();

  if (!exe) {
    console.log('Ollama nao detectado. Instalando versao oficial gratuita para Windows...');
    let installedViaWinget = false;
    try {
      console.log('Tentando instalar via winget (Ollama.Ollama)...');
      execFileSync(
        'winget',
        ['install', '-e', '--id', 'Ollama.Ollama', '--accept-source-agreements', '--accept-package-agreements', '--silent'],
        { stdio: 'inherit', timeout: 300000 }
      );
      exe = findOllamaExe();
      installedViaWinget = Boolean(exe);
    } catch {
      console.log('winget indisponivel ou cancelado — baixando instalador oficial em https://ollama.com/download/OllamaSetup.exe ...');
    }

    if (!installedViaWinget) {
      const setupPath = path.join(os.tmpdir(), 'OllamaSetup.exe');
      const res = await fetch('https://ollama.com/download/OllamaSetup.exe');
      if (!res.ok) throw new Error(`Falha ao baixar OllamaSetup.exe (HTTP ${res.status}). Baixe manualmente em https://ollama.com/download`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(setupPath, buf);
      console.log('Executando instalador oficial do Ollama (aguarde concluir)...');
      execFileSync(setupPath, ['/VERYSILENT', '/NORESTART'], { stdio: 'inherit', timeout: 300000 });
      try { fs.unlinkSync(setupPath); } catch {}
      exe = findOllamaExe();
    }

    if (!exe) {
      throw new Error('Ollama instalado, mas o executavel nao foi encontrado no PATH. Feche e reabra o programa e tente novamente.');
    }
    console.log(`Ollama instalado com sucesso em: ${exe}`);
  } else {
    console.log(`Ollama ja instalado: ${exe}`);
  }

  console.log('Iniciando servico local do Ollama...');
  const up = await ensureOllamaRunning();
  if (!up) {
    throw new Error('Nao foi possivel iniciar o servico local do Ollama (http://127.0.0.1:11434).');
  }

  console.log(`Baixando modelo de traducao "${model}" (pode levar alguns minutos na primeira vez)...`);
  execFileSync(exe, ['pull', model], { stdio: 'inherit', timeout: 1800000 });
  console.log(`\nIA Local pronta! Modelo "${model}" instalado e pronto para traduzir jogos 100% gratis e offline.\n`);
}

/**
 * Protects inline game formatting / control codes before translation and restores them cleanly after.
 */
export function maskControlCodes(text) {
  const codes = [];
  const pattern = /(?:\\[CNVPIcnvpi]\[\d+\]|\\[.|!{}^$G<>]|\\r\\n|\\n|\$(?:C\[[^\]]*\]|\([^)]*\)|K\d+|d)|<[^>]{1,40}>|\{[^}]{1,30}\}|%[-+0-9.]*[sdif]|\[[A-Za-z0-9_.\s]{1,30}\]|\[\[(?:GAIJI_[0-9A-F]{4}|RAW_[0-9A-F]{2,4})\]\])/g;

  const masked = text.replace(pattern, match => {
    const tag = `__K${codes.length}__`;
    codes.push(match);
    return tag;
  });

  return { masked, codes };
}

export function unmaskControlCodes(translated, codes, originalInner) {
  let out = translated;
  for (let i = 0; i < codes.length; i++) {
    const tag = `__K${i}__`;
    if (out.includes(tag)) {
      out = out.replace(tag, codes[i]);
    } else {
      out = out.replace(/__K?\d*__/g, '');
      if (originalInner.startsWith(codes[i])) out = codes[i] + out;
      else out += codes[i];
    }
  }
  return out;
}

function cleanStutters(text) {
  return text
    .replace(/\bB-(Mas|mas)\b/g, (_, w) => (w[0] === 'M' ? 'M-' : 'm-') + w)
    .replace(/\bWh-(Por|por)\b/g, (_, w) => (w[0] === 'P' ? 'P-' : 'p-') + w)
    .replace(/\bWh-(O |o )/g, (_, w) => (w[0] === 'O' ? 'O-' : 'o-') + w)
    .replace(/\bWh-(Que|que|Quem|quem|Qual|qual|Quando|quando|Onde|onde)/g, (_, w) => w[0] + '-' + w)
    .replace(/\bW-(O |o |Quê|quê|Que|que|Por|por|Espera|espera|Bem|bem|Você|você)/g, (_, w) => w[0] + '-' + w)
    .replace(/\bY-(Sim|sim)\b/g, (_, w) => (w[0] === 'S' ? 'S-' : 's-') + w)
    .replace(/\bY-(Você|você)/g, (_, w) => (w[0] === 'V' ? 'V-' : 'v-') + w)
    .replace(/\bS-(Então|então)/g, (_, w) => (w[0] === 'E' ? 'E-' : 'e-') + w)
    .replace(/\bH-(Como|como)/g, (_, w) => (w[0] === 'C' ? 'C-' : 'c-') + w)
    .replace(/\bTh-(Isso|isso|Esse|esse|Essa|essa)/g, (_, w) => w[0] + '-' + w);
}

export class UniversalTranslatorAI {
  constructor(options = {}) {
    this.provider = (options.provider || this.detectDefaultProvider(options)).toLowerCase();
    this.targetLang = options.targetLang || 'Portuguese (Brazil)';
    this.gameName = options.gameName || 'Video Game';
    this.parallel = Math.max(1, Math.min(24, Number(options.parallel || (this.provider === 'local-gguf' ? 12 : 4))));
    this.port = Number(options.port || 18097);
    this.llamaServerExe = options.llamaServer || process.env.LOCAL_LLAMA_SERVER || '';
    this.ggufModelPath = options.ggufModel || process.env.LOCAL_GGUF_MODEL || '';
    this.apiKey = options.apiKey || this.resolveApiKey(this.provider);
    this.model = options.model || this.defaultModel(this.provider);
    this.baseUrl = options.baseUrl || this.defaultBaseUrl(this.provider);
    this.proc = null;
    this.stats = { translated: 0, skipped: 0, errors: 0 };
  }

  detectDefaultProvider(options) {
    if ((options.llamaServer || process.env.LOCAL_LLAMA_SERVER) && (options.ggufModel || process.env.LOCAL_GGUF_MODEL)) {
      return 'local-gguf';
    }
    if (findOllamaExe()) return 'ollama';
    if (process.env.GEMINI_API_KEY) return 'gemini';
    if (process.env.OPENROUTER_API_KEY) return 'openrouter';
    if (process.env.OPENAI_API_KEY) return 'openai';
    return 'ollama';
  }

  resolveApiKey(provider) {
    if (provider === 'gemini') return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
    if (provider === 'openai') return process.env.OPENAI_API_KEY || '';
    if (provider === 'openrouter') return process.env.OPENROUTER_API_KEY || '';
    return '';
  }

  defaultModel(provider) {
    return {
      ollama: RECOMMENDED_LOCAL_MODELS.balanced,
      'local-gguf': path.basename(this.ggufModelPath || 'local.gguf'),
      gemini: 'gemini-2.5-flash',
      openai: 'gpt-4.1-mini',
      openrouter: 'google/gemini-2.5-pro',
    }[provider] || RECOMMENDED_LOCAL_MODELS.balanced;
  }

  defaultBaseUrl(provider) {
    return {
      ollama: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
      gemini: 'https://generativelanguage.googleapis.com/v1beta',
      openai: 'https://api.openai.com/v1',
      openrouter: 'https://openrouter.ai/api/v1',
    }[provider] || '';
  }

  async start() {
    if (this.provider === 'ollama') {
      const up = await ensureOllamaRunning(this.baseUrl);
      if (!up) {
        throw new Error(
          'Ollama nao esta instalado ou rodando! Clique em "Instalar IA Local (Ollama)" no app ou rode: node ugt.mjs setup-ai'
        );
      }
      // Verify model exists; if not, pull automatically!
      const tagsRes = await fetch(`${this.baseUrl}/api/tags`);
      const tagsData = await tagsRes.json();
      const installed = (tagsData.models || []).map(m => m.name);
      const hasModel = installed.some(name => name === this.model || name.startsWith(this.model + ':') || this.model.startsWith(name.split(':')[0] + ':') && name === this.model);
      if (!hasModel) {
        const exe = findOllamaExe();
        if (exe) {
          console.log(`  [Ollama] Modelo "${this.model}" nao encontrado localmente. Baixando automaticamente...`);
          execFileSync(exe, ['pull', this.model], { stdio: 'inherit', timeout: 1800000 });
        }
      }
      console.log(`  [Ollama] Pronto em ${this.baseUrl} (modelo: ${this.model})`);
      return;
    }

    if (this.provider === 'local-gguf') {
      if (!fs.existsSync(this.llamaServerExe) || !fs.existsSync(this.ggufModelPath)) {
        throw new Error('Informe --llama-server "<caminho/llama-server.exe>" e --gguf-model "<caminho/modelo.gguf>" (ou use --provider ollama).');
      }
      console.log(`  [GGUF Local] Iniciando llama-server (${path.basename(this.ggufModelPath)}, ${this.parallel} workers)...`);
      const args = [
        '-m', this.ggufModelPath,
        '--host', '127.0.0.1',
        '--port', String(this.port),
        '-ngl', '99',
        '-fa', 'on',
        '-c', String(Math.max(8192, this.parallel * 1024)),
        '--parallel', String(this.parallel),
        '--reasoning-budget', '0',
      ];
      this.proc = spawn(this.llamaServerExe, args, {
        cwd: path.dirname(this.llamaServerExe),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let errTail = '';
      this.proc.stderr.on('data', d => { errTail = (errTail + d.toString()).slice(-1200); });
      this._onSignal = () => { this.stop(); process.exit(130); };
      process.once('SIGINT', this._onSignal);
      process.once('SIGTERM', this._onSignal);

      const t0 = Date.now();
      while (Date.now() - t0 < 45000) {
        if (this.proc.exitCode !== null) throw new Error(`llama-server encerrou (${this.proc.exitCode}):\n${errTail}`);
        try {
          const r = await fetch(`http://127.0.0.1:${this.port}/health`);
          if (r.ok) {
            console.log(`  [GGUF Local] Servidor pronto em ${((Date.now() - t0) / 1000).toFixed(1)}s!`);
            return;
          }
        } catch {}
        await sleep(300);
      }
      this.stop();
      throw new Error(`Timeout ao iniciar llama-server:\n${errTail}`);
    }

    if (!this.apiKey) {
      throw new Error(`Chave de API ausente para "${this.provider}". Defina a variavel de ambiente ou use --provider ollama.`);
    }
  }

  stop() {
    if (this._onSignal) {
      process.off('SIGINT', this._onSignal);
      process.off('SIGTERM', this._onSignal);
      this._onSignal = null;
    }
    if (this.proc && !this.proc.killed) {
      try { this.proc.kill(); } catch {}
    }
    this.proc = null;
  }

  async translateLine({ text, speaker = null, kind = 'dialogue', prevLines = [], nextLines = [], glossary = null }) {
    if (!text || typeof text !== 'string') return text;
    if (!/[A-Za-z]/.test(text)) {
      this.stats.skipped++;
      return text;
    }

    const lead = (text.match(/^(\s*)/) || ['', ''])[1];
    const trail = (text.match(/(\s*)$/) || ['', ''])[1];
    const core = text.slice(lead.length, text.length - trail.length);

    let openQ = '', closeQ = '', inner = core;
    for (const [oq, cq] of [['❝', '❞'], ['❛', '❜'], ['"', '"']]) {
      if (core.startsWith(oq) && core.endsWith(cq) && core.length >= 2 && core.indexOf(cq, 1) === core.length - 1) {
        openQ = oq; closeQ = cq; inner = core.slice(1, -1);
        break;
      }
    }

    const { masked, codes } = maskControlCodes(inner);
    if (!/[A-Za-z]/.test(masked.replace(/__K\d+__/g, ''))) {
      this.stats.skipped++;
      return text;
    }

    let rawResult = '';
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        if (this.provider === 'local-gguf') {
          rawResult = await this._callLocalGguf({ masked, speaker, kind, prevLines, nextLines, glossary });
        } else if (this.provider === 'ollama') {
          rawResult = await this._callOllama({ masked, speaker, kind, prevLines, nextLines, glossary });
        } else if (this.provider === 'gemini') {
          rawResult = await this._callGemini({ masked, speaker, kind, prevLines, nextLines });
        } else {
          rawResult = await this._callOpenAi({ masked, speaker, kind, prevLines, nextLines });
        }
        break;
      } catch {
        if (attempt === 4) {
          this.stats.errors++;
          return text;
        }
        await sleep(1000 * attempt);
      }
    }

    let translated = (rawResult || '').trim();
    if (!translated) return text;

    if (!inner.includes('\n') && translated.includes('\n')) {
      translated = translated.split('\n').map(s => s.trim()).filter(Boolean)[0] || translated;
    }

    if (openQ) {
      for (const [oq, cq] of [[openQ, closeQ], ['"', '"'], ['“', '”']]) {
        if (translated.startsWith(oq) && translated.endsWith(cq) && translated.length >= 2) {
          translated = translated.slice(1, -1);
          break;
        }
      }
    }

    translated = cleanStutters(translated);
    translated = unmaskControlCodes(translated, codes, inner);
    this.stats.translated++;

    return `${lead}${openQ}${translated}${closeQ}${trail}`;
  }

  _buildContextLines({ speaker, kind, prevLines, nextLines }) {
    const ctx = [`Game: ${this.gameName} (${kind}). Translate naturally into Brazilian Portuguese.`];
    if (speaker) ctx.push(`Current speaker: ${speaker}`);
    if (prevLines.length > 0) {
      ctx.push('Previous context:');
      for (const l of prevLines) ctx.push(`  ${l}`);
    }
    if (nextLines.length > 0) {
      ctx.push('Following context:');
      for (const l of nextLines) ctx.push(`  ${l}`);
    }
    return ctx.join('\n');
  }

  _buildHyMtPrompt({ masked, speaker, kind, prevLines, nextLines, glossary }) {
    let prompt = this._buildContextLines({ speaker, kind, prevLines, nextLines }) + '\n';
    const terms = [];
    if (glossary?.terms) {
      const low = masked.toLowerCase();
      for (const [en, pt] of Object.entries(glossary.terms)) {
        if (low.includes(en.toLowerCase())) terms.push(`${en} 翻译成 ${pt}`);
      }
    }
    const honorifics = masked.match(/[A-Z][a-z]+-(?:san|chan|kun|sensei|sama|senpai)/g);
    if (honorifics) {
      for (const h of new Set(honorifics)) terms.push(`${h} 翻译成 ${h}`);
    }
    if (terms.length > 0) prompt += '\n参考下面的翻译：\n' + terms.join('\n') + '\n';
    prompt += `\n参考上面的信息，把下面的文本翻译成${this.targetLang}，注意不需要翻译上文，也不要额外解释：\n${masked}`;
    return prompt;
  }

  async _callLocalGguf({ masked, speaker, kind, prevLines, nextLines, glossary }) {
    const isHyMt = /hy-?mt/i.test(this.model);
    const messages = isHyMt
      ? [{ role: 'user', content: this._buildHyMtPrompt({ masked, speaker, kind, prevLines, nextLines, glossary }) }]
      : [
          { role: 'system', content: 'You are a professional Brazilian Portuguese game translator. Preserve all __K0__, __K1__ tokens verbatim. Output ONLY the translation.' },
          { role: 'user', content: `${this._buildContextLines({ speaker, kind, prevLines, nextLines })}\n\nTranslate:\n${masked}` },
        ];

    const res = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages,
        temperature: 0.25,
        top_p: 0.6,
        top_k: 20,
        repeat_penalty: 1.05,
        max_tokens: Math.max(96, Math.min(512, masked.length * 3 + 64)),
      }),
    });
    if (!res.ok) throw new Error(`Local GGUF HTTP ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  }

  async _callOllama({ masked, speaker, kind, prevLines, nextLines, glossary }) {
    const isHyMt = /hy-?mt/i.test(this.model);
    const messages = isHyMt
      ? [{ role: 'user', content: this._buildHyMtPrompt({ masked, speaker, kind, prevLines, nextLines, glossary }) }]
      : [
          { role: 'system', content: 'You are a professional game translator from English to Brazilian Portuguese (PT-BR). Preserve all __K0__, __K1__ placeholders verbatim. Output ONLY the translated line, with no explanation.' },
          { role: 'user', content: `${this._buildContextLines({ speaker, kind, prevLines, nextLines })}\n\nTranslate to Brazilian Portuguese:\n${masked}` },
        ];

    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        options: { temperature: 0.25, num_predict: Math.max(96, Math.min(512, masked.length * 3 + 64)) },
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = await res.json();
    return data.message?.content || '';
  }

  async _callGemini({ masked, speaker, kind, prevLines, nextLines }) {
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const ctx = this._buildContextLines({ speaker, kind, prevLines, nextLines });
    const prompt = `${ctx}\n\nKeep all __K0__, __K1__ placeholders verbatim. Return ONLY the Brazilian Portuguese translation, with no explanation:\n${masked}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3 },
        safetySettings: [
          { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
          { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = await res.json();
    return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  }

  async _callOpenAi({ masked, speaker, kind, prevLines, nextLines }) {
    const ctx = this._buildContextLines({ speaker, kind, prevLines, nextLines });
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: 'You are a senior Brazilian Portuguese game translator. Preserve all __K0__, __K1__ tokens verbatim. Output ONLY the translated line.' },
          { role: 'user', content: `${ctx}\n\nTranslate:\n${masked}` },
        ],
      }),
    });
    if (!res.ok) throw new Error(`${this.provider} HTTP ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  }
}
