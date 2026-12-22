using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

namespace UniversalGameTranslatorGui
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }

    public class MainForm : Form
    {
        private ComboBox cmbSteamGames;
        private TextBox txtPath;
        private ComboBox cmbProvider;
        private ComboBox cmbModel;
        private Button btnBrowse;
        private Button btnSetupAi;
        private Button btnScan;
        private Button btnTranslate;
        private Button btnStop;
        private Button btnRestore;
        private ProgressBar progress;
        private Label lblStatus;
        private TextBox txtLog;

        private Process activeProc;
        private Dictionary<string, string> steamGamesMap = new Dictionary<string, string>();

        public MainForm()
        {
            Text = "Tradutor Universal de Jogos PT-BR (IA Local Gratis)";
            Size = new Size(700, 560);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Segoe UI", 9F);

            var header = new Panel { Dock = DockStyle.Top, Height = 68, BackColor = Color.FromArgb(24, 34, 48) };
            header.Controls.Add(new Label
            {
                Text = "Tradutor Universal de Jogos -> PT-BR",
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 13F, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(16, 10)
            });
            header.Controls.Add(new Label
            {
                Text = "RPG Maker MV/MZ  |  Ren'Py  |  BGI  |  LucaSystem  |  TyranoScript  |  JSON/CSV/PO/INI",
                ForeColor = Color.FromArgb(180, 205, 225),
                AutoSize = true,
                Location = new Point(18, 39)
            });
            Controls.Add(header);

            Controls.Add(new Label { Text = "Atalho - Jogos instalados na Steam:", AutoSize = true, Location = new Point(16, 80) });
            cmbSteamGames = new ComboBox
            {
                Location = new Point(16, 100),
                Width = 652,
                DropDownStyle = ComboBoxStyle.DropDownList
            };
            LoadSteamGames();
            cmbSteamGames.SelectedIndexChanged += (s, e) =>
            {
                string key = cmbSteamGames.SelectedItem as string;
                string path;
                if (key != null && steamGamesMap.TryGetValue(key, out path)) txtPath.Text = path;
            };
            Controls.Add(cmbSteamGames);

            Controls.Add(new Label { Text = "Caminho da pasta do jogo (qualquer jogo do PC):", AutoSize = true, Location = new Point(16, 134) });
            txtPath = new TextBox { Location = new Point(16, 154), Width = 554 };
            Controls.Add(txtPath);

            btnBrowse = new Button { Text = "Procurar...", Location = new Point(578, 152), Width = 90, Height = 26 };
            btnBrowse.Click += (s, e) =>
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "Selecione a pasta raiz do jogo";
                    if (Directory.Exists(txtPath.Text)) dlg.SelectedPath = txtPath.Text;
                    if (dlg.ShowDialog() == DialogResult.OK) txtPath.Text = dlg.SelectedPath;
                }
            };
            Controls.Add(btnBrowse);

            Controls.Add(new Label { Text = "Motor de IA:", AutoSize = true, Location = new Point(16, 194) });
            cmbProvider = new ComboBox
            {
                Location = new Point(98, 190),
                Width = 210,
                DropDownStyle = ComboBoxStyle.DropDownList
            };
            cmbProvider.Items.AddRange(new object[]
            {
                "ollama (IA Local GPU Gratis)",
                "gemini (GEMINI_API_KEY)",
                "openai (OPENAI_API_KEY)",
                "openrouter (OPENROUTER_API_KEY)"
            });
            cmbProvider.SelectedIndex = 0;
            Controls.Add(cmbProvider);

            Controls.Add(new Label { Text = "Modelo local:", AutoSize = true, Location = new Point(318, 194) });
            cmbModel = new ComboBox
            {
                Location = new Point(402, 190),
                Width = 266,
                DropDownStyle = ComboBoxStyle.DropDown
            };
            cmbModel.Items.AddRange(new object[]
            {
                "translategemma:4b",
                "ali6parmak/hy-mt1.5:1.8b",
                "qwen2.5:7b"
            });
            cmbModel.SelectedIndex = 0;
            Controls.Add(cmbModel);

            btnSetupAi = new Button
            {
                Text = "Instalar IA Local (Ollama + Modelo)",
                Location = new Point(16, 226),
                Width = 250,
                Height = 32,
                BackColor = Color.FromArgb(46, 125, 50),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9F, FontStyle.Bold)
            };
            btnSetupAi.FlatAppearance.BorderSize = 0;
            btnSetupAi.Click += (s, e) => StartUgt("setup-ai");
            Controls.Add(btnSetupAi);

            Controls.Add(new Label
            {
                Text = "(1 clique na primeira vez: instala o Ollama gratis + baixa o modelo de traducao)",
                ForeColor = Color.FromArgb(90, 90, 90),
                AutoSize = true,
                Location = new Point(276, 234)
            });

            btnScan = new Button { Text = "1. Analisar Jogo", Location = new Point(16, 268), Width = 148, Height = 36 };
            btnScan.Click += (s, e) => StartUgt("scan");
            Controls.Add(btnScan);

            btnTranslate = new Button
            {
                Text = "2. Traduzir Jogo (PT-BR)",
                Location = new Point(174, 268),
                Width = 220,
                Height = 36,
                BackColor = Color.FromArgb(0, 122, 204),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5F, FontStyle.Bold)
            };
            btnTranslate.FlatAppearance.BorderSize = 0;
            btnTranslate.Click += (s, e) => StartUgt("translate");
            Controls.Add(btnTranslate);

            btnStop = new Button { Text = "Pausar", Location = new Point(404, 268), Width = 100, Height = 36, Enabled = false };
            btnStop.Click += (s, e) => StopActive();
            Controls.Add(btnStop);

            btnRestore = new Button { Text = "Restaurar Original", Location = new Point(514, 268), Width = 154, Height = 36 };
            btnRestore.Click += (s, e) => StartUgt("restore");
            Controls.Add(btnRestore);

            progress = new ProgressBar { Location = new Point(16, 314), Width = 652, Height = 18, Minimum = 0, Maximum = 100 };
            Controls.Add(progress);

            lblStatus = new Label
            {
                Text = "Primeira vez? Clique em 'Instalar IA Local (Ollama + Modelo)'. Depois escolha o jogo e clique em Traduzir!",
                AutoSize = true,
                Location = new Point(16, 338)
            };
            Controls.Add(lblStatus);

            txtLog = new TextBox
            {
                Location = new Point(16, 362),
                Width = 652,
                Height = 148,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.White,
                Font = new Font("Consolas", 8.5F)
            };
            Controls.Add(txtLog);

            FormClosing += (s, e) => StopActive();
        }

        private void LoadSteamGames()
        {
            var libDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                string steamPath = null;
                using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam"))
                    if (k != null) steamPath = k.GetValue("SteamPath") as string;
                if (!string.IsNullOrEmpty(steamPath))
                {
                    steamPath = steamPath.Replace('/', '\\');
                    libDirs.Add(Path.Combine(steamPath, "steamapps", "common"));
                    string vdf = Path.Combine(steamPath, "steamapps", "libraryfolders.vdf");
                    if (File.Exists(vdf))
                    {
                        foreach (Match m in Regex.Matches(File.ReadAllText(vdf), "\"path\"\\s+\"([^\"]+)\""))
                            libDirs.Add(Path.Combine(m.Groups[1].Value.Replace(@"\\", @"\"), "steamapps", "common"));
                    }
                }
            }
            catch { }

            foreach (string d in new[] { "C:", "D:", "E:", "F:" })
                libDirs.Add(Path.Combine(d + "\\", "SteamLibrary", "steamapps", "common"));

            var list = new List<string>();
            foreach (string common in libDirs)
            {
                if (!Directory.Exists(common)) continue;
                try
                {
                    foreach (string dir in Directory.GetDirectories(common))
                    {
                        string name = Path.GetFileName(dir);
                        if (string.Equals(name, "Steamworks Shared", StringComparison.OrdinalIgnoreCase)) continue;
                        string label = name + "  [" + dir.Substring(0, 2) + "]";
                        if (!steamGamesMap.ContainsKey(label))
                        {
                            steamGamesMap[label] = dir;
                            list.Add(label);
                        }
                    }
                }
                catch { }
            }
            list.Sort(StringComparer.OrdinalIgnoreCase);
            cmbSteamGames.Items.Add("-- Selecione um jogo da Steam --");
            foreach (string item in list) cmbSteamGames.Items.Add(item);
            cmbSteamGames.SelectedIndex = 0;
        }

        private string GetSelectedProvider()
        {
            string s = (cmbProvider.SelectedItem as string) ?? "ollama";
            return s.Split(' ')[0];
        }

        private void AppendLog(string line)
        {
            if (InvokeRequired) { BeginInvoke(new Action<string>(AppendLog), line); return; }
            if (line == null) return;
            if (line.StartsWith("PROGRESS|"))
            {
                var p = line.Split('|');
                if (p.Length >= 7)
                {
                    double pct;
                    if (double.TryParse(p[3], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out pct))
                        progress.Value = Math.Max(0, Math.Min(100, (int)Math.Round(pct)));
                    lblStatus.Text = string.Format("Traduzindo {0}: {1}/{2} ({3}%) | {4} linhas/s | ETA: {5} min", p[6], p[1], p[2], p[3], p[4], p[5]);
                }
                return;
            }
            txtLog.AppendText(line + Environment.NewLine);
        }

        private void SetRunning(bool running)
        {
            if (InvokeRequired) { BeginInvoke(new Action<bool>(SetRunning), running); return; }
            btnSetupAi.Enabled = !running;
            btnScan.Enabled = !running;
            btnTranslate.Enabled = !running;
            btnRestore.Enabled = !running;
            btnBrowse.Enabled = !running;
            cmbSteamGames.Enabled = !running;
            cmbProvider.Enabled = !running;
            cmbModel.Enabled = !running;
            txtPath.Enabled = !running;
            btnStop.Enabled = running;
        }

        private void StartUgt(string cmd)
        {
            string ugtScript = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ugt.mjs");
            if (!File.Exists(ugtScript))
            {
                MessageBox.Show("Arquivo ugt.mjs nao encontrado na mesma pasta do executavel!", Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            string provider = GetSelectedProvider();
            string model = cmbModel.Text.Trim();
            string args;

            if (cmd == "setup-ai")
            {
                args = string.Format("\"{0}\" setup-ai --model \"{1}\"", ugtScript, string.IsNullOrEmpty(model) ? "translategemma:4b" : model);
            }
            else
            {
                string gameDir = txtPath.Text.Trim();
                if (string.IsNullOrEmpty(gameDir) || !Directory.Exists(gameDir))
                {
                    MessageBox.Show("Selecione uma pasta de jogo valida primeiro.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                args = string.Format("\"{0}\" {1} \"{2}\"", ugtScript, cmd, gameDir);
                if (cmd == "translate")
                {
                    args += " --provider " + provider;
                    if (provider == "ollama" && !string.IsNullOrEmpty(model)) args += " --model \"" + model + "\"";
                }
            }

            txtLog.Clear();
            progress.Value = 0;
            lblStatus.Text = cmd == "setup-ai"
                ? "Instalando Ollama e baixando modelo de traducao (aguarde)..."
                : (cmd == "scan" ? "Analisando motor do jogo..." : (cmd == "restore" ? "Restaurando backup original..." : "Iniciando traducao..."));
            SetRunning(true);

            var psi = new ProcessStartInfo
            {
                FileName = "node",
                Arguments = args,
                WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };

            try
            {
                activeProc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                activeProc.OutputDataReceived += (s, e) => { if (e.Data != null) AppendLog(e.Data); };
                activeProc.ErrorDataReceived += (s, e) => { if (e.Data != null) AppendLog(e.Data); };
                activeProc.Exited += (s, e) =>
                {
                    int code = activeProc != null ? activeProc.ExitCode : 0;
                    activeProc = null;
                    BeginInvoke(new Action(() =>
                    {
                        SetRunning(false);
                        if (code == 0)
                        {
                            progress.Value = 100;
                            lblStatus.Text = "Concluido com sucesso!";
                        }
                        else
                        {
                            lblStatus.Text = "Finalizado / Pausado (verifique o log abaixo).";
                        }
                    }));
                };
                activeProc.Start();
                activeProc.BeginOutputReadLine();
                activeProc.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                SetRunning(false);
                MessageBox.Show("Erro ao iniciar (verifique se o Node.js 18+ esta instalado): " + ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void StopActive()
        {
            if (activeProc != null && !activeProc.HasExited)
            {
                try
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "taskkill",
                        Arguments = "/PID " + activeProc.Id + " /T /F",
                        CreateNoWindow = true,
                        UseShellExecute = false
                    });
                }
                catch { }
            }
        }
    }
}
