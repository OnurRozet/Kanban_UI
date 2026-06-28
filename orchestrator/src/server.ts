// Jira → Dashboard köprüsü.
// Bana atanmış aktif sprint taskları JSON olarak sunar.
// Çalıştırma: npm run serve

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
import { loadJiraConfig } from './jira/config.js';
import { JiraClient } from './jira/client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// server.ts → orchestrator/src/ → orchestrator/ → Kanban_UI/ → Workspace/ → agents_rules_skills/
const AGENTS_ROOT = process.env.AGENTS_ROOT
  ?? resolve(__dirname, '..', '..', '..', 'agents_rules_skills');

const ROLE_DIR: Record<string, string> = {
  po: 'po-analyst',
  developer: 'developer',
  code_reviewer: 'code-reviewer',
};

const PORT = Number(process.env.PORT ?? 3001);
// Varsayılan: aktif sprint. Boş bırakırsan tüm atanmış tasklar gelir.
const EXTRA_JQL = process.env.JIRA_EXTRA_JQL ?? 'Sprint in openSprints()';

const cfg = loadJiraConfig();
const jira = new JiraClient(cfg);

// Jira statüsü → dashboard kolon eşlemesi
const STATUS_MAP: Record<string, string> = {
  'pending':          'jiraBacklog',
  'to do':            'jiraBacklog',
  'open':             'jiraBacklog',
  'backlog':          'jiraBacklog',
  'selected for development': 'jiraBacklog',
  'in progress':      'inDevelopment',
  'in review':        'inReview',
  'code review':      'inReview',
  'review':           'inReview',
  'uat':              'readyForUat',
  'ready for uat':    'readyForUat',
  'testing':          'readyForUat',
  'done':             'localDone',
  'closed':           'localDone',
  'resolved':         'localDone',
  'cancelled':        'localDone',
};

function toColumn(jiraStatus: string): string {
  return STATUS_MAP[jiraStatus.toLowerCase()] ?? 'jiraBacklog';
}

function cors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function send(res: ServerResponse, status: number, body: unknown) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, { ok: true, jira: cfg.baseUrl, email: cfg.email });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    try {
      const issues = await jira.searchAssignedIssues(EXTRA_JQL);
      const now = new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

      const tasks = issues.map((issue) => ({
        key: issue.key,
        summary: issue.summary,
        description: issue.description || issue.summary,
        issueType: issue.issueType || 'Task',
        priority: issue.priority || 'Medium',
        projectKey: issue.projectKey,
        projectName: issue.projectName,
        jiraStatus: issue.status,
        jiraUrl: `${cfg.baseUrl}/browse/${issue.key}`,
        column: toColumn(issue.status),
        // Zengin kart bilgileri
        sprint: issue.sprint,
        epicKey: issue.epicKey,
        epicName: issue.epicName,
        storyPoints: issue.storyPoints,
        labels: issue.labels,
        assignee: issue.assignee,
        // AI pipeline alanları (başlangıçta boş)
        responsibleAgent: null,
        riskLevel: null,
        effortEstimate: null,
        openQuestions: [],
        blockers: [],
        poReport: null,
        devReport: null,
        reviewReport: null,
        memoryUpdates: [],
        running: false,
        error: null,
        lastAction: `Jira'dan içe alındı (${issue.status})`,
        lastSyncAt: now,
      }));

      console.log(`[kokpit] ${tasks.length} task → ${EXTRA_JQL || 'tümü'}`);
      send(res, 200, tasks);
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      console.error('[kokpit] Jira hatası:', msg);
      send(res, 500, { error: msg });
    }
    return;
  }

  // GET /api/comments/:key — Jira issue yorumlarını döner
  if (req.method === 'GET' && /^\/api\/comments\/[A-Za-z][A-Za-z0-9]*-\d+$/.test(url.pathname)) {
    const key = url.pathname.split('/').pop()!;
    try {
      const comments = await jira.getComments(key);
      console.log(`[kokpit] ${comments.length} yorum çekildi → ${key}`);
      send(res, 200, comments);
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      console.error('[kokpit] Yorum getirme hatası:', msg);
      send(res, 500, { error: msg });
    }
    return;
  }

  // GET /api/users — @mention dropdown için proje kullanıcılarını döner
  if (req.method === 'GET' && url.pathname === '/api/users') {
    try {
      const project = url.searchParams.get('project') ?? undefined;
      const users = await jira.getAssignableUsers(project);
      console.log(`[kokpit] ${users.length} kullanıcı döndürüldü (proje: ${project ?? 'tümü'})`);
      send(res, 200, users);
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      console.error('[kokpit] Kullanıcı hatası:', msg);
      send(res, 500, { error: msg });
    }
    return;
  }

  // POST /api/comment — Jira issue'ya gerçek yorum ekler (mention desteğiyle)
  if (req.method === 'POST' && url.pathname === '/api/comment') {
    try {
      const body = await readBody(req);
      const { key, comment, mentions = [] } = JSON.parse(body);
      if (!key || !comment?.trim()) {
        send(res, 400, { error: 'key ve comment zorunlu' });
        return;
      }
      await jira.addComment(key, comment.trim(), mentions);
      const mentionNames = mentions.map((m: any) => m.displayName).join(', ');
      console.log(`[kokpit] Yorum eklendi → ${key}${mentionNames ? ` (mention: ${mentionNames})` : ''}`);
      send(res, 200, { ok: true });
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      console.error('[kokpit] Yorum hatası:', msg);
      send(res, 500, { error: msg });
    }
    return;
  }

  // GET /api/skills/:role — ajan SKILL.md + rules.md + global-rules.md döner
  if (req.method === 'GET' && /^\/api\/skills\/(po|developer|code_reviewer)$/.test(url.pathname)) {
    const role = url.pathname.split('/').pop()! as 'po' | 'developer' | 'code_reviewer';
    const roleDir = ROLE_DIR[role]!;
    const defBase = join(AGENTS_ROOT, 'agent-definitions', roleDir);
    const sharedPath = join(AGENTS_ROOT, 'agent-definitions', 'shared', 'global-rules.md');
    try {
      const [skill, rules, global] = await Promise.all([
        readFile(join(defBase, 'SKILL.md'), 'utf8').catch(() => ''),
        readFile(join(defBase, 'rules.md'), 'utf8').catch(() => ''),
        readFile(sharedPath, 'utf8').catch(() => ''),
      ]);
      console.log(`[kokpit] Skill dosyaları döndürüldü → ${role}`);
      send(res, 200, { skill, rules, global });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  // GET /api/docs/:taskKey — task dokümanlarını döner (analysis, dev-plan, review)
  if (req.method === 'GET' && /^\/api\/docs\/[A-Za-z][A-Za-z0-9]*-\d+$/.test(url.pathname)) {
    const taskKey = url.pathname.split('/').pop()!;
    const dir = join(AGENTS_ROOT, 'tasks', taskKey);
    try {
      const [analysis, devPlan, review] = await Promise.all([
        readFile(join(dir, 'analysis.md'), 'utf8').catch(() => ''),
        readFile(join(dir, 'dev-plan.md'), 'utf8').catch(() => ''),
        readFile(join(dir, 'review.md'), 'utf8').catch(() => ''),
      ]);
      send(res, 200, { analysis, 'dev-plan': devPlan, review });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  // GET /api/project/:key/tree — proje dizin ağacını döner
  // key: YODA-4465 (task bazlı) veya YODA (proje bazlı) — her iki format kabul edilir
  if (req.method === 'GET' && /^\/api\/project\/[A-Za-z][A-Za-z0-9]*(-\d+)?\/tree$/.test(url.pathname)) {
    const lookupKey = url.pathname.split('/')[3];            // YODA-4465 veya YODA
    const projectKey = lookupKey.replace(/-\d+$/, '');      // her zaman YODA
    try {
      const configPath = join(AGENTS_ROOT, 'project-config.json');
      const configRaw = await readFile(configPath, 'utf8').catch(() => '{}');
      const config: Record<string, string> = JSON.parse(configRaw);
      // Önce task-level (YODA-4465), bulamazsa project-level (YODA) fallback
      const projectPath = config[lookupKey] ?? config[projectKey];
      if (!projectPath) {
        send(res, 404, {
          error: `'${lookupKey}' için proje dizini yapılandırılmamış`,
          hint: `agents_rules_skills/project-config.json dosyasına "${lookupKey}": "C:\\\\...\\\\KlasörAdı" ekle`,
        });
        return;
      }
      const tree = await buildDirTree(projectPath, 3);
      const name = projectPath.replace(/\\/g, '/').split('/').pop() ?? lookupKey;
      console.log(`[kokpit] Proje ağacı okundu → ${lookupKey} → ${projectPath}`);
      send(res, 200, { projectKey: lookupKey, name, path: projectPath, tree });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  // GET /api/project/:key/files?q=keyword — task'la ilgili dosyaları içerikleriyle döner
  if (req.method === 'GET' && /^\/api\/project\/[A-Za-z][A-Za-z0-9]*(-\d+)?\/files$/.test(url.pathname)) {
    const lookupKey = url.pathname.split('/')[3];
    const projectKey = lookupKey.replace(/-\d+$/, '');
    const query = (url.searchParams.get('q') ?? '').toLowerCase();
    try {
      const configRaw = await readFile(join(AGENTS_ROOT, 'project-config.json'), 'utf8').catch(() => '{}');
      const config: Record<string, string> = JSON.parse(configRaw);
      const projectPath = config[lookupKey] ?? config[projectKey];
      if (!projectPath) { send(res, 404, { error: `'${lookupKey}' yapılandırılmamış` }); return; }

      const keywords = query.split(/\s+/).filter((w) => w.length > 2);
      const allFiles = await collectFiles(projectPath);

      // İş mantığı çekirdeğini işaret eden terimler (dil bağımsız fallback)
      const CORE_TERMS = ['engine', 'service', 'business', 'manager', 'job', 'controller',
                          'handler', 'repository', 'worker', 'processor', 'scheduler'];

      const scored = allFiles
        .map((f) => {
          const lower = f.replace(/\\/g, '/').toLowerCase();
          const kwScore   = keywords.reduce((s, kw) => s + (lower.includes(kw) ? 1 : 0), 0);
          const coreScore = CORE_TERMS.reduce((s, t) => s + (lower.includes(t) ? 1 : 0), 0);
          return { path: f, kwScore, coreScore };
        })
        // keyword eşleşmesi önce, eşit ise core terim sayısına göre sırala — filtre yok
        .sort((a, b) => b.kwScore - a.kwScore || b.coreScore - a.coreScore)
        .slice(0, 6);

      const files = await Promise.all(
        scored.map(async ({ path: filePath }) => {
          const abs = join(projectPath, filePath);
          const raw = await readFile(abs, 'utf8').catch(() => '');
          const lines = raw.split('\n');
          const truncated = lines.length > 400 ? lines.slice(0, 400).join('\n') + `\n// ... (+${lines.length - 400} satır)` : raw;
          return { path: filePath, content: truncated, lines: lines.length };
        }),
      );
      send(res, 200, { files, projectPath });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  // POST /api/git/:taskKey/apply — branch aç, dosyaları yaz, commit at
  if (req.method === 'POST' && /^\/api\/git\/[A-Za-z][A-Za-z0-9]*-\d+\/apply$/.test(url.pathname)) {
    const taskKey = url.pathname.split('/')[3];
    const projectKey = taskKey.replace(/-\d+$/, '');
    try {
      const body = await readBody(req);
      const { branchName, commitMessage, files } = JSON.parse(body) as {
        branchName: string;
        commitMessage: string;
        files: { path: string; content: string }[];
      };
      if (!branchName || !files?.length) { send(res, 400, { error: 'branchName ve files zorunlu' }); return; }

      const configRaw = await readFile(join(AGENTS_ROOT, 'project-config.json'), 'utf8').catch(() => '{}');
      const config: Record<string, string> = JSON.parse(configRaw);
      const projectPath = config[taskKey] ?? config[projectKey];
      if (!projectPath) { send(res, 404, { error: `'${taskKey}' için proje yolu yapılandırılmamış` }); return; }

      const git = (cmd: string) => execAsync(cmd, { cwd: projectPath });

      const safeBranch = branchName.replace(/[^\w\-\/\.]/g, '-');

      // Branch zaten var mı kontrol et
      const { stdout: branchList } = await git('git branch --list ' + safeBranch);
      const branchExists = branchList.trim().length > 0;

      if (branchExists) {
        // Var olan branch'e geç — main'e dönme, mevcut çalışmayı koru
        await git(`git checkout ${safeBranch}`);
      } else {
        // Ana branch'i belirle, pull al, yeni branch aç
        const { stdout: currentBranch } = await git('git rev-parse --abbrev-ref HEAD');
        const mainBranch = currentBranch.trim() === 'main' ? 'main' : 'master';
        await git(`git checkout ${mainBranch}`).catch(() => git('git checkout master'));
        await git('git pull origin HEAD --ff-only').catch(() => {}); // pull başarısız olsa da devam
        await git(`git checkout -b ${safeBranch}`);
      }

      // Dosyaları yaz
      for (const f of files) {
        const absPath = join(projectPath, f.path.replace(/^\//, ''));
        await mkdir(dirname(absPath), { recursive: true });
        await writeFile(absPath, f.content, 'utf8');
      }

      // Staged + commit
      await git('git add -A');
      const msg = commitMessage || `${taskKey}: AI tarafından üretilen değişiklik`;
      const safeMsg = msg.replace(/"/g, "'");
      await git(`git commit -m "${safeMsg}"`);

      console.log(`[kokpit] Git apply → ${safeBranch} | ${files.length} dosya | ${taskKey}`);
      send(res, 200, { ok: true, branch: safeBranch, filesChanged: files.length });
    } catch (err: any) {
      console.error('[kokpit] Git apply hatası:', err.message);
      send(res, 500, { error: err.message });
    }
    return;
  }

  // GET /api/git/:taskKey/diff — main ile mevcut branch arasındaki diff'i döner
  if (req.method === 'GET' && /^\/api\/git\/[A-Za-z][A-Za-z0-9]*-\d+\/diff$/.test(url.pathname)) {
    const taskKey = url.pathname.split('/')[3];
    const projectKey = taskKey.replace(/-\d+$/, '');
    try {
      const configRaw = await readFile(join(AGENTS_ROOT, 'project-config.json'), 'utf8').catch(() => '{}');
      const config: Record<string, string> = JSON.parse(configRaw);
      const projectPath = config[taskKey] ?? config[projectKey];
      if (!projectPath) { send(res, 404, { error: `'${taskKey}' için proje yolu yapılandırılmamış` }); return; }

      const git = (cmd: string) => execAsync(cmd, { cwd: projectPath });
      const { stdout: branch } = await git('git rev-parse --abbrev-ref HEAD');
      const mainBranch = 'main';
      // main yoksa master dene
      const base = await git(`git rev-parse --verify ${mainBranch}`).catch(() => 'master');
      const diffBase = typeof base === 'string' ? mainBranch : 'master';
      const { stdout: diff } = await git(`git diff ${diffBase}...HEAD`);
      const { stdout: stats } = await git(`git diff ${diffBase}...HEAD --stat`);

      send(res, 200, { branch: branch.trim(), diff: diff.slice(0, 60000), stats: stats.trim() });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  // POST /api/docs/:taskKey — task dokümanı yazar {type, content}
  if (req.method === 'POST' && /^\/api\/docs\/[A-Za-z][A-Za-z0-9]*-\d+$/.test(url.pathname)) {
    const taskKey = url.pathname.split('/').pop()!;
    const dir = join(AGENTS_ROOT, 'tasks', taskKey);
    try {
      const body = await readBody(req);
      const { type, content } = JSON.parse(body);
      const fileMap: Record<string, string> = {
        analysis: 'analysis.md',
        'dev-plan': 'dev-plan.md',
        review: 'review.md',
      };
      const filename = fileMap[type];
      if (!filename || !content) {
        send(res, 400, { error: 'type (analysis|dev-plan|review) ve content zorunlu' });
        return;
      }
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, filename), content, 'utf8');
      console.log(`[kokpit] Doküman kaydedildi → ${taskKey}/${filename} (${content.length} karakter)`);
      send(res, 200, { ok: true });
    } catch (err: any) {
      send(res, 500, { error: err.message });
    }
    return;
  }

  send(res, 404, { error: 'Not found' });
});

// Proje altındaki tüm dosyaları düz liste olarak toplar (path: proje köküne göre relative)
async function collectFiles(dir: string, base = dir, depth = 4): Promise<string[]> {
  if (depth <= 0) return [];
  const IGNORE = new Set([
    'node_modules', '.git', 'dist', 'build', '.next', 'coverage', '__pycache__',
    'bin', 'obj', 'out', '.cache', 'vendor', 'target', '.idea', '.vscode',
  ]);
  let results: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (IGNORE.has(e.name) || e.name.startsWith('.')) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        results = results.concat(await collectFiles(abs, base, depth - 1));
      } else {
        const ext = e.name.split('.').pop()?.toLowerCase() ?? '';
        // Sadece kaynak kod dosyaları
        if (['cs', 'ts', 'js', 'tsx', 'jsx', 'py', 'java', 'go', 'rs', 'kt', 'swift',
             'php', 'rb', 'cpp', 'c', 'h', 'sql', 'json', 'yaml', 'yml'].includes(ext)) {
          results.push(relative(base, abs).replace(/\\/g, '/'));
        }
      }
    }
  } catch { /* skip unreadable dirs */ }
  return results;
}

const TREE_IGNORE = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.turbo',
  'coverage', '__pycache__', '.cache', 'vendor', 'target', 'obj', 'bin',
  '.idea', '.vscode', '.DS_Store', 'Thumbs.db', '.env', 'out', '.output',
]);

async function buildDirTree(dir: string, depth: number, prefix = ''): Promise<string> {
  if (depth <= 0) return prefix + '…\n';
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  const filtered = entries
    .filter((e) => !TREE_IGNORE.has(e.name) && !e.name.startsWith('.'))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 60); // dizin başına max 60 giriş

  const lines: string[] = [];
  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    const isLast = i === filtered.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const childPrefix = prefix + (isLast ? '    ' : '│   ');
    if (entry.isDirectory()) {
      lines.push(prefix + connector + entry.name + '/');
      const sub = await buildDirTree(join(dir, entry.name), depth - 1, childPrefix);
      if (sub) lines.push(sub);
    } else {
      lines.push(prefix + connector + entry.name);
    }
  }
  return lines.join('\n');
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

server.listen(PORT, () => {
  console.log(`\n[kokpit] Orchestrator çalışıyor → http://localhost:${PORT}`);
  console.log(`[kokpit] Jira: ${cfg.baseUrl}  (${cfg.email})`);
  console.log(`[kokpit] Filtre: ${EXTRA_JQL || '(yok — tüm atanmış tasklar)'}`);
  console.log(`[kokpit] Tasklar: GET http://localhost:${PORT}/api/tasks\n`);
});
