// Gives every block of commands on the page a button that copies it, without the prompts.
for (const pre of document.querySelectorAll<HTMLPreElement>(".text pre, pre[data-copy]")) {
  const box = document.createElement("div"), button = document.createElement("button");
  box.className = "copy";
  button.type = "button";
  button.textContent = "Copy";
  pre.replaceWith(box);
  box.append(pre, button);
  button.addEventListener("click", async () => {
    const text = pre.textContent!.replace(/^\$ /gm, "").trimEnd() + "\n";
    button.textContent = await navigator.clipboard.writeText(text).then(() => "Copied", () => "Select to copy");
    setTimeout(() => (button.textContent = "Copy"), 1800);
  });
}
