<div align="center">

# video-parallel

### See what the video is explaining.

Turn YouTube and Bilibili captions into a reading page designed for each video. The model can write a short explanation, draw a diagram, or build an interactive comparison in the Chrome side panel.

[![Latest release](https://img.shields.io/github/v/release/fancive/video-parallel?display_name=tag&sort=semver&style=flat-square&color=f05b43)](https://github.com/fancive/video-parallel/releases/latest) [![CI](https://github.com/fancive/video-parallel/actions/workflows/ci.yml/badge.svg)](https://github.com/fancive/video-parallel/actions/workflows/ci.yml) [![Chrome 116+](https://img.shields.io/badge/Chrome-116%2B-2f59ff?style=flat-square&logo=googlechrome&logoColor=white)](#requirements) [![Manifest V3](https://img.shields.io/badge/Manifest-V3-15212b?style=flat-square)](public/manifest.json) [![Local-first](https://img.shields.io/badge/data-local--first-008f7c?style=flat-square)](PRIVACY.md) [![MIT License](https://img.shields.io/github/license/fancive/video-parallel?style=flat-square)](LICENSE)

[Install from latest release](#install-from-github-release) · [Build from source](#build-from-source) · [How it works](#how-it-works) · [Privacy](PRIVACY.md)

</div>

## Why video-parallel?

The extension reads caption tracks already available on YouTube and Bilibili. It does not upload
audio or depend on a transcript proxy. The complete transcript is sent to your configured provider
only when you explicitly click **Process video**.

For Bilibili, a visible subtitle burned into the picture is not a readable CC track. If no track
is returned, check the player’s CC menu and your login state, then reload the video. Audio
transcription and OCR are not currently supported.

## Install from GitHub Release

The release zip is a ready-to-use extension package:

1. Open the [latest release](https://github.com/fancive/video-parallel/releases/latest).
2. Download the `video-parallel-v*.zip` asset.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Drag the downloaded zip onto the extensions page.

If drag-and-drop is unavailable in your browser, unzip the package, click **Load unpacked**, and
select the extracted directory.

## Build from source

```bash
git clone https://github.com/fancive/video-parallel.git
cd video-parallel
npm install
npm run build
```

Then load the generated build:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the generated `dist/` directory.
4. Open the extension settings, choose a Provider, and add its API Key. Click **Fetch available
   models**, choose one from the Model dropdown, or enter a Model ID manually; then use **Test
   connection** before saving.
5. Visit a standard YouTube `watch` page or Bilibili `/video/BV...` page with captions, then click
   **Summary** in the video action bar.

Bilibili exposes caption-track URLs only to signed-in viewers. Sign in to Bilibili in the same
browser profile before reading a Bilibili video; the extension uses that existing page session but
does not read or store cookie values.

For a local Ollama server, use `http://localhost:11434/v1` and leave the API Key empty.

## What you get

- The model chooses the structure and medium for each video. It can use prose, diagrams and
  charts, or interactive elements such as expandable explanations and comparisons you can switch
  between. A summary, chapter list, and charts are optional.
- Source buttons jump to real caption timestamps. The model is instructed to preserve caveats,
  label meaningful visual information, and use data supported by the captions.
- The reading page is stored locally. Existing chapter-summary caches remain readable with their
  playback controls. Use **Process again** to generate a reading page for an older cache.
- Copy or export the page as Markdown. The export includes text, tables with headers, source
  timestamps, and available diagram labels.
- Small, standard, and large side-panel reading sizes. The model uses the output language selected
  in settings, with caches isolated by video, language, endpoint, model, and prompt version.

## How it works

```text
YouTube or Bilibili captions + segment IDs + timestamps
        ↓
Model chooses the content, layout, visuals, and interactions
        ↓
Isolated side-panel page → local cache and Markdown export
```

Generated pages use HTML, CSS, inline SVG, and native browser controls. The extension sanitizes
the markup and renders the page in a sandbox with no access to extension settings, video tabs,
or external assets. Source jumps use the extension's verified caption timestamps.

> [!NOTE]
> Transcripts over 2,000 caption segments or 100,000 characters are processed in chronological
> batches. Each batch becomes compact notes with selected original captions for evidence. The
> model designs a single page from all batches. Progress and any available token usage cover the
> full operation, including retries. The total deadline remains 10 minutes.

## Providers and models

The settings page includes 11 presets across three request protocols, plus a Custom connection.
Preset model names are suggestions rather than a fixed allowlist. **Fetch available models** reads
the current account's model endpoint and puts the returned IDs in a real Model dropdown. Selecting
one synchronizes the editable Model ID field, which continues to accept any manually entered ID.

| Protocol | Built-in Provider presets | Model discovery |
| --- | --- | --- |
| OpenAI-compatible | DeepSeek, OpenAI, xAI, Mistral, OpenRouter, Groq, Together AI, Cerebras | `GET /models` |
| Anthropic Messages | Anthropic | `GET /v1/models` |
| Gemini GenerateContent | Google Gemini | `GET /v1beta/models` |
| OpenAI-compatible local | Ollama or another local server | `GET /models`; API Key optional |
| Custom | Any HTTPS endpoint using one of the three protocols | Standard model-list endpoint for the selected protocol |

Every preset supplies a default Base URL and a short model suggestion list. The extension still
uses the live model-list response and a small **Test connection** generation request as the useful
availability checks; a catalog entry alone does not guarantee that a model is enabled for an
account. The test request may incur a minimal Provider charge.

Non-local endpoints must use HTTPS. Saving settings requests optional host access only for the
configured origin.

## Privacy by design

> [!IMPORTANT]
> The complete transcript and video title are sent directly to the AI Provider you configure.
> Provider settings, API Keys, and summary caches stay in `chrome.storage.local`, but Chrome local
> storage is not an encrypted password vault. Use a dedicated Key with a spending limit.

Permissions are deliberately scoped:

- YouTube and Bilibili host access reads video metadata, caption tracks, and playback time on their
  standard video pages.
- `sidePanel` displays the video reading workspace.
- `storage` keeps settings, Keys, and summary caches locally.
- `tabs` and `scripting` read player state and seek playback in the target video tab.
- AI endpoint access is optional and requested for the configured origin when settings are saved.

Read the complete [Privacy Policy](PRIVACY.md) and [Security Policy](SECURITY.md) before processing
private, confidential, or regulated material.

## Troubleshooting processing failures

After updating or reloading the extension, refresh any video pages that were already open.
Their previous content scripts can report `Extension context invalidated`. The page button now
handles this state and offers an explicit refresh action; ordinary open failures remain retryable.

Processing errors stay visible in the Side Panel until the next attempt or video load. The panel
shows the failed stage, the original error and a suggested next step. **Copy error details** includes
the video URL, model, subtitle size, elapsed time, extension version and HTTP status when available;
it excludes the API Key and transcript text.

Source links with a valid caption ID remain clickable. Unresolvable references lose their jump
action while the rest of the page stays readable. If the response lacks usable HTML, the model
gets one automatic correction attempt. Diagnostics describe the validation error without
printing the rejected page.

Starting in **0.1.17**, DeepSeek summaries use streaming responses. The panel shows whether the
connection is waiting, the model is thinking, or the summary is being generated. Received character
counts indicate progress; token usage still comes exclusively from the Provider's usage response.
Thinking content is neither displayed nor cached, and incomplete streams are rejected.

Starting in **0.1.18**, the 2 MiB response limit applies separately to each pending streaming event
and the retained summary text, measured in UTF-8 bytes. Repeated event metadata and discarded
thinking content no longer accumulate toward a whole-stream limit. Non-streaming response bodies
remain capped at 2 MiB. Size-limit errors identify the receiving stage and the specific limit.

Requests now run in the Side Panel, so long summaries do not depend on Chrome's background-worker
lifetime. Keep the panel open while processing. **Cancel**, closing the panel, switching videos, or
changing the model connection cancels the active request. Previously generated summaries remain
available when a new attempt fails or is cancelled.

The old fixed 120-second deadline is replaced by a **120-second timeout without received data** and
a **10-minute total deadline**, including retries. Provider keep-alives and output reset the idle
timer; they do not extend the total deadline. Other Providers retain their existing JSON protocol.
HTTP 401/403, 429 and 5xx errors have separate guidance for permissions, rate limits and service
failures. These errors do not by themselves mean that a video's captions are missing.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| macOS `Option+Shift+9` | Open or close the summary Side Panel |
| Other platforms `Alt+Shift+P` | Open or close the summary Side Panel |
| `Alt+Shift+S` | Open the Side Panel and process the current video |

Shortcuts can be customized at `chrome://extensions/shortcuts`.

## Requirements

- Chrome 116 or later.
- A standard `youtube.com/watch` or `bilibili.com/video/BV...` page with a readable native or
  automatically generated caption track.
- A signed-in Bilibili session when processing Bilibili captions.
- A supported AI endpoint: OpenAI-compatible `/chat/completions`, Anthropic `/messages`, or Gemini
  `generateContent`. The model must be able to return a JSON object containing a readable HTML fragment.

YouTube Shorts, live streams, Bilibili bangumi pages, local ASR, and audio-upload transcription are
not currently supported. Chrome Web Store installation and automatic updates are not available yet.

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run check
npm run package
```

`npm run package` creates `release/video-parallel-v<version>.zip`.

## CI and releases

- **CI** runs `npm ci` and the complete package gate on pushes to `main`, pull requests, and manual
  dispatches. Successful runs retain the extension zip as a workflow artifact for 14 days.
- **Release** validates that the tag, `package.json`, and Chrome Manifest versions match, reruns the
  complete package gate, then creates a GitHub Release and uploads the installable zip.
- Pushing a `v*` tag publishes automatically. Existing tags can be published through the Release
  workflow's manual `tag` input.

## Roadmap

- Add real YouTube and Bilibili end-to-end coverage with Playwright and Chrome extension mode.
- Publish a Chrome Web Store release with automatic updates.

## License

[MIT](LICENSE)
