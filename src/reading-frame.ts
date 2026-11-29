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
  }
  if (message?.type === "font-size" && ["small", "standard", "large"].includes(message.value)) {
    document.documentElement.dataset.fontSize = message.value;
  }
});

content.addEventListener("click", (event) => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const source = event.target.closest<HTMLElement>("button[data-segment], a[data-segment]");
  if (!source?.dataset.segment) return;
  if (source.localName === "a") event.preventDefault();
  notify({ type: "seek", id: source.dataset.segment });
});
