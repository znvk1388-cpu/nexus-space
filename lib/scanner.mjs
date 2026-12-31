import fs from 'node:fs';
import path from 'node:path';
import { loadLocalConfig } from './config.mjs';
import { setSyncMeta } from './db.mjs';
import { scanObsidianVaultToDb } from './obsidian.mjs';

const IGNORE_NAMES = new Set([
  'node_modules',
  '.git',
  '.github',
  '.vscode',
  '.cache',
  'dist',
  'build',
  'temp',
  'tmp',
  '__pycache__',
  '00-成品汇总',
  '99-临时实验',
  'History',
  'desktop-shortcuts',
  'workbuddy-shortcuts',
  'video-tools',
  'codex-core-skills',
]);

function isIgnoredDir(name) {
  if (!name || name.startsWith('.')) return true;
  if (IGNORE_NAMES.has(name)) return true;
  if (/\.backup-/i.test(name)) return true;
  return false;
}

function stripHtmlTags(str) {
  return String(str || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMdCode(str) {
  return String(str || '').replace(/`/g, '').trim();
}

function extractDateFromName(name, dirPath) {
  const m = String(name).match(/(20\d{2}-\d{2}-\d{2})/);
  if (m) return m[1];
  const m2 = String(name).match(/(20\d{2})(\d{2})(\d{2})/);
  if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
  try {
    return fs.statSync(dirPath).mtime.toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

function extractReadmeSummary(readmePath) {
  try {
    if (!readmePath || !fs.existsSync(readmePath)) return '';
    const text = fs.readFileSync(readmePath, 'utf-8').slice(0, 2200);
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith('#') || line.startsWith('!') || line.startsWith('```') || line.startsWith('|') || line.startsWith('---') || line.startsWith('<')) continue;
      const cleaned = line
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`>]+/g, '')
        .trim();
      if (cleaned.length >= 6) return cleaned.slice(0, 140);
    }
  } catch {
    // 忽略读取失败
  }
  return '';
}

function inspectProjectDir(dirPath) {
  const info = {
    stack: '综合',
    entry_path: '',
    readme_path: '',
    has_git: 0,
    summary: '',
  };
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return info;
  }
  const names = new Set(entries.map((e) => e.name));
  const lowNames = new Map(entries.map((e) => [e.name.toLowerCase(), e.name]));

  if (names.has('.git')) info.has_git = 1;

  for (const candidate of ['readme.md', 'readme_zh.md', 'codex_handoff.md']) {
    if (lowNames.has(candidate)) {
      info.readme_path = path.join(dirPath, lowNames.get(candidate));
      break;
    }
  }
  if (info.readme_path) info.summary = extractReadmeSummary(info.readme_path);

  // 入口探测
  const batEntry = entries.find((e) => e.isFile() && /\.bat$/i.test(e.name) && /启动|start|run/i.test(e.name));
  if (batEntry) info.entry_path = path.join(dirPath, batEntry.name);
  else if (names.has('index.html')) info.entry_path = path.join(dirPath, 'index.html');
  else if (names.has('dist') && fs.existsSync(path.join(dirPath, 'dist', 'index.html'))) {
    info.entry_path = path.join(dirPath, 'dist', 'index.html');
  }

  // 技术栈识别
  const tags = [];
  if (names.has('project.config.json') || names.has('app.json')) tags.push('微信小程序');
  if (names.has('build.gradle') || names.has('build.gradle.kts') || names.has('AndroidManifest.xml') || /安卓|android/i.test(dirPath)) {
    tags.push('Android');
  }
  if (names.has('package.json')) {
    try {
      const pkgText = fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8');
      if (/three/i.test(pkgText)) tags.push('Three.js');
      else if (/react|vue|vite|next/i.test(pkgText)) tags.push('Web');
      else tags.push('Node.js');
    } catch {
      tags.push('Node.js');
    }
  } else if (names.has('index.html')) {
    tags.push('Web');
  }
  if (entries.some((e) => /\.py$/i.test(e.name)) || names.has('requirements.txt') || names.has('pyproject.toml')) {
    tags.push('Python');
  }
  if (entries.some((e) => /\.(prproj|mp4|mov|srt)$/i.test(e.name)) || /视频|耳返|宣传片|定风波|动画/i.test(dirPath)) {
    tags.push('视频工程');
  }
  if (entries.some((e) => /\.(pptx|docx|pdf)$/i.test(e.name)) || /PPT|答辩/i.test(dirPath)) {
    tags.push('文档/PPT');
  }
  if (entries.some((e) => /\.(schdoc|pcbdoc|prjpcb)$/i.test(e.name)) || /amplifier|telephone|pickup/i.test(dirPath)) {
    tags.push('硬件/PCB');
  }
  if (/3D|blender|建模|webgl|光追/i.test(dirPath) && !tags.includes('Three.js')) {
    tags.push('3D/视觉');
  }
  info.stack = tags.length ? tags.slice(0, 2).join(' / ') : '综合';
  return info;
}

function resolveProjectAbsPath(rawPath, projectsRoot) {
  const cleaned = cleanMdCode(rawPath);
  if (!cleaned) return '';
  const main = cleaned.split(/[（(]/)[0].trim();
  if (/^[A-Za-z]:\\/.test(main)) return main;
  return projectsRoot ? path.join(projectsRoot, main) : main;
}

export function scanOverviewMarkdown(db, cfg) {
  const overviewPath = cfg.overviewMdPath;
  if (!overviewPath || !fs.existsSync(overviewPath)) return { scanned: 0, found: false };
  const projectsRoot = path.dirname(overviewPath);
  const text = fs.readFileSync(overviewPath, 'utf-8');
  const lines = text.split(/\r?\n/);
  const now = new Date().toISOString();
  let count = 0;

  const stmt = db.prepare(
    `INSERT INTO projects (external_key, date, name, category, status, project_path, deliverable_path, summary, source, origin, stack, entry_path, readme_path, has_git, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'overview', 'Antigravity', ?, ?, ?, ?, ?)
     ON CONFLICT(external_key) DO UPDATE SET
       date = excluded.date,
       name = excluded.name,
       category = excluded.category,
       status = excluded.status,
       project_path = excluded.project_path,
       deliverable_path = excluded.deliverable_path,
       summary = excluded.summary,
       origin = excluded.origin,
       stack = excluded.stack,
       entry_path = excluded.entry_path,
       readme_path = excluded.readme_path,
       has_git = excluded.has_git,
       updated_at = excluded.updated_at`
  );

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed.split('|').slice(1, -1).map((c) => c.trim());
    if (cols.length < 7 || !/^\d{4}-\d{2}-\d{2}$/.test(cols[0])) continue;

    const [date, name, category, status, rawProjPath, rawDelPath, summary] = cols;
    const projPath = resolveProjectAbsPath(rawProjPath, projectsRoot);
    const delFirst = cleanMdCode(rawDelPath.split('/')[0]);
    const delPath = delFirst ? resolveProjectAbsPath(delFirst, projectsRoot) : '';
    const meta = fs.existsSync(projPath) && fs.statSync(projPath).isDirectory()
      ? inspectProjectDir(projPath)
      : { stack: '综合', entry_path: '', readme_path: '', has_git: 0 };

    const key = path.normalize(projPath).toLowerCase();
    stmt.run(key, date, name, category, status, projPath, delPath, summary, meta.stack, meta.entry_path, meta.readme_path, meta.has_git, now);
    count += 1;
  }

  return { scanned: count, found: true };
}

export function scanAllProjectRoots(db, cfg) {
  const roots = cfg.scanRoots || [];
  if (!roots.length) return { discovered: 0, roots: 0 };
  const now = new Date().toISOString();

  // 记录已由 项目总览.md 写入的路径，避免重复或覆盖手写简介
  const overviewRows = db.prepare("SELECT external_key, project_path, summary FROM projects WHERE source = 'overview'").all();
  const overviewByPath = new Map(overviewRows.map((r) => [path.normalize(r.project_path).toLowerCase(), r]));

  const stmt = db.prepare(
    `INSERT INTO projects (external_key, date, name, category, status, project_path, deliverable_path, summary, source, origin, stack, entry_path, readme_path, has_git, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '', ?, 'auto-scan', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(external_key) DO UPDATE SET
       date = CASE WHEN excluded.date != '' THEN excluded.date ELSE projects.date END,
       stack = excluded.stack,
       entry_path = excluded.entry_path,
       readme_path = excluded.readme_path,
       has_git = excluded.has_git,
       summary = CASE WHEN projects.source = 'overview' THEN projects.summary WHEN excluded.summary != '' THEN excluded.summary ELSE projects.summary END,
       updated_at = excluded.updated_at`
  );

  let discovered = 0;

  const registerDir = (dirPath, origin, category) => {
    const norm = path.normalize(dirPath).toLowerCase();
    if (overviewByPath.has(norm)) return; // 已在总览台账中精确记录
    const dirName = path.basename(dirPath);
    const meta = inspectProjectDir(dirPath);
    const date = extractDateFromName(dirName, dirPath);
    const status = meta.has_git ? '本地 Git 工程' : meta.entry_path ? '可启动 / 预览' : '本地归档';
    const cleanName = dirName.replace(/^20\d{2}-\d{2}-\d{2}[_-]/, '');
    stmt.run(
      norm,
      date,
      cleanName || dirName,
      category,
      status,
      dirPath,
      meta.summary || `${origin} 目录下自动发现的 ${meta.stack} 工程`,
      origin,
      meta.stack,
      meta.entry_path,
      meta.readme_path,
      meta.has_git,
      now
    );
    discovered += 1;
  };

  for (const rootCfg of roots) {
    const rootPath = rootCfg?.path;
    const origin = rootCfg?.origin || '本地工程';
    const mode = rootCfg?.mode || 'mixed';
    if (!rootPath || !fs.existsSync(rootPath)) continue;

    let topEntries = [];
    try {
      topEntries = fs.readdirSync(rootPath, { withFileTypes: true }).filter((d) => d.isDirectory() && !isIgnoredDir(d.name));
    } catch {
      continue;
    }

    for (const entry of topEntries) {
      const full = path.join(rootPath, entry.name);
      const isCategoryBucket = mode === 'categorized' || (mode === 'mixed' && /^\d{2}-/.test(entry.name));

      if (isCategoryBucket) {
        let subDirs = [];
        try {
          subDirs = fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isDirectory() && !isIgnoredDir(d.name));
        } catch {
          continue;
        }
        for (const sub of subDirs) {
          registerDir(path.join(full, sub.name), origin, entry.name);
        }
      } else {
        registerDir(full, origin, `${origin} 工作区`);
      }
    }
  }

  return { discovered, roots: roots.length };
}

export function scanDeliverables(db, cfg) {
  const deliverablesRoot = cfg.deliverablesRoot;
  if (!deliverablesRoot || !fs.existsSync(deliverablesRoot)) return { scanned: 0, found: false };
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO deliverables (full_path, name, category, size_bytes, modified_at, ext)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(full_path) DO UPDATE SET
       name = excluded.name,
       category = excluded.category,
       size_bytes = excluded.size_bytes,
       modified_at = excluded.modified_at,
       ext = excluded.ext`
  );
  let count = 0;
  const subdirs = fs.readdirSync(deliverablesRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const sub of subdirs) {
    const catDir = path.join(deliverablesRoot, sub.name);
    for (const entry of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(catDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        stmt.run(fullPath, entry.name, sub.name, stat.size, stat.mtime.toISOString(), path.extname(entry.name).toLowerCase());
        count += 1;
      } catch { /* ignore */ }
    }
  }
  setSyncMeta(db, 'deliverables_scanned_at', now);
  return { scanned: count, found: true };
}

const CATEGORY_MAP = {
  media: '视频与影音',
  learn: '学习调研',
  office: '办公与云盘',
  compute: '开发与算力',
  perks: '账号权益',
};

const QUOTA_URL_MAP = {
  'flow-video': 'https://flow.google',
  'flow-music': 'https://flowmusic.google',
  'colab-gpu': 'https://colab.research.google.com',
  'check-benefits': 'https://one.google.com/benefits',
};

export function scanGeminiHub(db, cfg) {
  const hubPath = cfg.geminiHubPath;
  if (!hubPath || !fs.existsSync(hubPath)) return { cards: 0, quotas: 0, prompts: 0, found: false };
  const html = fs.readFileSync(hubPath, 'utf-8');
  const now = new Date().toISOString();

  const quotaStmt = db.prepare(
    `INSERT INTO quota_items (item_key, title, hint, target_url, sort_order)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_key) DO UPDATE SET
       title = excluded.title,
       hint = excluded.hint,
       target_url = excluded.target_url,
       sort_order = excluded.sort_order`
  );
  let quotas = 0;
  const checkRe = /<label\s+class="check-item"\s+data-key="([^"]+)"[\s\S]*?<span\s+class="check-label">([\s\S]*?)<span\s+class="check-hint">([\s\S]*?)<\/span>/g;
  let cm;
  while ((cm = checkRe.exec(html)) !== null) {
    quotaStmt.run(cm[1].trim(), stripHtmlTags(cm[2]), stripHtmlTags(cm[3]), QUOTA_URL_MAP[cm[1].trim()] || '', quotas + 1);
    quotas += 1;
  }

  const bmStmt = db.prepare(
    `INSERT INTO bookmarks (url, title, description, category, prompt, badge, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'gemini-hub', ?)
     ON CONFLICT(url) DO UPDATE SET
       title = excluded.title,
       description = excluded.description,
       category = excluded.category,
       prompt = excluded.prompt,
       badge = excluded.badge,
       updated_at = excluded.updated_at`
  );
  let cards = 0;
  const cardRe = /<article\s+class="card"\s+data-category="([^"]+)">([\s\S]*?)<\/article>/g;
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const body = m[2];
    const titleMatch = body.match(/<h2\s+class="card-title">([\s\S]*?)<\/h2>/);
    const descMatch = body.match(/<p\s+class="card-desc">([\s\S]*?)<\/p>/);
    const urlMatch = body.match(/<a\s+class="btn btn-primary"\s+href="([^"]+)"/);
    const promptMatch = body.match(/data-prompt="([^"]+)"/);
    const badgeMatch = body.match(/<span\s+class="tag[^"]*">([\s\S]*?)<\/span>/);
    if (!urlMatch || !titleMatch) continue;
    bmStmt.run(
      urlMatch[1].trim(),
      stripHtmlTags(titleMatch[1]),
      descMatch ? stripHtmlTags(descMatch[1]) : '',
      CATEGORY_MAP[m[1]] || m[1],
      promptMatch ? stripHtmlTags(promptMatch[1]) : '',
      badgeMatch ? stripHtmlTags(badgeMatch[1]) : '',
      now
    );
    cards += 1;
  }

  const promptStmt = db.prepare(
    `INSERT INTO prompts (title, description, prompt, source, updated_at)
     VALUES (?, ?, ?, 'gemini-hub', ?)
     ON CONFLICT(title) DO UPDATE SET
       description = excluded.description,
       prompt = excluded.prompt,
       updated_at = excluded.updated_at`
  );
  let prompts = 0;
  const promptCardRe = /<button\s+class="prompt-card copy-btn"\s+data-prompt="([^"]+)">([\s\S]*?)<\/button>/g;
  let pm;
  while ((pm = promptCardRe.exec(html)) !== null) {
    const inner = pm[2];
    const nameMatch = inner.match(/<div\s+class="prompt-name">([\s\S]*?)<\/div>/);
    const descMatch = inner.match(/<div\s+class="prompt-text">([\s\S]*?)<\/div>/);
    if (!nameMatch) continue;
    promptStmt.run(stripHtmlTags(nameMatch[1]), descMatch ? stripHtmlTags(descMatch[1]) : '', stripHtmlTags(pm[1]), now);
    prompts += 1;
  }

  return { cards, quotas, prompts, found: true };
}

export function scanBookmarksHtml(db, cfg) {
  const bmPath = cfg.geminiBookmarksPath;
  if (!bmPath || !fs.existsSync(bmPath)) return { added: 0, found: false };
  const html = fs.readFileSync(bmPath, 'utf-8');
  const now = new Date().toISOString();
  const existing = new Set(db.prepare('SELECT url FROM bookmarks').all().map((r) => r.url));
  const stmt = db.prepare(
    `INSERT INTO bookmarks (url, title, description, category, prompt, badge, source, updated_at)
     VALUES (?, ?, '', '浏览器书签', '', '', 'bookmarks-html', ?)`
  );
  let added = 0;
  const linkRe = /<A\s+HREF="([^"]+)"[^>]*>([\s\S]*?)<\/A>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const url = m[1].trim();
    if (!/^https?:\/\//i.test(url) || existing.has(url)) continue;
    const title = stripHtmlTags(m[2]);
    if (!title) continue;
    stmt.run(url, title, now);
    existing.add(url);
    added += 1;
  }
  return { added, found: true };
}

export function syncAll(db) {
  const cfg = loadLocalConfig();
  // 清理旧版用 "YYYY-MM-DD::名称" 作为 key 的记录，避免与规范化路径 key 重复
  try {
    db.prepare("DELETE FROM projects WHERE external_key LIKE '%::%'").run();
  } catch { /* ignore */ }

  const overview = scanOverviewMarkdown(db, cfg);
  const autoProjects = scanAllProjectRoots(db, cfg);
  const deliverables = scanDeliverables(db, cfg);
  const hub = scanGeminiHub(db, cfg);
  const bookmarks = scanBookmarksHtml(db, cfg);
  const obsidian = scanObsidianVaultToDb(db, cfg);
  const syncedAt = new Date().toISOString();
  setSyncMeta(db, 'last_sync_at', syncedAt);
  setSyncMeta(db, 'watch_roots_count', String((cfg.scanRoots || []).length));
  setSyncMeta(db, 'obsidian_vault_name', obsidian.found ? obsidian.vaultName : '');
  setSyncMeta(db, 'obsidian_notes_count', String(obsidian.scanned || 0));
  return {
    syncedAt,
    overview,
    autoProjects,
    deliverables,
    hub,
    bookmarks,
    obsidian,
  };
}
