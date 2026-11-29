import { type CompletionProgress, formatCompletionProgress } from "./lib/completion-stream";
import { readCachedContributions } from "./lib/contributions";
import { buildReadingMarkdown, buildSummaryMarkdown, sanitizeFilename } from "./lib/markdown";
import {
  DEFAULT_PANEL_PREFERENCES,
  normalizePanelPreferences,
  PANEL_PREFERENCES_KEY,
  type PanelFontSize,
  type PanelPreferences,
} from "./lib/panel-preferences";
import {
  formatProcessingDiagnostics,
  PROCESSING_STAGE_LABELS,
  type ProcessingFailure,
  type ProcessingStage,
  processingFailure,
  redactError,
} from "./lib/processing-error";
import { READING_PROMPT_VERSION, readVideoReading, type VideoReading } from "./lib/reading";
import { mountReading, type PreparedReading, prepareReading } from "./lib/reading-view";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  providerFingerprint,
  providerOriginPattern,
  providerRequiresApiKey,
  SETTINGS_KEY,
  TARGET_LANGUAGE_LABELS,
} from "./lib/settings";
import { tabIdFromSidePanelSearch } from "./lib/side-panel";
import { MAX_CHAPTERS, makeChapterBlocks, SUMMARY_PROMPT_VERSION } from "./lib/summary";
import { generateVideoReading } from "./lib/summary-service";
import { createSummaryView, followVisibleChapter } from "./lib/summary-view";
import type {
  AppSettings,
  ChapterOutline,
  SummaryBlock,
  SummaryCache,
  SummaryContent,
  TokenUsage,
  VideoContext,
  VideoOverview,
} from "./lib/types";
import { summaryCacheStorageKey } from "./lib/video-source";

interface RuntimeResponse {
  ok: boolean;
  error?: string;
  failure?: ProcessingFailure;
  video?: VideoContext;
  seconds?: number;
  start?: boolean;
}

interface ReadingCache
  extends Pick<
    SummaryCache,
    | "sourceKey"
    | "targetLanguage"
    | "providerFingerprint"
    | "sourceFingerprint"
    | "usage"
    | "updatedAt"
  > {
  version: 8;
  promptVersion: typeof READING_PROMPT_VERSION;
  reading: VideoReading;
}

const loadingState = element<HTMLElement>("loadingState");
const emptyState = element<HTMLElement>("emptyState");
const emptyTitle = element<HTMLElement>("emptyTitle");
const emptyMessage = element<HTMLElement>("emptyMessage");
const workspace = element<HTMLElement>("workspace");
const commandBar = element<HTMLElement>("commandBar");
const summaryList = element<HTMLElement>("summaryList");
const chapterCount = element<HTMLElement>("chapterCount");
const statusDot = element<HTMLElement>("statusDot");
const statusText = element<HTMLElement>("statusText");
const tokenUsage = element<HTMLElement>("tokenUsage");
const processButton = element<HTMLButtonElement>("processButton");
const processButtonLabel = element<HTMLElement>("processButtonLabel");
const cancelButton = element<HTMLButtonElement>("cancelButton");
const followButton = element<HTMLButtonElement>("followButton");
const followButtonLabel = element<HTMLElement>("followButtonLabel");
const fontSizeButton = element<HTMLButtonElement>("fontSizeButton");
const fontSizeMenu = element<HTMLElement>("fontSizeMenu");
const fontSizeOptions = Array.from(
  fontSizeMenu.querySelectorAll<HTMLButtonElement>("[data-font-size]"),
);
const toast = element<HTMLElement>("toast");
const processingError = element<HTMLElement>("processingError");
const processingErrorDiagnostic = element<HTMLElement>("processingErrorDiagnostic");

let currentVideo: VideoContext | null = null;
let boundTabId: number | undefined;
let currentReading: PreparedReading | null = null;
let readingView: ReturnType<typeof mountReading> | undefined;
let currentOverview: VideoOverview | null = null;
let currentChapters: SummaryBlock[] = [];
let currentTokenUsage: TokenUsage | null = null;
let settings: AppSettings = DEFAULT_SETTINGS;
let panelPreferences: PanelPreferences = DEFAULT_PANEL_PREFERENCES;
let activeChapterId = "";
let playbackTimer: number | undefined;
let toastTimer: number | undefined;
let loadingGeneration = 0;
let processing = false;
let activeSummaryController: AbortController | undefined;
const hasExtensionRuntime = typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);

element<HTMLButtonElement>("settingsButton").addEventListener("click", openSettings);
fontSizeButton.addEventListener("click", (event) => {
  event.stopPropagation();
  setFontSizeMenuOpen(fontSizeMenu.hasAttribute("hidden"));
});
fontSizeMenu.addEventListener("click", (event) => event.stopPropagation());
for (const option of fontSizeOptions) {
  option.addEventListener("click", () => {
    const fontSize = option.dataset.fontSize as PanelFontSize;
    void setPanelFontSize(fontSize);
  });
}
document.addEventListener("click", () => setFontSizeMenuOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setFontSizeMenuOpen(false);
});
element<HTMLButtonElement>("retryButton").addEventListener("click", () => void loadVideo());
processButton.addEventListener("click", () => void processVideo());
cancelButton.addEventListener("click", () => activeSummaryController?.abort());
followButton.addEventListener("click", toggleFollow);
element<HTMLButtonElement>("copyButton").addEventListener("click", () => void copyMarkdown());
element<HTMLButtonElement>("exportButton").addEventListener("click", exportMarkdown);
element<HTMLButtonElement>("copyErrorButton").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(processingErrorDiagnostic.textContent ?? "");
    showToast("错误详情已复制");
  } catch {
    showToast("复制失败，请展开错误详情后手动复制");
  }
});

if (hasExtensionRuntime) {
  window.addEventListener("pagehide", () => activeSummaryController?.abort());
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[SETTINGS_KEY]) {
      const nextSettings = normalizeSettings(changes[SETTINGS_KEY].newValue);
      if (
        settings.targetLanguage !== nextSettings.targetLanguage ||
        settings.apiKey !== nextSettings.apiKey ||
        providerFingerprint(settings) !== providerFingerprint(nextSettings)
      ) {
        activeSummaryController?.abort();
      }
      settings = nextSettings;
      updateToolbarState();
      if (currentVideo && !processing) void reloadSummaryCache();
    }
    if (changes[PANEL_PREFERENCES_KEY]) {
      panelPreferences = normalizePanelPreferences(changes[PANEL_PREFERENCES_KEY].newValue);
      applyPanelPreferences();
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (tabId !== boundTabId || !changeInfo.url) return;
    void loadVideo();
  });

  chrome.runtime.onMessage.addListener((message: unknown) => {
    if (!message || typeof message !== "object") return false;
    const request = message as Record<string, unknown>;
    const tabId = Number(request.tabId);
    if (request.type === "START_PROCESSING" && tabId === currentVideo?.tabId) {
      void consumeProcessRequestAndStart(tabId);
    }
    if (request.type === "CLOSE_PANEL" && tabId === currentVideo?.tabId) window.close();
    return false;
  });

  void boot();
} else {
  applyPanelPreferences();
  renderLocalPreview();
}

async function boot(): Promise<void> {
  const stored = await chrome.storage.local.get([SETTINGS_KEY, PANEL_PREFERENCES_KEY]);
  settings = normalizeSettings(stored[SETTINGS_KEY] ?? DEFAULT_SETTINGS);
  panelPreferences = normalizePanelPreferences(
    stored[PANEL_PREFERENCES_KEY] ?? DEFAULT_PANEL_PREFERENCES,
  );
  applyPanelPreferences();
  updateToolbarState();
  await loadVideo();
}

async function consumeProcessRequestAndStart(tabId: number): Promise<void> {
  await sendMessage({ type: "CONSUME_PROCESS_REQUEST", tabId });
  await processVideo();
}

async function loadVideo(): Promise<void> {
  const generation = ++loadingGeneration;
  activeSummaryController?.abort();
  clearProcessingError();
  currentVideo = null;
  clearSummary();
  readingView?.unmount();
  readingView = undefined;
  stopPlaybackTracking();
  processButton.disabled = true;
  showState("loading");
  try {
    boundTabId = tabIdFromSidePanelSearch(window.location.search);
    const response = await sendMessage({
      type: "LOAD_VIDEO",
      tabId: boundTabId,
    });
    if (generation !== loadingGeneration) return;
    if (!response.ok || !response.video) throw new Error(response.error || "无法读取视频。");

    currentVideo = response.video;
    await restoreSummaryCache();
    if (generation !== loadingGeneration) return;
    renderVideo();
    showState("workspace");
    startPlaybackTracking();

    const pending = await sendMessage({
      type: "CONSUME_PROCESS_REQUEST",
      tabId: currentVideo.tabId,
    });
    if (pending.ok && pending.start) void processVideo();
  } catch (error) {
    if (generation !== loadingGeneration) return;
    currentVideo = null;
    clearSummary();
    emptyTitle.textContent = "还不能生成视频概要";
    emptyMessage.textContent = error instanceof Error ? error.message : String(error);
    showState("empty");
  }
}

function renderVideo(): void {
  if (!currentVideo) return;
  processButton.disabled = false;
  updateToolbarState();
  renderSummary();
  setStatus(hasReadingContent() ? "内容已从本地缓存恢复" : "字幕已就绪", false);
}

async function processVideo(): Promise<void> {
  if (!currentVideo || processing) return;
  if (!ensureProviderConfigured()) return;

  const video = currentVideo;
  const runSettings = { ...settings };
  const generation = loadingGeneration;
  const startedAt = Date.now();
  const controller = new AbortController();
  activeSummaryController = controller;
  let progress: CompletionProgress = {
    phase: "connecting",
    contentCharacters: 0,
    reasoningCharacters: 0,
  };
  const isCurrentRun = () =>
    generation === loadingGeneration &&
    currentVideo?.sourceKey === video.sourceKey &&
    settings.targetLanguage === runSettings.targetLanguage &&
    providerFingerprint(settings) === providerFingerprint(runSettings);
  let stage: ProcessingStage = "provider";
  processing = true;
  clearProcessingError();
  cancelButton.hidden = false;
  processButton.disabled = true;
  statusDot.classList.add("is-working");
  const showProgress = () => {
    if (isCurrentRun())
      setStatus(
        `${formatCompletionProgress(progress)} · ${Math.floor((Date.now() - startedAt) / 1000)} 秒`,
        true,
      );
  };
  showProgress();
  const progressTimer = window.setInterval(() => {
    if (isCurrentRun()) {
      showProgress();
    }
  }, 1000);

  try {
    const allowed = await chrome.permissions.contains({
      origins: [providerOriginPattern(runSettings.baseUrl)],
    });
    if (!allowed) throw new Error("当前接口还没有网络权限，请重新保存设置。");
    const response = await generateVideoReading(runSettings, video.segments, video.title, {
      prepare: prepareReading,
      signal: controller.signal,
      onProgress: (value) => {
        progress = value;
      },
    });
    if (!isCurrentRun()) return;

    stage = "response";
    currentReading = response;
    currentOverview = null;
    currentChapters = [];
    currentTokenUsage = isTokenUsage(response.usage) ? response.usage : null;
    renderSummary();
    stage = "cache";
    await saveReadingCache();
    if (!isCurrentRun()) return;
    setStatus("阅读页已生成", false);
  } catch (error) {
    if (!isCurrentRun()) return;
    if (controller.signal.aborted) {
      setStatus(hasReadingContent() ? "已取消处理，上次内容仍保留" : "已取消处理", false);
      return;
    }
    const failure = processingFailure(error, stage, runSettings.apiKey);
    setStatus(
      stage === "cache"
        ? "阅读页已生成，本地保存失败"
        : hasReadingContent()
          ? "处理未完成，上次内容仍保留"
          : "处理未完成，请查看下方原因",
      false,
    );
    element<HTMLElement>("processingErrorTitle").textContent =
      `${PROCESSING_STAGE_LABELS[failure.stage]}失败`;
    element<HTMLElement>("processingErrorMessage").textContent = failure.message;
    element<HTMLElement>("processingErrorHint").textContent = failure.hint;
    processingErrorDiagnostic.textContent = redactError(
      formatProcessingDiagnostics(failure, {
        version: hasExtensionRuntime ? chrome.runtime.getManifest().version : "preview",
        videoUrl: video.sourceUrl,
        model: runSettings.model,
        protocol: runSettings.protocol,
        segmentCount: video.segments.length,
        characterCount: video.segments.reduce((sum, segment) => sum + segment.text.length, 0),
        elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
        occurredAt: new Date().toISOString(),
        activity: formatCompletionProgress(progress),
      }),
      runSettings.apiKey,
    );
    processingError.hidden = false;
    statusDot.classList.add("is-error");
    updateProcessButton();
    processingError.scrollIntoView({ block: "nearest" });
  } finally {
    window.clearInterval(progressTimer);
    if (activeSummaryController === controller) activeSummaryController = undefined;
    cancelButton.hidden = true;
    processing = false;
    if (generation === loadingGeneration && currentVideo?.sourceKey === video.sourceKey) {
      statusDot.classList.remove("is-working");
      if (!isCurrentRun()) {
        clearProcessingError();
        await reloadSummaryCache();
      }
    }
    processButton.disabled = currentVideo === null;
    updateProcessButton();
  }
}

function clearProcessingError(): void {
  processingError.hidden = true;
  processingErrorDiagnostic.textContent = "";
  element<HTMLDetailsElement>("processingErrorDetails").open = false;
  statusDot.classList.remove("is-error");
}

function hasReadingContent(): boolean {
  return Boolean(currentReading || currentChapters.length);
}

function clearSummary(): void {
  currentReading = null;
  currentOverview = null;
  currentChapters = [];
  currentTokenUsage = null;
}

function renderSummary(): void {
  readingView?.unmount();
  readingView = undefined;
  summaryList.replaceChildren();
  renderTokenUsage();
  chapterCount.textContent = currentChapters.length ? `${currentChapters.length} 章` : "等待处理";
  chapterCount.hidden = currentChapters.length === 0;
  followButton.hidden = currentChapters.length === 0;
  commandBar.hidden = !hasReadingContent();
  activeChapterId = "";

  if (currentReading && currentVideo) {
    readingView = mountReading(
      summaryList,
      currentReading,
      currentVideo.segments,
      settings.targetLanguage,
      () => panelPreferences.fontSize,
      (seconds) => void seekTo(seconds),
    );
  } else if (currentOverview && currentChapters.length) {
    summaryList.appendChild(
      createSummaryView(currentOverview, currentChapters, (seconds) => void seekTo(seconds)),
    );
  } else {
    const empty = document.createElement("div");
    empty.className = "summary-empty";
    const title = document.createElement("strong");
    title.textContent = "生成视频阅读页";
    const copy = document.createElement("span");
    copy.textContent = "模型会根据字幕选择适合这段视频的表达方式。";
    empty.append(title, copy);
    summaryList.appendChild(empty);
  }
  updateProcessButton();
}

async function reloadSummaryCache(): Promise<void> {
  const video = currentVideo;
  const runSettings = settings;
  clearSummary();
  await restoreSummaryCache();
  if (video !== currentVideo || runSettings !== settings) return;
  renderSummary();
  setStatus(hasReadingContent() ? "已载入当前设置的缓存" : "字幕已就绪", false);
}

async function restoreSummaryCache(): Promise<void> {
  if (!currentVideo) return;
  const video = currentVideo;
  const fingerprint = providerFingerprint(settings);
  const language = settings.targetLanguage;
  const generation = loadingGeneration;
  const sourceFingerprint = summarySourceFingerprint();
  const readingKey = summaryCacheKey();
  const key = summaryCacheKey(SUMMARY_PROMPT_VERSION);
  const contributionsKey = summaryCacheKey(10);
  const priorKey = summaryCacheKey(9);
  const outlineKey = summaryCacheKey(8);
  const previousKey = summaryCacheKey(7);
  const legacyKey = summaryCacheKey(6);
  const stored = await chrome.storage.local.get([
    readingKey,
    key,
    contributionsKey,
    priorKey,
    outlineKey,
    previousKey,
    legacyKey,
  ]);
  if (
    currentVideo !== video ||
    generation !== loadingGeneration ||
    providerFingerprint(settings) !== fingerprint ||
    settings.targetLanguage !== language
  )
    return;
  const readingCache = stored[readingKey] as ReadingCache | undefined;
  if (
    readingCache?.version === 8 &&
    readingCache.promptVersion === READING_PROMPT_VERSION &&
    readingCache.sourceKey === video.sourceKey &&
    readingCache.targetLanguage === language &&
    readingCache.providerFingerprint === fingerprint &&
    readingCache.sourceFingerprint === sourceFingerprint
  ) {
    try {
      currentReading = prepareReading(readVideoReading(readingCache.reading), video.segments);
      currentTokenUsage = isTokenUsage(readingCache.usage) ? readingCache.usage : null;
      return;
    } catch {
      // A corrupt reading cache can fall back to the previous summary for this video.
    }
  }

  const candidate =
    stored[key] ??
    stored[contributionsKey] ??
    stored[priorKey] ??
    stored[outlineKey] ??
    stored[previousKey] ??
    stored[legacyKey];
  const cache = candidate as SummaryCache | undefined;
  if (
    !cache ||
    !(
      (cache.version === 7 &&
        (cache.promptVersion === SUMMARY_PROMPT_VERSION || cache.promptVersion === 10)) ||
      (cache.version === 6 && (cache.promptVersion === 9 || cache.promptVersion === 8)) ||
      (cache.version === 5 && cache.promptVersion === 7) ||
      (cache.version === 4 && cache.promptVersion === 6)
    ) ||
    cache.sourceKey !== video.sourceKey ||
    cache.targetLanguage !== language ||
    cache.providerFingerprint !== fingerprint ||
    cache.sourceFingerprint !== sourceFingerprint ||
    !isVideoOverview(cache.overview) ||
    !Array.isArray(cache.chapters) ||
    cache.chapters.length > MAX_CHAPTERS
  )
    return;

  const outline: ChapterOutline[] = [];
  for (const cached of cache.chapters) {
    const segment = currentVideo.segments.find((item) => item.startMs === cached.startMs);
    if (!segment || !isSummaryContent(cached.content)) continue;
    outline.push({ startSegmentId: segment.id, ...cached.content });
  }
  if (outline[0]?.startSegmentId !== currentVideo.segments[0]?.id) return;
  currentOverview = {
    ...cache.overview,
    contributions:
      cache.version === 7
        ? readCachedContributions(cache.overview.contributions, currentVideo.segments)
        : undefined,
  };
  currentChapters = makeChapterBlocks(currentVideo.segments, outline);
  currentTokenUsage = isTokenUsage(cache.usage) ? cache.usage : null;
}

async function saveReadingCache(): Promise<void> {
  if (!currentVideo || !currentReading) return;
  const { html, css } = currentReading;
  const cache: ReadingCache = {
    version: 8,
    promptVersion: READING_PROMPT_VERSION,
    sourceKey: currentVideo.sourceKey,
    targetLanguage: settings.targetLanguage,
    providerFingerprint: providerFingerprint(settings),
    sourceFingerprint: summarySourceFingerprint(),
    reading: { html, css },
    ...(currentTokenUsage ? { usage: currentTokenUsage } : {}),
    updatedAt: Date.now(),
  };
  await chrome.storage.local.set({ [summaryCacheKey()]: cache });
}

function summaryCacheKey(promptVersion = READING_PROMPT_VERSION): string {
  if (!currentVideo) return "video_parallel_summary_empty";
  return summaryCacheStorageKey(
    currentVideo,
    settings.targetLanguage,
    providerFingerprint(settings),
    promptVersion,
  );
}

function summarySourceFingerprint(): string {
  return hashString(
    (currentVideo?.segments ?? [])
      .map((segment) => `${segment.id}|${segment.startMs}|${segment.text}`)
      .join("\n"),
  );
}

function updateProcessButton(): void {
  processButtonLabel.textContent = !processingError.hidden
    ? "重试处理"
    : hasReadingContent()
      ? "重新处理"
      : "开始处理";
}

function renderTokenUsage(): void {
  if (!currentTokenUsage) {
    tokenUsage.hidden = true;
    tokenUsage.textContent = "";
    return;
  }
  tokenUsage.textContent = `输入 ${formatTokenCount(currentTokenUsage.inputTokens)} · 输出 ${formatTokenCount(currentTokenUsage.outputTokens)} tokens`;
  tokenUsage.hidden = false;
}

function formatTokenCount(value: number): string {
  return value.toLocaleString("zh-CN");
}

function ensureProviderConfigured(): boolean {
  if (settings.model && (settings.apiKey || !providerRequiresApiKey(settings))) return true;
  showToast("先配置 AI Provider 和 API Key");
  openSettings();
  return false;
}

function startPlaybackTracking(): void {
  stopPlaybackTracking();
  playbackTimer = window.setInterval(() => void syncPlayback(), 750);
  void syncPlayback();
}

function stopPlaybackTracking(): void {
  if (playbackTimer !== undefined) window.clearInterval(playbackTimer);
  playbackTimer = undefined;
  activeChapterId = "";
}

async function syncPlayback(): Promise<void> {
  if (!currentVideo || currentChapters.length === 0 || document.hidden) return;
  const response = await sendMessage({ type: "GET_PLAYBACK_TIME", tabId: currentVideo.tabId });
  if (!response.ok || typeof response.seconds !== "number") return;
  const chapter = activeChapterAt(response.seconds * 1000);
  if (!chapter || chapter.id === activeChapterId) return;

  summaryList.querySelector(".chapter-detail.is-active")?.classList.remove("is-active");
  const card = summaryList.querySelector<HTMLElement>(
    `[data-chapter-id="${CSS.escape(chapter.id)}"]`,
  );
  card?.classList.add("is-active");
  followVisibleChapter(card ?? null, settings.autoFollow && Boolean(activeChapterId));
  activeChapterId = chapter.id;
}

function activeChapterAt(timeMs: number): SummaryBlock | null {
  let match: SummaryBlock | null = null;
  for (const chapter of currentChapters) {
    if (chapter.startMs > timeMs) break;
    match = chapter;
  }
  return match;
}

async function seekTo(seconds: number): Promise<void> {
  if (!currentVideo) return;
  if (!hasExtensionRuntime) {
    showToast("示例预览中没有正在播放的视频");
    return;
  }
  const response = await sendMessage({ type: "SEEK", tabId: currentVideo.tabId, seconds });
  if (!response.ok) showToast(response.error || "跳转失败");
}

function toggleFollow(): void {
  settings = { ...settings, autoFollow: !settings.autoFollow };
  updateToolbarState();
  void chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

async function setPanelFontSize(fontSize: PanelFontSize): Promise<void> {
  panelPreferences = normalizePanelPreferences({ fontSize });
  applyPanelPreferences();
  setFontSizeMenuOpen(false);
  if (hasExtensionRuntime) {
    await chrome.storage.local.set({ [PANEL_PREFERENCES_KEY]: panelPreferences });
  }
}

function applyPanelPreferences(): void {
  document.documentElement.dataset.summaryFontSize = panelPreferences.fontSize;
  readingView?.updateFontSize();
  for (const option of fontSizeOptions) {
    option.setAttribute(
      "aria-pressed",
      String(option.dataset.fontSize === panelPreferences.fontSize),
    );
  }
  const labels: Record<PanelFontSize, string> = {
    small: "小",
    standard: "标准",
    large: "大",
  };
  fontSizeButton.setAttribute("aria-label", `内容字号：${labels[panelPreferences.fontSize]}`);
}

function setFontSizeMenuOpen(open: boolean): void {
  fontSizeMenu.hidden = !open;
  fontSizeButton.setAttribute("aria-expanded", String(open));
}

async function copyMarkdown(): Promise<void> {
  const markdown = currentMarkdown();
  if (!markdown) {
    showToast("请先生成视频阅读页");
    return;
  }
  await navigator.clipboard.writeText(markdown);
  showToast("内容已复制");
}

function exportMarkdown(): void {
  const markdown = currentMarkdown();
  if (!markdown || !currentVideo) {
    showToast("请先生成视频阅读页");
    return;
  }
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${sanitizeFilename(currentVideo.title)}-summary.md`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Markdown 已导出");
}

function currentMarkdown(): string | null {
  if (!currentVideo) return null;
  const video = {
    title: currentVideo.title,
    channel: currentVideo.channel,
    url: currentVideo.sourceUrl,
    sourceLanguage: currentVideo.sourceLanguage,
    summaryLanguage: TARGET_LANGUAGE_LABELS[settings.targetLanguage] ?? settings.targetLanguage,
  };
  if (currentReading) return buildReadingMarkdown(video, currentReading.markdown);
  if (!currentOverview || currentChapters.length === 0) return null;
  return buildSummaryMarkdown(video, currentOverview, currentChapters);
}

function updateToolbarState(): void {
  followButton.setAttribute("aria-pressed", String(settings.autoFollow));
  followButton.setAttribute("aria-label", `跟随播放：${settings.autoFollow ? "已开启" : "已关闭"}`);
  followButton.title = settings.autoFollow ? "跟随播放已开启" : "自由滚动";
  followButtonLabel.textContent = settings.autoFollow ? "跟随" : "自由";
}

function setStatus(message: string, working: boolean): void {
  statusText.textContent = message;
  statusText.title = message;
  statusDot.classList.toggle("is-working", working);
}

function showState(state: "loading" | "empty" | "workspace"): void {
  loadingState.hidden = state !== "loading";
  emptyState.hidden = state !== "empty";
  workspace.hidden = state !== "workspace";
  commandBar.hidden = state !== "workspace" || !hasReadingContent();
}

function openSettings(): void {
  if (!hasExtensionRuntime) {
    showToast("扩展安装后可打开模型设置");
    return;
  }
  void sendMessage({ type: "OPEN_OPTIONS" });
}

function showToast(message: string): void {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 3200);
}

function hashString(input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function isSummaryContent(value: unknown): value is SummaryContent {
  if (!value || typeof value !== "object") return false;
  const content = value as Partial<SummaryContent>;
  return (
    typeof content.title === "string" &&
    Boolean(content.title.trim()) &&
    typeof content.summary === "string" &&
    Boolean(content.summary.trim()) &&
    Array.isArray(content.keyPoints) &&
    content.keyPoints.every((point) => typeof point === "string")
  );
}

function isVideoOverview(value: unknown): value is VideoOverview {
  if (!value || typeof value !== "object") return false;
  const overview = value as Partial<VideoOverview>;
  return (
    typeof overview.summary === "string" &&
    Boolean(overview.summary.trim()) &&
    Array.isArray(overview.keyPoints) &&
    overview.keyPoints.length > 0 &&
    overview.keyPoints.every((point) => typeof point === "string" && Boolean(point.trim()))
  );
}

function isTokenUsage(value: unknown): value is TokenUsage {
  if (!value || typeof value !== "object") return false;
  const usage = value as Partial<TokenUsage>;
  return (
    Number.isSafeInteger(usage.inputTokens) &&
    Number(usage.inputTokens) >= 0 &&
    Number.isSafeInteger(usage.outputTokens) &&
    Number(usage.outputTokens) >= 0
  );
}

async function sendMessage(message: Record<string, unknown>): Promise<RuntimeResponse> {
  return chrome.runtime.sendMessage(message) as Promise<RuntimeResponse>;
}

function renderLocalPreview(): void {
  currentVideo = {
    tabId: 1,
    platform: "youtube",
    videoId: "preview",
    sourceKey: "youtube:preview",
    sourceUrl: "https://www.youtube.com/watch?v=preview",
    title: "How context becomes infrastructure for AI agents",
    channel: "video-parallel preview",
    durationSeconds: 302,
    sourceLanguage: "en",
    segments: [
      { id: "s0", startMs: 0, durationMs: 65_000, text: "Agents need live context." },
      { id: "s1", startMs: 65_000, durationMs: 88_000, text: "Retrieval alone is not enough." },
      { id: "s2", startMs: 153_000, durationMs: 81_000, text: "Context becomes a service." },
      { id: "s3", startMs: 234_000, durationMs: 68_000, text: "Teams need clear boundaries." },
    ],
  };
  currentReading = prepareReading(
    {
      html: `<article class="preview">
        <h1>上下文怎么供给智能体？</h1>
        <p>切换架构，看看谁负责更新来源和检查访问权限。</p>
        <fieldset class="modes"><legend>上下文来源</legend>
          <label><input id="snapshot" type="radio" name="mode" checked> 一次性检索</label>
          <label><input id="service" type="radio" name="mode"> 独立上下文层</label>
        </fieldset>
        <section class="snapshot">
          <ol><li>智能体发起检索</li><li>资料附进当前任务</li><li>变化后重新获取</li></ol>
          <p>每次检索获得当时的信息。任务继续运行时，应用要自行识别过期内容。</p>
          <button data-segment="s1">回看例子</button>
        </section>
        <section class="service">
          <ol><li>跟踪来源和更新</li><li>检查访问权限</li><li>把相关上下文交给智能体</li></ol>
          <p>应用可以把更新和权限检查交给上下文服务，集中处理来源变化。</p>
          <button data-segment="s2">回看例子</button>
        </section>
      </article>`,
      css: `
        .preview { background: #f9fbfc; border-top: 3px solid #008f7c; padding: 1rem; }
        .preview h1 { font-size: 1.6rem; line-height: 1.2; margin: 0; }
        .modes { display: flex; flex-wrap: wrap; gap: .55rem 1rem; border: 1px solid #c6d1d8; }
        .modes label { display: inline-flex; align-items: center; gap: .2rem; cursor: pointer; }
        .preview ol { margin: 1rem 0; padding: 0; list-style-position: inside; }
        .preview li { padding: .4rem .6rem; border-left: 2px solid #008f7c; background: #e6f2f0; margin-bottom: .25rem; }
        .preview:has(#snapshot:checked) .service, .preview:has(#service:checked) .snapshot { display: none; }
      `,
    },
    currentVideo.segments,
  );
  renderVideo();
  setStatus("示例预览 · 不会调用模型", false);
  showState("workspace");
}

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}
