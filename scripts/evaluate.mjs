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
const requiredModelId = "kilo-auto/free";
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
  const requiredFields = ["visual", "motion", "camera", "lighting", "transition"];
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

const systemPrompt = "You are one specialist in a small multi-model production pipeline for Violin Prince. Complete ONLY the assigned subtask. Return exactly one JSON object and no markdown. Be original. Do not imitate any creator or reproduce copyrighted text or lyrics. Do not invent sources or claim that you searched the web. Distinguish plausible explanations from verified facts, and list claims needing external verification. Keep output concise and usable by the next specialist.";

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
    !["auto", "fusion"].includes(model.id) &&
    !model.id.startsWith("auto:") &&
    !model.id.startsWith("claude-")
  );

  const unique = new Map();
  for (const model of readyRows) {
    if (!unique.has(model.id)) unique.set(model.id, model);
  }
  candidates = [...unique.values()];

  // Use the explicitly declared Kilo Auto Free alias. Unlike the free
  // monthly catalog's older individual model rows, this provider-level alias
  // lets Kilo choose a currently available anonymous model upstream.
  const keylessRoute = catalog.find(model =>
    model && model.id === requiredModelId && model.available === true
  );
  selected = keylessRoute ? [keylessRoute] : [];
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
  readyModelSummaries: candidates.map(model => ({
    id: model.id,
    name: model.name ?? null,
    owned_by: model.owned_by ?? null,
    execution_status: model.execution_status ?? null,
  })),
};

console.log(`Found ${candidates.length} ready catalog model(s); using the explicit ${requiredModelId} anonymous route.`);

const stages = [
  {
    id: "research_brief",
    label: "Topic brief",
    maxTokens: 420,
    prompt: () =>
      "TASK 1 OF 5 — TOPIC BRIEF\n" +
      "Topic: " + topic + "\n\n" +
      "Identify one focused, explainable idea for a 20-second educational violin Short. Return JSON with: " +
      '{"key_idea":"one sentence","candidate_claims":["short claim 1","short claim 2"],"analogy":"one visual analogy","facts_to_verify":["claim needing source verification"]}.\n' +
      "Keep to two candidate claims maximum. Do not fabricate citations, studies, or exact measurements. This is a planning brief, not verified research.",
    validate: value => {
      if (!value || typeof value.key_idea !== "string" || !value.key_idea.trim()) throw new Error("Research brief is missing key_idea.");
      if (!Array.isArray(value.candidate_claims) || value.candidate_claims.length < 1 || value.candidate_claims.length > 2) throw new Error("Research brief must contain one or two candidate_claims.");
      if (!Array.isArray(value.facts_to_verify)) throw new Error("Research brief must include facts_to_verify.");
    },
  },
  {
    id: "narration",
    label: "Narration",
    maxTokens: 430,
    prompt: context =>
      "TASK 2 OF 5 — WRITE ONLY THE VOICEOVER\n" +
      "Topic: " + topic + "\n" +
      "Topic brief: " + JSON.stringify(context.research_brief) + "\n\n" +
      "Write one natural 20–24-second narration of 38–56 spoken words with a strong first-three-second hook. Use only the focused idea. Be clear and conversational. Do not add unsupported technical claims. Return JSON: " +
      '{"title":"short title","hook":"opening hook","narration":"38 to 56 spoken words","facts_to_verify":["unverified claims used"]}.\n' +
      "Do not write scene directions in this task.",
    validate: value => {
      if (!value || typeof value.title !== "string" || typeof value.hook !== "string" || typeof value.narration !== "string") throw new Error("Narration JSON is missing title, hook, or narration.");
      const words = value.narration.trim().split(/\s+/).filter(Boolean).length;
      if (words < 30 || words > 65) throw new Error("Narration must contain 30–65 words; received " + words + ".");
      if (!Array.isArray(value.facts_to_verify)) throw new Error("Narration must include facts_to_verify.");
    },
  },
  {
    id: "scenes_1_2",
    label: "Scenes 1–2",
    maxTokens: 650,
    prompt: context =>
      "TASK 3 OF 5 — DIRECT ONLY SCENES 1 AND 2\n" +
      "Topic: " + topic + "\n" +
      "Brief: " + JSON.stringify(context.research_brief) + "\n" +
      "Narration: " + context.narration.narration + "\n\n" +
      "Design exactly two connected 5-second scenes for the opening half. Show visible, continuous motion in each scene (not a static image or slideshow). Keep the visuals feasible as motion graphics or carefully directed 2.5D animation. Include one clear subject, action, camera movement, lighting, and a transition. Return JSON: " +
      '{"scenes":[{"scene_number":1,"duration_seconds":5,"visual":"...","motion":"observable action over time","camera":"...","lighting":"...","transition":"..."} ,{"scene_number":2,"duration_seconds":5,"visual":"...","motion":"...","camera":"...","lighting":"...","transition":"..."}]}.\n' +
      "The two durations must total 10 seconds. Avoid requiring accurate human hand anatomy unless essential.",
    validate: value => validateScenePair(value, 1),
  },
  {
    id: "scenes_3_4",
    label: "Scenes 3–4",
    maxTokens: 650,
    prompt: context =>
      "TASK 4 OF 5 — DIRECT ONLY SCENES 3 AND 4\n" +
      "Topic: " + topic + "\n" +
      "Narration: " + context.narration.narration + "\n" +
      "Opening scenes: " + JSON.stringify(context.scenes_1_2.scenes) + "\n\n" +
      "Continue the visual story from scene 2. Do not restart the same visual. Design exactly two connected 5-second scenes that complete the explanation and land the ending. Preserve visual continuity, motion direction, palette and subject identity. Return the same JSON schema with scene_number 3 and 4. Each scene needs visual, observable motion, camera, lighting, transition. Total duration for these two scenes must be 10 seconds.",
    validate: value => validateScenePair(value, 3),
  },
  {
    id: "quality_review",
    label: "Continuity and fact review",
    maxTokens: 380,
    prompt: context =>
      "TASK 5 OF 5 — REVIEW, DO NOT REWRITE\n" +
      "Topic: " + topic + "\n" +
      "Research brief: " + JSON.stringify(context.research_brief) + "\n" +
      "Narration: " + JSON.stringify(context.narration) + "\n" +
      "Four-scene plan: " + JSON.stringify(context.scenes_1_2.scenes.concat(context.scenes_3_4.scenes)) + "\n\n" +
      "Check only narration/visual consistency, continuity between scenes, timing, and factual claims that need source verification. Do not claim external fact-checking. Do not approve for production. Return JSON: " +
      '{"issues":["specific issue or empty"],"continuity_notes":["short note"],"facts_to_verify":["claim that needs external verification"],"suggested_fixes":["small actionable fix"]}.\n' +
      "Keep each list short. Use empty arrays when none.",
    validate: value => {
      if (!value || !Array.isArray(value.issues) || !Array.isArray(value.continuity_notes) ||
          !Array.isArray(value.facts_to_verify) || !Array.isArray(value.suggested_fixes)) {
        throw new Error("Review JSON must include issues, continuity_notes, facts_to_verify, and suggested_fixes arrays.");
      }
    },
  },
];

function validateScenePair(value, firstSceneNumber) {
  if (!value || !Array.isArray(value.scenes) || value.scenes.length !== 2) {
    throw new Error("Each scene task must return exactly two scenes.");
  }
  for (let i = 0; i < 2; i += 1) {
    const scene = value.scenes[i];
    const expectedNumber = firstSceneNumber + i;
    const required = ["visual", "motion", "camera", "lighting", "transition"];
    if (!scene || typeof scene !== "object") throw new Error("Scene " + expectedNumber + " is not an object.");
    for (const field of required) {
      if (typeof scene[field] !== "string" || !scene[field].trim()) {
        throw new Error("Scene " + expectedNumber + " is missing " + field + ".");
      }
    }
    const duration = Number(scene.duration_seconds);
    if (!Number.isFinite(duration) || duration !== 5) {
      throw new Error("Scene " + expectedNumber + " must be exactly 5 seconds.");
    }
    scene.scene_number = expectedNumber;
    scene.duration_seconds = duration;
  }
}

const pipelineResults = [];
const pipelineOutputs = {};
const stageContext = {};
const maxAttemptsPerStage = 2;

async function runStage(stage) {
  const model = selected[0];
  const attempts = [];
  if (!model) {
    return {
      stageId: stage.id,
      label: stage.label,
      status: "failed",
      attempts,
      error: "Required keyless model " + requiredModelId + " is not available in FreeLLMAPI's model catalog.",
    };
  }

  for (let attemptIndex = 0; attemptIndex < maxAttemptsPerStage; attemptIndex += 1) {
    if (attemptIndex > 0) {
      console.log("Stage " + stage.id + ": retrying the Kilo Auto Free route after a short backoff.");
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }

    const attempt = {
      modelId: model.id,
      modelName: model.name ?? "Kilo Auto Free (anonymous)",
      status: "failed",
      attemptNumber: attemptIndex + 1,
    };

    try {
      console.log("Stage " + stage.id + ": requesting Kilo Auto Free (attempt " + (attemptIndex + 1) + "/" + maxAttemptsPerStage + ")");
      const response = await apiRequest("/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: model.id,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: stage.prompt(stageContext) },
          ],
          max_tokens: stage.maxTokens,
        }),
        signal: AbortSignal.timeout(75_000),
      });

      const responseText = extractText(response.data?.choices?.[0]?.message);
      const routedVia = response.headers.get("x-routed-via") ?? response.data?.model ?? "not reported";
      const routedPlatform = String(routedVia).split("/")[0].trim().toLowerCase();
      attempt.routedVia = routedVia;
      attempt.routedPlatform = routedPlatform;
      attempt.usage = response.data?.usage ?? null;

      if (!allowedKeylessPlatforms.has(routedPlatform)) {
        throw new Error("Cost guard rejected an unverified upstream route: " + routedVia);
      }

      const parsed = parseJsonObject(responseText);
      stage.validate(parsed);
      attempt.status = "success";
      attempt.output = parsed;
      attempts.push(attempt);
      return {
        stageId: stage.id,
        label: stage.label,
        status: "success",
        modelId: model.id,
        modelName: model.name ?? "Kilo Auto Free (anonymous)",
        routedVia,
        routedPlatform,
        usage: attempt.usage,
        attempts,
        output: parsed,
      };
    } catch (error) {
      attempt.error = error.message;
      attempts.push(attempt);
      console.log("Stage " + stage.id + " Kilo Auto Free attempt failed: " + error.message);
    }
  }

  return {
    stageId: stage.id,
    label: stage.label,
    status: "failed",
    attempts,
    error: "The explicit Kilo Auto Free route could not complete this stage after two attempts.",
  };
}

console.log("Starting five-stage small-task pipeline. Each stage uses Kilo Auto Free (anonymous) with a maximum of two attempts.");
const stagePrerequisites = {
  research_brief: [],
  narration: ["research_brief"],
  scenes_1_2: ["research_brief", "narration"],
  scenes_3_4: ["research_brief", "narration", "scenes_1_2"],
  quality_review: ["research_brief", "narration", "scenes_1_2", "scenes_3_4"],
};

for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
  const stage = stages[stageIndex];
  const missing = stagePrerequisites[stage.id].filter(id => !pipelineOutputs[id]);
  if (missing.length) {
    pipelineResults.push({
      stageId: stage.id,
      label: stage.label,
      status: "skipped",
      error: "Prerequisite stage unavailable: " + missing.join(", "),
      attempts: [],
    });
    console.log("Stage " + stage.id + " skipped because prerequisites are missing.");
    continue;
  }

  const result = await runStage(stage);
  pipelineResults.push(result);
  if (result.status === "success") {
    pipelineOutputs[stage.id] = result.output;
    stageContext[stage.id] = result.output;
  }
}

function asFactStrings(values) {
  if (!Array.isArray(values)) return [];
  return values.map(value => {
    if (typeof value === "string") return value.trim();
    if (value && typeof value.claim === "string") return value.claim.trim();
    return JSON.stringify(value);
  }).filter(Boolean);
}

let assembledOutput = null;
let finalValidation = null;
const requiredStagesSucceeded = ["research_brief", "narration", "scenes_1_2", "scenes_3_4"]
  .every(id => Boolean(pipelineOutputs[id]));

if (requiredStagesSucceeded) {
  const research = pipelineOutputs.research_brief;
  const narration = pipelineOutputs.narration;
  const scenes = pipelineOutputs.scenes_1_2.scenes.concat(pipelineOutputs.scenes_3_4.scenes);
  const review = pipelineOutputs.quality_review ?? null;
  const factsToVerify = [
    ...asFactStrings(research.facts_to_verify),
    ...asFactStrings(narration.facts_to_verify),
    ...asFactStrings(review?.facts_to_verify),
  ];
  assembledOutput = {
    title: narration.title,
    hook: narration.hook,
    narration: narration.narration,
    scenes,
    facts_to_verify: [...new Set(factsToVerify)],
    research_brief: research,
    quality_review: review,
    production_approval: false,
  };
  finalValidation = scoreOutput(assembledOutput);
  finalValidation.motionFieldsComplete = scenes.every(scene => typeof scene.motion === "string" && scene.motion.trim());
}

const report = {
  generatedAt: new Date().toISOString(),
  topic,
  pipelineMode: "five-stage-small-task",
  requestedModels: selected.map(model => model.id),
  requiredRouteModelId: requiredModelId,
  readyModelCount: candidates.length,
  catalogDiagnostics,
  stageResults: pipelineResults,
  assembledOutput,
  finalValidation,
  costPolicy: {
    mode: "keyless-only",
    allowedPlatforms: [...allowedKeylessPlatforms],
    personalProviderKeysIncluded: false,
    note: "Only anonymous keyless upstreams are configured; responses from unapproved or unreported routes are rejected.",
  },
  note: "This is a text and scene-planning pipeline only. The structural score does not verify factual accuracy, artistic quality, animation, rendering, or production readiness.",
};

fs.writeFileSync(outputJson, JSON.stringify(report, null, 2), "utf8");

const totalTokens = pipelineResults.reduce((sum, stage) =>
  sum + (stage.attempts ?? []).reduce((attemptSum, attempt) =>
    attemptSum + Number(attempt.usage?.total_tokens ?? 0), 0), 0);
const lines = [
  "# Violin Prince AI Lab — five-stage small-task pipeline",
  "",
  "- **Generated:** " + report.generatedAt,
  "- **Topic:** " + topic,
  "- **Pipeline:** " + report.pipelineMode,
  "- **Routing:** Kilo Auto Free (`kilo-auto/free`), explicitly declared for anonymous access",
  "- **Ready model count:** " + candidates.length,
  "- **Candidate models:** " + selected.length,
  "- **Completed stages:** " + pipelineResults.filter(stage => stage.status === "success").length + "/5",
  "- **Total reported tokens:** " + totalTokens,
  "- **Cost mode:** " + report.costPolicy.mode + " (" + report.costPolicy.allowedPlatforms.join(", ") + ")",
  "- **Personal provider API keys included:** no",
  "",
  "> Cost safeguard: personal provider API keys are excluded; only anonymous keyless providers are configured. Responses without an approved route are rejected.",
  "> Each specialist task uses the documented Kilo Auto Free alias `kilo-auto/free`; Kilo selects an available anonymous upstream model. This is a single-provider fallback baseline, not cross-provider routing.",
  "> The pipeline assigns small specialist tasks; it does not ask every model to write the entire video plan.",
  "",
  "| Stage | Status | Model | Route | Tokens | Attempts |",
  "|---|---|---|---|---:|---:|",
  ...pipelineResults.map(stage => {
    const used = stage.attempts ?? [];
    const successful = used.find(attempt => attempt.status === "success");
    const tokens = used.reduce((sum, attempt) => sum + Number(attempt.usage?.total_tokens ?? 0), 0);
    return "| " + stage.label + " | " + stage.status + " | " +
      (successful?.modelId ?? "—") + " | " + (successful?.routedVia ?? "—") +
      " | " + tokens + " | " + used.length + " |";
  }),
  "",
];

if (assembledOutput) {
  lines.push("## Final narration", "", assembledOutput.narration, "");
  lines.push("## Four-scene plan", "");
  for (const scene of assembledOutput.scenes) {
    lines.push("### Scene " + scene.scene_number + " — " + scene.duration_seconds + " seconds", "");
    lines.push("- **Visual:** " + scene.visual);
    lines.push("- **Motion:** " + scene.motion);
    lines.push("- **Camera:** " + scene.camera);
    lines.push("- **Lighting:** " + scene.lighting);
    lines.push("- **Transition:** " + scene.transition, "");
  }
  lines.push("## Facts to verify before publication", "");
  if (assembledOutput.facts_to_verify.length) {
    for (const fact of assembledOutput.facts_to_verify) lines.push("- " + fact);
  } else {
    lines.push("- No claims were listed by the models; independently verify all factual claims.");
  }
  lines.push("");
  lines.push("## Structural validation", "");
  lines.push("- **Format score:** " + finalValidation.score + "/100");
  lines.push("- **Narration words:** " + finalValidation.narrationWords);
  lines.push("- **Scene count:** " + finalValidation.sceneCount);
  lines.push("- **Total duration:** " + finalValidation.sceneDurationSeconds + " seconds");
  lines.push("- **Motion fields complete:** " + finalValidation.motionFieldsComplete);
  lines.push("- **Quality review:** " + (assembledOutput.quality_review ? "completed" : "unavailable"), "");
}

for (const stage of pipelineResults.filter(item => item.status !== "success")) {
  lines.push("## Stage issue: " + stage.label, "", stage.error ?? "Stage did not complete.");
  for (const attempt of stage.attempts ?? []) {
    lines.push("- " + attempt.modelId + ": " + (attempt.error ?? attempt.status));
  }
  lines.push("");
}

lines.push(
  "## Important limits",
  "",
  "This pipeline creates text, narration, and a four-scene direction plan. It does not generate images, animate the character, render a video, approve production assets, or publish to YouTube.",
  "",
  "The reviewer checks only internal consistency. It does not independently verify scientific facts or consult external sources.",
  "",
  "A successful structure score is not approval for production or publication.",
  ""
);

fs.writeFileSync(outputMarkdown, lines.join("\n"), "utf8");

if (!assembledOutput) {
  throw new Error("The pipeline could not complete all four required content stages. The partial report was written.");
}
if (!finalValidation.motionFieldsComplete || finalValidation.sceneCount !== 4 ||
    finalValidation.sceneDurationSeconds !== 20) {
  throw new Error("The assembled output failed final structure checks. The report was written.");
}
console.log("Pipeline completed: four scenes, 20 seconds, " + finalValidation.narrationWords + " narration words.");
