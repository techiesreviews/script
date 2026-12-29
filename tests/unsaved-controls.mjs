import { readFileSync } from "node:fs";
import { mountUnsaved } from "../public/unsaved-page.js";

const page = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");

function control() {
  return {
    children: [], hidden: false, textContent: "", focus() { this.focused = true; },
    append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; },
    click() { return this.onclick(); },
  };
}

export async function openReader(load) {
  const controls = Object.fromEntries([...page("unsaved.html").matchAll(/ id="([^"]+)"/g)].map(m => [m[1], control()]));
  const doc = { getElementById: id => controls[id], createElement: control };
  const downloads = [];
  await mountUnsaved(doc, load, (blob, filename) => downloads.push({ blob, filename }));
  const buttons = () => controls.copies.children.map(li => li.children[0]);
  return { ...controls, buttons, downloads };
}
