import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();
const runtimePath = path.join(runnerTemp, "freellmapi-runtime.json");

if (!fs.existsSync(runtimePath)) {
  throw new Error("Missing temporary FreeLLMAPI runtime credentials.");
}

const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const email = runtime.adminEmail;
const password = runtime.adminPassword;

if (!email || !password) {
  throw new Error("Temporary FreeLLMAPI dashboard credentials are incomplete.");
}

const allowedPlatforms = ["kilo", "ovh", "aihorde"];
const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedPlatforms].sort().join(",")
) {
  throw new Error("Zero-cost safeguard missing or invalid; refusing to start the gateway.");
}

const configPath = path.join(runnerTemp, "freellmapi-config.json");
if (!fs.existsSync(configPath)) {
  throw new Error("Missing temporary FreeLLMAPI config for zero-cost verification.");
}
const gatewayConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
const configuredKeys = Array.isArray(gatewayConfig.keys) ? gatewayConfig.keys : [];
const configuredPlatforms = configuredKeys.map(entry => entry?.platform).sort();
if (
  configuredPlatforms.join(",") !== [...allowedPlatforms].sort().join(",") ||
  configuredKeys.some(entry => Object.prototype.hasOwnProperty.call(entry, "key"))
) {
  throw new Error("Gateway config contains an unapproved or keyed provider; refusing to continue.");
}

const expectedKiloModels = costPolicy.allowedKiloModels;
const configuredModels = Array.isArray(gatewayConfig.models) ? gatewayConfig.models : [];
const configuredKiloModels = configuredModels.map(model => model?.modelId);
if (
  !Array.isArray(expectedKiloModels) ||
  expectedKiloModels.length < 1 ||
  !expectedKiloModels.includes("kilo-auto/free") ||
  configuredModels.length !== expectedKiloModels.length ||
  configuredModels.some(model =>
    model?.platform !== "kilo" ||
    typeof model.modelId !== "string" ||
    model.fallbackEnabled !== true
  ) ||
  new Set(configuredKiloModels).size !== configuredKiloModels.length ||
  [...configuredKiloModels].sort().join(",") !== [...expectedKiloModels].sort().join(",")
) {
  throw new Error("Gateway model config does not match the verified keyless Kilo free-model allowlist.");
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15_000),
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`FreeLLMAPI returned non-JSON HTTP ${response.status}.`);
  }

  if (!response.ok) {
    throw new Error(`FreeLLMAPI request failed (HTTP ${response.status}): ${data?.error?.message ?? "unknown error"}`);
  }
  return data;
}

let ready = false;
for (let attempt = 1; attempt <= 60; attempt += 1) {
  try {
    const response = await fetch(`${baseUrl}/api/ping`, { signal: AbortSignal.timeout(5_000) });
    if (response.ok) {
      ready = true;
      break;
    }
  } catch {
    // The service may still be starting.
  }
  await new Promise(resolve => setTimeout(resolve, 2_000));
}

if (!ready) throw new Error("FreeLLMAPI did not become ready within 2 minutes.");

const login = await requestJson(`${baseUrl}/api/auth/login`, {
  method: "POST",
  body: JSON.stringify({ email, password }),
});

if (!login.token) throw new Error("FreeLLMAPI login did not return a dashboard session.");

const keyResponse = await requestJson(`${baseUrl}/api/settings/api-key`, {
  headers: { authorization: `Bearer ${login.token}` },
});

if (typeof keyResponse.apiKey !== "string" || !keyResponse.apiKey.startsWith("freellmapi-")) {
  throw new Error("FreeLLMAPI did not return a valid unified inference key.");
}

console.log(`::add-mask::${login.token}`);
console.log(`::add-mask::${keyResponse.apiKey}`);

// Keep the inference key in a private, ephemeral runner file only.
const apiKeyPath = path.join(runnerTemp, "freellmapi-api-key.txt");
fs.writeFileSync(apiKeyPath, keyResponse.apiKey, { mode: 0o600 });
console.log("Temporary gateway is ready; its inference key is available to the evaluator.");
