import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0"));
const docs = new Map();
for (const file of tracked) {
  if (!/^(?:CHANGELOG\.md|README\.md|docs\/.*\.md)$/.test(file)) continue;
  const body = readFileSync(file, "utf8").replace(/^\x60{3}.*?^\x60{3}/gms, "");
  const anchors = new Set([...body.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)].map(m => m[1]));
  for (const [, title] of body.matchAll(/^#{1,6} +(.+)$/gm)) {
    const base = title.trim().toLowerCase().replace(/<[^>]*>/g, "").replace(/[^\p{L}\p{N} _-]/gu, "").replaceAll(" ", "-");
    let id = base;
    for (let n = 1; anchors.has(id); n++) id = base + "-" + n;
    anchors.add(id);
  }
  docs.set(file, { body, anchors });
}

let links = 0;
for (const [file, { body }] of docs) {
  for (const [, md, html] of body.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)) {
    const url = md ?? html;
    if (/^(?:https?:|mailto:|\/\/)/i.test(url)) continue;
    const [path, hash] = url.split("#").map(decodeURIComponent);
    const target = path ? posix.join(posix.dirname(file), path) : file;
    links++;
    if (!tracked.has(target) || (hash && !docs.get(target)?.anchors.has(hash))) {
      console.error(file, "→", url, "missing file or heading");
      process.exitCode = 1;
    }
  }
}
console.log("Checked", links, "local references across", docs.size, "documents");
