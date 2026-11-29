const content = document.querySelector<HTMLElement>("#readingContent");
const style = document.querySelector<HTMLStyleElement>("#generatedStyle");
if (!content || !style) throw new Error("Missing reading frame elements.");

const parentOrigin = `${window.location.protocol}//${window.location.host}`;
const notify = (message: object) => window.parent.postMessage(message, parentOrigin);

new ResizeObserver(() => {
  notify({
    type: "resize",
    height: Math.max(content.scrollHeight, content.getBoundingClientRect().bottom),
  });
}).observe(content);

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window.parent || event.origin !== parentOrigin) return;
  const message = event.data;
  if (
    message?.type === "render" &&
    typeof message.html === "string" &&
    typeof message.css === "string"
  ) {
    if (typeof message.language === "string") document.documentElement.lang = message.language;
    style.textContent = message.css;
    content.innerHTML = message.html;
    wrapReadingText(content);
  }
  if (message?.type === "font-size" && ["small", "standard", "large"].includes(message.value)) {
    document.documentElement.dataset.fontSize = message.value;
  }
});

function wrapReadingText(root: HTMLElement): void {
  // Give text its own size without changing the em or rem units used by surrounding layout.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text);

  for (const text of textNodes) {
    const parent = text.parentElement;
    if (!parent || !text.data.trim()) continue;

    let wrapper: Element;
    if (parent instanceof SVGElement && ["text", "tspan", "textPath"].includes(parent.localName)) {
      wrapper = document.createElementNS(parent.namespaceURI, "tspan");
    } else if (parent instanceof HTMLElement && !parent.closest("select, textarea")) {
      wrapper = document.createElement("reading-text");
    } else {
      continue;
    }
    wrapper.setAttribute("data-reading-text", "");
    text.replaceWith(wrapper);
    wrapper.append(text);
  }
}

content.addEventListener("click", (event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const source = event.target.closest<HTMLElement>("button[data-segment], a[data-segment]");
  if (!source?.dataset.segment) return;
  if (source.localName === "a") event.preventDefault();
  notify({ type: "seek", id: source.dataset.segment });
});
