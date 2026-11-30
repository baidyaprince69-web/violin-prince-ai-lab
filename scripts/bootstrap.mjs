import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const allowedProviders = new Set([
  "google",
  "groq",
  "cerebras",
  "mistral",
  "nvidia",
  "openrouter",
]);

const secretJson = process.env.FREE_LLM_PROVIDER_KEYS_JSON?.trim() ?? "";
let suppliedKeys = {};

if (secretJson) {
  try {
    suppliedKeys = JSON.parse(secretJson);
  } catch {
    throw new Error("FREE_LLM_PROVIDER_KEYS_JSON must contain a valid JSON object.");
  }
}

if (suppliedKeys === null || typeof suppliedKeys !== "object" || Array.isArray(suppliedKeys)) {
  throw new Error("FREE_LLM_PROVIDER_KEYS_JSON must be a JSON object.");
}

const keys = [
  // These providers are registered by FreeLLMAPI as keyless. They provide a
  // baseline without requiring the user to create provider accounts first.
  // Their queues, model rosters and anonymous limits still apply.
  { platform: "kilo", label: "ai-lab-kilo-anonymous" },
  { platform: "ovh", label: "ai-lab-ovh-anonymous" },
  { platform: "aihorde", label: "ai-lab-aihorde-anonymous" },
];

for (const [platform, rawKey] of Object.entries(suppliedKeys)) {
  if (!allowedProviders.has(platform)) {
    throw new Error(`Unsupported provider ID in FREE_LLM_PROVIDER_KEYS_JSON: ${platform}`);
  }
  if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
    throw new Error(`Provider key for ${platform} must be a non-empty string.`);
  }
  keys.push({ platform, key: rawKey.trim(), label: "ai-lab-secret" });
}

const runnerTemp = process.env.RUNNER_TEMP;
const githubEnv = process.env.GITHUB_ENV;
if (!runnerTemp || !githubEnv) {
  throw new Error("This script must run inside GitHub Actions.");
}

const adminEmail = "ai-lab@invalid.example";
const adminPassword = crypto.randomBytes(32).toString("base64url");
const encryptionKey = crypto.randomBytes(32).toString("hex");

const config = {
  admin: { email: adminEmail, password: adminPassword },
  keys,
  routing: { strategy: "balanced" },
};

const configPath = path.join(runnerTemp, "freellmapi-config.json");
// The Docker image drops privileges to the node user, so the bind-mounted
// config must be readable by that user. RUNNER_TEMP is private to this job.
fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o644 });

console.log(`::add-mask::${adminPassword}`);
console.log(`::add-mask::${encryptionKey}`);

const envLines = [
  `FRELLMAPI_ADMIN_EMAIL=${adminEmail}`,
  `FRELLMAPI_ADMIN_PASSWORD=${adminPassword}`,
  `FRELLMAPI_ENCRYPTION_KEY=${encryptionKey}`,
];
fs.appendFileSync(githubEnv, envLines.join("\n") + "\n", { mode: 0o600 });

console.log(`Prepared temporary config with ${keys.length - 3} provider key(s) plus three keyless gateway entries.`);
console.log("Provider credentials are not printed; the config remains on this hosted runner.");
