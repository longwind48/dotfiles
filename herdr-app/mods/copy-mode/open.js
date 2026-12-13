// Shared by link.js (Cmd-click) and main.js (copy mode `o`): find a path in some terminal text and
// open it in nvim in a split to the right. Folders open in neo-tree with nvim's cwd there.
import { run, exec } from "herdr";

const BINARY = /\.(png|jpe?g|gif|webp|heic|svg|ico|pdf|docx?|xlsx?|pptx?|key|numbers|pages|zip|gz|tgz|dmg|pkg|mp[34]|mov|wav|m4a)$/i;

// Prints the first candidate that exists (d/f prefix = folder/file), with ~ expanded and
// relative paths resolved against the terminal's cwd.
const RESOLVE = 'for p; do case $p in "~"|"~/"*) p="$HOME${p#"~"}";; esac; '
  + 'if [ -d "$p" ]; then cd "$p" && printf "d%s" "$PWD"; exit 0; fi; '
  + 'if [ -e "$p" ]; then printf "f%s" "$p"; exit 0; fi; done; exit 1';

const PUNCT = /^[`'"(<\[]+|[`'",.;:)>\]]+$/g;
const clean = (s) => s.replace(PUNCT, "").replace(/(:\d+(:\d+)?|#L\d+.*)$/, "");

// Text may be a whole wrapped block. Try the known path, then the longest leading run of
// words (paths with spaces), then each word.
export function candidates(raw, path = null) {
  const w = raw.trim().split(/\s+/);
  return [...new Set([path, ...w.map((_, i) => w.slice(0, w.length - i).join(" ")), ...w].filter(Boolean).map(clean).filter(Boolean))];
}

// Returns false when nothing in the text exists locally (or it's a binary file).
export async function openInNvim({ raw, path = null, line, column, cwd }) {
  const r = await exec("sh", ["-c", RESOLVE, "sh", ...candidates(raw, path)], { cwd: cwd ?? undefined });
  if (r.code !== 0 || BINARY.test(r.stdout)) return false;
  const dir = r.stdout[0] === "d";
  const found = r.stdout.slice(1);
  if (!line) [, line, column] = raw.trim().split(/\s+/)[0].replace(PUNCT, "").match(/:(\d+)(?::(\d+))?$/) ?? [];
  const argv = ["nvim"];
  if (!dir && line) argv.push(column ? `+call cursor(${line},${column})` : `+${line}`);
  argv.push(found);
  run("terminal.open", { argv, folder: dir ? found : cwd ?? undefined, place: "right" });
  return true;
}
