const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const site = path.resolve(process.argv[2] || "site");
const requiredFiles = [
  "index.html",
  "jwpqt.js",
  "jwpqt.data",
  "jwpqt.wasm",
  "qtloader.js",
  "qtlogo.svg",
  "licenses/NotoSansJP-OFL.txt",
  "licenses/_cpright.txt",
  "licenses/gnugpl.txt",
  "share/doc/jwpqt/RELEASE_NOTES.md",
  "share/doc/jwpqt/handbook/manifest.json",
];

for (const relativePath of requiredFiles) {
  const filename = path.join(site, relativePath);
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Missing or empty Web artifact: ${relativePath}`);
  }
}

const handbookDirectory = path.join(site, "share/doc/jwpqt/handbook");
const handbookTopics = fs.readdirSync(path.join(handbookDirectory, "topics"))
    .filter((filename) => filename.endsWith(".md"));
const handbookManifest = JSON.parse(
    fs.readFileSync(path.join(handbookDirectory, "manifest.json"), "utf8"));
if (handbookTopics.length !== 125 || handbookManifest.topic_count !== 125 ||
    handbookManifest.topics.length !== 125) {
  throw new Error("Incomplete Web handbook topic inventory");
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

const server = http.createServer((request, response) => {
  const requested = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (requested === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  const relativePath = requested === "/" ? "index.html" : requested.slice(1);
  const filename = path.resolve(site, relativePath);
  if (filename !== site && !filename.startsWith(`${site}${path.sep}`)) {
    response.writeHead(403).end();
    return;
  }

  fs.readFile(filename, (error, bytes) => {
    if (error) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": contentTypes[path.extname(filename)] || "application/octet-stream",
    });
    response.end(bytes);
  });
});

const storageName = "/jwpqt-persist";

async function waitForStoredDocument(page, name, expected) {
  const contents = await page.waitForFunction(async ({ storageName, name, expected }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(storageName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const matches = await new Promise((resolve, reject) => {
        const request = database.transaction("FILE_DATA").objectStore("FILE_DATA").openCursor();
        const files = [];
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve(files);
            return;
          }
          if (cursor.key.includes("/browser-documents/") && cursor.key.endsWith(`/${name}`)) {
            files.push(Array.from(cursor.value.contents));
          }
          cursor.continue();
        };
      });
      if (matches.length !== 1) return false;
      const [bytes] = matches;
      return bytes.length === expected.length && bytes.every((byte, i) => byte === expected[i]);
    } finally {
      database.close();
    }
  }, { storageName, name, expected: Array.from(expected) }, { polling: 250, timeout: 20000 });
  await contents.dispose();
}

async function upload(page, name, bytes) {
  await page.keyboard.press("Control+O");
  const picker = page.locator("#jwpqt-open-file");
  await picker.waitFor({ state: "attached" });
  await picker.setInputFiles({ name, mimeType: "text/plain", buffer: bytes });
  await page.waitForTimeout(500);
}

async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const browser = await chromium.launch({ headless: true });
  const url = `http://127.0.0.1:${address.port}/`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript((storageName) => {
    const mode = new URLSearchParams(location.search).get("storage");
    if (mode === "no-locks") Object.defineProperty(navigator, "locks", { value: undefined });
    const open = IDBFactory.prototype.open;
    window.__jwpqtDatabaseOpens = 0;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === storageName) {
        ++window.__jwpqtDatabaseOpens;
        if (mode === "no-populate") throw new Error("Injected IndexedDB open failure");
      }
      return open.call(this, name, ...args);
    };
  }, storageName);
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: "dark" });
  const errors = [];
  const watchErrors = (tab) => {
    tab.on("console", (message) => {
      if (message.type() === "error" && message.text() !== "unwind") {
        errors.push(`${tab.url()} console: ${message.text()}`);
      }
    });
    tab.on("pageerror", (error) => {
      if (error.message !== "unwind") {
        errors.push(`${tab.url()} page: ${error.message}`);
      }
    });
  };
  watchErrors(page);
  const openTab = async (suffix = "") => {
    const tab = await context.newPage();
    watchErrors(tab);
    await tab.goto(url + suffix);
    await tab.locator("canvas").first().waitFor({ state: "visible", timeout: 30000 });
    return tab;
  };
  const databaseOpens = (tab) => tab.evaluate(() => window.__jwpqtDatabaseOpens);

  try {
    await page.goto(url, { waitUntil: "load" });
    const canvas = page.locator("canvas").first();
    await canvas.waitFor({ state: "visible", timeout: 30000 });
    await page.waitForTimeout(1000);
    const waitForScheme = async (expected) => {
      for (let attempt = 0; attempt < 40; ++attempt) {
        const scheme = await page.evaluate(() => document.documentElement.dataset.jwpqtColorScheme);
        if (scheme === expected) return;
        await page.waitForTimeout(50);
      }
      throw new Error(`Web color scheme did not become ${expected}`);
    };
    await waitForScheme("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await waitForScheme("light");
    await page.emulateMedia({ colorScheme: "dark" });
    await waitForScheme("dark");
    const bounds = await canvas.boundingBox();
    if (!bounds || bounds.width < 800 || bounds.height < 500) {
      throw new Error(`Web canvas is not full-sized: ${JSON.stringify(bounds)}`);
    }

    await page.mouse.click(300, 160);
    await page.evaluate(() => {
      window.__jwpqtOriginalCanvas =
        document.querySelector("#qt-shadow-container")?.shadowRoot?.querySelector("canvas") ??
        document.querySelector("canvas");
    });
    const baseCanvas = await canvas.screenshot();
    for (const closeKey of ["Escape", "Enter"]) {
      await page.keyboard.press("Alt+t");
      await page.waitForTimeout(100);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const optionsCanvas = await canvas.screenshot();
      if (optionsCanvas.equals(baseCanvas)) {
        throw new Error("Options did not open in the Web application");
      }
      await page.keyboard.press(closeKey);
      await page.waitForTimeout(500);
      const canvasSurvived = await page.evaluate(() => {
        const currentCanvas =
          document.querySelector("#qt-shadow-container")?.shadowRoot?.querySelector("canvas") ??
          document.querySelector("canvas");
        return window.__jwpqtOriginalCanvas === currentCanvas && currentCanvas?.isConnected === true;
      });
      if (!canvasSurvived) {
        throw new Error(`Web canvas was destroyed after closing Options with ${closeKey}`);
      }
    }

    await page.mouse.click(300, 160, { button: "right" });
    await page.waitForTimeout(250);
    const contextMenuCanvas = await canvas.screenshot();
    if (contextMenuCanvas.equals(baseCanvas)) {
      throw new Error("Editor context menu did not open in the Web application");
    }
    for (let cycle = 0; cycle < 14; ++cycle) {
      for (let y = 180; y <= 620; y += 40) {
        await page.mouse.move(360, y);
        await page.waitForTimeout(35);
      }
    }
    for (let depth = 0; depth < 3; ++depth) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
    }
    await page.mouse.click(1100, 680);
    await page.waitForTimeout(500);
    const contextCanvasSurvived = await page.evaluate(() => {
      const currentCanvas =
        document.querySelector("#qt-shadow-container")?.shadowRoot?.querySelector("canvas") ??
        document.querySelector("canvas");
      return window.__jwpqtOriginalCanvas === currentCanvas && currentCanvas?.isConnected === true;
    });
    if (!contextCanvasSurvived) {
      throw new Error("Web canvas was destroyed while traversing the editor context menu");
    }

    const original = Buffer.from("web smoke 日本\n", "utf8");
    await upload(page, "web-smoke.txt", original);
    await waitForStoredDocument(page, "web-smoke.txt", original);
    const idle = await openTab();
    assert.equal(await databaseOpens(idle), 0, "The second tab attempted to populate IDBFS");
    await page.bringToFront();

    await page.keyboard.press("Control+End");
    for (const key of "konnichiha") {
      await page.keyboard.press(key);
    }
    await page.waitForTimeout(250);

    await page.evaluate(() => {
      window.__jwpqtSavedDownload = { bytes: null, error: null };
      const originalCreateObjectUrl = URL.createObjectURL;
      URL.createObjectURL = function createObjectURL(object) {
        const url = originalCreateObjectUrl.call(this, object);
        if (object instanceof Blob) {
          object.arrayBuffer()
            .then((buffer) => {
              window.__jwpqtSavedDownload.bytes = Array.from(new Uint8Array(buffer));
            })
            .catch((error) => {
              window.__jwpqtSavedDownload.error = String(error);
            });
        }
        return url;
      };
    });
    await page.mouse.click(20, 12);
    await page.waitForTimeout(250);
    await page.mouse.click(80, 236);
    let download = null;
    for (let attempt = 0; attempt < 40 && download?.bytes == null && !download?.error; ++attempt) {
      await page.waitForTimeout(250);
      download = await page.evaluate(() => window.__jwpqtSavedDownload);
    }
    if (download === null || download.error || download.bytes === null) {
      throw new Error(`Web download was not produced: ${download?.error ?? "timed out"}`);
    }
    const expected = Buffer.from("web smoke 日本\nこんにちは", "utf8");
    const actual = Buffer.from(download.bytes);
    if (!actual.equals(expected)) {
      throw new Error(`Web round trip mismatch: ${actual.toString("utf8")}`);
    }
    await waitForStoredDocument(page, "web-smoke.txt", expected);
    const newDocument = Buffer.from("New document while the second tab was idle\n", "utf8");
    await upload(page, "new-document.txt", newDocument);
    await waitForStoredDocument(page, "new-document.txt", newDocument);
    assert.equal(await databaseOpens(idle), 0, "The idle tab touched IDBFS after the owner's save");

    await page.reload();
    await canvas.waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await databaseOpens(page), 1, "Reload did not populate as the owner");
    await page.mouse.click(300, 160);
    const afterReload = Buffer.from("Saved after same-tab reload\n", "utf8");
    await upload(page, "after-reload.txt", afterReload);
    await waitForStoredDocument(page, "after-reload.txt", afterReload);
    await waitForStoredDocument(page, "web-smoke.txt", expected);
    await waitForStoredDocument(page, "new-document.txt", newDocument);
    await page.close();

    assert.equal(await databaseOpens(idle), 0, "The second tab promoted itself without a reload");
    await idle.reload();
    await idle.locator("canvas").first().waitFor({ state: "visible", timeout: 30000 });
    assert.equal(await databaseOpens(idle), 1, "The second tab could not populate after handoff");
    const afterHandoff = Buffer.from("Saved after lock handoff\n", "utf8");
    await idle.bringToFront();
    await idle.mouse.click(300, 160);
    await upload(idle, "after-handoff.txt", afterHandoff);
    await waitForStoredDocument(idle, "after-handoff.txt", afterHandoff);
    await waitForStoredDocument(idle, "web-smoke.txt", expected);
    await waitForStoredDocument(idle, "new-document.txt", newDocument);
    await waitForStoredDocument(idle, "after-reload.txt", afterReload);
    await idle.close();

    const noLocks = await openTab("?storage=no-locks");
    assert.equal(await databaseOpens(noLocks), 0, "Missing Web Locks must prevent IDBFS access");
    await noLocks.close();
    const noPopulate = await openTab("?storage=no-populate");
    assert.equal(await databaseOpens(noPopulate), 1, "Expected one failed populate attempt");
    await noPopulate.waitForTimeout(6000);
    assert.equal(await databaseOpens(noPopulate), 1, "Failed populate must not enable outbound sync");
    if (errors.length !== 0) {
      throw new Error(`Web console errors: ${JSON.stringify(errors)}`);
    }
    console.log("Web smoke passed: exact download, idle second tab, new and edited documents, reload, handoff, and unavailable storage");
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
