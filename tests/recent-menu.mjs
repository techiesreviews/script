import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as Aside from "../public/aside.js";
import { functionSource } from "./helpers.mjs";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const menuCode = source.slice(source.indexOf("let recentChannel;"), source.indexOf('$("#menuOpen").addEventListener'));

export function menu() {
  const document = { activeElement: null }, listeners = {};
  let broadcast;
  class BroadcastChannel {
    addEventListener(type, fn) { if (type === "message") broadcast = fn; }
    postMessage() {}
  }
  const element = (_, className, attrs) => ({
    ...attrs,
    className, children: [], dataset: {}, hidden: false, disabled: false, isConnected: true,
    removeAttribute(key) { delete this[key]; },
    toggleAttribute(key, on) { if (on) this[key] = ""; else this.removeAttribute(key); },
    replaceWith(child) {
      const parent = this.parentElement;
      parent.children[parent.children.indexOf(this)] = child;
      child.parentElement = parent;
      this.isConnected = false;
    },
    append(...items) {
      for (const child of items) child.parentElement = this;
      this.children.push(...items);
    },
    insertBefore(child, next) {
      child.parentElement = this;
      this.children.splice(this.children.indexOf(next), 0, child);
    },
    replaceChildren(...items) {
      if (document.activeElement?.parentElement?.parentElement === this) document.activeElement = null;
      for (const child of this.children) {
        child.isConnected = false;
        for (const button of child.children) button.isConnected = false;
      }
      this.children = [];
      this.append(...items);
    },
    addEventListener(type, fn) { this[type] = fn; },
    focus() { document.activeElement = this; }, setAttribute(key, value) { this[key] = value; }, insertAdjacentHTML() {}, hidePopover() {}, matches: () => true,
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === "." + child.className) return child;
        const match = child.querySelector?.(selector);
        if (match) return match;
      }
    },
  });
  const list = element(), search = element(), popover = element(), notice = element(), opened = [];
  const rows = () => list.children.filter((el) => el.className === "scripts__row");
  const visible = () => rows().filter((el) => !el.hidden);
  const names = () => visible().map((el) => el.children[0].children[0].textContent);
  const $ = (selector) => {
    if (selector === "#scriptNotice") return notice;
    if (selector === "#scriptList") return list;
    if (selector === "#scriptSearch") return search;
    if (selector === "#scriptMenu") return popover;
    if (selector.endsWith(" .scripts__open")) return (selector.includes(":not([hidden])") ? visible() : rows())[0]?.children[0];
  };
  let reads = 0;
  const context = vm.createContext({
    asides: [], store: new Map(), checkDeletedScripts() {}, showDeleted() {},
    recoveryRow: () => element("button", "scripts__recover"),
    copies: {
      prepareRemoval: async ({ name, handle }) => ({ name, handle, modified: 1, bytes: new Uint8Array() }),
      elsewhere: async () => false,
    },
    document, BroadcastChannel, setTimeout, addEventListener(type, fn) { listeners[type] = fn; },
    $, $$: rows, h: element, Aside, clock: String, state: {}, fine: {}, icon: () => "", menuSlash: null,
    recentScripts: async () => { reads++; return ["Alpha", "Beta"].map((name) => ({ name, handle: { name } })); },
    sameFile: async (a, b) => a?.name === b?.name, keptFor: async () => null, openRecent: async (handle) => opened.push(handle.name),
  });
  vm.runInContext(source.slice(source.indexOf("let askedSeq ="), source.indexOf("let making =")), context);
  vm.runInContext(functionSource("displayName"), context);
  vm.runInContext(functionSource("rowEnd"), context);
  vm.runInContext(menuCode, context);
  return {
    context, rowData: vm.runInContext("rowData", context), names, opened, list, search, document, listeners, broadcast,
    close() { popover.matches = () => false; popover.toggle({ newState: "closed" }); },
    reads: () => reads,
    open: () => popover.toggle({ newState: "open" }),
    type(value) { search.value = value; return search.input(); },
    enter: () => search.keydown({ key: "Enter", preventDefault() {} }),
  };
}
