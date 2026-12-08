// End-to-end run of the Paseo plugin's server (paseo/ather-automata/server) over a real git checkout: what the
// panel and the composer pill are given, through the same calls the daemon makes (homeView, act, runCommand,
// bandOf). Needs paseo/ather-automata's npm install; Paseo itself is not needed. Run from paseo/ather-automata:
// `node --import ./server/test-resolve.mjs --experimental-strip-types ../../dev/e2e/paseo.mts [report.md]`.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { checks, join, removeDir, runArgs, sandbox, until } from "./harness.mjs";

const { report: REPORT } = runArgs();
const BASE = sandbox("ather-paseo-");
const { expect, finish } = checks();
// The plugin keeps its store under PASEO_HOME, read when its modules load: set first.
process.env.PASEO_HOME = join(BASE, "paseo-home");
const { act, bandOf, homeView, runCommand } = await import("../../paseo/ather-automata/server/console.ts");

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const FEAT = "# Scale\n\n- Rev: 1\n- Status: active\n- Area: Web\n- Owner: Tin Nguyen\n- Branch: `feat/x`\n\n## Acceptance\n\n- [x] A1: scale reads from config.\n- [ ] A2: scale shows in the HUD.\n";

// A checkout on feat/x with a commit of its own; a teammate then changes the same line on main.
const origin = join(BASE, "origin.git");
const tree = join(BASE, "web");
git(BASE, "init", "-q", "--bare", origin);
git(BASE, "init", "-q", tree);
git(tree, "config", "user.name", "Tin Nguyen");
git(tree, "config", "user.email", "tin@example.com");
fs.mkdirSync(join(tree, "docs/intent/feat-x"), { recursive: true });
fs.mkdirSync(join(tree, "src"), { recursive: true });
fs.writeFileSync(join(tree, "docs/intent/feat-x/prompt.md"), FEAT);
fs.writeFileSync(join(tree, "src/a.js"), "export const scale = 1\n");
git(tree, "add", "-A");
git(tree, "commit", "-q", "-m", "start");
git(tree, "remote", "add", "origin", origin);
git(tree, "push", "-q", "origin", "main");
git(tree, "checkout", "-q", "-b", "feat/x");
fs.writeFileSync(join(tree, "src/a.js"), "export const scale = 2\n");
git(tree, "commit", "-q", "-am", "scale up");
const other = join(BASE, "other");
git(BASE, "clone", "-q", origin, other);
fs.writeFileSync(join(other, "src/a.js"), "export const scale = 0.5\n");
git(other, "-c", "user.name=Lena Park", "-c", "user.email=lena@example.com", "commit", "-q", "-am", "scale down");
git(other, "push", "-q", "origin", "main");

const AGENT = "paseo-agent-0001";
const view = () => homeView(AGENT, tree, true);
const items = async () => (await view()).needs.blocks.flatMap((block) => block.items);

const tracked = await runCommand(AGENT, tree, "ather", "intent feat-x");
expect("the agent tracks feat-x", /feat-x/.test(tracked), tracked);
const found = await until(async () => (await items()).some((one) => one.kind === "collide"));
const collide = (await items()).find((one) => one.kind === "collide");
expect("after the fetch, Needs you has the collision: the branch, the press, who changed the lines and where", found && collide?.label === "feat/x no longer merges cleanly into origin/main" && collide?.hint === "Bring origin/main into feat/x" && /▲ 1 overlap: origin\/main changed these lines .*\(Lena Park\)\. src\/a\.js:1/.test(collide?.detail ?? ""), collide);
const warned = await view();
expect("the merge line says it in warning", warned.merge.text === "▲ 1 overlap with origin/main · see Needs you" && warned.merge.isWarn, warned.merge);
const urgent = await bandOf(AGENT, tree);
expect("the composer pill says something needs you", urgent?.urgent === true && urgent.label === "1 needs you", urgent);

// Simple and Advanced (simple-view), the choice kept for the person.
const simpleSaid = await runCommand(AGENT, tree, "ather", "simple");
const simple = await view();
expect("/ather simple: the panel shows the title, status, Needs you, Needs attention, Next and the toggle", /\/ather advanced/.test(simpleSaid) && simple.shows.join(" ") === "title status needs attention next view" && simple.viewToggle === "Advanced view", [simpleSaid, simple.shows, simple.viewToggle]);
const pressed = await act(AGENT, tree, "pane", "");
const advanced = await view();
expect("the toggle brings every part back", /\/ather simple/.test(pressed) && advanced.shows.includes("merge") && advanced.shows.includes("crew") && advanced.viewToggle === "Simple view", [pressed, advanced.shows]);

// The agent brings main in: the next read finds nothing to bring, says it merges cleanly, and the pill is the stage.
try {
  git(tree, "merge", "-q", "origin/main");
} catch {
  fs.writeFileSync(join(tree, "src/a.js"), "export const scale = 1\n");
  git(tree, "commit", "-q", "-am", "merge main");
}
const clean = await until(async () => /^Merges cleanly into origin\/main · checked (just now|\dm ago)$/.test((await view()).merge.text));
expect("once main is merged in, the merge line says it merges cleanly", clean, (await view()).merge);
expect("… and Needs you no longer has it", !(await items()).some((one) => one.kind === "collide"), await items());
const pill = await bandOf(AGENT, tree);
expect("with nothing needing you, the composer pill is the tracked intent's stage", pill?.urgent === false && pill.label === "● Build 1/2 · feat-x", pill);

// Auto-track (0.7.0): another agent's commit `intent(feat-y)` tracks feat-y for it; once feat-y is completed, the
// next tick lets it go. The plugin's own turn-end and tick, with a stand-in daemon that only takes timeline notes.
const { onTurnEnded, tick } = await import("../../paseo/ather-automata/server/watch.ts");
const { ctxOf } = await import("../../paseo/ather-automata/server/lane.ts");
const state = await import("../../paseo/ather-automata/server/ather/state.mjs");
const notes: string[] = [];
const daemon = { agents: { ref: () => ({ timeline: { append: async (item: { data: { text: string } }) => void notes.push(item.data.text) }, refresh: async () => ({ agent: { status: "idle" } }) }) } };
const AUTO = { id: "paseo-agent-0002", cwd: tree, provider: "claude", workspaceId: null, parentAgentId: null, title: null };
const FEAT_Y = FEAT.replace("# Scale", "# Why").replace("- Branch: `feat/x`\n", "");
fs.mkdirSync(join(tree, "docs/intent/feat-y"), { recursive: true });
fs.writeFileSync(join(tree, "docs/intent/feat-y/prompt.md"), FEAT_Y);
const shell = (command: string) => ({ type: "tool_call", status: "completed", name: "Bash", detail: { type: "shell", command, output: "", exitCode: 0 } });
const turn = (items: unknown[]) => onTurnEnded({ agent: AUTO, timeline: [{ type: "user_message" }, ...items] } as never, { paseo: daemon } as never);
const pinnedOf = () => state.readPinned(ctxOf(AUTO as never).io as never);
await turn([shell('git commit -m "intent(feat-y): rev 1"')]);
expect("auto-track: an intent(feat-y) commit tracks feat-y for the agent, and its timeline says so", (await pinnedOf()) === "feat-y" && notes.includes("Now tracking feat-y: this session works on it. /ather untrack stops that."), [await pinnedOf(), notes]);
fs.writeFileSync(join(tree, "docs/intent/feat-y/prompt.md"), FEAT_Y.replace("- Status: active", "- Status: completed"));
await tick();
expect("auto-track: once feat-y is completed, the next tick lets it go", (await pinnedOf()) === null && notes.includes("Stopped tracking feat-y: it is completed or parked."), [await pinnedOf(), notes]);
// A write into another checkout's intent is tracked in that checkout, not the agent's.
const web2 = join(BASE, "web2");
git(BASE, "init", "-q", web2);
fs.mkdirSync(join(web2, "docs/intent/login"), { recursive: true });
fs.writeFileSync(join(web2, "docs/intent/login/prompt.md"), FEAT_Y);
const write = { type: "tool_call", status: "completed", name: "Write", detail: { type: "write", filePath: join(web2, "docs/intent/login/notes.md") } };
await turn([write]);
const trackedNow = await state.readTracked(ctxOf(AUTO as never).io as never);
expect("auto-track: a write into another checkout's intent tracks it in that checkout", trackedNow?.slug === "login" && trackedNow.root.toLowerCase() === web2.replace(/\\/g, "/").toLowerCase(), trackedNow);

// The ask rules Ather answers itself: a held command behind shell keywords, wrappers or git's global options is
// still one of its own; a held prefix only inside quotes, a heredoc or another command's arguments is not.
const { isOurs } = await import("../../paseo/ather-automata/server/rules.ts");
const HELD = ["git push", "git merge", "git pull", "gh pr merge", "gh api"];
const ours = [
  "cd /d/lanes/x && git -c credential.https://github.com.helper= -c 'credential.https://github.com.helper=!gh auth git-credential' push -q origin HEAD",
  "for n in 49 50; do gh pr merge $n --admin; done",
  "if true; then git push; fi",
  "timeout 600 git push -u origin x 2>&1 | tail -5",
  "git -C /d/x merge --no-edit abc",
  "GIT_X=1 git pull",
  "cd /d/x; git tag -f t HEAD >/dev/null; (time timeout 7000 git merge --no-commit --no-ff origin/main) > /c/tmp/m.log 2>&1",
  "GIT_TERMINAL_PROMPT=0 timeout 900 git push -u origin x 2>&1 | tail -3",
  'echo "gh: $(timeout 20 gh api rate_limit -q .rate.remaining 2>&1)"',
  "{ git push; } 2>&1",
  "M=$(gh pr merge 5 --admin)",
  `for n in 1 2; do echo "#$n: $(gh api repos/o/r/issues/$n/sub_issues --jq '[.[]|select(.state=="open")|.number]|join(" ")')"; done`,
  "echo `git pull`",
];
const notOurs = [
  "git commit -m 'fix push'",
  "git log --grep push",
  "echo git push",
  "cat <<'EOF'\ngit push\nEOF",
  "gh pr create --title 'gh api'",
  "git -c a=b status",
  'gh pr create --body "run (git push) later"',
  "awk '{ print \"git push\" }' f",
  'echo "${HOME}/git push"',
];
expect("isOurs: held commands behind keywords, wrappers and git's global options are Ather's", ours.every((one) => isOurs(one, HELD)), ours.filter((one) => !isOurs(one, HELD)));
expect("isOurs: a held prefix in quotes, a heredoc or arguments is not", notOurs.every((one) => !isOurs(one, HELD)), notOurs.filter((one) => isOurs(one, HELD)));

// A process that exits before reading its stdin (git failing at start) is reported, and the plugin keeps running.
const { run } = await import("../../paseo/ather-automata/server/io.ts");
const early = await run(["git", "-C", join(BASE, "no-such-folder"), "cat-file", "--batch"], { stdin: "HEAD:a\n".repeat(200000) });
expect("run: stdin to a process that exited at once fails that call, not the plugin", early.exitCode !== 0, early);

removeDir(BASE);
finish({ title: "Ather Automata for Paseo: the server over a real checkout", report: REPORT });
