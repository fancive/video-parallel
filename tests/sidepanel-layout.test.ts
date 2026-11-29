import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("side panel keeps playback controls in the compact masthead", async () => {
  const html = await readFile("public/sidepanel.html", "utf8");
  const css = await readFile("public/sidepanel.css", "utf8");
  const masthead = html.slice(html.indexOf('<header class="masthead">'), html.indexOf("</header>"));
  const workspace = html.slice(html.indexOf('<section class="workspace"'), html.indexOf("</main>"));

  for (const id of ["followButton", "processButton", "fontSizeButton", "settingsButton"]) {
    assert.match(masthead, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(masthead, /wordmark|video<span>parallel/);
  assert.doesNotMatch(
    html,
    /id="(?:videoTitle|channelName|languageChip|summaryStatus|summaryTitle)"/,
  );
  assert.doesNotMatch(html, /<h2|Content map|简体中文章节概要/);
  assert.match(workspace, /aria-label="视频阅读内容"/);
  assert.match(workspace, /id="tokenUsage" hidden/);
  assert.doesNotMatch(css, /\.outline-button\s*\{/);
  assert.match(css, /\.token-usage\s*\{/);
  assert.match(workspace, /id="commandBar"/);
  assert.doesNotMatch(css, /\.command-bar\s*\{[^}]*position:\s*fixed/s);
});

test("reading size preferences scale text separately from layout units", async () => {
  const css = await readFile("public/reading-frame.css", "utf8");
  for (const size of ["small", "large"]) {
    const rule = css.match(new RegExp(`:root\\[data-font-size="${size}"\\]\\s*\\{([^}]*)\\}`));
    assert.ok(rule?.[1]);
    assert.match(rule[1], /--reading-text-scale\s*:/);
    assert.doesNotMatch(rule[1], /(?:font(?:-size)?|zoom)\s*:/);
  }
  assert.match(css, /\[data-reading-text\]\s*\{[^}]*font-size:[^}]*var\(--reading-text-scale\)/);
});
