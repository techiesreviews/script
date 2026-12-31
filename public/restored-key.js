// Where Restore puts a draft back: its own place in local storage per Deleted scripts record and per draft in it, which
// the editor reads as a copy from a closed tab. deleted-scripts.js writes these keys and unsaved.js knows them again.
export const restoredKey = (id, number, name) => "tabDraft:restore" + id.replaceAll("-", "") + "-" + number + ":" + name;
