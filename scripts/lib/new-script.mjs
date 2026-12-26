// A new script with a title and one spoken line, typed in; shared by the browser checks.
import { setTimeout as sleep } from "node:timers/promises";

export async function newScript(page, title) {
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  await page.send("Input.insertText", { text: title });
  await page.key("Enter", "Enter", 13, "\r");
  await page.send("Input.insertText", { text: "Hello there my friend." });
  await sleep(300);
}
