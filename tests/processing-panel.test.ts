import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { READING_PROMPT_VERSION } from "../src/lib/reading";
import { DEFAULT_SETTINGS, providerFingerprint, SETTINGS_KEY } from "../src/lib/settings";
import { summaryCacheStorageKey } from "../src/lib/video-source";

// Execute the actual panel bundle with controlled Chrome messages and a minimal DOM.
// Live browser checks cover layout; these tests cover asynchronous failure/retry state.
class Element {
  textContent = "";
  hidden = false;
  disabled = false;
  open = false;
  className = "";
  dataset: Record<string, string> = {};
  children: Element[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, () => void>();
  classes = new Set<string>();
  classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    toggle: (name: string, enabled: boolean) =>
      enabled ? this.classes.add(name) : this.classes.delete(name),
  };
  addEventListener(name: string, listener: () => void) {
    this.listeners.set(name, listener);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  querySelectorAll() {
    return [];
  }
  replaceChildren(...children: Element[]) {
    this.children = children;
  }
  append(...children: Element[]) {
    this.children.push(...children);
  }
  appendChild(child: Element) {
    this.children.push(child);
  }
  scrollIntoView() {}
  click() {
    this.listeners.get("click")?.();
  }
}

const bundled = build({
  entryPoints: ["src/sidepanel.ts"],
  bundle: true,
  write: false,
  format: "iife",
  plugins: [
    {
      name: "reading-dom-boundary",
      setup(plugin) {
        plugin.onResolve({ filter: /^\.\/lib\/reading-view$/ }, () => ({
          path: "fixture",
          namespace: "reading-dom",
        }));
        plugin.onLoad({ filter: /fixture/, namespace: "reading-dom" }, () => ({
          contents: `
          export function prepareReading(reading) {
            return { ...reading, markdown: reading.html };
          }
          export function mountReading(parent) {
            const frame = document.createElement("iframe");
            frame.className = "reading-frame";
            parent.append(frame);
            return { updateFontSize() {}, unmount() {} };
          }
        `,
          loader: "js",
        }));
      },
    },
  ],
});
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const success = { html: "<article><p>独立的阅读内容</p></article>" };
const legacySummary = {
  sourceKey: "youtube:Qr15lGAGKpo",
  targetLanguage: "zh-CN",
  providerFingerprint: providerFingerprint(DEFAULT_SETTINGS),
  sourceFingerprint: "ldemfs", // The archived fingerprint for "s0|0|Private transcript text".
  overview: {
    summary: "全文结论",
    keyPoints: ["全文重点"],
    contributions: { items: [], emptyReason: "材料未呈现明确贡献" },
  },
  chapters: [{ startMs: 0, content: { title: "第一章", summary: "章节内容", keyPoints: [] } }],
};

function cacheKey(promptVersion: number): string {
  return summaryCacheStorageKey(
    { sourceKey: "youtube:Qr15lGAGKpo", videoId: "Qr15lGAGKpo" },
    "zh-CN",
    providerFingerprint(DEFAULT_SETTINGS),
    promptVersion,
  );
}

async function panel(seed: Record<string, unknown> = {}) {
  const manifest = JSON.parse(await readFile("public/manifest.json", "utf8"));
  const elements = new Map<string, Element>();
  const html = await readFile("public/sidepanel.html", "utf8");
  for (const match of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const node = new Element();
    node.hidden = /\bhidden\b/.test(match[0]);
    elements.set(match[1] ?? "", node);
  }
  const node = (id: string) => {
    const element = elements.get(id);
    assert.ok(element, `Missing #${id}`);
    return element;
  };
  let reply: unknown = success;
  let providerSignal: AbortSignal | undefined;
  let loadReply: unknown;
  let loads = 0;
  let copied = "";
  let cacheFails = false;
  let stored: Record<string, unknown> = {
    [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, apiKey: "private-test-key" },
    ...seed,
  };
  let video = {
    tabId: 42,
    platform: "youtube",
    videoId: "Qr15lGAGKpo",
    sourceKey: "youtube:Qr15lGAGKpo",
    sourceUrl: "https://www.youtube.com/watch?v=Qr15lGAGKpo",
    title: "Test video",
    channel: "Test channel",
    sourceLanguage: "en",
    durationSeconds: 10,
    segments: [{ id: "s0", startMs: 0, durationMs: 10_000, text: "Private transcript text" }],
  };
  let tabUpdated: (id: number, info: { url: string }) => void = () => {};
  let storageChanged: (changes: Record<string, unknown>, area: string) => void = () => {};
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const timer = (callback: () => void) => {
    timers.set(++timerId, callback);
    return timerId;
  };
  runInNewContext((await bundled).outputFiles[0]?.text ?? "", {
    URL,
    URLSearchParams,
    crypto,
    console,
    Date,
    Error,
    AbortController,
    DOMException,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
    fetch: async (_url: string, init: RequestInit) => {
      providerSignal = init.signal ?? undefined;
      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const abort = () => reject(init.signal?.reason);
        init.signal?.addEventListener("abort", abort, { once: true });
        if (init.signal?.aborted) abort();
        Promise.resolve(reply).then((value) => {
          init.signal?.removeEventListener("abort", abort);
          resolve(value as Record<string, unknown>);
        }, reject);
      });
      if (response.ok === false) {
        const failure = response.failure as { stage?: string; message?: string } | undefined;
        if (failure?.stage === "response")
          return new Response(
            JSON.stringify({ choices: [{ message: { content: '{"chapters":[]}' } }] }),
          );
        throw new Error(String(failure?.message ?? response.error));
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(response) } }] }),
      );
    },
    document: {
      getElementById: (id: string) => node(id),
      createElement: () => new Element(),
      addEventListener: () => {},
      documentElement: new Element(),
      hidden: true,
    },
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copied = text;
        },
      },
    },
    window: {
      addEventListener: () => {},
      location: { search: "?tabId=42" },
      setInterval: timer,
      setTimeout: timer,
      clearInterval: (id: number) => timers.delete(id),
      clearTimeout: (id: number) => timers.delete(id),
    },
    chrome: {
      runtime: {
        id: "test-extension",
        getManifest: () => manifest,
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: { addListener: () => {} },
        sendMessage: async (message: { type: string }) => {
          if (message.type === "LOAD_VIDEO") {
            loads++;
            return await (loadReply ?? { ok: true, video });
          }
          if (message.type === "GENERATE_SUMMARY")
            throw new Error("Long requests must not use the background worker");
          return { ok: true, start: false };
        },
      },
      permissions: { contains: async () => true },
      tabs: {
        onUpdated: {
          addListener: (listener: typeof tabUpdated) => {
            tabUpdated = listener;
          },
        },
      },
      storage: {
        onChanged: {
          addListener: (listener: typeof storageChanged) => {
            storageChanged = listener;
          },
        },
        local: {
          get: async (keys: string[]) =>
            Object.fromEntries(
              keys.filter((key) => key in stored).map((key) => [key, stored[key]]),
            ),
          set: async (value: Record<string, unknown>) => {
            if (cacheFails) throw new Error("QUOTA_BYTES exceeded");
            stored = { ...stored, ...value };
          },
        },
      },
    },
  });
  await flush();
  assert.equal(node("workspace").hidden, false, node("emptyMessage").textContent);
  return {
    node,
    stored: () => stored,
    providerSignal: () => providerSignal,
    copied: () => copied,
    timers: () => {
      for (const callback of [...timers.values()]) callback();
    },
    reply: (value: unknown) => {
      reply = value;
    },
    loadReply: (value: unknown) => {
      loadReply = value;
    },
    loads: () => loads,
    failCache: () => {
      cacheFails = true;
    },
    changeVideo: () => {
      video = { ...video, videoId: "different", sourceKey: "youtube:different" };
      tabUpdated(42, { url: "https://www.youtube.com/watch?v=different" });
    },
    changeModel: () => {
      const settings = {
        ...DEFAULT_SETTINGS,
        model: "different-model",
        apiKey: "private-test-key",
      };
      stored[SETTINGS_KEY] = settings;
      storageChanged({ [SETTINGS_KEY]: { newValue: settings } }, "local");
    },
    cacheCount: () => Object.keys(stored).filter((key) => key !== SETTINGS_KEY).length,
  };
}

test("timeout stays visible after toast expiry, copies safe details, and clears on successful retry", async () => {
  const app = await panel();
  app.reply({ ok: false, error: "AI 请求超过 120 秒，请重试。" });
  app.node("processButton").click();
  await flush();
  app.timers();
  assert.equal(app.node("processingError").hidden, false);
  assert.match(app.node("processingErrorMessage").textContent, /120 秒/);
  assert.match(app.node("processingErrorTitle").textContent, /请求模型/);
  assert.equal(app.node("processButtonLabel").textContent, "重试处理");
  app.node("copyErrorButton").click();
  await flush();
  app.timers();
  assert.equal(app.node("toast").hidden, true);
  assert.equal(app.node("processingError").hidden, false);
  assert.match(app.copied(), /Qr15lGAGKpo/);
  assert.match(app.copied(), /总耗时：/);
  assert.doesNotMatch(app.copied(), /private-test-key|Private transcript text/);

  app.reply(success);
  app.node("processButton").click();
  assert.equal(app.node("processingError").hidden, true);
  await flush();
  assert.equal(app.node("summaryList").children[0]?.className, "reading-frame");
  assert.equal(app.cacheCount(), 1);
  assert.equal(app.node("processingError").hidden, true);

  app.reply({ ok: false, failure: { stage: "response", message: "AI 未返回全文要点。" } });
  app.node("processButton").click();
  await flush();
  assert.match(app.node("processingErrorTitle").textContent, /解析概要/);
  assert.equal(app.node("summaryList").children[0]?.className, "reading-frame");
  assert.match(app.node("statusText").textContent, /上次内容仍保留/);
});

test("newly generated reading stays readable when cache storage fails", async () => {
  const app = await panel();
  app.failCache();
  app.node("processButton").click();
  await flush();
  assert.equal(app.node("summaryList").children[0]?.className, "reading-frame");
  assert.match(app.node("processingErrorTitle").textContent, /保存概要/);
  assert.match(app.node("processingErrorHint").textContent, /复制或导出/);
});

test("reading response errors copy the validation detail without leaking the rejected response", async () => {
  const app = await panel();
  app.reply({ html: "", css: "Private response title private-test-key" });
  app.node("processButton").click();
  await flush();
  assert.equal(app.node("processingError").hidden, false);
  assert.match(app.node("processingErrorTitle").textContent, /解析概要/);
  app.node("copyErrorButton").click();
  await flush();
  assert.match(app.copied(), /未返回可显示的 HTML 页面/);
  assert.doesNotMatch(
    app.copied(),
    /Private response title|private-test-key|Private transcript text/,
  );
  assert.equal(app.cacheCount(), 0);
});

test("a late failure cannot overwrite a newly loaded video", async () => {
  const app = await panel();
  let finish: (value: unknown) => void = () => {};
  app.reply(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  app.node("processButton").click();
  await flush();
  app.changeVideo();
  await flush();
  assert.equal(app.providerSignal()?.aborted, true);
  finish({ ok: false, error: "AI 请求超过 120 秒，请重试。" });
  await flush();
  assert.equal(app.node("processingError").hidden, true);
  assert.equal(app.node("statusText").textContent, "字幕已就绪");
});

test("cancel stops the provider request without displaying a processing failure", async () => {
  const app = await panel();
  app.reply(new Promise(() => {}));
  app.node("processButton").click();
  await flush();
  assert.equal(app.node("cancelButton").hidden, false);
  app.node("cancelButton").click();
  await flush();
  assert.equal(app.providerSignal()?.aborted, true);
  assert.equal(app.node("statusText").textContent, "已取消处理");
  assert.equal(app.node("processingError").hidden, true);
  assert.equal(app.node("cancelButton").hidden, true);
  assert.equal(app.node("processButton").disabled, false);
  assert.equal(app.cacheCount(), 0);
});

test("changing models during a request cannot save its result under the new model", async () => {
  const app = await panel();
  let finish: (value: unknown) => void = () => {};
  app.reply(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  app.node("processButton").click();
  await flush();
  app.changeModel();
  finish(success);
  await flush();
  assert.equal(app.cacheCount(), 0);
  assert.equal(app.node("statusText").textContent, "字幕已就绪");
  assert.equal(app.node("statusDot").classes.has("is-working"), false);
});

test("navigation during caption loading starts a fresh load and discards the earlier result", async () => {
  const app = await panel();
  let finish: (value: unknown) => void = () => {};
  app.loadReply(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  app.changeVideo();
  app.loadReply(undefined);
  app.changeVideo();
  await flush();
  assert.equal(app.loads(), 3);
  finish({ ok: false, error: "Earlier video caption failure" });
  await flush();
  assert.equal(app.node("workspace").hidden, false);
  assert.equal(app.node("statusText").textContent, "字幕已就绪");
});

test("a reading cache restores the model's page and its Markdown without another request", async () => {
  const app = await panel();
  app.node("processButton").click();
  await flush();
  const cached = await panel(app.stored());
  assert.equal(cached.node("summaryList").children[0]?.className, "reading-frame");
  assert.equal(cached.providerSignal(), undefined);
  assert.equal(cached.node("followButton").hidden, true);
  cached.node("copyButton").click();
  await flush();
  assert.match(cached.copied(), /独立的阅读内容/);
  assert.doesNotMatch(cached.copied(), /全文要点|主要贡献|章节概要/);
});

test("the newest compatible reading stays available until a new prompt generates a replacement", async () => {
  const oldReading = {
    ...legacySummary,
    version: 8,
    promptVersion: 14,
    reading: { html: "<p>上次生成的阅读页</p>" },
  };
  const app = await panel({
    [cacheKey(14)]: oldReading,
    [cacheKey(13)]: {
      ...oldReading,
      promptVersion: 13,
      reading: { html: "<p>更早的阅读页</p>" },
    },
  });
  assert.equal(app.providerSignal(), undefined);
  app.node("copyButton").click();
  await flush();
  assert.match(app.copied(), /上次生成的阅读页/);

  app.node("processButton").click();
  await flush();
  assert.deepEqual(app.stored()[cacheKey(14)], oldReading);
  const cached = await panel(app.stored());
  cached.node("copyButton").click();
  await flush();
  assert.match(cached.copied(), /独立的阅读内容/);
  assert.ok(app.stored()[cacheKey(READING_PROMPT_VERSION)]);
});

test("compatible legacy versions retain their chapters and supported contributions", async () => {
  for (const [promptVersion, version] of [
    [11, 7],
    [10, 7],
    [9, 6],
    [8, 6],
    [7, 5],
    [6, 4],
  ] as const) {
    const cached = await panel({
      [cacheKey(promptVersion)]: {
        ...legacySummary,
        version,
        promptVersion,
        visual: { nodes: [{}] },
      },
    });
    const all = (node: Element): Element[] => [node, ...node.children.flatMap(all)];
    assert.equal(cached.node("chapterCount").textContent, "1 章", String(promptVersion));
    assert.equal(cached.node("followButton").hidden, false);
    assert.equal(
      all(cached.node("summaryList")).some((node) => node.className.includes("outline")),
      false,
    );
    cached.node("copyButton").click();
    await flush();
    assert.match(cached.copied(), /全文结论/);
    assert.match(cached.copied(), /章节内容/);
    assert.match(cached.copied(), version === 7 ? /材料未呈现明确贡献/ : /尚未提炼主要贡献/);
  }
});

test("an over-limit legacy cache is ignored and an invalid current cache can use a valid older result", async () => {
  const latestLegacy = { ...legacySummary, version: 7, promptVersion: 11 };
  const excessive = await panel({
    [cacheKey(11)]: { ...latestLegacy, chapters: Array(9).fill(legacySummary.chapters[0]) },
  });
  assert.equal(excessive.node("statusText").textContent, "字幕已就绪");
  assert.equal(excessive.node("commandBar").hidden, true);
  const fallback = await panel({
    [cacheKey(READING_PROMPT_VERSION)]: {
      ...legacySummary,
      version: 8,
      promptVersion: READING_PROMPT_VERSION,
      reading: { html: "" },
    },
    [cacheKey(11)]: latestLegacy,
  });
  assert.equal(fallback.node("chapterCount").textContent, "1 章");
});

test("a malformed contribution cache preserves chapters without inventing contribution content", async () => {
  const cached = await panel({
    [cacheKey(11)]: {
      ...legacySummary,
      version: 7,
      promptVersion: 11,
      overview: { ...legacySummary.overview, contributions: { items: [{}], emptyReason: "" } },
    },
  });
  assert.equal(cached.node("chapterCount").textContent, "1 章");
  cached.node("copyButton").click();
  await flush();
  assert.match(cached.copied(), /尚未提炼主要贡献/);
  assert.match(cached.copied(), /章节内容/);
});
