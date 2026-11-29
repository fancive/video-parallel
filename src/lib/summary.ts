import { parseContributions } from "./contributions";
import { TARGET_LANGUAGE_LABELS } from "./settings";
import type { ChapterOutline, SummaryBlock, TranscriptSegment, VideoOverview } from "./types";

export const SUMMARY_PROMPT_VERSION = 11;
export const MAX_CHAPTER_TRANSCRIPT_SEGMENTS = 2000;
export const MAX_CHAPTER_TRANSCRIPT_CHARACTERS = 100_000;
export const MAX_CHAPTERS = 8;

export interface GeneratedSummary {
  overview: VideoOverview;
  chapters: ChapterOutline[];
}

export function buildSummaryMessages(
  segments: TranscriptSegment[],
  targetLanguage: string,
  videoTitle: string,
): Array<{ role: "system" | "user"; content: string }> {
  const language = TARGET_LANGUAGE_LABELS[targetLanguage] ?? targetLanguage;
  const languageInstruction =
    TARGET_LANGUAGE_INSTRUCTIONS[targetLanguage] ??
    `Write every user-facing string value in ${language}.`;
  const firstId = segments[0]?.id ?? "";
  return [
    {
      role: "system",
      content: [
        `Analyze the complete video transcript. The required output language is ${language}.`,
        languageInstruction,
        `Every user-facing JSON string value must be written in ${language}, including overview.summary, every overview.keyPoints item, and every chapter title, summary, and keyPoints item.`,
        "Do not switch back to the transcript language or the language used in these instructions. Proper names, product names, code, and exact quotations may remain unchanged when necessary.",
        "Choose chapter boundaries from real topic, argument, speaker-intent, or narrative transitions.",
        "Do not split at equal time intervals and do not create a new chapter merely because time has passed.",
        "Use fewer, broader chapters when one idea continues; use a boundary only when the viewer benefits from a new heading.",
        `The first chapter must start at segment id ${firstId}. Every startSegmentId must exactly match an input id.`,
        `Return no more than ${MAX_CHAPTERS} chapters in chronological order. Cover the complete transcript without gaps.`,
        "Before the chapters, write ONE concise sentence stating the main conclusion or theme of the complete video and 3-5 key takeaways that capture its main claims, conclusions, and important caveats.",
        "For each chapter, write a specific title, a concise 2-3 sentence summary, and 2-4 evidence-based key points.",
        "Use only claims supported by the transcript. Preserve names, numbers, caveats, and uncertainty.",
        "Extract the video's MAIN CONTRIBUTIONS across the complete content, not one item per chapter and not chapter headings or takeaways reworded. Return 1-3 substantive contributions, using fewer when warranted; never pad the list.",
        "A contribution can be an explanatory perspective, useful method, supported evidence, synthesis, or practical experience. For each, title states what it offers, problem states the specific difficulty addressed, value explains why it is useful, and boundary states supported limits (empty string if no limit is given). Use short, concrete sentences in the required output language.",
        "Do not claim first-ever novelty, breakthroughs, superiority, or compare with an invented baseline. Distinguish this video's value from verified originality. Do not add external knowledge or unsupported personal advice.",
        "Each contribution must cite 1-3 distinct evidenceSegmentIds from the supplied transcript supporting it. If no clear contribution is supported, return items:[] and a concrete emptyReason; otherwise emptyReason is an empty string.",
        'Include every required field. boundary and emptyReason must always be strings, never null or omitted; use "" when appropriate. evidenceSegmentIds and startSegmentId must copy exact transcript id strings, not numeric indices, timestamps, ranges, or translated labels.',
        `Return only JSON with this shape: {"overview":{"summary":"…","keyPoints":["…"],"contributions":{"items":[{"title":"…","problem":"…","value":"…","boundary":"…","evidenceSegmentIds":[${JSON.stringify(firstId)}]}],"emptyReason":""}},"chapters":[{"startSegmentId":${JSON.stringify(firstId)},"title":"…","summary":"…","keyPoints":["…"]}]}. The example uses the first input id only to show the format; select actual supporting ids for contributions and actual chapter starts. Keep property names unchanged; replace every ellipsis with text in the required output language. Do not translate any id.`,
      ].join("\n"),
    },
    {
      role: "user",
      content: JSON.stringify({
        outputLanguage: language,
        videoTitle,
        transcript: segments.map(({ id, startMs, text }) => ({ id, startMs, text })),
      }),
    },
  ];
}

const TARGET_LANGUAGE_INSTRUCTIONS: Record<string, string> = {
  "zh-CN": "所有面向用户的文本都必须使用简体中文。",
  "zh-TW": "所有面向使用者的文字都必須使用繁體中文。",
  ja: "ユーザー向けのテキストは、すべて日本語で記述してください。",
  ko: "사용자에게 표시되는 모든 텍스트는 한국어로 작성하세요.",
  en: "Write all user-facing text in English.",
  fr: "Rédigez tout le texte destiné à l’utilisateur en français.",
  de: "Verfassen Sie alle für Benutzer sichtbaren Texte auf Deutsch.",
  es: "Escribe en español todo el texto visible para el usuario.",
};

export function parseSummaryResponse(
  responseText: string,
  segments: TranscriptSegment[],
): GeneratedSummary {
  const parsed = parseLooseJson(responseText) as {
    overview?: unknown;
    chapters?: unknown;
  };
  const overview = parseOverview(parsed.overview);
  if (!Array.isArray(parsed.chapters)) throw new Error("AI 未返回章节列表。");

  const order = new Map(segments.map((segment, index) => [segment.id, index]));
  const seen = new Set<string>();
  const chapters: ChapterOutline[] = [];
  for (const value of parsed.chapters) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    if (
      typeof item.startSegmentId !== "string" ||
      typeof item.title !== "string" ||
      typeof item.summary !== "string" ||
      !order.has(item.startSegmentId) ||
      seen.has(item.startSegmentId)
    ) {
      continue;
    }
    const title = item.title.trim();
    const summary = item.summary.trim();
    const keyPoints = Array.isArray(item.keyPoints)
      ? item.keyPoints
          .filter((point): point is string => typeof point === "string")
          .map((point) => point.trim())
          .filter(Boolean)
          .slice(0, 4)
      : [];
    if (!title || !summary) continue;
    seen.add(item.startSegmentId);
    chapters.push({ startSegmentId: item.startSegmentId, title, summary, keyPoints });
  }

  chapters.sort(
    (left, right) =>
      (order.get(left.startSegmentId) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(right.startSegmentId) ?? Number.MAX_SAFE_INTEGER),
  );
  if (chapters.length === 0) throw new Error("AI 返回的章节内容无法解析。");
  if (chapters[0]?.startSegmentId !== segments[0]?.id) {
    throw new Error("AI 返回的章节没有覆盖视频开头。");
  }
  if (chapters.length > MAX_CHAPTERS)
    throw new Error(`AI 返回的章节超过 ${MAX_CHAPTERS} 章，请合并相关话题并保留全文内容。`);
  const rawOverview = parsed.overview as Record<string, unknown>;
  overview.contributions = parseContributions(rawOverview.contributions, segments);
  return { overview, chapters };
}

function parseOverview(value: unknown): VideoOverview {
  if (!value || typeof value !== "object") throw new Error("AI 未返回全文要点。");
  const overview = value as Record<string, unknown>;
  const summary = typeof overview.summary === "string" ? overview.summary.trim() : "";
  const keyPoints = Array.isArray(overview.keyPoints)
    ? overview.keyPoints
        .filter((point): point is string => typeof point === "string")
        .map((point) => point.trim())
        .filter(Boolean)
        .slice(0, 5)
    : [];
  if (!summary || keyPoints.length === 0) throw new Error("AI 返回的全文要点无法解析。");
  return { summary, keyPoints };
}

export function makeChapterBlocks(
  segments: TranscriptSegment[],
  outline: ChapterOutline[],
): SummaryBlock[] {
  const segmentIndex = new Map(segments.map((segment, index) => [segment.id, index]));
  return outline.flatMap((chapter, index) => {
    const startIndex = segmentIndex.get(chapter.startSegmentId);
    if (startIndex === undefined) return [];
    const next = outline[index + 1];
    const nextIndex = next ? segmentIndex.get(next.startSegmentId) : undefined;
    const endIndex = nextIndex === undefined ? segments.length : nextIndex;
    const first = segments[startIndex];
    const last = segments[endIndex - 1];
    if (!first || !last || endIndex <= startIndex) return [];
    return [
      {
        id: `c${index}-${Math.floor(first.startMs)}`,
        startMs: first.startMs,
        endMs: last.startMs + last.durationMs,
        content: {
          title: chapter.title,
          summary: chapter.summary,
          keyPoints: chapter.keyPoints,
        },
      },
    ];
  });
}

export function parseLooseJson(responseText: string): unknown {
  let cleaned = responseText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "");
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    return JSON.parse(cleaned.replace(/,(\s*[}\]])/g, "$1"));
  }
}
