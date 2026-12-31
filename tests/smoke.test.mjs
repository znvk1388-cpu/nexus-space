import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PROJECT_ROOT } from '../lib/config.mjs';

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-test-'));
  const scanRoot = path.join(dir, 'projects');
  const projA = path.join(scanRoot, '01-网页与应用', '2026-12-25_演示Web项目');
  fs.mkdirSync(projA, { recursive: true });
  fs.writeFileSync(path.join(projA, 'README.md'), '# 演示 Web 项目\n\n这是一个用于验证自动发现能力的演示项目。\n', 'utf-8');
  fs.writeFileSync(path.join(projA, 'package.json'), JSON.stringify({ name: 'demo-web', dependencies: { three: '^0.170.0' } }), 'utf-8');
  fs.mkdirSync(path.join(projA, '.git'), { recursive: true });

  const projB = path.join(scanRoot, '02-视频与剪辑', '2026-12-20_演示短片');
  fs.mkdirSync(projB, { recursive: true });
  fs.writeFileSync(path.join(projB, 'demo.mp4'), 'stub');

  const projC = path.join(scanRoot, '01-网页与应用', '2026-12-22_演示Web项目-v1');
  fs.mkdirSync(projC, { recursive: true });
  fs.writeFileSync(path.join(projC, 'index.html'), '<html></html>');

  // 临时 Obsidian 测试 Vault（含 raw 只读禁区与维护日志）
  const vaultRoot = path.join(dir, 'MockVault');
  fs.mkdirSync(path.join(vaultRoot, '01-收集箱'), { recursive: true });
  fs.mkdirSync(path.join(vaultRoot, '02-原始资料', 'raw'), { recursive: true });
  fs.mkdirSync(path.join(vaultRoot, '03-知识页'), { recursive: true });
  fs.mkdirSync(path.join(vaultRoot, '99-系统'), { recursive: true });
  fs.writeFileSync(path.join(vaultRoot, '02-原始资料', 'raw', '绝密原始资料.md'), '# 只读禁区', 'utf-8');
  fs.writeFileSync(path.join(vaultRoot, '03-知识页', '知识索引.md'), '---\ntags: [索引]\nstatus: 活跃\n---\n\n# 知识索引\n关联 [[测试知识页]]。\n', 'utf-8');
  fs.writeFileSync(path.join(vaultRoot, '03-知识页', '测试知识页.md'), '---\ntags: [WebGL2]\n---\n\n# 测试知识页\n光追笔记内容。\n', 'utf-8');
  fs.writeFileSync(path.join(vaultRoot, '99-系统', 'log.md'), '# log\n', 'utf-8');

  fs.writeFileSync(
    path.join(dir, 'config.local.json'),
    JSON.stringify({
      scanRoots: [{ path: scanRoot, origin: 'Antigravity', mode: 'categorized' }],
      obsidianVaultPath: vaultRoot,
      obsidianVaultName: 'MockVault',
      allowedOpenRoots: [scanRoot, vaultRoot],
    }),
    'utf-8'
  );
  return { dir, scanRoot, vaultRoot, dbPath: path.join(dir, 'nexus.db') };
}

test('HTTP API 完整读写、自动全盘扫描与 README 预览', async () => {
  const { dir, vaultRoot, dbPath } = makeTempWorkspace();
  process.env.NEXUS_DATA_DIR = dir;
  const { createNexusServer } = await import(`../server.mjs?t=${Date.now()}`);
  const { server, db } = createNexusServer({ dbPath });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const homeRes = await fetch(`${base}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /\.\/styles\.css/);
    assert.match(homeHtml, /\.\/app\.js/);

    const ov = await (await fetch(`${base}/api/overview`)).json();
    assert.equal(ov.counts.projects, 3);
    assert.equal(ov.counts.families, 2); // 演示Web项目两版自动合并
    assert.equal(ov.counts.vaultNotes, 2); // 仅索引 03-知识页，跳过 raw/
    assert.ok(ov.counts.notes >= 4);

    // 验证 Obsidian 只读索引跳过了 02-原始资料/raw/
    const obsNotes = (await (await fetch(`${base}/api/obsidian/notes`)).json()).notes;
    assert.ok(!obsNotes.some((n) => n.rel_path.includes('raw')));
    assert.ok(obsNotes.some((n) => n.obsidian_uri.startsWith('obsidian://open?vault=MockVault')));

    // 验证投递收集箱 + 自动追加 99-系统/log.md
    const capRes = await fetch(`${base}/api/obsidian/inbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '测试速记', content: '测试写入收集箱', source: '单测' }),
    });
    assert.equal(capRes.status, 201);
    const logText = fs.readFileSync(path.join(vaultRoot, '99-系统', 'log.md'), 'utf-8');
    assert.match(logText, /测试速记/);

    // 验证 Notion 单向总表导出
    const digest = await (await fetch(`${base}/api/export/notion-digest`)).json();
    assert.match(digest.markdown, /重点项目系列总表/);
    assert.equal(digest.familyCount, 2);

    const projs = (await (await fetch(`${base}/api/projects`)).json()).projects;
    const webProj = projs.find((p) => p.name.includes('演示Web项目'));
    assert.ok(webProj);
    assert.equal(webProj.stack, 'Three.js');
    assert.equal(webProj.has_git, true);
    assert.match(webProj.summary, /自动发现能力/);

    const readme = await (await fetch(`${base}/api/projects/${webProj.id}/readme`)).json();
    assert.match(readme.content, /演示 Web 项目/);

    const createRes = await fetch(`${base}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '测试光学参数记录',
        category: '图形学',
        tags: ['测试', '焦散'],
        content: '焦散强度 0.48，参考 [[星枢使用指南]]。',
      }),
    });
    assert.equal(createRes.status, 201);
    const { note: created } = await createRes.json();
    assert.deepEqual(created.links, ['星枢使用指南']);

    const guide = await (await fetch(`${base}/api/notes/${encodeURIComponent('星枢使用指南')}`)).json();
    assert.ok(guide.note.backlinks.some((b) => b.title === '测试光学参数记录'));

    const graph = await (await fetch(`${base}/api/graph`)).json();
    assert.ok(graph.nodes.some((n) => n.kind === 'project' && n.origin === 'Antigravity'));
    assert.ok(graph.edges.some((e) => e.kind === 'wikilink'));

    const mcpCfg = await (await fetch(`${base}/api/mcp-config`)).json();
    assert.equal(mcpCfg.tools.length, 11);

    const badOpen = await fetch(`${base}/api/open-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'C:\\Windows\\System32\\cmd.exe' }),
    });
    assert.equal(badOpen.status, 400);
  } finally {
    db.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP Server stdio JSON-RPC 2.0 握手与工具调用', async () => {
  const { dir } = makeTempWorkspace();
  const child = spawn('node', ['--no-warnings', path.join(PROJECT_ROOT, 'mcp-server.mjs')], {
    env: { ...process.env, NEXUS_DATA_DIR: dir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf-8');
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nexus_list_projects', arguments: {} } });
  send({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'nexus_create_note',
      arguments: { title: 'MCP 写入测试', content: '来自 MCP，关联 [[星枢使用指南]]', tags: ['mcp'] },
    },
  });
  send({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'nexus://overview' } });

  const deadline = Date.now() + 5000;
  while (responses.length < 5 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 40));
  }

  child.stdin.end();
  await new Promise((resolve) => child.once('exit', resolve));
  fs.rmSync(dir, { recursive: true, force: true });

  const byId = new Map(responses.map((r) => [r.id, r]));
  assert.equal(byId.get(1)?.result?.serverInfo?.name, 'nexus-space');
  assert.equal(byId.get(2)?.result?.tools?.length, 11);
  assert.equal(byId.get(3)?.result?.isError, false);
  const projects = JSON.parse(byId.get(3).result.content[0].text);
  assert.equal(projects.length, 3);
  assert.equal(byId.get(4)?.result?.isError, false);
  const createdNote = JSON.parse(byId.get(4).result.content[0].text);
  assert.deepEqual(createdNote.links, ['星枢使用指南']);
  const overview = JSON.parse(byId.get(5).result.contents[0].text);
  assert.ok(overview.notes >= 5);
});
