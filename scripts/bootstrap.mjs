import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const keylessProviders = [
  { platform: "kilo", label: "ai-lab-kilo-anonymous" },
  { platform: "ovh", label: "ai-lab-ovh-anonymous" },
  { platform: "aihorde", label: "ai-lab-aihorde-anonymous" },
];
const allowedPlatforms = keylessProviders.map(provider => provider.platform);
const KILO_GATEWAY_MODELS_URL =
  process.env.KILO_GATEWAY_MODELS_URL ?? "https://api.kilo.ai/api/gateway/models";
const MAX_DIRECT_FREE_MODELS = 5;

const runnerTemp = process.env.RUNNER_TEMP;
if (!runnerTemp) {
  throw new Error("This script must run inside GitHub Actions.");
}

async function fetchLiveKiloFreeModels() {
  const response = await fetch(KILO_GATEWAY_MODELS_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error("Kilo public model catalog returned HTTP " + response.status + ".");
  }

  const payload = await response.json();
  const models = Array.isArray(payload?.data) ? payload.data : [];
  if (models.length === 0) {
    throw new Error("Kilo public model catalog returned no model rows.");
  }

  const isExplicitlyZero = value =>
    (typeof value === "number" && Number.isFinite(value) && value === 0) ||
    (typeof value === "string" && value.trim().length > 0 && Number.isFinite(Number(value)) && Number(value) === 0);

  const isVerifiedFree = model =>
    model?.isFree === true &&
    isExplicitlyZero(model?.pricing?.prompt) &&
    isExplicitlyZero(model?.pricing?.completion);

  // Prefer models whose live Kilo metadata explicitly exposes a mode with
  // reasoning disabled. Fall back to low-effort only where that exact control
  // is declared; never assume every model understands reasoning_effort.
  const reasoningControlFor = model => {
    const params = Array.isArray(model?.supported_parameters)
      ? model.supported_parameters : [];
    const variants = model?.opencode?.variants ?? {};
    const disabledVariant = ["none", "instant"].find(name =>
      params.includes("reasoning") &&
      variants[name]?.reasoning?.enabled === false
    );
    if (disabledVariant) {
      return { type: "disabled", variant: disabledVariant };
    }
    if (
      params.includes("reasoning_effort") &&
      variants.low?.reasoning?.enabled === true
    ) {
      return { type: "low", variant: "low" };
    }
    return null;
  };

  const directFreeModels = models
    .filter(model => {
      const id = model?.id;
      const inputs = model?.architecture?.input_modalities;
      const outputs = model?.architecture?.output_modalities;
      const params = model?.supported_parameters;
      const supportsTextChat =
        Array.isArray(inputs) && inputs.includes("text") &&
        Array.isArray(outputs) && outputs.includes("text");
      const supportsTokenLimit =
        !Array.isArray(params) ||
        params.includes("max_tokens") ||
        params.includes("max_completion_tokens");

      return typeof id === "string" &&
        id.length > 0 &&
        !id.startsWith("~") &&
        !id.startsWith("kilo-auto/") &&
        isVerifiedFree(model) &&
        supportsTextChat &&
        supportsTokenLimit;
    })
    .sort((a, b) => {
      const rank = model => {
        const control = reasoningControlFor(model);
        if (control?.type === "disabled") return 0;
        if (control?.type === "low") return 1;
        return 2;
      };
      const controlRank = rank(a) - rank(b);
      if (controlRank !== 0) return controlRank;
      const aPreferred = Number.isFinite(Number(a.preferredIndex))
        ? Number(a.preferredIndex) : Number.MAX_SAFE_INTEGER;
      const bPreferred = Number.isFinite(Number(b.preferredIndex))
        ? Number(b.preferredIndex) : Number.MAX_SAFE_INTEGER;
      return aPreferred - bPreferred ||
        Number(b.created ?? 0) - Number(a.created ?? 0) ||
        a.id.localeCompare(b.id);
    })
    .slice(0, MAX_DIRECT_FREE_MODELS);

  const autoFree = models.find(model =>
    model?.id === "kilo-auto/free" && isVerifiedFree(model)
  );
  if (!autoFree) {
    throw new Error("Kilo's live catalog does not list the zero-priced kilo-auto/free route.");
  }

  const chosen = [...directFreeModels, autoFree];
  const unique = new Map();
  for (const model of chosen) {
    if (!unique.has(model.id)) unique.set(model.id, model);
  }
  const selected = [...unique.values()];

  return {
    reasoningDisabledModelIds: selected
      .filter(model => reasoningControlFor(model)?.type === "disabled")
      .map(model => model.id),
    reasoningLowEffortModelIds: selected
      .filter(model => reasoningControlFor(model)?.type === "low")
      .map(model => model.id),
    modelRows: selected.map(model => {
      const inputs = model.architecture?.input_modalities ?? [];
      const params = model.supported_parameters ?? [];
      const contextWindow = Number(
        model.context_length ?? model.top_provider?.context_length ?? 131072
      );
      return {
        platform: "kilo",
        modelId: model.id,
        displayName: model.id === "kilo-auto/free"
          ? "Kilo Auto Free (dynamic anonymous route)"
          : (model.name ?? model.id),
        intelligenceRank: 65,
        speedRank: 65,
        contextWindow: Number.isFinite(contextWindow) && contextWindow > 0
          ? Math.floor(contextWindow) : 131072,
        supportsVision: Array.isArray(inputs) && inputs.includes("image"),
        supportsTools: Array.isArray(params) && params.includes("tools"),
        fallbackEnabled: true,
      };
    }),
    catalogCount: models.length,
  };
}

const {
  modelRows,
  catalogCount,
  reasoningDisabledModelIds,
  reasoningLowEffortModelIds,
} = await fetchLiveKiloFreeModels();
const allowedKiloModels = modelRows.map(model => model.modelId);

const adminEmail = "ai-lab@invalid.example";
const adminPassword = crypto.randomBytes(32).toString("base64url");
const encryptionKey = crypto.randomBytes(32).toString("hex");

const config = {
  admin: { email: adminEmail, password: adminPassword },
  keys: keylessProviders,
  // Declare current Kilo models directly from its public live catalog. This
  // bypasses FreeLLMAPI's monthly snapshot, which can retain withdrawn IDs.
  models: modelRows,
  routing: { strategy: "balanced" },
};

const configPath = path.join(runnerTemp, "freellmapi-config.json");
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
    allowedKiloModels,
    reasoningDisabledModelIds,
    reasoningLowEffortModelIds,
  },
}), { mode: 0o600 });

console.log(`::add-mask::${adminPassword}`);
console.log(`::add-mask::${encryptionKey}`);
console.log("Zero-cost safeguard active: only anonymous keyless providers are configured.");
console.log("Personal Google/Groq/provider API keys are not read or included in the temporary gateway.");
console.log(
  "Discovered " + modelRows.length + " zero-priced Kilo text model route(s) from " +
  catalogCount + " live catalog entries: " + allowedKiloModels.join(", ")
);
