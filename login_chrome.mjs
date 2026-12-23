import { chromium } from "playwright";
import path from "node:path";
import { SessionStore } from "./src/core/session-store.js";
import { JUEJIN_ORIGIN } from "./src/core/config.js";

const store = new SessionStore();
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--start-maximized", "--window-position=80,80", "--window-size=1280,900"]
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();
try {
  await page.goto(JUEJIN_ORIGIN + "/login", { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForTimeout(3000);
  const shot = path.resolve("login-page.png");
  await page.screenshot({ path: shot });
  console.log("SCREENSHOT " + shot);
  console.log("TITLE " + (await page.title()));
  console.log("URL " + page.url());
  const startedAt = Date.now();
  while (Date.now() - startedAt < 300000) {
    const cookies = (await context.cookies()).filter((c) => c.domain.includes("juejin.cn"));
    if (cookies.some((c) => c.name === "sessionid" || c.name === "sid_tt")) {
      const header = cookies.map((c) => c.name + "=" + c.value).join("; ");
      await store.save(header, { cookiesCaptured: cookies.length });
      console.log(JSON.stringify({ success: true, cookiePath: store.filePath, cookieLength: header.length }, null, 2));
      await browser.close();
      process.exit(0);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log("TIMEOUT waiting for Juejin session cookies");
  await browser.close();
  process.exit(1);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  await browser.close();
  process.exit(1);
}
