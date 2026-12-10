import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();
const allowedPlatforms = ["kilo", "ovh", "aihorde"];
const requestedAlias = "claude-sonnet-4-5";
// Reuse the live-verified Super VL model: it returned bounded structured output in the five-stage run.
const preferredSmokeModel = "nvidia/nemotron-3.5-super-vl:free";
const outputJson = path.join(runnerTemp, "anthropic-compatibility-report.json");
const outputMarkdown = path.join(runnerTemp, "anthropic-compatibility-report.md");

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error("Missing " + label + ".");
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("FreeLLMAPI returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok) {
    const message = data?.error?.message ?? data?.error?.type ?? "unknown gateway error";
    throw new Error("FreeLLMAPI dashboard request returned HTTP " + response.status + ": " + message);
  }
  return data;
}

const runtime = readJson(path.join(runnerTemp, "freellmapi-runtime.json"), "temporary gateway runtime");
const config = readJson(path.join(runnerTemp, "freellmapi-config.json"), "temporary gateway config");
const apiKeyPath = path.join(runnerTemp, "freellmapi-api-key.txt");
if (!fs.existsSync(apiKeyPath)) throw new Error("Missing temporary FreeLLMAPI inference key.");
const apiKey = fs.readFileSync(apiKeyPath, "utf8").trim();
if (!apiKey.startsWith("freellmapi-")) throw new Error("Temporary inference key has an invalid format.");

const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedPlatforms].sort().join(",")
) {
  throw new Error("Zero-cost safeguards are missing or invalid; refusing the Anthropic-compatible request.");
}

const configuredKeys = Array.isArray(config.keys) ? config.keys : [];
if (
  configuredKeys.length !== allowedPlatforms.length ||
  configuredKeys.map(item => item?.platform).sort().join(",") !== [...allowedPlatforms].sort().join(",") ||
  configuredKeys.some(item => Object.prototype.hasOwnProperty.call(item, "key"))
) {
  throw new Error("Gateway contains an unapproved or keyed provider; refusing the request.");
}

const expectedModels = costPolicy.allowedKiloModels;
const configuredModels = Array.isArray(config.models) ? config.models : [];
if (
  !Array.isArray(expectedModels) ||
  expectedModels.length < 1 ||
  !expectedModels.includes("kilo-auto/free") ||
  configuredModels.length !== expectedModels.length ||
  configuredModels.some(item => item?.platform !== "kilo" || typeof item?.modelId !== "string") ||
  [...configuredModels.map(item => item.modelId)].sort().join(",") !== [...expectedModels].sort().join(",")
) {
  throw new Error("Gateway models do not match the verified zero-priced Kilo allowlist.");
}

// The default Claude-family mapping is "auto", which can enter FreeLLMAPI's
// wider fallback catalogue. Pin this isolated smoke test to a direct model
// discovered in the live zero-priced Kilo catalog so it cannot try withdrawn
// models or escape the exact allowlist validated above.
const directModels = expectedModels.filter(modelId => modelId !== "kilo-auto/free");
const aliasRouteTarget = directModels.includes(preferredSmokeModel)
  ? preferredSmokeModel
  : directModels[0];
if (!aliasRouteTarget) {
  throw new Error("The live zero-priced Kilo catalog did not provide a direct model for the Anthropic smoke test.");
}
if (!configuredModels.some(model =>
  model.platform === "kilo" &&
  model.modelId === aliasRouteTarget &&
  model.fallbackEnabled === true
)) {
  throw new Error("The selected Anthropic alias target is not enabled in the verified Kilo model configuration.");
}
if (!runtime.adminEmail || !runtime.adminPassword) {
  throw new Error("Temporary dashboard credentials are missing; cannot pin the Claude-style alias safely.");
}

const report = {
  test: "FreeLLMAPI Anthropic Messages API compatibility",
  requestedAlias,
  aliasRouteTarget,
  note: "The Claude-style alias is temporarily pinned to a verified zero-priced Kilo model. This test does not use or claim access to Anthropic-hosted Claude.",
  zeroCostPolicy: "keyless-only",
  allowedProviders: allowedPlatforms,
  configuredModelCount: configuredModels.length,
  aliasMapApplied: false,
  status: "failed",
  startedAt: new Date().toISOString(),
};

function writeReport() {
  fs.writeFileSync(outputJson, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  const lines = [
    "# Anthropic-compatible FreeLLMAPI smoke test",
    "",
    "- **Status:** " + report.status,
    "- **Requested alias:** " + report.requestedAlias,
    "- **Pinned alias target:** " + report.aliasRouteTarget,
    "- **Alias map applied:** " + String(report.aliasMapApplied),
    "- **Actual routed upstream:** " + (report.routedVia ?? "not confirmed"),
    "- **Routed model reported by gateway:** " + (report.gatewayModel ?? "not reported"),
    "- **Elapsed:** " + (report.elapsedMs == null ? "not available" : report.elapsedMs + " ms"),
    "- **Stop reason:** " + (report.stopReason ?? "not reported"),
    "- **Zero-cost policy:** " + report.zeroCostPolicy,
    "- **Allowed providers:** " + report.allowedProviders.join(", "),
    "",
    "> The Claude-style model name is a gateway alias, not proof that Anthropic's own Claude model answered.",
    "",
  ];
  if (report.responseText) lines.push("## Response", "", report.responseText, "");
  if (report.error) lines.push("## Error", "", report.error, "");
  if (report.usage) lines.push("## Usage", "", "\`\`\`json", JSON.stringify(report.usage, null, 2), "\`\`\`", "");
  fs.writeFileSync(outputMarkdown, lines.join("\n"), { mode: 0o600 });
}

try {
  // Configure only the ephemeral gateway's Sonnet alias; no persistent user
  // account or production settings are touched.
  const login = await requestJson(baseUrl + "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: runtime.adminEmail, password: runtime.adminPassword }),
  });
  if (typeof login.token !== "string" || !login.token) {
    throw new Error("Temporary FreeLLMAPI dashboard login did not return a session token.");
  }

  const aliasMap = await requestJson(baseUrl + "/api/settings/anthropic-map", {
    method: "PUT",
    headers: { authorization: "Bearer " + login.token },
    body: JSON.stringify({ sonnet: aliasRouteTarget }),
  });
  if (aliasMap?.map?.sonnet !== aliasRouteTarget) {
    throw new Error("FreeLLMAPI did not confirm the requested Sonnet alias-to-model mapping.");
  }
  report.aliasMapApplied = true;

  const started = Date.now();
  const response = await fetch(baseUrl + "/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: requestedAlias,
      max_tokens: 512,
      temperature: 0.2,
      system: "You are a concise music-science explainer. Return exactly one clear, complete sentence answering the user's question. Do not include analysis, reasoning, a preamble, headings, lists, or markdown.",
      messages: [{
        role: "user",
        content: "In one concise sentence, explain why a violin bow can sustain a note. Output only the sentence.",
      }],
    }),
    signal: AbortSignal.timeout(100_000),
  });
  report.elapsedMs = Date.now() - started;
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("Gateway returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok) {
    const message = data?.error?.message ?? data?.error?.type ?? "unknown gateway error";
    throw new Error("Anthropic Messages API returned HTTP " + response.status + ": " + message);
  }

  const routedVia = response.headers.get("x-routed-via");
  if (!routedVia) throw new Error("Response did not include X-Routed-Via; the actual upstream cannot be verified.");
  const routedPlatform = routedVia.split("/")[0].trim().toLowerCase();
  if (!allowedPlatforms.includes(routedPlatform)) {
    throw new Error("Cost guard rejected unapproved upstream route: " + routedVia);
  }
  const routedModel = routedVia.split("/").slice(1).join("/");
  if (routedModel !== aliasRouteTarget) {
    throw new Error("Claude-style alias escaped its verified pinned model; expected " + aliasRouteTarget + " but routed to " + routedVia + ".");
  }

  report.routedVia = routedVia;
  report.routedPlatform = routedPlatform;
  report.routedModel = routedModel;
  report.gatewayModel = typeof data.model === "string" ? data.model : null;
  report.stopReason = data.stop_reason ?? null;
  report.usage = data.usage ?? null;

  const textContent = Array.isArray(data.content)
    ? data.content.filter(block => block?.type === "text" && typeof block.text === "string")
        .map(block => block.text.trim()).filter(Boolean).join("\n")
    : "";
  report.responseText = textContent;
  if (data.type !== "message" || data.role !== "assistant" || !textContent) {
    throw new Error("Gateway returned an invalid Anthropic message envelope or empty text response.");
  }
  if (data.stop_reason !== "end_turn") {
    throw new Error("Anthropic response did not finish naturally; stop_reason was " + String(data.stop_reason ?? "missing") + ".");
  }
  if (/^\s*(?:here(?:'s| is)\s+(?:a\s+)?(?:thinking process|reasoning|analysis)|(?:analysis|reasoning)\s*:)/i.test(textContent)) {
    throw new Error("Anthropic response included an off-task reasoning preamble instead of the requested answer.");
  }
  const responseWords = textContent.split(/\s+/).filter(Boolean);
  if (textContent.includes("\n") || textContent.includes("\r") || responseWords.length > 45) {
    throw new Error("Anthropic response was not one concise sentence (maximum 45 words).");
  }

  report.status = "success";
  report.fallbackAttempts = response.headers.get("x-fallback-attempts");
  report.fallbackTrail = response.headers.get("x-fallback-trail");
  report.completedAt = new Date().toISOString();
  writeReport();

  console.log("Anthropic-compatible API request succeeded.");
  console.log("Requested alias: " + requestedAlias);
  console.log("Verified alias target: " + aliasRouteTarget);
  console.log("Verified upstream: " + routedVia);
  console.log("Elapsed: " + report.elapsedMs + " ms");
  console.log("The routed upstream is from the approved keyless provider allowlist.");
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  report.completedAt = new Date().toISOString();
  writeReport();
  throw error;
}
