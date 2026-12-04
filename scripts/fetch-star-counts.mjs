#!/usr/bin/env node
/**
 * 生成 data/star-counts.json：页面加载时由 assets/js/star-counts.js 读取。
 *
 * GitHub Actions 定时运行，使用仓库自带的 GITHUB_TOKEN（不占用访客的
 * API 配额），因此即使访客 IP 被 GitHub 限流，页面上的 Star 数仍会自动更新。
 *
 * 目标仓库来自：
 *   - index.html 中所有 data-repo="owner/name"
 *   - data/starred.json 的 items[].repo（包括隐藏条目）
 *
 * 更新策略：
 *   - 本人仓库有变化：立即写入（工作流每 15 分钟运行一次）
 *   - 仅他人仓库变化：最多每 6 小时写入一次，避免频繁提交
 *   - FORCE_UPDATE=1：忽略上述限制（push / 手动触发时使用）
 *
 * 本地运行：
 *   node scripts/fetch-star-counts.mjs
 *   GITHUB_TOKEN=... node scripts/fetch-star-counts.mjs
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const indexPath = join(root, 'index.html');
const starredPath = join(root, 'data/starred.json');
const outputPath = join(root, 'data/star-counts.json');

const USER = 'lvsir18';
const OWNER_PREFIX = USER.toLowerCase() + '/';
const TOKEN = process.env.GITHUB_TOKEN || '';
const FORCE = process.env.FORCE_UPDATE === '1';
const OTHERS_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function readTargets() {
  const targets = new Set();
  const html = readFileSync(indexPath, 'utf8');

  for (const match of html.matchAll(/data-repo="([^"]+)"/g)) {
    const repo = match[1].trim().toLowerCase();
    if (REPO_RE.test(repo)) targets.add(repo);
  }

  const config = JSON.parse(readFileSync(starredPath, 'utf8'));
  for (const item of config.items || []) {
    if (!item || typeof item.repo !== 'string') continue;
    const repo = item.repo.trim().toLowerCase();
    if (REPO_RE.test(repo)) targets.add(repo);
  }

  return [...targets].sort();
}

async function api(path) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'lvsir18-site-star-counts',
  };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;

  const res = await fetch(`https://api.github.com${path}`, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function fetchAll(path) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const joiner = path.includes('?') ? '&' : '?';
    const list = await api(`${path}${joiner}per_page=100&page=${page}`);
    if (!Array.isArray(list)) break;
    all.push(...list);
    if (list.length < 100) break;
  }
  return all;
}

function collectTargets(list, targetSet, found) {
  for (const repo of list) {
    if (!repo || typeof repo.full_name !== 'string') continue;
    if (typeof repo.stargazers_count !== 'number') continue;
    const key = repo.full_name.toLowerCase();
    if (targetSet.has(key)) found.set(key, repo.stargazers_count);
  }
}

async function main() {
  const targets = readTargets();
  const targetSet = new Set(targets);
  if (!targets.length) {
    console.log('fetch-star-counts: 没有找到需要更新的仓库');
    return;
  }

  const found = new Map();
  let fetched = false;

  const [ownRepos, starred] = await Promise.all([
    fetchAll(`/users/${USER}/repos?sort=updated`).catch((error) => {
      console.warn(`fetch-star-counts: 读取本人仓库失败：${error.message}`);
      return null;
    }),
    fetchAll(`/users/${USER}/starred`).catch((error) => {
      console.warn(`fetch-star-counts: 读取 Star 列表失败：${error.message}`);
      return null;
    }),
  ]);

  if (ownRepos) {
    fetched = true;
    collectTargets(ownRepos, targetSet, found);
  }
  if (starred) {
    fetched = true;
    collectTargets(starred, targetSet, found);
  }

  // 某些目标可能既不在本人仓库前 100 个，也不在当前 Star 列表里，
  // 例如已取消 Star 但想继续展示的项目：逐个查询。
  for (const key of targets) {
    if (found.has(key)) continue;
    try {
      const repo = await api(`/repos/${key}`);
      if (repo && typeof repo.stargazers_count === 'number') {
        found.set(key, repo.stargazers_count);
      }
    } catch (error) {
      console.warn(`fetch-star-counts: 读取 ${key} 失败：${error.message}`);
    }
  }

  if (!fetched && !found.size) {
    throw new Error('所有 GitHub API 请求都失败了，保留现有数据');
  }

  let previous = {};
  if (existsSync(outputPath)) {
    try {
      previous = JSON.parse(readFileSync(outputPath, 'utf8'));
    } catch (error) {
      console.warn(`fetch-star-counts: 无法解析现有 ${outputPath}：${error.message}`);
    }
  }
  const previousCounts =
    previous && previous.counts && typeof previous.counts === 'object' ? previous.counts : {};

  const next = {};
  for (const key of targets) {
    if (found.has(key)) next[key] = found.get(key);
    else if (typeof previousCounts[key] === 'number') next[key] = previousCounts[key];
  }

  if (!Object.keys(next).length) {
    throw new Error('没有取得任何 Star 数，保留现有数据');
  }

  const sorted = {};
  for (const key of Object.keys(next).sort()) sorted[key] = next[key];

  const changed =
    Object.keys(sorted).some((key) => sorted[key] !== previousCounts[key]) ||
    Object.keys(previousCounts).some((key) => !(key in sorted));
  if (!changed) {
    console.log('fetch-star-counts: Star 数没有变化');
    return;
  }

  const ownChanged = Object.keys(sorted).some(
    (key) => key.startsWith(OWNER_PREFIX) && sorted[key] !== previousCounts[key]
  );
  const hasNewTarget = Object.keys(sorted).some((key) => !(key in previousCounts));
  const lastUpdated = Date.parse(previous.updatedAt || '') || 0;
  const due = Date.now() - lastUpdated >= OTHERS_INTERVAL_MS;

  if (!FORCE && !ownChanged && !hasNewTarget && !due) {
    console.log('fetch-star-counts: 只有他人仓库变化，等下一个写入窗口');
    return;
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    counts: sorted,
  };
  writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`);

  const changedCount = Object.keys(sorted).filter(
    (key) => sorted[key] !== previousCounts[key]
  ).length;
  const source = TOKEN ? 'authenticated' : 'anonymous';
  console.log(
    `fetch-star-counts: 已更新 ${changedCount} 个计数（${Object.keys(sorted).length} 个仓库，${source} API）`
  );
}

main().catch((error) => {
  console.error(`fetch-star-counts: ${error.message}`);
  process.exit(1);
});
