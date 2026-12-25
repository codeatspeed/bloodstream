// Connects a View switch to the output it belongs to: the Markdown itself, or how it reads.
import { render } from "./render";

export function view(control: HTMLElement, source: HTMLElement) {
  const buttons = [...control.querySelectorAll<HTMLButtonElement>("button")], page = document.createElement("div");
  page.className = "md";
  page.tabIndex = 0;
  page.setAttribute("role", "region");
  page.setAttribute("aria-label", "Preview");
  page.hidden = true;
  source.after(page);
  let preview = false, markdown = true, text = source.textContent!, base: string | undefined, shown: string | undefined;
  const show = () => {
    const on = preview && markdown, key = `${base} ${text}`;
    // Only when it is looked at: a long page takes a moment.
    if (on && shown !== key) {
      page.innerHTML = render(text, base);
      shown = key;
    }
    source.hidden = on;
    page.hidden = !on;
    control.hidden = !markdown;
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(preview === (i === 1))));
  };
  buttons.forEach((b, i) => b.addEventListener("click", () => { preview = i === 1; show(); }));
  show();
  /** New output. `isMarkdown` is false for output that has no other way to be read. */
  return (next: string, isMarkdown = true, address?: string) => {
    source.textContent = text = next;
    markdown = isMarkdown;
    base = address;
    show();
  };
}
