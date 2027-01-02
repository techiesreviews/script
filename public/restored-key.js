// Where Restore puts a draft back: its own place in local storage per Deleted scripts record and per draft in it, which
// the editor reads as a copy from a closed tab. deleted-scripts.js writes these keys and unsaved.js knows them again.
export const restoredKey = (id, number, name) => "tabDraft:restore" + id.replaceAll("-", "") + "-" + number + ":" + name;

// The name Restore gives a script: its own, shortened when needed, with 32 random characters.
export function restoredName(original, random) {
  const dot = original.lastIndexOf(".");
  const extension = dot > 0 ? original.slice(dot) : ".md";
  const title = (dot > 0 ? original.slice(0, dot) : original).replace(/-restored-[a-f0-9]{32}$/i, "");
  const suffix = "-restored-" + random;
  // Keep the editor's 100-unit base and fit the whole filename in 255 UTF-8 bytes.
  const encoder = new TextEncoder();
  let room = 255 - encoder.encode(suffix + extension).length;
  let stem = "";
  for (const letter of title || "Script") {
    const size = encoder.encode(letter).length;
    if (size > room || stem.length + letter.length + suffix.length > 100) break;
    stem += letter;
    room -= size;
  }
  if (!stem) throw new Error("Script extension too long");
  return stem.trimEnd() + suffix + extension;
}

// Whether `name` is one Restore gives a script called `original`: made again from its random part, it is the same.
export function restoredFrom(name, original) {
  const random = typeof name === "string" && /-restored-([0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15})\.[^.]*$/.exec(name)?.[1];
  try { return !!random && restoredName(original, random) === name; } catch { return false; }
}
