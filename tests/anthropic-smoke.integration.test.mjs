import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "scripts", "evaluate-anthropic.mjs");

async function runScenario({
  routedVia = "kilo/nvidia/nemotron-3.5-super-vl:free",
  omitRouteHeader = false,
  stopReason = "end_turn",
  responseText = "A bow continuously transfers energy to the string, sustaining its vibration."
} = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "vp-anthropic-smoke-"));
  const observed = { login: null, aliasMap: null, messages: null };
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const headers = { "content-type": "application/json" };

    if (request.url === "/api/auth/login") {
      observed.login = { method: request.method, body };
      response.writeHead(200, headers);
      response.end(JSON.stringify({ token: "mock-dashboard-token" }));
      return;
    }

    if (request.url === "/api/settings/anthropic-map") {
      observed.aliasMap = {
        method: request.method,
        authorization: request.headers.authorization,
        body,
      };
      response.writeHead(200, headers);
      response.end(JSON.stringify({ map: { default: "auto", opus: "auto", sonnet: body.sonnet, haiku: "auto" } }));
      return;
    }

    observed.messages = {
      method: request.method,
      url: request.url,
      apiKey: request.headers["x-api-key"],
      anthropicVersion: request.headers["anthropic-version"],
      body,
    };
    if (!omitRouteHeader) headers["x-routed-via"] = routedVia;
    response.writeHead(200, headers);
    response.end(JSON.stringify({
      id: "msg_mock_001",
      type: "message",
      role: "assistant",
      model: "nvidia/nemotron-3.5-super-vl:free",
      content: [{ type: "text", text: responseText }],
      stop_reason: stopReason,
      usage: { input_tokens: 24, output_tokens: 16 },
    }));
  });

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    await writeFile(path.join(temp, "freellmapi-api-key.txt"), "freellmapi-mock-key", { mode: 0o600 });
    await writeFile(path.join(temp, "freellmapi-runtime.json"), JSON.stringify({
      adminEmail: "admin@example.invalid",
      adminPassword: "temporary-test-password",
      costPolicy: {
        mode: "keyless-only",
        personalProviderKeysIncluded: false,
        allowedPlatforms: ["kilo", "ovh", "aihorde"],
        allowedKiloModels: ["nvidia/nemotron-3.5-super-vl:free", "kilo-auto/free"],
      },
    }), { mode: 0o600 });
    await writeFile(path.join(temp, "freellmapi-config.json"), JSON.stringify({
      keys: [
        { platform: "kilo", label: "mock-kilo" },
        { platform: "ovh", label: "mock-ovh" },
        { platform: "aihorde", label: "mock-aihorde" },
      ],
      models: [
        { platform: "kilo", modelId: "nvidia/nemotron-3.5-super-vl:free", fallbackEnabled: true },
        { platform: "kilo", modelId: "kilo-auto/free", fallbackEnabled: true },
      ],
    }), { mode: 0o600 });

    const child = spawn(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        RUNNER_TEMP: temp,
        FREELLMAPI_BASE_URL: "http://127.0.0.1:" + address.port,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });

    let report = null;
    try {
      report = JSON.parse(await readFile(path.join(temp, "anthropic-compatibility-report.json"), "utf8"));
    } catch {
      // Configuration errors happen before the report is initialized.
    }
    return { exitCode, stdout, stderr, observed, report };
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

test("Anthropic smoke test pins the Claude-style alias to a verified free model and accepts its approved route", async () => {
  const result = await runScenario();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.observed.login.method, "POST");
  assert.equal(result.observed.login.body.email, "admin@example.invalid");
  assert.equal(result.observed.aliasMap.method, "PUT");
  assert.equal(result.observed.aliasMap.authorization, "Bearer mock-dashboard-token");
  assert.equal(result.observed.aliasMap.body.sonnet, "nvidia/nemotron-3.5-super-vl:free");
  assert.equal(result.observed.messages.method, "POST");
  assert.equal(result.observed.messages.url, "/v1/messages");
  assert.equal(result.observed.messages.apiKey, "freellmapi-mock-key");
  assert.equal(result.observed.messages.anthropicVersion, "2023-06-01");
  assert.equal(result.observed.messages.body.model, "claude-sonnet-4-5");
  assert.equal(result.observed.messages.body.max_tokens, 512);
  assert.match(result.observed.messages.body.system, /exactly one clear, complete sentence/i);
  assert.equal(result.report.status, "success");
  assert.equal(result.report.aliasMapApplied, true);
  assert.equal(result.report.aliasRouteTarget, "nvidia/nemotron-3.5-super-vl:free");
  assert.equal(result.report.routedVia, "kilo/nvidia/nemotron-3.5-super-vl:free");
  assert.equal(result.report.routedModel, "nvidia/nemotron-3.5-super-vl:free");
  assert.equal(result.report.routedPlatform, "kilo");
  assert.match(result.report.responseText, /transfers energy/i);
});

test("Anthropic smoke test rejects an unapproved upstream provider", async () => {
  const result = await runScenario({ routedVia: "google/vendor/model-free:free" });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Cost guard rejected unapproved upstream route/);
  assert.equal(result.report.status, "failed");
  assert.equal(result.report.routedVia, undefined);
});

test("Anthropic smoke test rejects an approved provider routing to a different model", async () => {
  const result = await runScenario({ routedVia: "kilo/other/model-free:free" });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /escaped its verified pinned model/);
  assert.equal(result.report.aliasMapApplied, true);
  assert.equal(result.report.status, "failed");
});

test("Anthropic smoke test fails closed when the upstream route header is missing", async () => {
  const result = await runScenario({ omitRouteHeader: true });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /did not include X-Routed-Via/);
  assert.equal(result.report.status, "failed");
});

test("Anthropic smoke test rejects a response truncated at max_tokens", async () => {
  const result = await runScenario({ stopReason: "max_tokens" });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /did not finish naturally/);
  assert.equal(result.report.status, "failed");
  assert.equal(result.report.stopReason, "max_tokens");
  assert.equal(result.report.routedPlatform, "kilo");
});

test("Anthropic smoke test rejects off-task reasoning preambles", async () => {
  const result = await runScenario({
    responseText: "Here's a thinking process: first analyze the question. A bow transfers energy to the string."
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /off-task reasoning preamble/);
  assert.equal(result.report.status, "failed");
});

test("Anthropic smoke test rejects long multi-line output", async () => {
  const result = await runScenario({
    responseText: ["First line.", "Second line with more detail than a concise one-sentence answer should contain."].join("\n")
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /one concise sentence/);
  assert.equal(result.report.status, "failed");
});
