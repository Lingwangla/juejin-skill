import { JuejinHttpClient, JuejinImageUploader, SessionStore } from "./src/core/index.js";
import path from "node:path";

const store = new SessionStore();
const cookie = await store.load();
const client = new JuejinHttpClient({ cookie });
const up = new JuejinImageUploader({ client });
const dir = "/Users/yaqing/Documents/projects/daily-note/articles/2026-12-06/images";
const files = ["01-vault-overview.png","02-plugin-list.png","03-note-frontmatter.png","04-agents-md-rules.png","05-prompt-template.png"];
const out = {};
for (const f of files) {
  out[f] = await up.uploadLocalImage(path.join(dir, f));
  console.log(f, out[f]);
}
