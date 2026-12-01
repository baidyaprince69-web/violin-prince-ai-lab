import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Strict zero-personal-billing mode: only providers registered by FreeLLMAPI
// for anonymous/keyless free access are configured. User API keys are never read.
const keylessProviders = [
  { platform: "kilo", label: "ai-lab-kilo-anonymous" },
  { platform: "ovh", label: "ai-lab-ovh-anonymous" },
  { platform: "aihorde", label: "ai-lab-aihorde-anonymous" },
];
const allowedPlatforms = keylessProviders.map(provider => provider.platform);

const runnerTemp = process.env.RUNNER_TEMP;
if (!runnerTemp) {
  throw new Error("This script must run inside GitHub Actions.");
}

const adminEmail = "ai-lab@invalid.example";
const adminPassword = crypto.randomBytes(32).toString("base64url");
const encryptionKey = crypto.randomBytes(32).toString("hex");

const config = {
  admin: { email: adminEmail, password: adminPassword },
  keys: keylessProviders,
  // FreeLLMAPI's free catalog is a monthly snapshot. Declare the current
  // anonymous Kilo Auto Free alias as a user-owned row so it is available
  // even when the snapshot contains only retired Kilo model IDs.
  models: [{
    platform: "kilo",
    modelId: "kilo-auto/free",
    displayName: "Kilo Auto Free (anonymous)",
    intelligenceRank: 65,
    speedRank: 65,
    contextWindow: 262144,
    fallbackEnabled: true,
  }],
  routing: { strategy: "balanced" },
};

const configPath = path.join(runnerTemp, "freellmapi-config.json");
// The Docker image drops privileges to the node user, so the bind-mounted
// config must be readable by that user. RUNNER_TEMP is private to this job.
fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o644 });

const runtimePath = path.join(runnerTemp, "freellmapi-runtime.json");
fs.writeFileSync(runtimePath, JSON.stringify({
  adminEmail,
  adminPassword,
  encryptionKey,
  costPolicy: {
    mode: "keyless-only",
    personalProviderKeysIncluded: false,
    allowedPlatforms,
  },
}), { mode: 0o600 });

console.log(`::add-mask::${adminPassword}`);
console.log(`::add-mask::${encryptionKey}`);

console.log("Zero-cost safeguard active: only three anonymous keyless providers are configured.");
console.log("Personal Google/Groq/provider API keys are not read or included in the temporary gateway.");
