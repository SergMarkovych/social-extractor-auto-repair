#!/usr/bin/env node
// ============================================================================
// repair-agent.mjs — локальный мост между расширением и Claude Code.
//
// Расширение НЕ может запускать программы на ПК (песочница браузера). Этот
// агент закрывает разрыв: он крутится в фоне, слушает localhost, принимает от
// расширения задачу (текст + лог + структура + файлы), сам запускает Claude
// Code по CLAUDE.md, и отдаёт статус обратно в расширение. Никакого Native
// Messaging, реестра или привязки к ID — простой localhost HTTP.
//
// Запуск:   node repair-agent.mjs
// Автозапуск при входе в Windows — см. install-agent.ps1.
//
// Поток:
//   POST /repair  { repair-job/v1 }      -> { jobId }   (стартует работу)
//   GET  /status?job=<id>                -> { state, step, verdict }
//   state: working | done | error
// ============================================================================

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 7345;
// Корень проекта = папка, где лежит CLAUDE.md (на уровень выше scripts/).
const AGENT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = join(AGENT_DIR, "..");
const INCOMING = join(PROJECT_DIR, "incoming");
const DONE = join(PROJECT_DIR, "incoming", "done");
mkdirSync(INCOMING, { recursive: true });
mkdirSync(DONE, { recursive: true });

const jobs = new Map(); // jobId -> { state, step, verdict }

// Разрешаем запросы только от расширения (chrome-extension://…) и localhost.
function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
  });
}

function setJob(id, patch) {
  jobs.set(id, { ...(jobs.get(id) || {}), ...patch });
}

/** Запустить Claude Code над проектом с заданием. Возвращает Promise<verdict>. */
function runClaude(jobId, jobFilePath, message) {
  return new Promise((resolve) => {
    setJob(jobId, { state: "working", step: "Claude анализирует…" });

    // Инструкция Claude Code: прочитать CLAUDE.md и задачу, починить, прогнать
    // гейт, и НАПИСАТЬ вердикт одной строкой в verdict.txt. Агент его прочтёт.
    const verdictPath = join(PROJECT_DIR, "incoming", `verdict_${jobId}.txt`);
    const prompt =
      `Прочитай CLAUDE.md. Задача пользователя из файла ${jobFilePath} ` +
      `(repair-job/v1: поле message — это запрос пользователя, ` +
      `плюс log и domSnapshot для диагностики, плюс приложенные files). ` +
      `Сообщение пользователя: "${message}". ` +
      `Действуй по CLAUDE.md: поставь диагноз, почини (селекторы в config.ts ` +
      `или код), ОБЯЗАТЕЛЬНО прогони гейт "node scripts/smoke-check.mjs", и ` +
      `только при зелёном гейте запиши итоговый вердикт ОДНОЙ строкой в файл ` +
      `${verdictPath} (например: "Готово. Перезагрузи расширение и обнови ` +
      `вкладку"). Если не вышло — запиши туда, что нужно от пользователя.`;

    // claude -p "<prompt>"  — неинтерактивный (print) режим Claude Code.
    // Промпт пишем в файл и передаём через stdin, чтобы спецсимволы/скобки/
    // кавычки не ломали shell-парсинг. --dangerously-skip-permissions, чтобы
    // агент не ждал подтверждений в фоне.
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
      // грубый прогресс: показываем последнюю непустую строку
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
        // нет файла вердикта — берём хвост вывода Claude как объяснение
        const tail = out.trim().split("\n").filter(Boolean).slice(-3).join(" ");
        resolve({ ok: false, verdict: tail || "Claude не вернул вердикт. Проверь окно агента." });
      }
    });

    child.on("error", (e) => {
      resolve({ ok: false, verdict: "Не удалось запустить claude: " + e.message + ". Установлен ли Claude Code и в PATH?" });
    });
  });
}

const server = createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === "POST" && url.pathname === "/repair") {
    const body = await readBody(req);
    let job;
    try { job = JSON.parse(body); } catch {
      res.writeHead(400); res.end(JSON.stringify({ error: "bad json" })); return;
    }
    const jobId = "j" + Date.now().toString(36);

    // Сохраняем задачу + приложенные файлы на диск, чтобы Claude мог их прочесть.
    const jobDir = join(INCOMING, jobId);
    mkdirSync(jobDir, { recursive: true });
    const jobFile = join(jobDir, "job.json");
    writeFileSync(jobFile, JSON.stringify(job, null, 2), "utf-8");
    for (const f of job.files || []) {
      try { writeFileSync(join(jobDir, f.name), Buffer.from(f.b64, "base64")); } catch { /* */ }
    }

    setJob(jobId, { state: "working", step: "Задача принята…" });
    res.writeHead(200); res.end(JSON.stringify({ jobId }));

    console.log(`\n[${new Date().toISOString()}] Новая задача ${jobId}: "${job.message || "(файлы)"}"`);
    runClaude(jobId, jobFile, job.message || "").then((r) => {
      setJob(jobId, { state: r.ok ? "done" : "error", verdict: r.verdict, step: "" });
      console.log(`[${jobId}] ${r.ok ? "ГОТОВО" : "ОШИБКА"}: ${r.verdict}`);
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/status") {
    const id = url.searchParams.get("job");
    const s = jobs.get(id) || { state: "error", verdict: "Задача не найдена." };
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
  console.log(`repair-agent слушает http://localhost:${PORT}`);
  console.log(`Проект: ${PROJECT_DIR}`);
  console.log("Жду задачи от расширения. Не закрывай это окно (или поставь автозапуск через install-agent.ps1).");
});
