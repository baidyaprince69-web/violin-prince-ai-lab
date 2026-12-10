import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "scripts", "prepare-animation.mjs");
const preferredModel = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free";
const secondModel = "vendor/other-free:free";

function sourceEvaluation() {
  return {
    topic: "Why does a violin and piano sound different when playing the same note?",
    pipelineMode: "five-stage-small-task",
    stageResults: ["research_brief", "narration", "scenes_1_2", "scenes_3_4", "quality_review"]
      .map(stageId => ({ stageId, status: "success" })),
    assembledOutput: {
      title: "Same Pitch, Different Sound",
      hook: "Same note, different sound.",
      narration: "A violin and piano can play the same G3 pitch, yet sound different: the violin's bow sustains its open G3 string while a piano hammer strikes the matching G3 key and the sound fades.",
      production_approval: false,
      scenes: [1, 2, 3, 4].map(scene_number => ({
        scene_number,
        duration_seconds: 5,
        visual: scene_number === 1
          ? "A violin open G3 string vibrates under a steady bow."
          : scene_number === 2
            ? "A piano G3 key and strings respond to the matching note."
            : scene_number === 3
          ? "A pull-back reveals the full violin body while its open G3 string continues resonating."
          : "A wide piano view shows the G3 key and hammer returning after the strike.",
        motion: scene_number === 3
          ? "The bow lifts as the violin body remains in view and the G3 vibration fades."
          : scene_number === 4
            ? "The piano hammer rebounds and the G3 key rises smoothly."
            : "The described object performs a clear action over the shot.",
        camera: "A carefully framed cinematic camera view.",
        lighting: "A motivated key light shapes the object.",
        transition: "A visual transition connects to the next scene."
      })),
      quality_review: {
        issues: ["Scene 4 introduces G3 and a violin G string without an earlier shared-pitch setup."],
        suggested_fixes: ["Establish the shared G pitch in the earlier scenes."],
        continuity_notes: ["Keep amber and cyan instrument colors consistent."]
      }
    }
  };
}

function visualBibleAndAssets() {
  return {
    visual_style: "Premium cinematic 2.5D instrument film with tactile wood and dimensional macro compositions.",
    palette: [
      { name: "Amber", hex: "#D99A45", usage: "Warm violin highlights." },
      { name: "Cyan", hex: "#4BBBC7", usage: "Cool piano reflections." }
    ],
    lighting_language: "Motivated warm key light with cool instrument-specific rim accents.",
    depth_language: "Layered foreground and background planes create restrained physical parallax.",
    camera_language: "Measured macro movement follows each instrument's physical action.",
    typography_language: "Direct-on-scene typography with no subtitle cards or text panels."
  };
}

function shotDirection(sceneNumber, invalidCamera = false) {
  const continuity = sceneNumber === 1
    ? "Establish the shared G3 pitch on the violin G string, directly over the scene."
    : sceneNumber === 2
      ? "Establish the matching shared G3 pitch on the piano key."
      : sceneNumber === 4
        ? "Reuse the exact shared G3 pitch marker from Scenes 1 and 2."
        : "Preserve the amber violin and cyan piano harmonic identities.";
  return {
    scene_number: sceneNumber,
    framing: "Layered macro composition with the focal instrument clearly separated from the background.",
    action: "The focal instrument element moves continuously while its vibration visibly develops.",
    camera_move: invalidCamera && sceneNumber === 3 ? "unsupported" : "push_in",
    lighting: "Warm motivated key light with a restrained cyan edge and detailed shadows.",
    transition: "A match movement carries the instrument into the next shot.",
    image_prompt: "Create a tactile cinematic 2.5D instrument close-up with physical proportions, layered studio depth, warm wood and controlled highlights.",
    motion_prompt: "Animate the instrument action continuously with stable geometry, visible vibration, foreground separation and parallax.",
    continuity_cue: continuity
  };
}

async function runScenario({
  routePlatform = "kilo",
  invalidFrame = false,
  truncateFirstTask = false,
  rateLimitFirstTask = false,
  failScene1 = false,
  invalidCharacterAsset = false,
  mismatchedSourcePitch = false,
  omitNarrationG3 = false,
  finalViolinCloseup = false,
  finalViolinBeforePiano = false
} = {}) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "vp-animation-package-"));
  const requests = [];
  let firstTaskAttemptHandled = false;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push(body);
    const userPrompt = body.messages?.[1]?.content ?? "";
    const globalTask = userPrompt.includes("shared visual system");
    const sceneMatch = userPrompt.match(/TASK: direct ONLY Scene ([1-4])/);
    const taskId = globalTask ? "visual_bible_and_assets" : "scene_" + (sceneMatch?.[1] ?? "unknown");
    const requestedModel = body.model;
    const routedModel = requestedModel === "auto" ? preferredModel : requestedModel;

    if (!firstTaskAttemptHandled && taskId === "visual_bible_and_assets" && rateLimitFirstTask) {
      firstTaskAttemptHandled = true;
      response.writeHead(429, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "mock rate limit" } }));
      return;
    }
    if (!firstTaskAttemptHandled && taskId === "visual_bible_and_assets" && truncateFirstTask) {
      firstTaskAttemptHandled = true;
      response.writeHead(200, {
        "content-type": "application/json",
        "x-routed-via": routePlatform + "/" + routedModel
      });
      response.end(JSON.stringify({
        choices: [{
          finish_reason: "length",
          message: { role: "assistant", content: "" },
        }],
        usage: {
          prompt_tokens: 420,
          completion_tokens: body.max_tokens,
          total_tokens: 420 + body.max_tokens,
          completion_tokens_details: { reasoning_tokens: body.max_tokens },
        },
      }));
      return;
    }

    if (failScene1 && taskId === "scene_1") {
      response.writeHead(200, {
        "content-type": "application/json",
        "x-routed-via": routePlatform + "/" + routedModel
      });
      response.end(JSON.stringify({
        choices: [{ finish_reason: "length", message: { role: "assistant", content: '{"scene_number":1' } }]
      }));
      return;
    }

    response.writeHead(200, {
      "content-type": "application/json",
      "x-routed-via": routePlatform + "/" + routedModel
    });
    const output = globalTask
      ? visualBibleAndAssets()
      : shotDirection(Number(sceneMatch?.[1] ?? 1), invalidFrame);
    if (globalTask && invalidCharacterAsset) output.character_asset = { kind: "character", name: "Invented presenter" };
    response.end(JSON.stringify({
      id: "chatcmpl_mock_animation",
      model: routedModel,
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(output) }
      }],
      usage: { prompt_tokens: 450, completion_tokens: globalTask ? 850 : 650, total_tokens: globalTask ? 1300 : 1100 }
    }));
  });

  try {
    const evaluation = sourceEvaluation();
    if (mismatchedSourcePitch) {
      const pianoScenes = evaluation.assembledOutput.scenes.filter(scene => /piano/i.test(scene.visual));
      for (const scene of pianoScenes) {
        scene.visual = "A piano Middle C/C4 key and strings respond to the hammer strike.";
        scene.motion = "The Middle C/C4 hammer strike rebounds while the key returns to rest.";
      }
    }
    if (omitNarrationG3) {
      evaluation.assembledOutput.narration = "A violin and piano can play the same pitch yet sound different because the violin sustains its tone through bowing while the piano string is struck and fades.";
    }
    if (finalViolinCloseup) {
      const finalScene = evaluation.assembledOutput.scenes[3];
      finalScene.visual = "A violin close-up ends with a full-body reveal from scroll through lower bout as the open G3 tone settles.";
      finalScene.motion = "The bow lifts away from the G3 string while the complete violin remains visible.";
    }
    if (finalViolinBeforePiano) {
      const violinScene = evaluation.assembledOutput.scenes[2];
      violinScene.visual = "A tight macro of the violin G3 string vibrates as the bow crosses it.";
      violinScene.motion = "The bow lifts away from the G3 string while the violin tone settles.";
      // Scene 4 remains a piano close-up, so Scene 3 is the final violin-featured shot.
    }
    await writeFile(path.join(temp, "evaluation.json"), JSON.stringify(evaluation));
    await writeFile(path.join(temp, "freellmapi-runtime.json"), JSON.stringify({
      costPolicy: {
        mode: "keyless-only",
        personalProviderKeysIncluded: false,
        allowedPlatforms: ["kilo", "ovh", "aihorde"],
        allowedKiloModels: [preferredModel, secondModel, "kilo-auto/free"],
        reasoningDisabledModelIds: [preferredModel],
        reasoningLowEffortModelIds: [secondModel]
      }
    }), { mode: 0o600 });
    await writeFile(path.join(temp, "freellmapi-api-key.txt"), "freellmapi-mock-key", { mode: 0o600 });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const child = spawn(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env: {
        ...process.env,
        RUNNER_TEMP: temp,
        FREELLMAPI_BASE_URL: "http://127.0.0.1:" + address.port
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
    let manifest = null;
    try {
      report = JSON.parse(await readFile(path.join(temp, "animation-package.json"), "utf8"));
      if (report.schema === "violin-prince-2p5d-animation-package/v1") manifest = report;
    } catch {
      // The script writes a compact failure report when the provider response is rejected.
    }
    let markdown = "";
    try { markdown = await readFile(path.join(temp, "animation-package.md"), "utf8"); } catch {}
    return { exitCode, stdout, stderr, requests, report, manifest, markdown };
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

test("Animation Director makes five bounded calls and assembles a validated 2.5D package", async () => {
  const result = await runScenario();
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests.length, 5, "one visual bible plus four individual shot requests");
  assert.equal(result.requests[0].model, preferredModel);
  assert.equal(result.requests[0].max_tokens, 1_000);
  assert.deepEqual(result.requests[0].reasoning, { enabled: false, effort: "none" });
  assert.equal(result.requests[1].model, preferredModel);
  assert.deepEqual(result.requests[1].reasoning, { enabled: false, effort: "none" });
  assert.ok(result.requests.slice(1).every(request => request.model === preferredModel));
  assert.ok(result.requests.slice(1).every(request => request.max_tokens === 800));
  assert.ok(result.requests[1].messages[1].content.toLowerCase().includes("shared g3 pitch"));
  assert.ok(result.requests[2].messages[1].content.toLowerCase().includes("shared g3 pitch"));
  assert.ok(result.requests.every(request => request.messages[0].content.includes("subtitle cards")));
  assert.equal(result.report.schema, "violin-prince-2p5d-animation-package/v1");
  assert.equal(result.report.project.width, 720);
  assert.equal(result.report.project.height, 1280);
  assert.equal(result.report.project.fps, 25);
  assert.equal(result.report.project.total_frames, 500);
  assert.equal(result.report.assets.length, 5);
  assert.equal(result.report.assets[0].id, "violin_g_string");
  assert.match(result.report.assets[0].generation_prompt, /cinematic 2.5D instrument film/i);
  assert.match(result.report.assets[0].continuity_lock, /Amber and Cyan/i);
  assert.equal(result.report.assets[0].transparent_background, true);
  assert.equal(result.report.assets[2].transparent_background, false);
  assert.equal(result.report.assets[3].transparent_background, false);
  assert.equal(result.report.assets[4].id, "violin_body");
  assert.match(result.report.assets.find(asset => asset.id === "violin_g_string").description, /G3 string/i);
  assert.match(result.report.assets.find(asset => asset.id === "piano_g3_key").description, /G3 key/i);
  assert.equal(result.report.shots.length, 4);
  assert.ok(result.requests[1].messages[1].content.includes("assigned locally and deterministically"));
  assert.ok(!result.requests[1].messages[1].content.includes("primary_asset_id"));
  assert.deepEqual(
    result.report.shots.map(shot => shot.layers.at(-1).asset_id),
    ["violin_g_string", "piano_g3_key", "violin_body", "piano_g3_key"]
  );
  assert.deepEqual(
    result.report.shots.map(shot => shot.layers[0].asset_id),
    ["violin_environment", "piano_environment", "violin_environment", "piano_environment"]
  );
  for (const shot of result.report.shots) {
    assert.equal(shot.layers.length, 2);
    assert.notEqual(shot.layers[0].asset_id, shot.layers[1].asset_id);
    assert.equal(shot.layers[0].asset_id.includes("violin"), shot.layers.at(-1).asset_id.includes("violin"));
    assert.equal(shot.motion_beats.length, 2);
    assert.ok(shot.motion_beats.every(beat => beat.start_frame >= shot.start_frame && beat.end_frame <= shot.end_frame_exclusive));
  }
  assert.deepEqual(
    result.report.shots.map(shot => [shot.start_frame, shot.end_frame_exclusive]),
    [[0,125],[125,250],[250,375],[375,500]]
  );
  assert.equal(result.report.approval.production_approval, false);
  assert.equal(result.report.approval.publishing_authorized, false);
  assert.match(result.report.creative_constraints.music, /creator-recorded violin audio/i);
  assert.match(result.report.creative_constraints.typography, /no subtitle cards/i);
});

test("Last violin-featured closing shot gets the full body even when Scene 4 returns to piano", async () => {
  const result = await runScenario({ finalViolinBeforePiano: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const sceneThreePrompt = result.requests[3].messages[1].content;
  assert.match(sceneThreePrompt, /FINAL VIOLIN REVEAL/i);
  const violinReveal = result.report.shots[2];
  assert.equal(violinReveal.layers[0].asset_id, "violin_environment");
  assert.equal(violinReveal.layers[1].asset_id, "violin_body");
  assert.equal(violinReveal.motion_beats[0].target_asset_id, "violin_body");
  assert.equal(result.report.shots[3].layers[1].asset_id, "piano_g3_key");
});

test("Final violin-featured scene selects the full violin body asset instead of another string macro", async () => {
  const result = await runScenario({ finalViolinCloseup: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const finalPrompt = result.requests[4].messages[1].content;
  assert.match(finalPrompt, /FINAL VIOLIN REVEAL/i);
  assert.match(finalPrompt, /complete instrument from scroll through lower bout/i);
  const finalShot = result.report.shots[3];
  assert.equal(finalShot.layers[0].asset_id, "violin_environment");
  assert.equal(finalShot.layers[1].asset_id, "violin_body");
  assert.equal(finalShot.motion_beats[0].target_asset_id, "violin_body");
});

test("Animation Director rejects an upstream outside the approved keyless providers", async () => {
  const result = await runScenario({ routePlatform: "openai" });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Keyless route guard rejected upstream/);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director rejects an unsupported compact camera preset", async () => {
  const result = await runScenario({ invalidFrame: true });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /Scene 3 camera_move uses an unsupported preset/);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director retries a truncated small subtask once with a modest token increase", async () => {
  const result = await runScenario({ truncateFirstTask: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests[0].max_tokens, 1_000);
  assert.equal(result.requests[1].max_tokens, 1_400);
  assert.equal(result.requests.length, 6);
  assert.equal(result.report.model_provenance.subtasks[0].attempts[0].finishReason, "length");
  assert.equal(result.report.model_provenance.subtasks[0].attempts[0].reasoningTokens, 1_000);
  assert.equal(result.report.shots.length, 4);
});

test("Animation Director preserves the completed visual bible and assets if a later shot fails", async () => {
  const result = await runScenario({ failScene1: true });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.status, "failed");
  assert.ok(result.report.partial.visual_bible.visual_style.length > 30);
  assert.equal(result.report.partial.assets.length, 5);
  assert.equal(result.report.partial.shots.length, 0);
  assert.match(result.markdown, /## Asset library/);
  assert.match(result.markdown, /scene_1 failed/);
});


test("Animation Director rejects same-note source narration that omits G3 before making model calls", async () => {
  const result = await runScenario({ omitNarrationG3: true });
  assert.equal(result.exitCode, 1);
  assert.equal(result.requests.length, 0, "narration integrity must fail before any Director calls");
  assert.match(result.stderr, /narration must explicitly name the shared G3 pitch/i);
});

test("Animation Director rejects source scenes that compare G3 with piano Middle C", async () => {
  const result = await runScenario({ mismatchedSourcePitch: true });
  assert.equal(result.exitCode, 1);
  assert.equal(result.requests.length, 0, "invalid source continuity must fail before spending model requests");
  assert.match(result.stderr, /same pitch G3/i);
});

test("Animation Director rejects model-supplied asset or character definitions", async () => {
  const result = await runScenario({ invalidCharacterAsset: true });
  assert.equal(result.exitCode, 1);
  assert.match(result.report.error, /unrequested fields: character_asset/i);
  assert.equal(result.report.production_approval, false);
});

test("Animation Director advances to a different model after a pinned-model rate limit", async () => {
  const result = await runScenario({ rateLimitFirstTask: true });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.requests[0].model, preferredModel);
  assert.equal(result.requests[1].model, secondModel);
  assert.equal(result.report.assets.length, 5);
});
