// Which commands Claude must ask about in a checkout Ather watches. Paseo plugins have no hook
// before a tool call, but a Claude "ask" rule fires even in bypass mode and reaches the plugin as a
// permission request. Ather answers those itself (server/watch.ts): held while away, allowed otherwise.

import { bareCommand, segments, withoutHeredocs } from "./ather/shell.mjs";
import type { Pack } from "./lane";

const COMMON = ["git push", "git merge", "git pull", "gh pr merge", "gh api"];

// No Unreal Editor rules: s2-ue-orchestrator already makes Editor launches and kills ask and answers
// them through its lease. Ather only refuses those (an `editor-restart` hold) when a window holds them,
// and never allows them, so it cannot take an answer that belongs to the Editor queue.

const WEB_TOOLS = [
  "vercel",
  "wrangler",
  "netlify",
  "firebase",
  "fly",
  "flyctl",
  "drizzle-kit",
  "prisma",
  "knex",
  "sequelize",
  "sequelize-cli",
  "typeorm",
  "supabase",
  "terraform",
  "tofu",
  "pulumi",
];
const WEB = [
  ...WEB_TOOLS,
  ...WEB_TOOLS.flatMap((tool) => [`npx ${tool}`, `pnpm exec ${tool}`, `pnpm dlx ${tool}`, `bunx ${tool}`, `yarn ${tool}`]),
  "npm publish",
  "pnpm publish",
  "yarn publish",
  "yarn npm publish",
  "bun publish",
  "gh secret",
  "gh variable",
];

// The command prefixes Ather asks about for a pack. `npm run <script>` is added for scripts that hold.
export function heldPrefixes(pack: Pack): string[] {
  const out = [...COMMON];
  if (pack.id === "web") {
    out.push(...WEB);
    const allKinds = ["merge", "push-main", ...pack.held.kinds];
    for (const [name, body] of Object.entries((pack.scripts ?? {}) as Record<string, string>)) {
      const holds = segments(String(body)).some((part: string) => pack.heldSegment(part, allKinds, { scripts: pack.scripts }) !== null || /\bgit\s+push\b/i.test(part));
      if (holds) out.push(`npm run ${name}`, `pnpm run ${name}`, `pnpm ${name}`, `yarn ${name}`, `bun run ${name}`);
    }
  }
  return [...new Set(out)];
}

export function askRules(prefixes: readonly string[], gateBriefs: boolean): string[] {
  const rules = prefixes.flatMap((prefix) => [`Bash(${prefix}:*)`, `PowerShell(${prefix}:*)`]);
  // The worker brief gate reads each Agent call's brief before it runs.
  if (gateBriefs) rules.push("Agent", "Task");
  return rules;
}

// Grouping starts a new command, as `;` does: `(time git merge …)`, `{ git push; }`.
const GROUPING = /[(){}]/g;
// One word that can come before the command itself: a shell keyword, a wrapper (`time`, `timeout 600`, `nohup`) or
// an env assignment. Taken off one at a time, so they can come in any order.
const LEADING_WORD = /^(?:do|then|else|elif|time|!|nohup|command|exec|env|timeout\s+(?:-\S+\s+)*\d+[smhd]?|[a-z_][a-z0-9_]*=\S*)\s+/;
// git's global options before its subcommand (`git -c credential.helper=… push`, `git -C dir merge`).
const GIT_GLOBALS = /^git(?:\s+(?:-[cC]\s+\S+|--[a-z-]+(?:=\S+)?|-[pP]))+(?=\s)/;

const isSubstitution = (text: string, at: number) => text[at] === "`" || (text[at] === "$" && text[at + 1] === "(");

// The index where the quote or substitution opening at `at` closes (the text's length when it never does).
function closeOf(text: string, at: number): number {
  const open = text[at];
  if (open === "'" || open === "`") {
    const end = text.indexOf(open, at + 1);
    return end < 0 ? text.length : end;
  }
  const isQuote = open === '"';
  let depth = 0;
  for (let i = isQuote ? at + 1 : at + 2; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\\") i += 1;
    else if (isQuote && char === '"') return i;
    else if (isSubstitution(text, i) || (!isQuote && (char === "'" || char === '"'))) i = closeOf(text, i);
    else if (!isQuote && char === "(") depth += 1;
    else if (!isQuote && char === ")" && depth-- === 0) return i;
  }
  return text.length;
}

// What a substitution at `at` runs, as runnable text between line breaks.
const substituted = (text: string, at: number, close: number) => `\n${runnable(text.slice(at + (text[at] === "`" ? 1 : 2), close))}\n`;

// The parts of a command line that run: quoted text becomes one word, but every command substitution, quoted
// or not (`echo "$(gh api … -q '.a')"`), stands as commands of its own.
function runnable(text: string): string {
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (isSubstitution(text, at)) {
      const close = closeOf(text, at);
      out += substituted(text, at, close);
      at = close;
    } else if (char === "'" || char === '"') {
      const close = closeOf(text, at);
      out += "Q";
      for (let i = at + 1; char === '"' && i < close; i += 1) {
        if (text[i] === "\\") i += 1;
        else if (isSubstitution(text, i)) {
          const end = closeOf(text, i);
          out += substituted(text, i, end);
          i = end;
        }
      }
      at = close;
    } else out += char;
  }
  return out;
}

// A segment's command: keywords, wrappers, env assignments, runners (`npx prisma` is the bare `prisma`) and git's
// global options taken off.
function commandOf(segment: string) {
  let text = segment.trim().toLowerCase();
  for (let before = ""; before !== text; ) {
    before = text;
    text = String(bareCommand(text.replace(LEADING_WORD, ""))).trim();
  }
  return text.replace(GIT_GLOBALS, "git");
}

// Whether a command asked only because of Ather's rules: one of the commands it runs starts with a held prefix.
export function isOurs(command: string, prefixes: readonly string[]) {
  const lower = prefixes.map((one) => one.toLowerCase());
  const starts = (text: string) => lower.some((prefix) => text === prefix || text.startsWith(`${prefix} `));
  return (segments(runnable(withoutHeredocs(command)).replace(GROUPING, "\n")) as string[]).some((segment) => starts(segment.trim().toLowerCase()) || starts(commandOf(segment)));
}
