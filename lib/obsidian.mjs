import fs from 'node:fs';
import path from 'node:path';
import { extractWikilinks, parseTags } from './db.mjs';

// 严格跳过 02-原始资料/raw/（AGENTS.md 铁律：只读且不纳入图谱噪声）
const VAULT_SCAN_FOLDERS = ['01-收集箱', '03-知识页', '04-日记', '05-周报', '06-项目'];
const SKIP_FILES = new Set(['收集箱说明.md', '日记说明.md', '周报说明.md', '项目说明.md']);

function safeFileName(str) {
  return String(str || '随手记')
    .replace(/[\\/:*?"<>|\r\n]+/g, '-')
    .trim()
    .slice(0, 48) || '随手记';
}

export function buildObsidianUri(vaultName, relPath) {
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/\.md$/i, '');
  if (!vaultName || !cleanRel) return '';
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(cleanRel)}`;
}

export function parseFrontmatter(raw) {
  const text = String(raw || '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const val = kv[2].trim();
    if (key === 'tags') {
      const inner = val.replace(/^\[|\]$/g, '');
      meta.tags = parseTags(inner);
    } else {
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: text.slice(m[0].length) };
}

function buildExcerpt(body) {
  const cleaned = String(body || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/\[\[([^[\]|#]+)(?:[|#]([^[\]]*))?\]\]/g, (_, t, l) => (l || t).trim())
    .replace(/[*_`>~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 160);
}

export function scanObsidianVaultToDb(db, cfg) {
  const vaultPath = cfg.obsidianVaultPath;
  if (!vaultPath || !fs.existsSync(vaultPath)) return { scanned: 0, found: false };
  const vaultName = cfg.obsidianVaultName || path.basename(vaultPath);
  const now = new Date().toISOString();
  const seenPaths = new Set();

  const stmt = db.prepare(`
    INSERT INTO vault_notes (rel_path, title, folder, tags_json, links_json, status, excerpt, full_path, obsidian_uri, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(rel_path) DO UPDATE SET
      title = excluded.title,
      folder = excluded.folder,
      tags_json = excluded.tags_json,
      links_json = excluded.links_json,
      status = excluded.status,
      excerpt = excluded.excerpt,
      full_path = excluded.full_path,
      obsidian_uri = excluded.obsidian_uri,
      updated_at = excluded.updated_at
  `);

  const ingestFile = (absPath, folderLabel) => {
    const base = path.basename(absPath);
    if (!base.toLowerCase().endsWith('.md') || SKIP_FILES.has(base)) return;
    const relPath = path.relative(vaultPath, absPath).replace(/\\/g, '/');
    // 双重保险：绝不触碰 02-原始资料/raw/
    if (/^02-原始资料\/raw(\/|$)/i.test(relPath)) return;
    try {
      const raw = fs.readFileSync(absPath, 'utf-8');
      const stat = fs.statSync(absPath);
      const { meta, body } = parseFrontmatter(raw);
      const title = base.replace(/\.md$/i, '');
      const links = extractWikilinks(body);
      const tags = Array.isArray(meta.tags) ? meta.tags : [];
      const status = String(meta.status || '').trim();
      const excerpt = buildExcerpt(body);
      const uri = buildObsidianUri(vaultName, relPath);
      stmt.run(relPath, title, folderLabel, JSON.stringify(tags), JSON.stringify(links), status, excerpt, absPath, uri, stat.mtime.toISOString());
      seenPaths.add(relPath);
    } catch {
      // 忽略偶发读写锁
    }
  };

  // 扫描首页
  const homePath = path.join(vaultPath, '00-首页.md');
  if (fs.existsSync(homePath)) ingestFile(homePath, '首页');

  // 递归扫描允许的文件夹
  const walk = (dir, label) => {
    if (!fs.existsSync(dir)) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, label);
      else if (e.isFile()) ingestFile(full, label);
    }
  };

  for (const folder of VAULT_SCAN_FOLDERS) {
    walk(path.join(vaultPath, folder), folder);
  }

  // 清理库中已删除的文件索引
  const existing = db.prepare('SELECT rel_path FROM vault_notes').all();
  const delStmt = db.prepare('DELETE FROM vault_notes WHERE rel_path = ?');
  for (const row of existing) {
    if (!seenPaths.has(row.rel_path)) delStmt.run(row.rel_path);
  }

  return { scanned: seenPaths.size, found: true, vaultName, syncedAt: now };
}

export function readVaultNoteContent(cfg, relPath) {
  const vaultPath = cfg.obsidianVaultPath;
  if (!vaultPath) throw new Error('尚未配置 Obsidian Vault 路径');
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || !cleanRel.toLowerCase().endsWith('.md')) {
    throw new Error('非法的笔记相对路径');
  }
  const abs = path.resolve(vaultPath, cleanRel);
  const rootLow = path.resolve(vaultPath).toLowerCase() + path.sep;
  if (!abs.toLowerCase().startsWith(rootLow)) throw new Error('路径越界，已拒绝');
  if (!fs.existsSync(abs)) throw new Error('笔记文件不存在');
  const raw = fs.readFileSync(abs, 'utf-8');
  const { meta, body } = parseFrontmatter(raw);
  const vaultName = cfg.obsidianVaultName || path.basename(vaultPath);
  return {
    rel_path: cleanRel,
    title: path.basename(abs, '.md'),
    meta,
    content: body,
    obsidian_uri: buildObsidianUri(vaultName, cleanRel),
  };
}

/**
 * 遵守 Obsidian Vault / AGENTS.md 铁律：
 * 1) 只往 01-收集箱/ 写入新文件，绝不碰 02-原始资料/raw/
 * 2) 不覆盖已有同名文件
 * 3) 追加一行记录到 99-系统/log.md
 */
export function captureToObsidianInbox(cfg, { title, content, source = '星枢速记', tags = [], actor = 'Antigravity' }) {
  const vaultPath = cfg.obsidianVaultPath;
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    throw new Error('尚未配置或找不到 Obsidian Vault 目录');
  }
  const cleanTitle = safeFileName(title || String(content || '').slice(0, 28) || '灵感速记');
  const cleanBody = String(content || '').trim();
  if (!cleanBody) throw new Error('速记内容不能为空');

  const inboxDir = path.join(vaultPath, '01-收集箱');
  fs.mkdirSync(inboxDir, { recursive: true });

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 8).replace(/:/g, '');

  let fileName = `${dateStr}-${cleanTitle}.md`;
  let absPath = path.join(inboxDir, fileName);
  if (fs.existsSync(absPath)) {
    fileName = `${dateStr}-${timeStr}-${cleanTitle}.md`;
    absPath = path.join(inboxDir, fileName);
  }

  const tagArr = Array.from(new Set(['收集箱', ...parseTags(tags)]));
  const md = [
    '---',
    `tags: [${tagArr.join(', ')}]`,
    `created: ${dateStr}`,
    'status: 待整理',
    `source: ${String(source).replace(/\r?\n/g, ' ')}`,
    '---',
    '',
    `# ${cleanTitle}`,
    '',
    cleanBody,
    '',
    `> 由 ${actor} 于 ${dateStr} 通过星枢写入收集箱（待按 AGENTS.md 整理入库）。`,
    '',
  ].join('\n');

  fs.writeFileSync(absPath, md, 'utf-8');

  const relPath = `01-收集箱/${fileName}`;
  const wikiRef = `[[01-收集箱/${fileName.replace(/\.md$/i, '')}|${cleanTitle}]]`;

  // 追加维护日志到 99-系统/log.md（只追加，不改旧记录）
  const logPath = path.join(vaultPath, '99-系统', 'log.md');
  let logged = false;
  if (fs.existsSync(logPath)) {
    const logLine = `\n${dateStr} | ${actor} | maintain 通过星枢写入收集箱速记「${cleanTitle}」（来源：${source}） | ${relPath}、99-系统/log.md`;
    fs.appendFileSync(logPath, logLine, 'utf-8');
    logged = true;
  }

  const vaultName = cfg.obsidianVaultName || path.basename(vaultPath);
  return {
    rel_path: relPath,
    title: cleanTitle,
    wiki_link: wikiRef,
    obsidian_uri: buildObsidianUri(vaultName, relPath),
    logged,
    created_at: now.toISOString(),
  };
}
