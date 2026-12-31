import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.NEXUS_DATA_DIR
  ? path.resolve(process.env.NEXUS_DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');
export const DB_PATH = path.join(DATA_DIR, 'nexus.db');
export const NOTES_MIRROR_DIR = path.join(DATA_DIR, 'notes');
export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
export const LOCAL_CONFIG_PATH = path.join(DATA_DIR, 'config.local.json');

export const HOST = '127.0.0.1';
export const PORT = Number(process.env.NEXUS_PORT || 3721);

const DEFAULT_LOCAL_CONFIG = {
  scanRoots: [],
  overviewMdPath: '',
  deliverablesRoot: '',
  geminiHubPath: '',
  geminiBookmarksPath: '',
  obsidianVaultPath: '',
  obsidianVaultName: '',
  familyAliases: {},
  allowedOpenRoots: [],
};

export function loadLocalConfig() {
  const cfgPath = process.env.NEXUS_DATA_DIR
    ? path.join(path.resolve(process.env.NEXUS_DATA_DIR), 'config.local.json')
    : LOCAL_CONFIG_PATH;
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      return {
        ...DEFAULT_LOCAL_CONFIG,
        ...parsed,
        scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots : [],
        allowedOpenRoots: Array.isArray(parsed.allowedOpenRoots) ? parsed.allowedOpenRoots : [],
        familyAliases: parsed.familyAliases && typeof parsed.familyAliases === 'object' ? parsed.familyAliases : {},
      };
    }
  } catch {
    // 配置损坏时回退为空默认配置
  }
  return { ...DEFAULT_LOCAL_CONFIG };
}

export function saveLocalConfig(nextCfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const merged = {
    ...loadLocalConfig(),
    ...nextCfg,
  };
  fs.writeFileSync(LOCAL_CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf-8');
  return merged;
}

export function getAllowedOpenRoots() {
  const cfg = loadLocalConfig();
  const set = new Set([PROJECT_ROOT]);
  for (const r of cfg.allowedOpenRoots || []) if (r) set.add(r);
  for (const sr of cfg.scanRoots || []) if (sr?.path) set.add(sr.path);
  if (cfg.obsidianVaultPath) set.add(cfg.obsidianVaultPath);
  return Array.from(set);
}

export function getMonthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
