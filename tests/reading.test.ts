import assert from "node:assert/strict";
import test from "node:test";
import { parseVideoReading } from "../src/lib/reading";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { generateVideoReading } from "../src/lib/summary-service";
import type { TranscriptSegment } from "../src/lib/types";

test("the reading format accepts a single paragraph without any required sections or CSS", () => {
  const html = "<p>一段话已经足够。</p>";
  assert.deepEqual(parseVideoReading(JSON.stringify({ html })), { html, css: "" });
  assert.throws(() => parseVideoReading('{"overview":{}}'), /未返回可显示的 HTML/);
});

test("long videos combine notes from every batch with original caption evidence before designing the page", async (t) => {
  const segments: TranscriptSegment[] = Array.from({ length: 2001 }, (_, index) => ({
    id: `segment-${index}`,
    startMs: index * 1234,
    durationMs: 1234,
    text: `Evidence ${index}: distinct source claim.`,
  }));
  let requestCount = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    requestCount++;
    const request = JSON.parse(String(options.body));
    const { transcript } = JSON.parse(request.messages[1].content);
    let output: unknown;
    if (requestCount <= 2) {
      assert.match(request.messages[0].content, /Condense this chronological portion/);
      assert.equal(transcript.length, requestCount === 1 ? 2000 : 1);
      output = { notes: [{ segmentId: transcript[0].id, text: `批次 ${requestCount} 的重点` }] };
    } else {
      assert.match(
        request.messages[0].content,
        /A simple video or a point with no meaningful visual relationship can use prose/,
      );
      assert.deepEqual(transcript, [
        {
          id: "segment-0",
          startMs: 0,
          text: "批次 1 的重点\nVerbatim caption: Evidence 0: distinct source claim.",
        },
        {
          id: "segment-2000",
          startMs: 2_468_000,
          text: "批次 2 的重点\nVerbatim caption: Evidence 2000: distinct source claim.",
        },
      ]);
      output = { html: '<svg aria-label="关系图"><text>关系</text></svg>' };
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(output) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
  });
  const result = await generateVideoReading(DEFAULT_SETTINGS, segments, "Long video", {
    prepare: (reading, input) => {
      assert.deepEqual(
        input.map(({ id }) => id),
        ["segment-0", "segment-2000"],
      );
      return reading;
    },
  });
  assert.equal(requestCount, 3);
  assert.match(result.html, /关系图/);
  assert.deepEqual(result.usage, { inputTokens: 30, outputTokens: 15 });
});
