import { JuejinHttpClient } from "./src/core/http.js";
import { JuejinImageUploader } from "./src/core/image-uploader.js";
import { SessionStore } from "./src/core/session-store.js";

const store = new SessionStore();
const cookie = await store.load();
if (!cookie) throw new Error("No Juejin cookie. Run login first.");
const client = new JuejinHttpClient({ cookie });
const uploader = new JuejinImageUploader({ client });
const file = process.argv[2];
if (!file) throw new Error("Usage: node upload_cover.mjs <image>");
const url = await uploader.uploadLocalImage(file);
console.log(url);
