import { chromium } from "playwright";

import {
  buildCookieHeader as buildHeader,
  connectOverCdp,
  DEFAULT_DEBUG_PORT,
  ensureChrome,
  isDebugPortUp,
  readCookies
} from "./chrome-profile.js";
import { ENDPOINTS, JUEJIN_ORIGIN } from "./config.js";
import { JuejinHttpClient } from "./http.js";

const LOGIN_COOKIE_NAMES = new Set(["sessionid", "sid_tt"]);

export class JuejinAuthenticator {
  constructor({ store, headless = false, browserFactory = chromium, port = DEFAULT_DEBUG_PORT } = {}) {
    this.store = store;
    this.headless = headless;
    this.browserFactory = browserFactory;
    this.port = port;
  }

  async loginWithBrowser() {
    const browser = await this.browserFactory.launch({ headless: this.headless });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto(`${JUEJIN_ORIGIN}/login`, {
        waitUntil: "domcontentloaded",
        timeout: 120000
      });

      const cookies = await waitForJuejinSessionCookies(context, {
        timeoutMs: 300000
      });
      const cookieHeader = buildCookieHeader(cookies);

      if (!cookieHeader) {
        throw new Error("Login completed but no Juejin cookies were captured.");
      }

      if (this.store) {
        await this.store.save(cookieHeader, {
          cookiesCaptured: cookies.length
        });
      }

      return cookieHeader;
    } finally {
      await browser.close();
    }
  }

  // 复用当前 Chrome 的登录态：连到发布专用 Profile 的 Chrome（端口 9222）读 cookie。
  async loginFromChrome({ timeoutMs = 180000 } = {}) {
    const started = await ensureChrome({ port: this.port });
    const { browser, context } = await connectOverCdp(this.port);
    try {
      let cookies = await juejinCookies(context);
      if (!hasSessionCookie(cookies)) {
        const page = context.pages().find((item) => item.url().includes("juejin.cn"))
          || await context.newPage();
        await page.goto(`${JUEJIN_ORIGIN}/login`, {
          waitUntil: "domcontentloaded",
          timeout: 120000
        });
        cookies = await waitForJuejinSessionCookies(context, { timeoutMs });
      }

      const cookieHeader = buildCookieHeader(cookies);
      if (!cookieHeader) {
        throw new Error("Chrome 里没有可用的掘金 cookie，请先在浏览器中登录掘金。");
      }

      if (this.store) {
        await this.store.save(cookieHeader, {
          cookiesCaptured: cookies.length,
          source: "/chrome-profile",
          chromeStarted: Boolean(started.started)
        });
      }

      return cookieHeader;
    } finally {
      await browser.close();
    }
  }

  // 发布前静默刷新：只在调试端口已就绪时读取，不会额外拉起浏览器。
  async refreshFromChromeIfRunning() {
    if (!(await isDebugPortUp(this.port))) {
      return "";
    }
    const cookies = await readCookies(this.port);
    const cookieHeader = buildCookieHeader(cookies);
    if (!cookieHeader) {
      return "";
    }
    if (this.store) {
      await this.store.save(cookieHeader, {
        cookiesCaptured: cookies.length,
        source: "/chrome-profile"
      });
    }
    return cookieHeader;
  }

  async loadCookie() {
    if (!this.store) {
      return "";
    }
    return this.store.load();
  }

  async verify(cookie) {
    if (!cookie) {
      return false;
    }

    const client = new JuejinHttpClient({ cookie });
    try {
      const response = await client.get(ENDPOINTS.currentUser);
      return response?.err_no === 0 && Boolean(response?.data);
    } catch {
      return false;
    }
  }
}

function buildCookieHeader(cookies) {
  return buildHeader(cookies, "juejin.cn");
}

async function juejinCookies(context) {
  const cookies = await context.cookies(JUEJIN_ORIGIN);
  return cookies.filter((entry) => `${entry.domain}`.includes("juejin.cn"));
}

function hasSessionCookie(cookies) {
  return cookies.some((entry) => LOGIN_COOKIE_NAMES.has(entry.name));
}

async function waitForJuejinSessionCookies(context, {
  timeoutMs = 300000,
  intervalMs = 1000
} = {}) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const cookies = await juejinCookies(context);
    if (hasSessionCookie(cookies)) {
      return cookies;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error("Timed out waiting for Juejin session cookies.");
}
