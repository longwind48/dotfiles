// Cmd-click a file or folder path in a terminal: open it in nvim (see open.js).
// Binary files and paths that don't exist fall through to macOS's opener.
import { openInNvim } from "./open.js";

export async function handleLink({ link, source }) {
  if (source?.machine) return "pass"; // remote terminal: its files aren't here
  const ok = await openInNvim({ raw: link.raw, path: link.path, line: link.line, column: link.column, cwd: source?.cwd });
  return ok ? "handled" : "pass";
}
