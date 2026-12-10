import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evaluatorPath = path.join(repoRoot, "scripts", "evaluate.mjs");
const bootstrapPath = path.join(repoRoot, "scripts", "bootstrap.mjs");
const MOCK_KILO_MODEL_IDS = [
  "vendor/model-alpha:free",
  "vendor/model-beta:free",
  "kilo-auto/free"
];

function responseForStage(stageNumber) {
  if (stageNumber === 1) {
    return {
      key_idea: "A violin bow can keep supplying energy to a vibrating string.",
      candidate_claims: [
        "The bow continuously transfers energy to the violin string.",
        "A piano hammer strikes a string and then the vibration decays."
      ],
      analogy: "A continuous push compared with one initial tap.",
      facts_to_verify: ["Verify the physical explanation of bow-driven string vibration."]
    };
  }
  if (stageNumber === 2) {
    return {
      title: "Why a violin keeps singing",
      hook: "Why can a violin hold a note for so long?",
      narration: "A violin can keep singing because the bow keeps the string moving. A piano hammer strikes once, then the string's vibration fades. Same note, different energy input, and a very different sound.",
      facts_to_verify: ["Verify the comparison of bow and hammer excitation."]
    };
  }
  if (stageNumber === 3 || stageNumber === 4) {
    const firstScene = stageNumber === 3 ? 1 : 3;
    return {
      scenes: [0, 1].map(offset => ({
        scene_number: firstScene + offset,
        duration_seconds: 5,
        visual: "A single instrument string in a dark studio, shown clearly.",
        motion: "The string visibly vibrates while a moving energy pulse enters the frame.",
        camera: "Slow controlled macro push-in.",
        lighting: "Narrow warm rim light with a soft cool fill.",
        transition: "The vibration trail carries into the next shot."
      }))
    };
  }
  return {
    narration_visual_alignment: "The narration's bow-versus-hammer explanation is represented by the energy-input comparison in the scenes.",
    continuity_summary: "The same string subject, energy-pulse motif, and warm-rim studio lighting connect the four scenes.",
    timing_summary: "Four five-second scenes total twenty seconds, matching the intended short-form structure.",
    issues: [],
    continuity_notes: ["The four shots keep the same visual language and causal explanation."],
    facts_to_verify: ["Confirm the bow-driven and hammer-driven vibration comparison against reliable sources."],
    suggested_fixes: []
  };
}

async function startMockGateway({ failFirstNarrationAttempt = false, failAllClosingSceneAttempts = false, reportUnapprovedRouteForFirstStage = false, returnPlaceholderForTopicBrief = false, truncateFirstTopicBrief = false, failFirstTopicBriefAttempt = false, truncateSecondTopicBriefAttempt = false, returnInvalidQualityReview = false, returnProductionApprovalInQualityReview = false, rateLimitFirstQualityReviewAttempt = false, truncateFirstQualityReviewAttempt = false, samePitchScenePair = false, mismatchedPitchScenePair = false, omitSharedPitchFromNarration = false } = {}) {
  const stageAttempts = new Map();
  const requestedModels = [];
  const requestedTokenBudgets = [];
  const requestedReasoningEfforts = [];
  const requestedReasoningSettings = [];
  const requestedPrompts = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      // FreeLLMAPI's unified model list exposes canonical IDs, not necessarily
      // the underlying provider-specific IDs in the bootstrap allowlist.
      const models = MOCK_KILO_MODEL_IDS.map((id, index) => ({
        id: "canonical-free-model-" + (index + 1),
        name: "Unified Mock Free Model " + (index + 1),
        owned_by: "freellmapi",
        available: true,
        execution_status: "ready"
      }));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: models }));
      return;
    }

    if (request.method === "POST" && request.url === "/v1/chat/completions") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      requestedModels.push(body.model);
      requestedReasoningEfforts.push(body.reasoning_effort ?? null);
      requestedReasoningSettings.push({
        modelId: body.model,
        reasoning: body.reasoning ?? null,
        reasoningEffort: body.reasoning_effort ?? null
      });
      const userPrompt = body.messages.find(message => message.role === "user")?.content ?? "";
      const stageMatch = userPrompt.match(/TASK (\d) OF 5/);
      const stageNumber = stageMatch ? Number(stageMatch[1]) : 0;
      requestedPrompts.push({ stageNumber, prompt: userPrompt });
      const attemptKey = "stage-" + stageNumber;
      const attemptNumber = (stageAttempts.get(attemptKey) ?? 0) + 1;
      stageAttempts.set(attemptKey, attemptNumber);
      requestedTokenBudgets.push({
        stageNumber,
        attemptNumber,
        maxTokens: body.max_tokens
      });

      const mockModelNotFound =
        failFirstTopicBriefAttempt && stageNumber === 1 && attemptNumber === 1;
      const shouldFail =
        mockModelNotFound ||
        (failFirstNarrationAttempt && stageNumber === 2 && attemptNumber === 1) ||
        (failAllClosingSceneAttempts && stageNumber === 4 && attemptNumber <= 3);

      if (shouldFail) {
        const status = mockModelNotFound ? 404 : 503;
        const message = mockModelNotFound ? "mock model not found upstream" : "mock temporary provider failure";
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message } }));
        return;
      }

      if (rateLimitFirstQualityReviewAttempt && stageNumber === 5 && attemptNumber === 1) {
        response.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "1"
        });
        response.end(JSON.stringify({ error: { message: "mock rate limit; retry shortly" } }));
        return;
      }

      const shouldTruncateTopicBrief =
        (truncateFirstTopicBrief && stageNumber === 1 && attemptNumber === 1) ||
        (truncateSecondTopicBriefAttempt && stageNumber === 1 && attemptNumber === 2);
      if (shouldTruncateTopicBrief) {
        response.writeHead(200, {
          "content-type": "application/json",
          "x-routed-via": "kilo/mock-model"
        });
        response.end(JSON.stringify({
          model: body.model,
          choices: [{
            finish_reason: "length",
            message: { content: '{"key_idea":"The violin bow' }
          }],
          usage: { prompt_tokens: 80, completion_tokens: body.max_tokens, total_tokens: 80 + body.max_tokens }
        }));
        return;
      }

      if (truncateFirstQualityReviewAttempt && stageNumber === 5 && attemptNumber === 1) {
        response.writeHead(200, {
          "content-type": "application/json",
          "x-routed-via": "kilo/mock-model"
        });
        response.end(JSON.stringify({
          model: body.model,
          choices: [{
            finish_reason: "length",
            message: { content: '{"narration_visual_alignment":"The narration' }
          }],
          usage: { prompt_tokens: 80, completion_tokens: body.max_tokens, total_tokens: 80 + body.max_tokens }
        }));
        return;
      }

      const output = returnInvalidQualityReview && stageNumber === 5
        ? {
            narration_visual_alignment: "",
            continuity_summary: "",
            timing_summary: "",
            issues: [],
            continuity_notes: [],
            facts_to_verify: [],
            suggested_fixes: []
          }
        : returnProductionApprovalInQualityReview && stageNumber === 5
          ? { ...responseForStage(stageNumber), production_approval: true }
          : returnPlaceholderForTopicBrief && stageNumber === 1
          ? {
              key_idea: "one sentence",
              candidate_claims: ["short claim 1", "short claim 2"],
              analogy: "one visual analogy",
              facts_to_verify: ["claim needing source verification"]
            }
          : responseForStage(stageNumber);
      if (stageNumber === 2 && samePitchScenePair && !omitSharedPitchFromNarration) {
        output.narration = "Same pitch, different tone. The violin's open G3 string keeps receiving energy from the bow, while the piano's G3 key starts with a hammer strike and then fades. Both play G3, but their vibrations develop differently.";
      }
      if (stageNumber === 3 && samePitchScenePair) {
        output.scenes[0].visual = "Close-up of a violin open G3 string vibrating under the bow.";
        output.scenes[1].visual = mismatchedPitchScenePair
          ? "Close-up of a piano Middle C/C4 key and its strings after a hammer strike."
          : "Close-up of the matching piano G3 key and its strings after a hammer strike.";
      }
      response.writeHead(200, {
        "content-type": "application/json",
        "x-routed-via": reportUnapprovedRouteForFirstStage && stageNumber === 1 ? "google/mock-model" : "kilo/mock-model"
      });
      response.end(JSON.stringify({
        model: body.model,
        choices: [{ message: { content: JSON.stringify(output) } }],
        usage: { prompt_tokens: 80, completion_tokens: 100, total_tokens: 180 }
      }));
      return;
    }

    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "not found" } }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    baseUrl: "http://127.0.0.1:" + address.port,
    requestedModels,
    requestedTokenBudgets,
    requestedReasoningEfforts,
    requestedReasoningSettings,
    requestedPrompts,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

async function runScenario(options) {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "vp-pipeline-test-"));
  const gateway = await startMockGateway(options);
  try {
    await writeFile(path.join(temporaryDirectory, "freellmapi-api-key.txt"), "local-test-inference-key", { mode: 0o600 });
    await writeFile(path.join(temporaryDirectory, "freellmapi-runtime.json"), JSON.stringify({
      costPolicy: {
        mode: "keyless-only",
        personalProviderKeysIncluded: false,
        allowedPlatforms: ["kilo", "ovh", "aihorde"],
        allowedKiloModels: MOCK_KILO_MODEL_IDS,
        reasoningDisabledModelIds: ["vendor/model-alpha:free"],
        reasoningLowEffortModelIds: ["vendor/model-beta:free"]
      }
    }), { mode: 0o600 });

    const child = spawn(process.execPath, [evaluatorPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        FREELLMAPI_BASE_URL: gateway.baseUrl,
        RUNNER_TEMP: temporaryDirectory,
        EVALUATION_TOPIC: options.topic ?? "Why does a violin string keep vibrating?"
      },
      stdio: ["ignore", "pipe", "pipe"]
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
      report = JSON.parse(await readFile(path.join(temporaryDirectory, "evaluation.json"), "utf8"));
    } catch (error) {
      throw new Error("Evaluator did not write evaluation.json. stdout:\n" + stdout + "\nstderr:\n" + stderr + "\n" + error.message);
    }

    return {
      exitCode,
      report,
      stdout,
      stderr,
      requestedModels: gateway.requestedModels,
      requestedTokenBudgets: gateway.requestedTokenBudgets,
      requestedReasoningEfforts: gateway.requestedReasoningEfforts,
      requestedReasoningSettings: gateway.requestedReasoningSettings,
      requestedPrompts: gateway.requestedPrompts
    };
  } finally {
    await gateway.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}


async function runBootstrapScenario() {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "vp-bootstrap-test-"));
  let observedAuthorization;
  const liveCatalog = [
    {
      id: "vendor/model-alpha:free",
      name: "Alpha Free",
      created: 20,
      preferredIndex: 1,
      isFree: true,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"],
      context_length: 32768
    },
    {
      id: "vendor/model-instant:free",
      name: "Instant Free Model",
      created: 10,
      preferredIndex: 99,
      isFree: true,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "reasoning"],
      opencode: { variants: { instant: { reasoning: { enabled: false, effort: "none" } } } },
      context_length: 32768
    },
    {
      id: "vendor/model-beta:free",
      name: "Beta Free",
      created: 30,
      preferredIndex: 2,
      isFree: true,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "tools", "reasoning_effort"],
      opencode: { variants: { low: { reasoning: { enabled: true, effort: "low" } } } },
      context_length: 65536
    },
    {
      id: "kilo-auto/free",
      name: "Auto Free",
      created: 0,
      preferredIndex: 3,
      isFree: true,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"],
      context_length: 256000
    },
    {
      id: "vendor/paid-model",
      name: "Paid Model",
      isFree: false,
      pricing: { prompt: "0.000001", completion: "0.000002" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"]
    },
    {
      id: "vendor/free-but-paid-output",
      name: "Bad Free Listing",
      isFree: true,
      pricing: { prompt: "0", completion: "0.000001" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"]
    },
    {
      id: "vendor/free-with-missing-price",
      name: "Incomplete Free Listing",
      isFree: true,
      pricing: { prompt: null, completion: "0" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"]
    },
    {
      id: "vendor/image-only-free",
      name: "Image Only",
      isFree: true,
      pricing: { prompt: "0", completion: "0" },
      architecture: { input_modalities: ["image"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens"]
    }
  ];
  const catalogServer = createServer((request, response) => {
    observedAuthorization = request.headers.authorization;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: liveCatalog }));
  });

  try {
    await new Promise((resolve, reject) => {
      catalogServer.once("error", reject);
      catalogServer.listen(0, "127.0.0.1", resolve);
    });
    const address = catalogServer.address();
    const child = spawn(process.execPath, [bootstrapPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        RUNNER_TEMP: temporaryDirectory,
        KILO_GATEWAY_MODELS_URL: "http://127.0.0.1:" + address.port + "/models"
      },
      stdio: ["ignore", "pipe", "pipe"]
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
    const config = JSON.parse(await readFile(path.join(temporaryDirectory, "freellmapi-config.json"), "utf8"));
    const runtime = JSON.parse(await readFile(path.join(temporaryDirectory, "freellmapi-runtime.json"), "utf8"));
    return { exitCode, stdout, stderr, config, runtime, observedAuthorization };
  } finally {
    await new Promise(resolve => catalogServer.close(resolve));
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

test("bootstrap imports only live, zero-priced Kilo text models and keeps every provider keyless", async () => {
  const result = await runBootstrapScenario();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.deepEqual(
    result.config.keys.map(item => item.platform).sort(),
    ["aihorde", "kilo", "ovh"]
  );
  assert.ok(result.config.keys.every(item => !Object.prototype.hasOwnProperty.call(item, "key")));
  assert.deepEqual(
    result.config.models.map(item => ({ platform: item.platform, modelId: item.modelId })),
    [
      { platform: "kilo", modelId: "vendor/model-instant:free" },
      { platform: "kilo", modelId: "vendor/model-beta:free" },
      { platform: "kilo", modelId: "vendor/model-alpha:free" },
      { platform: "kilo", modelId: "kilo-auto/free" }
    ]
  );
  assert.deepEqual(result.runtime.costPolicy.allowedKiloModels, [
    "vendor/model-instant:free",
    "vendor/model-beta:free",
    "vendor/model-alpha:free",
    "kilo-auto/free"
  ]);
  assert.deepEqual(result.runtime.costPolicy.reasoningDisabledModelIds, [
    "vendor/model-instant:free"
  ]);
  assert.deepEqual(result.runtime.costPolicy.reasoningLowEffortModelIds, [
    "vendor/model-beta:free"
  ]);
  assert.equal(result.observedAuthorization, undefined);
  assert.equal(result.runtime.costPolicy.mode, "keyless-only");
  assert.equal(result.runtime.costPolicy.personalProviderKeysIncluded, false);
  assert.deepEqual(result.runtime.costPolicy.allowedPlatforms, ["kilo", "ovh", "aihorde"]);
});

test("pipeline uses declared IDs when unified listing exposes canonical IDs, and falls back after failure", async () => {
  const result = await runScenario({ failFirstNarrationAttempt: true });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.report.pipelineMode, "five-stage-small-task");
  assert.equal(result.report.costPolicy.mode, "keyless-only");
  assert.equal(result.report.costPolicy.personalProviderKeysIncluded, false);
  assert.equal(result.report.stageResults.length, 5);
  assert.ok(result.report.stageResults.every(stage => stage.status === "success"));
  assert.equal(result.report.candidateModelCount, MOCK_KILO_MODEL_IDS.length);
  assert.deepEqual(result.report.catalogDiagnostics.exactListedDeclaredModelIds, []);
  assert.deepEqual(result.report.catalogDiagnostics.unlistedDeclaredModelIds, MOCK_KILO_MODEL_IDS);

  const narrationStage = result.report.stageResults.find(stage => stage.stageId === "narration");
  assert.equal(narrationStage.attempts.length, 2);
  assert.equal(narrationStage.attempts[0].status, "failed");
  assert.equal(narrationStage.attempts[1].status, "success");
  assert.equal(narrationStage.attempts[0].modelId, "vendor/model-beta:free");
  assert.equal(narrationStage.attempts[1].modelId, "vendor/model-alpha:free");
  const assignmentByStage = new Map(
    result.report.specialistModelAssignments.map(item => [item.stageId, item])
  );
  assert.ok(result.report.stageResults.every(stage =>
    stage.attempts.every((attempt, index) =>
      attempt.modelId === assignmentByStage.get(stage.stageId).attemptModelIds[index] &&
      (attempt.status !== "success" || ["kilo", "ovh", "aihorde"].includes(attempt.routedPlatform))
    )
  ));

  // A failed HTTP attempt may not contain X-Routed-Via because the gateway
  // rejects it before returning a successful completion. Route attribution is
  // mandatory only for successful responses; the successful retry must prove
  // it came from an approved anonymous provider.
  assert.equal(narrationStage.attempts[0].routedPlatform, undefined);
  assert.equal(narrationStage.attempts[1].routedPlatform, "kilo");
  assert.deepEqual(result.requestedModels, [
    "vendor/model-alpha:free",
    "vendor/model-beta:free",
    "vendor/model-alpha:free",
    "vendor/model-alpha:free",
    "vendor/model-beta:free",
    "vendor/model-alpha:free"
  ]);
  assert.deepEqual(result.report.requestedModels, [
    "vendor/model-alpha:free", "vendor/model-beta:free"
  ]);
  assert.deepEqual(
    result.report.specialistModelAssignments.map(item => item.preferredModelId),
    ["vendor/model-alpha:free", "vendor/model-beta:free", "vendor/model-alpha:free", "vendor/model-beta:free", "vendor/model-alpha:free"]
  );
  assert.equal(
    new Set(result.report.specialistModelAssignments.filter(item => item.usesDedicatedModel).map(item => item.preferredModelId)).size,
    2
  );
  assert.deepEqual(result.report.candidateModelIds, MOCK_KILO_MODEL_IDS);
  assert.deepEqual(result.report.costPolicy.allowedKiloModels, MOCK_KILO_MODEL_IDS);

  assert.equal(result.report.assembledOutput.scenes.length, 4);
  assert.equal(result.report.finalValidation.sceneDurationSeconds, 20);
  assert.equal(result.report.finalValidation.motionFieldsComplete, true);
  assert.equal(result.report.assembledOutput.production_approval, false);
  assert.equal(result.report.finalValidation.qualityReviewComplete, true);
  assert.ok(result.report.assembledOutput.quality_review.narration_visual_alignment);

  const reviewPrompt = result.requestedPrompts.find(item => item.stageNumber === 5)?.prompt;
  assert.ok(reviewPrompt, "the mock gateway should receive the fifth-stage review prompt");
  const payloadStart = reviewPrompt.indexOf("{");
  const payloadEnd = reviewPrompt.indexOf("\n\n", payloadStart);
  assert.ok(payloadStart >= 0 && payloadEnd > payloadStart, "review prompt should contain a compact JSON payload");
  const reviewPayload = JSON.parse(reviewPrompt.slice(payloadStart, payloadEnd));
  assert.ok(
    reviewPrompt.includes('{"narration_visual_alignment":"string","continuity_summary":"string","timing_summary":"string","issues":[],"continuity_notes":["one concrete note"],"facts_to_verify":["one unresolved factual claim"],"suggested_fixes":[]}'),
    "review prompt must show the reviewer that all four list fields are JSON arrays"
  );
  assert.match(reviewPrompt, /Preserve all four array fields as JSON arrays/);
  assert.equal(reviewPayload.scenes.length, 4);
  assert.ok(reviewPayload.scenes.every(scene =>
    scene.visual.length <= 220 &&
    scene.motion.length <= 180 &&
    scene.camera.length <= 120 &&
    scene.lighting.length <= 120 &&
    scene.transition.length <= 120
  ));
});


test("same-note violin and piano scenes must identify one matching G3 pitch", async () => {
  const result = await runScenario({
    topic: "Why does a violin and piano sound different when playing the same note?",
    samePitchScenePair: true
  });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.ok(result.report.stageResults.every(stage => stage.status === "success"));
  assert.match(result.report.assembledOutput.narration, /G3/i);
  const narrationPrompt = result.requestedPrompts.find(item => item.stageNumber === 2)?.prompt ?? "";
  assert.match(narrationPrompt, /SAME-PITCH ACCURACY/i);
  const scenes = result.report.assembledOutput.scenes.slice(0, 2);
  assert.match(scenes[0].visual, /violin open G3 string/i);
  assert.match(scenes[1].visual, /piano G3 key/i);
  const reviewPrompt = result.requestedPrompts.find(item => item.stageNumber === 5)?.prompt ?? "";
  assert.match(reviewPrompt, /MANDATORY PITCH CHECK/i);
});


test("same-note violin and piano narration is rejected unless it names the shared G3 pitch", async () => {
  const result = await runScenario({
    topic: "Why does a violin and piano sound different when playing the same note?",
    samePitchScenePair: true,
    omitSharedPitchFromNarration: true
  });
  assert.equal(result.exitCode, 1);
  const narrationStage = result.report.stageResults.find(stage => stage.stageId === "narration");
  assert.equal(narrationStage.status, "failed");
  assert.ok(narrationStage.attempts.every(attempt =>
    /must explicitly identify the shared G3 pitch/i.test(attempt.error)
  ));
  assert.equal(result.report.assembledOutput, null);
});

test("same-note violin and piano scenes reject a G3 versus Middle C mismatch", async () => {
  const result = await runScenario({
    topic: "Why does a violin and piano sound different when playing the same note?",
    samePitchScenePair: true,
    mismatchedPitchScenePair: true
  });
  assert.equal(result.exitCode, 1);
  const sceneStage = result.report.stageResults.find(stage => stage.stageId === "scenes_1_2");
  assert.equal(sceneStage.status, "failed");
  assert.ok(sceneStage.attempts.every(attempt =>
    /must explicitly identify G3/i.test(attempt.error)
  ));
  assert.equal(result.report.assembledOutput, null);
});

test("partial stage outputs remain when every live-model and Auto fallback fails", async () => {
  const result = await runScenario({ failAllClosingSceneAttempts: true });

  assert.equal(result.exitCode, 1);
  assert.equal(result.report.assembledOutput, null);
  assert.equal(result.report.stageResults.find(stage => stage.stageId === "research_brief").status, "success");
  assert.equal(result.report.stageResults.find(stage => stage.stageId === "narration").status, "success");
  const openingScenes = result.report.stageResults.find(stage => stage.stageId === "scenes_1_2");
  assert.equal(openingScenes.status, "success");
  assert.equal(openingScenes.output.scenes.length, 2);
  assert.ok(result.report.stageResults.find(stage => stage.stageId === "research_brief").output.key_idea);

  const failedStage = result.report.stageResults.find(stage => stage.stageId === "scenes_3_4");
  assert.equal(failedStage.status, "failed");
  assert.equal(failedStage.attempts.length, 3);
  assert.deepEqual(failedStage.attempts.map(attempt => attempt.modelId), [
    "vendor/model-beta:free", "vendor/model-alpha:free", "auto"
  ]);
  assert.equal(result.report.stageResults.find(stage => stage.stageId === "quality_review").status, "skipped");
});



test("topic brief rejects schema-placeholder text across live models and Auto fallback", async () => {
  const result = await runScenario({ returnPlaceholderForTopicBrief: true });

  assert.equal(result.exitCode, 1);
  const researchStage = result.report.stageResults.find(stage => stage.stageId === "research_brief");
  assert.equal(researchStage.status, "failed");
  assert.equal(researchStage.attempts.length, 3);
  assert.deepEqual(researchStage.attempts.map(attempt => attempt.modelId), [
    "vendor/model-alpha:free", "vendor/model-beta:free", "auto"
  ]);
  assert.deepEqual(result.requestedModels, [
    "vendor/model-alpha:free", "vendor/model-beta:free", "auto"
  ]);
  assert.ok(researchStage.attempts.every(attempt =>
    attempt.error.includes("template placeholder")
  ));
  assert.equal(result.report.assembledOutput, null);
});

test("topic brief retries the same model once with a larger token budget after truncation", async () => {
  const result = await runScenario({ truncateFirstTopicBrief: true });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const researchStage = result.report.stageResults.find(stage => stage.stageId === "research_brief");
  assert.equal(researchStage.status, "success");
  assert.equal(researchStage.attempts.length, 2);
  assert.equal(researchStage.attempts[0].finishReason, "length");
  assert.match(researchStage.attempts[0].error, /truncated at max_tokens/);
  assert.equal(researchStage.attempts[0].maxTokens, 900);
  assert.equal(researchStage.attempts[1].maxTokens, 1800);
  assert.equal(researchStage.attempts[1].modelId, "vendor/model-alpha:free");
  assert.equal(researchStage.attempts[1].status, "success");
  assert.deepEqual(result.requestedModels.slice(0, 2), ["vendor/model-alpha:free", "vendor/model-alpha:free"]);
  assert.deepEqual(
    result.requestedTokenBudgets.filter(item => item.stageNumber === 1).map(item => item.maxTokens),
    [900, 1800]
  );
  assert.ok(result.report.stageResults.every(stage => stage.status === "success"));
  assert.equal(result.report.assembledOutput.production_approval, false);
});

test("a 404 advances to the next live model, then a truncated response retries that same model with more tokens", async () => {
  const result = await runScenario({
    failFirstTopicBriefAttempt: true,
    truncateSecondTopicBriefAttempt: true
  });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const researchStage = result.report.stageResults.find(stage => stage.stageId === "research_brief");
  assert.equal(researchStage.status, "success");
  assert.equal(researchStage.attempts.length, 3);
  assert.match(researchStage.attempts[0].error, /HTTP 404.*mock model not found upstream/);
  assert.equal(researchStage.attempts[0].modelId, "vendor/model-alpha:free");
  assert.equal(researchStage.attempts[1].modelId, "vendor/model-beta:free");
  assert.equal(researchStage.attempts[1].finishReason, "length");
  assert.equal(researchStage.attempts[1].maxTokens, 900);
  assert.equal(researchStage.attempts[2].modelId, "vendor/model-beta:free");
  assert.equal(researchStage.attempts[2].maxTokens, 1800);
  assert.equal(researchStage.attempts[2].status, "success");
  assert.deepEqual(result.requestedModels.slice(0, 3), [
    "vendor/model-alpha:free",
    "vendor/model-beta:free",
    "vendor/model-beta:free"
  ]);
  assert.deepEqual(
    result.requestedTokenBudgets.filter(item => item.stageNumber === 1).map(item => item.maxTokens),
    [900, 900, 1800]
  );
  assert.ok(result.report.stageResults.every(stage => stage.status === "success"));
});

test("a malformed or empty quality review prevents pipeline success and withholds the assembled plan", async () => {
  const result = await runScenario({ returnInvalidQualityReview: true });

  assert.equal(result.exitCode, 1, result.stdout + result.stderr);
  for (const stageId of ["research_brief", "narration", "scenes_1_2", "scenes_3_4"]) {
    assert.equal(result.report.stageResults.find(stage => stage.stageId === stageId).status, "success");
  }
  const review = result.report.stageResults.find(stage => stage.stageId === "quality_review");
  assert.equal(review.status, "failed");
  assert.equal(review.attempts.length, 3);
  assert.ok(review.attempts.every(attempt => /too short|concrete continuity note|unresolved fact/i.test(attempt.error)));
  assert.equal(result.report.assembledOutput, null);
  assert.equal(result.report.finalValidation, null);
});

test("quality review rejects extra fields that could imply approval or verification", async () => {
  const result = await runScenario({ returnProductionApprovalInQualityReview: true });

  assert.equal(result.exitCode, 1, result.stdout + result.stderr);
  const review = result.report.stageResults.find(stage => stage.stageId === "quality_review");
  assert.equal(review.status, "failed");
  assert.equal(review.attempts.length, 3);
  assert.ok(review.attempts.every(attempt =>
    attempt.error.includes("unsupported fields: production_approval")
  ));
  assert.equal(result.report.assembledOutput, null);
  assert.equal(result.report.finalValidation, null);
});

test("all specialist calls use only catalog-declared reasoning controls", async () => {
  const result = await runScenario({});

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requestedReasoningSettings.length, 5);
  assert.ok(result.requestedReasoningSettings.every((setting, index) =>
    setting.modelId === (index % 2 === 0
      ? "vendor/model-alpha:free"
      : "vendor/model-beta:free")
  ));
  assert.ok(result.requestedReasoningSettings.every(setting =>
    setting.modelId === "vendor/model-alpha:free"
      ? JSON.stringify(setting.reasoning) === JSON.stringify({ enabled: false, effort: "none" }) &&
        setting.reasoningEffort === null
      : setting.reasoning === null && setting.reasoningEffort === "low"
  ));
  assert.ok(result.report.stageResults.every(stage =>
    stage.attempts.every(attempt =>
      attempt.reasoningControl === (
        attempt.modelId === "vendor/model-alpha:free" ? "disabled" :
        attempt.modelId === "vendor/model-beta:free" ? "low" :
        "provider-default"
      )
    )
  ));
});

test("quality review retries one HTTP 429 on the same model using the bounded Retry-After", async () => {
  const result = await runScenario({ rateLimitFirstQualityReviewAttempt: true });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const review = result.report.stageResults.find(stage => stage.stageId === "quality_review");
  assert.equal(review.status, "success");
  assert.equal(review.attempts.length, 2);
  assert.equal(review.attempts[0].httpStatus, 429);
  assert.match(review.attempts[0].error, /HTTP 429/);
  assert.equal(review.attempts[1].status, "success");
  assert.equal(review.attempts[1].modelId, review.attempts[0].modelId);
  assert.deepEqual(review.attempts.map(attempt => attempt.maxTokens), [700, 700]);
  assert.equal(result.report.assembledOutput.quality_review.continuity_notes.length, 1);
});

test("quality review retries a truncated compact response once with a smaller expanded token budget", async () => {
  const result = await runScenario({ truncateFirstQualityReviewAttempt: true });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const review = result.report.stageResults.find(stage => stage.stageId === "quality_review");
  assert.equal(review.status, "success");
  assert.equal(review.attempts.length, 2);
  assert.equal(review.attempts[0].finishReason, "length");
  assert.equal(review.attempts[0].maxTokens, 700);
  assert.equal(review.attempts[1].maxTokens, 1400);
  assert.equal(review.attempts[1].modelId, review.attempts[0].modelId);
  assert.equal(review.attempts[1].status, "success");
});

test("unapproved routes are rejected even when the mock model returns valid JSON", async () => {
  const result = await runScenario({ reportUnapprovedRouteForFirstStage: true });

  assert.equal(result.exitCode, 1);
  const researchStage = result.report.stageResults.find(stage => stage.stageId === "research_brief");
  assert.equal(researchStage.status, "failed");
  assert.equal(researchStage.attempts.length, 3);
  assert.ok(researchStage.attempts.every(attempt =>
    attempt.error.includes("Cost guard rejected an unverified upstream route")
  ));
  assert.equal(result.report.costPolicy.mode, "keyless-only");
  assert.equal(result.report.assembledOutput, null);
});

test("closing-scene task compacts continuity context and requires bounded string-only motion fields", async () => {
  const result = await runScenario({
    samePitchScenePair: true,
    topic: "Why does a violin and piano sound different when playing the same note?"
  });

  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const closingScenes = result.report.stageResults.find(stage => stage.stageId === "scenes_3_4");
  assert.equal(closingScenes.status, "success");
  assert.equal(closingScenes.output.scenes.length, 2);

  const prompt = result.requestedPrompts.find(item => item.stageNumber === 4)?.prompt ?? "";
  assert.ok(prompt.includes("Opening-scene continuity cues:"));
  assert.ok(prompt.includes("Every field MUST be a plain-text string, especially motion"));
  assert.ok(prompt.includes("Keep visual under 35 words, motion under 25"));
  assert.ok(!prompt.includes("Opening scenes:"));
  assert.ok(prompt.length < 2200, "closing-scene prompt should remain compact");

  const firstAttempt = result.requestedTokenBudgets.find(item =>
    item.stageNumber === 4 && item.attemptNumber === 1
  );
  assert.equal(firstAttempt.maxTokens, 1600);
  assert.equal(result.report.stageResults.find(stage => stage.stageId === "quality_review").status, "success");
});
