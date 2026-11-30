import fs from "node:fs";
import path from "node:path";

const baseUrl = process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const topic = process.env.EVALUATION_TOPIC?.trim()
  || "Why does a violin and piano sound different when playing the same note?";
const runnerTemp = process.env.RUNNER_TEMP ?? process.cwd();

const apiKeyPath = path.join(runnerTemp, "freellmapi-api-key.txt");
if (!fs.existsSync(apiKeyPath)) throw new Error("Missing temporary FreeLLMAPI inference key file.");
const apiKey = fs.readFileSync(apiKeyPath, "utf8").trim();
if (!apiKey) throw new Error("Temporary FreeLLMAPI inference key file is empty.");

const outputMarkdown = path.join(runnerTemp, "evaluation.md");
const outputJson = path.join(runnerTemp, "evaluation.json");

const allowedKeylessPlatforms = new Set(["kilo", "ovh", "aihorde"]);
const runtimePath = path.join(runnerTemp, "freellmapi-runtime.json");
if (!fs.existsSync(runtimePath)) {
  throw new Error("Missing runtime cost-policy file; refusing to run inference.");
}
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const costPolicy = runtime.costPolicy;
if (
  costPolicy?.mode !== "keyless-only" ||
  costPolicy.personalProviderKeysIncluded !== false ||
  !Array.isArray(costPolicy.allowedPlatforms) ||
  [...costPolicy.allowedPlatforms].sort().join(",") !== [...allowedKeylessPlatforms].sort().join(",")
) {
  throw new Error("Zero-cost safeguard is not active; refusing to send model requests.");
}

// Keep the comparison bounded while allowing two fallback candidates after the first three.
const MAX_MODEL_ATTEMPTS = 5;
const staleModelIds = new Set(["compound"]);

async function apiRequest(route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(180_000),
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(options.headers ?? {}),
    },
  });

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`Non-JSON response from ${route} (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${route}: ${data?.error?.message ?? "unknown error"}`);
  }
  return { data, headers: response.headers };
}

function extractText(message) {
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) {
    return message.content.map(part =>
      typeof part === "string" ? part : part?.text ?? ""
    ).join("\n");
  }
  return "";
}

function parseJsonObject(text) {
  const cleaned = text
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error("Model response was not valid JSON.");
  }
}

function scoreOutput(value) {
  const narration = typeof value?.narration === "string" ? value.narration.trim() : "";
  const words = narration ? narration.split(/\s+/).filter(Boolean).length : 0;
  const scenes = Array.isArray(value?.scenes) ? value.scenes : [];
  const durations = scenes.map(scene => Number(scene?.duration_seconds));
  const durationTotal = durations.every(Number.isFinite)
    ? durations.reduce((sum, n) => sum + n, 0)
    : NaN;
  const requiredFields = ["visual", "camera", "lighting", "transition"];
  const completeScenes = scenes.filter(scene =>
    requiredFields.every(key =>
      typeof scene?.[key] === "string" && scene[key].trim().length > 0
    )
  ).length;

  let score = 0;
  if (words >= 38 && words <= 56) score += 30;
  else if (words >= 30 && words <= 65) score += 18;
  if (scenes.length >= 3 && scenes.length <= 5) score += 20;
  if (Number.isFinite(durationTotal) && durationTotal >= 20 && durationTotal <= 24) score += 25;
  if (scenes.length > 0) score += Math.round(20 * completeScenes / scenes.length);
  if (typeof value?.hook === "string" && value.hook.trim().length >= 8) score += 5;

  return {
    score,
    narrationWords: words,
    sceneCount: scenes.length,
    sceneDurationSeconds: Number.isFinite(durationTotal) ? Number(durationTotal.toFixed(2)) : null,
    completeScenes,
    validJson: true,
  };
}

const systemPrompt = `You are an assistant for Violin Prince, an educational violin and music channel. Create original material. Do not quote or imitate copyrighted scripts, song lyrics, or another creator's wording. Be musically and scientifically careful; do not invent studies, citations, or factual certainty. If a factual detail needs external verification, list it in facts_to_verify.

Return ONLY one valid JSON object with this exact structure:
{
  "title": "short working title",
  "hook": "opening hook",
  "narration": "spoken narration suitable for 20 to 24 seconds, target 38 to 56 words",
  "scenes": [
    {
      "duration_seconds": 5,
      "visual": "specific cinematic visual description",
      "camera": "camera movement or framing",
      "lighting": "lighting direction and quality",
      "transition": "transition into the next shot"
    }
  ],
  "facts_to_verify": ["claim that should be checked before publication"]
}
Use 3 to 5 scenes whose durations add up to 20 to 24 seconds. The visual plan must be achievable as motion graphics or a carefully directed 2.5D animation; do not assume an AI can automatically produce a perfect human performer. Avoid generic slideshow directions. Do not approve the result for production or publishing.`;

const userPrompt = `Create a Violin Prince Short about this topic: ${topic}

The goal is an original, engaging educational video with a strong first-three-second hook. Explain one focused idea clearly. Give scene directions that show observable motion and visual progression, not just a list of static images. Keep the narration natural to speak aloud.`;

// FreeLLMAPI starts accepting HTTP requests before its delayed initial
// catalog sync runs. Do not treat an early empty model list as a real failure:
// wait for the catalog to populate and expose at least one routable model.
const discoveryDeadline = Date.now() + 180_000;
let discoveryAttempt = 0;
let catalog = [];
let candidates = [];
let selected = [];

while (Date.now() <= discoveryDeadline) {
  discoveryAttempt += 1;
  const catalogResponse = await apiRequest("/v1/models");
  catalog = Array.isArray(catalogResponse.data?.data) ? catalogResponse.data.data : [];

  const readyRows = catalog.filter(model =>
    model &&
    typeof model.id === "string" &&
    model.id.length > 0 &&
    model.available === true &&
    model.execution_status === "ready" &&
    // This catalog entry was returned as ready but the chat endpoint rejected it with 404.
    !staleModelIds.has(model.id) &&
    // Do not filter by owned_by: FreeLLMAPI's Unify mode legitimately labels
    // real model rows as "freellmapi". Router aliases are excluded by ID shape.
    !["auto", "fusion"].includes(model.id) &&
    !model.id.startsWith("auto:") &&
    !model.id.startsWith("claude-")
  );

  const unique = new Map();
  for (const model of readyRows) {
    if (!unique.has(model.id)) unique.set(model.id, model);
  }
  candidates = [...unique.values()];

  // Prefer distinct provider owners, then fill the remaining slots with other
  // ready model IDs. The extra slots are fallbacks if an earlier route fails.
  selected = [];
  const seenOwners = new Set();

  for (const model of candidates) {
    const owner = String(model.owned_by ?? "unknown");
    if (!seenOwners.has(owner)) {
      selected.push(model);
      seenOwners.add(owner);
    }
    if (selected.length === MAX_MODEL_ATTEMPTS) break;
  }

  if (selected.length < MAX_MODEL_ATTEMPTS) {
    for (const model of candidates) {
      if (!selected.some(item => item.id === model.id)) selected.push(model);
      if (selected.length === MAX_MODEL_ATTEMPTS) break;
    }
  }

  if (selected.length > 0) break;

  const statusCounts = catalog.reduce((counts, model) => {
    const status = String(model?.execution_status ?? "router-or-unclassified");
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});
  console.log(
    `Model catalog not ready yet (attempt ${discoveryAttempt}): ` +
    `${catalog.length} total entries; statuses ${JSON.stringify(statusCounts)}.`
  );

  const remaining = discoveryDeadline - Date.now();
  if (remaining <= 0) break;
  await new Promise(resolve => setTimeout(resolve, Math.min(10_000, remaining)));
}

const statusCounts = catalog.reduce((counts, model) => {
  const status = String(model?.execution_status ?? "router-or-unclassified");
  counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}, {});
const catalogDiagnostics = {
  totalEntries: catalog.length,
  modelEntries: catalog.filter(model => typeof model?.execution_status === "string").length,
  executionStatusCounts: statusCounts,
  discoveryAttempts: discoveryAttempt,
  waitedAtMostSeconds: 180,
};

console.log(`Found ${candidates.length} ready model(s); evaluating up to ${selected.length} model(s), including fallbacks.`);

const results = [];

for (const [attemptIndex, model] of selected.entries()) {
  console.log(`Attempt ${attemptIndex + 1}/${selected.length}: ${model.id}`);
  const result = {
    modelId: model.id,
    modelName: model.name ?? model.id,
    owner: model.owned_by ?? "unknown",
    status: "failed",
  };

  try {
    const response = await apiRequest("/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: model.id,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        max_tokens: 2400,
      }),
    });

    const message = response.data?.choices?.[0]?.message;
    const text = extractText(message);
    result.routedVia = response.headers.get("x-routed-via") ?? response.data?.model ?? "not reported";
    result.routedPlatform = String(result.routedVia).split("/")[0].trim().toLowerCase();
    if (!allowedKeylessPlatforms.has(result.routedPlatform)) {
      throw new Error(`Cost guard rejected an unverified upstream route: ${result.routedVia}`);
    }
    result.rawText = text;
    result.usage = response.data?.usage ?? null;

    try {
      const parsed = parseJsonObject(text);
      result.structuredOutput = parsed;
      result.validation = scoreOutput(parsed);
      result.status = "success";
    } catch (error) {
      result.validation = { score: 0, validJson: false, error: error.message };
      result.status = "invalid_output";
    }
  } catch (error) {
    result.error = error.message;
  }

  results.push(result);
  console.log(`Attempt ${attemptIndex + 1}/${selected.length} ${result.status}: ${result.modelId} (score ${result.validation?.score ?? "n/a"})`);
}

const report = {
  generatedAt: new Date().toISOString(),
  topic,
  requestedModels: selected.map(model => model.id),
  readyModelCount: candidates.length,
  catalogDiagnostics,
  results,
  costPolicy: {
    mode: "keyless-only",
    allowedPlatforms: [...allowedKeylessPlatforms],
    personalProviderKeysIncluded: false,
    note: "Only anonymous keyless upstreams are configured; responses from unapproved or unreported routes are rejected.",
  },
  note: "Heuristic format score only. It does not verify factual accuracy, artistic quality, animation, or production readiness.",
};

fs.writeFileSync(outputJson, JSON.stringify(report, null, 2), "utf8");

const lines = [
  "# Violin Prince AI Lab — model evaluation",
  "",
  `- **Generated:** ${report.generatedAt}`,
  `- **Topic:** ${topic}`,
  `- **Ready model count:** ${candidates.length}`,
  `- **Models tested:** ${results.length}`,
  `- **Catalog entries:** ${catalogDiagnostics.totalEntries} (${catalogDiagnostics.modelEntries} model rows)`,
  `- **Discovery attempts:** ${catalogDiagnostics.discoveryAttempts}`,
  `- **Execution statuses:** ${JSON.stringify(catalogDiagnostics.executionStatusCounts)}`,
  `- **Cost mode:** ${report.costPolicy.mode} (${report.costPolicy.allowedPlatforms.join(", ")})`,
  `- **Personal provider API keys included:** ${report.costPolicy.personalProviderKeysIncluded ? "yes" : "no"}`,
  "",
  "> Cost safeguard: personal provider API keys are excluded; only anonymous keyless providers are configured. Responses without an approved route are rejected.",
  "> Scores are structural heuristics, not a measure of factual correctness or final creative quality. Review all claims and outputs before any production use.",
  "",
  "| Model | Owner | Status | Format score / 100 | Words | Scenes | Duration | Tokens |",
  "|---|---|---|---:|---:|---:|---:|---:|",
  ...results.map(item =>
    `| ${String(item.modelName).replaceAll("|", "/")} | ${String(item.owner).replaceAll("|", "/")} | ${item.status} | ${item.validation?.score ?? "—"} | ${item.validation?.narrationWords ?? "—"} | ${item.validation?.sceneCount ?? "—"} | ${item.validation?.sceneDurationSeconds ?? "—"}s | ${item.usage?.total_tokens ?? "—"} |`
  ),
  "",
];

for (const [index, item] of results.entries()) {
  lines.push(`## ${index + 1}. ${item.modelName}`, "");
  lines.push(`- **Model ID:** ${item.modelId}`);
  lines.push(`- **Routed via:** ${item.routedVia ?? "not reported"}`);
  if (item.error) lines.push(`- **Error:** ${item.error}`);
  if (item.validation?.error) lines.push(`- **Validation:** ${item.validation.error}`);

  if (item.structuredOutput) {
    lines.push("", "### Narration", "", item.structuredOutput.narration ?? "(missing)", "");
    lines.push("### Scene plan", "", "```json", JSON.stringify(item.structuredOutput.scenes ?? [], null, 2), "```", "");
    lines.push("### Facts to verify", "");
    const claims = Array.isArray(item.structuredOutput.facts_to_verify)
      ? item.structuredOutput.facts_to_verify
      : [];
    if (claims.length) {
      for (const claim of claims) lines.push(`- ${String(claim)}`);
    } else {
      lines.push("- None listed by the model.");
    }
  } else if (item.rawText) {
    lines.push("", "### Raw model response", "", "```text", item.rawText.slice(0, 12_000), "```");
  }
  lines.push("");
}

lines.push(
  "## Interpretation",
  "",
  "The score checks JSON validity, narration length, scene count, total duration, required scene fields, and presence of a hook. It does not judge originality, factual accuracy, cinematic quality, real 2.5D motion, character anatomy, hand/bow articulation, or production approval.",
  "",
  "A lower score is a format signal, not proof that a model is generally poor. Compare the actual narration and scene plans before choosing a model.",
  "",
);

fs.writeFileSync(outputMarkdown, lines.join("\n"), "utf8");

if (selected.length === 0) {
  throw new Error(
    "No provider models became ready within 180 seconds. The diagnostic report was written; inspect catalogDiagnostics and verify the upstream catalog/provider availability."
  );
}

if (results.every(item => item.status !== "success")) {
  throw new Error("All model calls failed or returned invalid JSON. The report was still written for diagnosis.");
}
