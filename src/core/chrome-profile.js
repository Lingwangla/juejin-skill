import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expandHome, ensureDir, fileExists, readJsonIfExists, writeJson } from "./fs.js";

// 发布专用 Profile：从当前 Chrome 复制登录态后，用调试端口启动该目录的 Chrome。
// Chrome 136+ 禁止在默认用户数据目录上开调试端口，因此只能用非默认目录。
export const PUBLISH_DIR_NAME = "Chrome-publish";
export const DEFAULT_DEBUG_PORT = 9222;

const DOMAINS = [
  { name: "zhihu", hosts: ["%zhihu.com"], loginCookies: ["z_c0"] },
  { name: "juejin", hosts: ["%juejin.cn"], loginCookies: ["sessionid", "sid_tt"] }
];

export function realChromeRoot() {
  const override = process.env.REAL_CHROME_PROFILE;
  if (override) {
    return expandHome(override);
  }
  const home = os.homedir();
  const candidates = {
    darwin: [path.join(home, "Library", "Application Support", "Google", "Chrome")],
    linux: [
      path.join(home, ".config", "google-chrome"),
      path.join(home, ".config", "chromium"),
      path.join(home, "snap", "chromium", "common", "chromium")
    ],
    win32: [path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Google", "Chrome", "User Data")]
  }[platformKey()] || [];
  return candidates[0] || null;
}

export function publishProfileDir() {
  const override = process.env.PUBLISH_CHROME_PROFILE || process.env.ZHIHU_CHROME_PROFILE;
  if (override) {
    return expandHome(override);
  }
  const home = os.homedir();
  const defaults = {
    darwin: path.join(home, "Library", "Application Support", "Google", PUBLISH_DIR_NAME),
    linux: path.join(home, ".config", "google-chrome-publish"),
    win32: path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Google", PUBLISH_DIR_NAME)
  }[platformKey()];
  return defaults || path.join(home, ".chrome-publish");
}

export function chromeBinary() {
  const override = process.env.CHROME_BIN;
  if (override && override.trim()) {
    return override;
  }
  const candidates = {
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    ],
    linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
    win32: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
    ]
  }[platformKey()] || [];
  return candidates[0] || null;
}

function platformKey() {
  const platform = process.platform;
  return ["darwin", "linux", "win32"].includes(platform) ? platform : "linux";
}

// Chrome 允许「个人资料」：Default / Profile 1 / ...。登录态可能落在任意一个，
// 所以按 Local State 记录的最近使用顺序遍历，某个站点取第一个真正含登录 cookie 的 Profile。
export function chromeProfileDirs(root) {
  const names = [];
  try {
    const data = JSON.parse(fsSync.readFileSync(path.join(root, "Local State"), "utf8"));
    const profile = data?.profile || {};
    if (typeof profile.last_used === "string" && profile.last_used) {
      names.push(profile.last_used);
    }
    const info = profile.info_cache || {};
    Object.entries(info)
      .filter(([, meta]) => meta && typeof meta === "object")
      .sort((a, b) => (Number(b[1].active_time) || 0) - (Number(a[1].active_time) || 0))
      .forEach(([name]) => names.push(name));
  } catch {
    // Local State 缺失或损坏时回退到目录扫描
  }
  if (names.length === 0) {
    names.push("Default");
  }

  const dirs = [];
  const push = (dir) => {
    if (!dirs.includes(dir) && fsSync.existsSync(path.join(dir, "Cookies"))) {
      dirs.push(dir);
    }
  };
  names.forEach((name) => push(path.join(root, name)));
  try {
    fsSync.readdirSync(root)
      .filter((name) => name.startsWith("Profile "))
      .sort()
      .forEach((name) => push(path.join(root, name)));
  } catch {
    // ignore
  }
  return dirs;
}

async function openDb(dbPath, { readOnly = false } = {}) {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(dbPath, { readOnly });
}

async function profileHasLogin(profileDir, hosts, loginCookies) {
  const dbPath = path.join(profileDir, "Cookies");
  if (!(await fileExists(dbPath))) {
    return false;
  }
  let db;
  try {
    db = await openDb(dbPath, { readOnly: true });
  } catch {
    return false;
  }
  try {
    const where = hosts.map(() => "host_key LIKE ?").join(" OR ");
    const marks = loginCookies.map(() => "?").join(",");
    const row = db
      .prepare(`SELECT COUNT(*) AS total FROM cookies WHERE (${where}) AND name IN (${marks})`)
      .get(...hosts, ...loginCookies);
    return Number(row?.total || 0) > 0;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

function lockOwnerPid(profileDir) {
  try {
    // SingletonLock 是指向 "hostname-pid" 的软链
    const target = fsSync.readlinkSync(path.join(profileDir, "SingletonLock"));
    const pid = Number.parseInt(target.slice(target.lastIndexOf("-") + 1), 10);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

async function profileInUse(profileDir) {
  // Chrome 被强杀后 SingletonLock 会残留，只有锁里的进程真的活着才算占用。
  const pid = lockOwnerPid(profileDir);
  if (pid !== null) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error?.code === "EPERM") {
        return true;
      }
      return false;
    }
  }
  // 没有锁文件就认为没被占用：Chrome 退出时 Socket 可能残留，不能单独作为依据。
  return fileExists(path.join(profileDir, "SingletonLock"));
}

async function copyDatabase(src, dest) {
  await ensureDir(path.dirname(dest));
  const db = await openDb(src, { readOnly: true });
  try {
    const check = db.prepare("PRAGMA quick_check").get();
    const ok = check && Object.values(check).some((value) => `${value}` === "ok");
    if (!ok) {
      throw new Error("cookie database looks corrupted");
    }
    const target = path.join(os.tmpdir(), `juejin-cookies-${Date.now()}.db`);
    await fs.rm(target, { force: true });
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    await fs.copyFile(target, dest);
    await fs.rm(target, { force: true });
  } finally {
    db.close();
  }
}

async function bootstrap(destination, sourceRoot, profileDir) {
  await ensureDir(path.join(destination, "Default"));
  const localState = path.join(sourceRoot, "Local State");
  if (await fileExists(localState)) {
    await fs.copyFile(localState, path.join(destination, "Local State"));
  }
  const preferences = path.join(profileDir, "Preferences");
  if (await fileExists(preferences)) {
    await fs.copyFile(preferences, path.join(destination, "Default", "Preferences"));
  }
  await copyDatabase(path.join(profileDir, "Cookies"), path.join(destination, "Default", "Cookies"));
}

async function importDomain(srcDb, dstDb, domain) {
  const where = domain.hosts.map(() => "host_key LIKE ?").join(" OR ");
  // creation_utc / expires_utc 是微秒时间戳（约 1.7e16），超出 JS 安全整数范围，
  // 必须按 BigInt 读取，否则 node:sqlite 会直接抛错。
  const select = srcDb.prepare(`SELECT * FROM cookies WHERE ${where}`);
  select.setReadBigInts(true);
  const rows = select.all(...domain.hosts);
  if (rows.length === 0) {
    return 0;
  }
  if (!rows.some((row) => domain.loginCookies.includes(row.name))) {
    return 0; // 真实 Chrome 未登录该站点，保留发布 Profile 原有登录态
  }

  const columns = Object.keys(rows[0]);
  const insertSql = `INSERT OR REPLACE INTO cookies (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  const insert = dstDb.prepare(insertSql);
  for (const pattern of domain.hosts) {
    dstDb.prepare("DELETE FROM cookies WHERE host_key LIKE ?").run(pattern);
  }
  for (const row of rows) {
    insert.run(...columns.map((column) => row[column]));
  }
  return rows.length;
}

async function mergeDomain(cookiesTarget, profileDir, domain) {
  const snapshot = path.join(os.tmpdir(), `juejin-src-${Date.now()}-${domain.name}.db`);
  try {
    await copyDatabase(path.join(profileDir, "Cookies"), snapshot);
    const srcDb = await openDb(snapshot, { readOnly: true });
    const dstDb = await openDb(cookiesTarget);
    try {
      const count = await importDomain(srcDb, dstDb, domain);
      return count;
    } finally {
      srcDb.close();
      dstDb.close();
    }
  } finally {
    await fs.rm(snapshot, { force: true });
  }
}

export async function syncFromChrome({ dest = null, srcRoot = null } = {}) {
  const destination = dest ? expandHome(dest) : publishProfileDir();
  const sourceRoot = srcRoot ? expandHome(srcRoot) : realChromeRoot();
  const summary = {
    destination,
    source: sourceRoot,
    mode: "skipped",
    imported: {},
    profiles: {}
  };

  const profiles = sourceRoot ? chromeProfileDirs(sourceRoot) : [];
  if (profiles.length === 0) {
    summary.reason = "chrome-profile-not-found";
    return summary;
  }

  if (await profileInUse(destination)) {
    summary.reason = "publish-profile-in-use";
    return summary;
  }

  await ensureDir(path.join(destination, "Default"));
  const targetCookies = path.join(destination, "Default", "Cookies");

  if (!(await fileExists(targetCookies))) {
    let sourceProfile = profiles[0];
    for (const profile of profiles) {
      let hit = false;
      for (const domain of DOMAINS) {
        hit = await profileHasLogin(profile, domain.hosts, domain.loginCookies);
        if (hit) {
          break;
        }
      }
      if (hit) {
        sourceProfile = profile;
        break;
      }
    }
    await bootstrap(destination, sourceRoot, sourceProfile);
    summary.mode = "bootstrap";
    for (const domain of DOMAINS) {
      summary.imported[domain.name] = "all";
      summary.profiles[domain.name] = path.basename(sourceProfile);
    }
  } else {
    for (const domain of DOMAINS) {
      let sourceProfile = null;
      for (const profile of profiles) {
        if (await profileHasLogin(profile, domain.hosts, domain.loginCookies)) {
          sourceProfile = profile;
          break;
        }
      }
      if (!sourceProfile) {
        summary.imported[domain.name] = 0;
        continue;
      }
      summary.imported[domain.name] = await mergeDomain(targetCookies, sourceProfile, domain);
      summary.profiles[domain.name] = path.basename(sourceProfile);
    }
    summary.mode = "merge";
  }

  summary.syncedAt = new Date().toISOString();
  await writeJson(path.join(destination, ".publish-profile.json"), summary);
  return summary;
}

export async function isDebugPortUp(port = DEFAULT_DEBUG_PORT) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500)
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function ensureChrome({ port = DEFAULT_DEBUG_PORT, timeoutMs = 20000 } = {}) {
  if (await isDebugPortUp(port)) {
    return { started: false, port };
  }

  const binary = chromeBinary();
  if (!binary) {
    throw new Error("未找到 Chrome，请设置 CHROME_BIN 环境变量");
  }

  const profileDir = publishProfileDir();
  const sync = await syncFromChrome({ dest: profileDir });
  const child = spawn(binary, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    // cookie 同步进的是 Default，固定打开 Default，避免 Chrome 按 last_used 打开别的资料
    "--profile-directory=Default",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1400,1000"
  ], { detached: true, stdio: "ignore" });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isDebugPortUp(port)) {
      return { started: true, port, sync, pid: child.pid };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Chrome 调试端口未就绪，请检查是否有其它 Chrome 实例占用该 Profile");
}

export async function connectOverCdp(port = DEFAULT_DEBUG_PORT) {
  const { chromium } = await import("playwright");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0] || await browser.newContext();
  return { browser, context };
}

export async function readCookies(port = DEFAULT_DEBUG_PORT, url = "https://juejin.cn") {
  const { browser, context } = await connectOverCdp(port);
  try {
    return await context.cookies(url);
  } finally {
    await browser.close();
  }
}

export function buildCookieHeader(cookies, domain = "juejin.cn") {
  return cookies
    .filter((entry) => `${entry.domain}`.includes(domain))
    .map((entry) => `${entry.name}=${entry.value}`)
    .join("; ");
}

export async function readPublishProfileState() {
  return readJsonIfExists(path.join(publishProfileDir(), ".publish-profile.json"));
}
