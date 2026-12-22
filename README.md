# Tradutor Universal de Jogos PT-BR (UGT)

![Plataforma](https://img.shields.io/badge/Plataforma-Windows%2010%2F11-0078d6?style=flat-square)
![Idioma](https://img.shields.io/badge/Idioma-Portugu%C3%AAs%20(BR)-009c3b?style=flat-square)
![IA Local](https://img.shields.io/badge/IA%20Local-Ollama%20(Gr%C3%A1tis%20%26%20Offline)-brightgreen?style=flat-square)
![Licença](https://img.shields.io/badge/Licen%C3%A7a-MIT-blue?style=flat-square)

Ferramenta open-source para traduzir jogos de PC / Steam automaticamente para **Português do Brasil (PT-BR)**: basta escolher a pasta do jogo (ou selecionar na lista automática da Steam) e clicar em **Traduzir**!

Funciona **100% grátis e offline** na sua placa de vídeo usando **Ollama** (com instalador automático em 1 clique incluso!) ou via APIs (**Gemini, OpenAI, OpenRouter**).

---

## Principais recursos

- **Detecção automática de motor:** reconhece o formato do jogo sozinho e extrai todo o texto preservando códigos internos (`\C[n]`, `\N[n]`, `{tags}`, `[variáveis]`, `$C[]`, `$d`, etc.).
- **IA Local Grátis em 1 clique (Ollama):** o botão **"Instalar IA Local (Ollama + Modelo)"** instala o Ollama oficial e baixa automaticamente um modelo de tradução aberto:
  - `translategemma:4b` *(padrão — Google TranslateGemma 4B, ~3,3 GB, excelente qualidade)*
  - `ali6parmak/hy-mt1.5:1.8b` *(ultrarrápido — Hunyuan-MT 1.5 1.8B, ~1,3 GB, ideal para GPUs com pouca VRAM)*
  - `qwen2.5:7b` *(literário — Qwen 2.5 7B, ~4,7 GB)*
- **Tradução com contexto:** envia falas anteriores/seguintes e o nome do personagem para manter gênero gramatical e naturalidade em PT-BR.
- **Retomável e seguro:** salva progresso continuamente em cache (pode pausar e retomar depois) e cria **backup original com validação SHA-256** em `.ugt-ptbr-backup` antes de modificar qualquer arquivo.

---

## Motores suportados automaticamente

| Motor | Exemplos de jogos | Acentos e `ç` | O que traduz |
| :--- | :--- | :---: | :--- |
| **RPG Maker MV & MZ** | *Fear & Hunger*, *Fear & Hunger 2: Termina*, RPGs MV/MZ | ✅ UTF-8 | Diálogos, escolhas, mapas, eventos comuns, itens, habilidades, armas, inimigos e menus (`System.json`). |
| **Ren'Py** | Visual novels Ren'Py com `.rpy` ou `game/tl/` | ✅ UTF-8 | Diálogos, narração, menus de escolha e blocos `old`/`new`. |
| **BGI / Ethornell** | *Wonderful Everyday*, visual novels BGI (`data01*.arc`) | ASCII limpo | Descompacta `DSC 1.00`, atualiza ponteiros de bytecode e reempacota `BURIKO ARC20`. |
| **LucaSystem (Key / Prototype)** | *Little Busters!*, *Clannad*, *AIR*, *Kanon* (`files/SCRIPT.PAK`) | ✅ Nativos | Recompila `SCRIPT.PAK` recalculando 100% dos saltos internos e entre arquivos. |
| **TyranoScript / KiriKiri** | Visual novels `.ks` | ✅ UTF-8 | Diálogos e narração preservando `@comandos` e `[tags]`. |
| **Genérico (JSON / PO / CSV / TSV / INI / LANG)** | Unity `StreamingAssets`, jogos indies e textos extraídos | ✅ UTF-8 | Filtra chaves técnicas/caminhos/IDs e traduz apenas textos legíveis. |

*(Para jogos compilados em binários fechados como Godot `.pck`, Unity `resources.assets` ou GameMaker `data.win`, o botão **Analisar Jogo** detecta o motor e mostra qual ferramenta gratuita extrai os arquivos para traduzir.)*

---

## Como usar

### Pré-requisitos
- Windows 10/11
- [Node.js](https://nodejs.org/) (v18 ou superior — versão LTS)

### Opção 1 — Interface Gráfica (`Tradutor-de-Jogos.exe`)
1. Baixe o `.zip` na aba **[Releases](../../releases)** e extraia em qualquer pasta.
2. Abra **`Tradutor-de-Jogos.exe`**.
3. Na primeira vez, clique no botão verde **"Instalar IA Local (Ollama + Modelo)"** e aguarde concluir.
4. Escolha seu jogo na lista automática da **Steam** (ou clique em **Procurar...**).
5. Clique em **"1. Analisar Jogo"** para conferir o motor e o número de linhas, depois clique em **"2. Traduzir Jogo (PT-BR)"**!
6. Para voltar o jogo ao original a qualquer momento, clique em **"Restaurar Original"**.

### Opção 2 — Linha de comando (PowerShell)
```powershell
# 1. Instalar IA local (Ollama + modelo) automaticamente (só na primeira vez):
node ugt.mjs setup-ai
# (ou modelo ultraleve de 1.3 GB: node ugt.mjs setup-ai --model ali6parmak/hy-mt1.5:1.8b)

# 2. Analisar um jogo sem alterar nada:
node ugt.mjs scan "E:\SteamLibrary\steamapps\common\Fear & Hunger"

# 3. Traduzir e aplicar com backup automático (1 comando!):
node ugt.mjs "E:\SteamLibrary\steamapps\common\Fear & Hunger"

# 4. Restaurar o jogo 100% ao original:
node ugt.mjs restore "E:\SteamLibrary\steamapps\common\Fear & Hunger"
```

### Usando APIs na nuvem (opcional)
```powershell
$env:GEMINI_API_KEY="SUA_CHAVE"
node ugt.mjs translate "C:\caminho\do\jogo" --provider gemini --model gemini-2.5-flash
```
Também aceita `--provider openai`, `--provider openrouter` e `--provider local-gguf` (`--llama-server` + `--gguf-model`).

---

## Transparência e Licença

- Todo o código-fonte (inclusive a interface gráfica em [`gui-src/UniversalGui.cs`](./gui-src/UniversalGui.cs)) é **100% aberto** sob licença **MIT**.
- Nenhum arquivo de jogo protegido por direitos autorais é distribuído neste repositório.
