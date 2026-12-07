#!/usr/bin/env node
// PreToolUse guard for the story-workflow plugin.
//
// The agents' prompts say "never push to a base branch", "never force-push",
// "never commit to develop". A prompt is a request; this hook is the lock.
// It reads the pending Bash/PowerShell command from stdin and answers:
//   deny  -> the command is blocked and the agent is told why
//   ask   -> the user is prompted before it runs
//   (nothing) -> allowed
//
// It is a safety net against agent mistakes, not a sandbox: it parses plain
// `git ...` commands (including chained ones) and does not see through
// scripts, aliases or `git checkout x && git commit` (it checks the branch
// that is checked out when the command starts).
//
// Config (environment variables):
//   STORY_WORKFLOW_PROTECTED_BRANCHES  comma list, default "develop,development"
//   STORY_WORKFLOW_GUARD=off           disable the guard for this session
//
// Requires only `node` (already a requirement of the plugin).

"use strict";

const { execFileSync } = require("node:child_process");

if ((process.env.STORY_WORKFLOW_GUARD || "").toLowerCase() === "off") process.exit(0);

const PROTECTED = (process.env.STORY_WORKFLOW_PROTECTED_BRANCHES || "develop,development")
  .split(",").map((s) => s.trim()).filter(Boolean);

// Split a command line into segments (&&, ||, ;, |, newline) and words,
// honouring single and double quotes.
function segments(command) {
  const out = [];
  let words = [], cur = "", quote = null, has = false;
  const endWord = () => { if (has) { words.push(cur); cur = ""; has = false; } };
  const endSeg = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null; else cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === "\n" || c === ";") { endSeg(); continue; }
    if ((c === "&" || c === "|") ) {
      endSeg();
      if (command[i + 1] === c) i++;
      continue;
    }
    if (/\s/.test(c)) { endWord(); continue; }
    cur += c; has = true;
  }
  endSeg();
  return out;
}

// Locate `git [-C dir] [-c k=v] <sub> args...` in a word list.
function parseGit(words) {
  const gi = words.findIndex((w) => /(^|[\\/])git(\.exe)?$/i.test(w));
  if (gi === -1) return null;
  let dir = null, i = gi + 1;
  while (i < words.length && words[i].startsWith("-")) {
    if (words[i] === "-C" && words[i + 1]) { dir = words[i + 1]; i += 2; }
    else if (words[i] === "-c" && words[i + 1]) i += 2;
    else i += 1;
  }
  if (i >= words.length) return null;
  return { dir, sub: words[i], args: words.slice(i + 1) };
}

function currentBranch(cwd, dir) {
  try {
    const args = [];
    if (dir) args.push("-C", dir);
    args.push("branch", "--show-current");
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
}

function dstOf(refspec) {
  let r = refspec.replace(/^\+/, "");
  if (r.includes(":")) r = r.split(":").pop();
  return r.replace(/^refs\/heads\//, "");
}

function check(words, cwd) {
  const g = parseGit(words);
  if (!g) return null;
  const { sub, args, dir } = g;
  const flags = args.filter((a) => a.startsWith("-"));
  const plain = args.filter((a) => !a.startsWith("-"));

  if (sub === "push") {
    if (flags.some((f) => f === "--all" || f === "--mirror"))
      return ["deny", "git push --all/--mirror would push the protected base branches. Push the task branch by name."];
    const refspecs = plain.slice(1); // plain[0] is the remote
    for (const rs of refspecs) {
      if (PROTECTED.includes(dstOf(rs)))
        return ["deny", `Pushing to the base branch '${dstOf(rs)}' is not allowed. Push the task branch and open a PR.`];
    }
    const forced = flags.some((f) => f === "-f" || f === "--force" || f.startsWith("--force-with-lease") || f === "--force-if-includes")
      || refspecs.some((rs) => rs.startsWith("+"));
    if (refspecs.length === 0) {
      const b = currentBranch(cwd, dir);
      if (b && PROTECTED.includes(b))
        return ["deny", `The checked-out branch '${b}' is a protected base branch; a bare 'git push' would publish it.`];
    }
    if (forced) return ["ask", "Force-push requested. The workflow never force-pushes; confirm only if you really intend to."];
    return null;
  }

  if (["commit", "merge", "cherry-pick", "revert"].includes(sub)) {
    // Fast-forwarding the base branch to origin is part of the workflow (git-manager), not a commit.
    if (sub === "merge" && flags.includes("--ff-only")) return null;
    const b = currentBranch(cwd, dir);
    if (b && PROTECTED.includes(b))
      return ["ask", `You are on the protected base branch '${b}'. Workflow commits belong on the task branch. Confirm to proceed.`];
    return null;
  }

  if (sub === "reset" && flags.includes("--hard"))
    return ["ask", "git reset --hard discards work. The workflow never discards the user's changes without asking."];
  if (sub === "clean" && flags.some((f) => /^-[a-z]*f/i.test(f) || f === "--force"))
    return ["ask", "git clean -f deletes untracked files. Confirm first."];
  if (sub === "stash" && !["list", "show"].includes(plain[0]))
    return ["ask", "git stash hides the user's changes. The workflow never stashes without asking."];
  if (sub === "branch" && flags.some((f) => f === "-D" || (f === "--force" && flags.includes("-d"))))
    return ["ask", "Force-deleting a branch can lose unmerged commits. Confirm first."];
  return null;
}

let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.exit(0); } // never break the session on bad input
  const command = input && input.tool_input && input.tool_input.command;
  if (typeof command !== "string") process.exit(0);
  const cwd = input.cwd || process.cwd();

  let verdict = null;
  for (const words of segments(command)) {
    const v = check(words, cwd);
    if (v && (v[0] === "deny" || !verdict)) verdict = v;
    if (verdict && verdict[0] === "deny") break;
  }
  if (!verdict) process.exit(0);

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: verdict[0],
      permissionDecisionReason: `[story-workflow guard] ${verdict[1]}`,
    },
  }));
  process.exit(0);
});
