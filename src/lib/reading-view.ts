import DOMPurify from "dompurify";
import TurndownService from "turndown";
import { tables } from "turndown-plugin-gfm";
import type { PanelFontSize } from "./panel-preferences";
import type { VideoReading } from "./reading";
import { formatTimecode } from "./transcript";
import type { TranscriptSegment } from "./types";

export interface PreparedReading extends VideoReading {
  markdown: string;
}

export function prepareReading(
  reading: VideoReading,
  segments: TranscriptSegment[],
): PreparedReading {
  const content = document.createElement("div");
  content.append(
    DOMPurify.sanitize(reading.html, {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { html: true, svg: true, svgFilters: true },
      ADD_ATTR: [
        "data-segment",
        "data-label",
        "popovertarget",
        "popovertargetaction",
        "popover",
        "name",
      ],
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: [
        "base",
        "form",
        "iframe",
        "link",
        "meta",
        "object",
        "script",
        "style",
        "template",
      ],
      FORBID_ATTR: [
        "action",
        "attributionsrc",
        "download",
        "formaction",
        "ping",
        "poster",
        "src",
        "srcset",
        "target",
      ],
    }),
  );
  for (const element of content.querySelectorAll("[href], [xlink\\:href]")) {
    for (const name of ["href", "xlink:href"]) {
      const value = element.getAttribute(name);
      if (value !== null && !/^#[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u.test(value))
        element.removeAttribute(name);
    }
  }
  for (const input of content.querySelectorAll("input")) {
    if (!["checkbox", "radio", "range"].includes(input.type)) input.remove();
  }
  if (/\battr\(\s*data-label\b/i.test(reading.css)) restoreTableLabels(content);
  const captions = new Map(segments.map(({ id, startMs }) => [id, startMs]));
  for (const element of content.querySelectorAll("[data-segment]")) {
    const id = element.getAttribute("data-segment")?.trim() ?? "";
    const startMs = captions.get(id);
    const isButton = element.localName === "button";
    const isLink =
      element.localName === "a" && element.namespaceURI === "http://www.w3.org/1999/xhtml";
    const label = element.textContent?.trim().replace(/\s*(?:\d+:)?\d{1,2}:\d{2}$/u, "");
    if (startMs === undefined || (!isButton && !isLink)) {
      element.removeAttribute("data-segment");
      if (isButton && !element.hasAttribute("popovertarget")) element.replaceWith(label ?? "");
      continue;
    }

    const time = formatTimecode(startMs);
    if (element.closest(".reading-article figcaption")) {
      // The renderer owns citation controls even when the figure has its own CSS.
      element.removeAttribute("class");
      element.removeAttribute("style");
    }
    element.setAttribute("data-segment", id);
    if (isButton) element.setAttribute("type", "button");
    if (isLink) element.setAttribute("href", "#");
    element.setAttribute("title", `跳转到 ${time}`);
    element.textContent = label ? `${label} ${time}` : time;
  }
  if (!content.textContent?.trim() && !content.querySelector("svg"))
    throw new Error("AI 返回的 HTML 页面没有可阅读的内容。");

  const html = content.innerHTML;
  for (const diagram of content.querySelectorAll("svg")) {
    const label = diagram.getAttribute("aria-label") ?? diagram.querySelector("title")?.textContent;
    const details = [...diagram.querySelectorAll("desc, text")].map((node) =>
      node.textContent?.trim(),
    );
    const caption = document.createElement("p");
    caption.textContent = [label, ...details].filter(Boolean).join(" · ");
    diagram.replaceWith(caption);
  }
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  converter.use(tables);
  converter.addRule("readingFlowContext", {
    filter: (node) => node.matches(".reading-flow > li > strong + span"),
    replacement: (text) => ` · ${text}`,
  });
  return { ...reading, html, markdown: converter.turndown(content) };
}

function restoreTableLabels(content: HTMLElement): void {
  // Older cached pages lost data-label during sanitization. Simple column headers
  // let us restore those responsive labels without another model request.
  for (const table of content.querySelectorAll("table")) {
    const headerRows = table.tHead?.rows;
    const headerRow = headerRows?.[0];
    if (headerRows?.length !== 1 || !headerRow) continue;
    const headers = [...headerRow.cells];
    if (headers.some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1)) continue;
    for (const row of table.rows) {
      const cells = [...row.cells];
      if (
        cells.length !== headers.length ||
        cells.some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1)
      )
        continue;
      for (const cell of cells) {
        if (cell.localName !== "td" || cell.dataset.label?.trim()) continue;
        const label = headers[cell.cellIndex]?.textContent?.trim();
        if (label) cell.dataset.label = label;
      }
    }
  }
}

export function mountReading(
  parent: HTMLElement,
  reading: VideoReading,
  segments: TranscriptSegment[],
  language: string,
  getFontSize: () => PanelFontSize,
  seek: (seconds: number) => void,
): { updateFontSize: () => void; unmount: () => void } {
  const frame = document.createElement("iframe");
  frame.className = "reading-frame";
  frame.title = "视频阅读页";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = "reading-frame.html";
  const send = (message: object) => frame.contentWindow?.postMessage(message, "*");
  const updateFontSize = () => send({ type: "font-size", value: getFontSize() });
  const cited = new Map(segments.map(({ id, startMs }) => [id, startMs / 1000]));
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== "null") return;
    const message = event.data;
    if (message?.type === "resize" && Number.isFinite(message.height)) {
      frame.style.height = `${Math.min(20_000, Math.max(80, Math.ceil(message.height)))}px`;
    }
    if (message?.type === "seek" && typeof message.id === "string") {
      const seconds = cited.get(message.id);
      if (seconds !== undefined) seek(seconds);
    }
  };
  window.addEventListener("message", receive);
  frame.addEventListener("load", () => {
    send({ type: "render", html: reading.html, css: reading.css, language });
    updateFontSize();
  });
  parent.append(frame);
  return {
    updateFontSize,
    unmount: () => {
      window.removeEventListener("message", receive);
      frame.remove();
    },
  };
}
