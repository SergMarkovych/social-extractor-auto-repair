#!/usr/bin/env node
// ============================================================================
// repair-agent.mjs — local bridge between the extension and Claude Code.
//
// The extension CANNOT launch programs on the PC (browser sandbox). This
// agent closes the gap: it runs in the background, listens on localhost,
// accepts a job from the extension (text + log + structure + files), runs
// Claude Code itself per CLAUDE.md, and returns status back to the extension.
// No Native Messaging, registry, or ID binding — just simple localhost HTTP.
//
// Start:   node repair-agent.mjs
// Auto-start on Windows login — see install-agent.ps1.
//
// Flow:
//   POST /repair  { repair-job/v1 }      -> { jobId }   (starts the work)
//   GET  /status?job=<id>                -> { state, step, verdict }
//   state: working | done | error
// ============================================================================

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 7345;
// Project root = the folder containing CLAUDE.md (one level above scripts/).
const AGENT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = join(AGENT_DIR, "..");
const INCOMING = join(PROJECT_DIR, "incoming");
const DONE = join(PROJECT_DIR, "incoming", "done");
mkdirSync(INCOMING, { recursive: true });
mkdirSync(DONE, { recursive: true });

const jobs = new Map(); // jobId -> { state, step, verdict }

// Allow requests only from the extension (chrome-extension://…) or a non-browser
// caller (no Origin header — e.g. a local CLI). Browsers ALWAYS attach an Origin
// on cross-origin requests, so a malicious web page cannot reach us without an
// http(s):// (or "null") Origin — which we reject. This is the real defense:
// CORS only governs reading the response, not the side effect of POST /repair,
// which spawns Claude Code with skipped permissions.
function originAllowed(req) {
  const o = req.headers.origin;
  return o === undefined || o.startsWith("chrome-extension://");
}

function cors(req, res) {
  const o = req.headers.origin;
  // Reflect only a trusted extension origin; never echo a web origin or "*".
  if (o && o.startsWith("chrome-extension://")) {
    res.setHeader("Access-Control-Allow-Origin", o);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
}

const MAX_BODY = 50 * 1024 * 1024; // 50 MB hard cap — base64 attachments inflate.

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      if (over) return; // stop accumulating once over the cap (bounds memory)
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        resolve(null); // signal "too large"; the handler responds + closes
        return;
      }
      b += c;
    });
    req.on("end", () => { if (!over) resolve(b); });
    req.on("error", () => resolve(null));
  });
}

function setJob(id, patch) {
  jobs.set(id, { ...(jobs.get(id) || {}), ...patch });
}

/** Run Claude Code over the project with a job. Returns Promise<verdict>. */
function runClaude(jobId, jobFilePath, message) {
  return new Promise((resolve) => {
    setJob(jobId, { state: "working", step: "Claude is analyzing…" });

    // Claude Code instruction: read CLAUDE.md and the job, fix it, run the
    // gate, and WRITE the verdict as a single line to verdict.txt. The agent reads it.
    const verdictPath = join(PROJECT_DIR, "incoming", `verdict_${jobId}.txt`);
    const prompt =
      `Read CLAUDE.md. The user's job is in the file ${jobFilePath} ` +
      `(repair-job/v1: the message field is the user's request, ` +
      `plus log and domSnapshot for diagnostics, plus attached files). ` +
      `User's message: "${message}". ` +
      `Act per CLAUDE.md: diagnose, fix (selectors in config.ts ` +
      `or code), ALWAYS run the gate "node scripts/smoke-check.mjs", and ` +
      `only on a green gate write the final verdict as a SINGLE line to the file ` +
      `${verdictPath} (for example: "Done. Reload the extension and refresh ` +
      `the tab"). If it didn't work — write there what you need from the user.`;

    // claude -p "<prompt>"  — Claude Code's non-interactive (print) mode.
    // We write the prompt to a file and pass it via stdin so special chars/
    // brackets/quotes don't break shell parsing. --dangerously-skip-permissions so
    // the agent doesn't wait for confirmations in the background.
    const child = spawn(
      "claude",
      ["-p", "--dangerously-skip-permissions"],
      { cwd: PROJECT_DIR, shell: false },
    );
    child.stdin.write(prompt);
    child.stdin.end();

    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
      // rough progress: show the last non-empty line
      const last = out.trim().split("\n").filter(Boolean).pop();
      if (last) setJob(jobId, { state: "working", step: last.slice(0, 80) });
    });
    child.stderr.on("data", (d) => (out += d.toString()));

    child.on("close", () => {
      let verdict = "";
      if (existsSync(verdictPath)) {
        try { verdict = readFileSync(verdictPath, "utf-8").trim(); } catch { /* */ }
      }
      if (verdict) {
        resolve({ ok: true, verdict });
      } else {
        // no verdict file — take the tail of Claude's output as an explanation
        const tail = out.trim().split("\n").filter(Boolean).slice(-3).join(" ");
        resolve({ ok: false, verdict: tail || "Claude returned no verdict. Check the agent window." });
      }
    });

    child.on("error", (e) => {
      resolve({ ok: false, verdict: "Failed to launch claude: " + e.message + ". Is Claude Code installed and on PATH?" });
    });
  });
}

const server = createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  // Hard origin gate: reject any browser request that isn't the extension. This
  // is what stops a visited web page from triggering Claude on this machine.
  if (!originAllowed(req)) {
    res.writeHead(403);
    res.end(JSON.stringify({ error: "forbidden origin" }));
    return;
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === "POST" && url.pathname === "/repair") {
    const body = await readBody(req);
    if (body === null) {
      res.writeHead(413); res.end(JSON.stringify({ error: "body too large" }));
      req.destroy(); // stop the rest of the oversized upload
      return;
    }
    let job;
    try { job = JSON.parse(body); } catch {
      res.writeHead(400); res.end(JSON.stringify({ error: "bad json" })); return;
    }
    const jobId = "j" + Date.now().toString(36);

    // Save the job + attached files to disk so Claude can read them.
    const jobDir = join(INCOMING, jobId);
    mkdirSync(jobDir, { recursive: true });
    const jobFile = join(jobDir, "job.json");
    writeFileSync(jobFile, JSON.stringify(job, null, 2), "utf-8");
    for (const f of job.files || []) {
      // basename() strips any path component so f.name can't escape jobDir
      // ("../../evil" -> "evil"); skip empty / dot names.
      const name = basename(String(f?.name || ""));
      if (!name || name === "." || name === "..") continue;
      try { writeFileSync(join(jobDir, name), Buffer.from(String(f.b64 || ""), "base64")); } catch { /* */ }
    }

    setJob(jobId, { state: "working", step: "Job accepted…" });
    res.writeHead(200); res.end(JSON.stringify({ jobId }));

    console.log(`\n[${new Date().toISOString()}] New job ${jobId}: "${job.message || "(files)"}"`);
    runClaude(jobId, jobFile, job.message || "").then((r) => {
      setJob(jobId, { state: r.ok ? "done" : "error", verdict: r.verdict, step: "" });
      console.log(`[${jobId}] ${r.ok ? "DONE" : "ERROR"}: ${r.verdict}`);
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/status") {
    const id = url.searchParams.get("job");
    const s = jobs.get(id) || { state: "error", verdict: "Job not found." };
    res.writeHead(200); res.end(JSON.stringify(s));
    return;
  }

  if (req.method === "GET" && url.pathname === "/ping") {
    res.writeHead(200); res.end(JSON.stringify({ ok: true, agent: "repair-agent/v1" }));
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`repair-agent listening on http://localhost:${PORT}`);
  console.log(`Project: ${PROJECT_DIR}`);
  console.log("Waiting for jobs from the extension. Don't close this window (or set up auto-start via install-agent.ps1).");
});
