# Violin Prince AI Lab

An isolated, manually triggered evaluation space for testing FreeLLMAPI models on Violin Prince creative tasks.

**This repository is separate from `violin-prince-website`.** It does not modify the production Autopilot, character rig, compositor, approval gates, or YouTube publishing workflows.

## Zero-cost safeguard

This lab is configured in **keyless-only mode** to avoid sending requests through your personal Google, Groq, or other paid API credentials.

The workflow configures only these anonymous providers:

- `kilo` — anonymous free routes; rate limits apply.
- `ovh` — anonymous access; rate limits apply.
- `aihorde` — anonymous community queue; response times and availability vary.

The lab does not read or pass `FREE_LLM_PROVIDER_KEYS_JSON` into FreeLLMAPI. If you previously added that repository secret for Google/Groq, it is now unused; you may delete it from **Settings → Secrets and variables → Actions**.

The evaluator also checks the route reported by FreeLLMAPI and rejects a response unless it is attributed to one of the three approved keyless providers. If no approved free route is available, the run should fail rather than fall back to a personal API key.

**Privacy note:** FreeLLMAPI's provider documentation states that Kilo's anonymous prompts and outputs may be logged for training. Use only non-sensitive, public-topic prompts in this lab. OVH's anonymous tier and AI Horde's anonymous queue also have provider-controlled rate and availability limits.

This safeguard prevents this workflow from using your personal Google/Groq API keys. Provider terms, anonymous-tier availability, and limits can change; no workflow can promise that third-party services will remain available forever. Do not add a payment method or upgrade a provider account for this experiment.

## What it does

A manually triggered GitHub Actions workflow:

1. Starts a temporary FreeLLMAPI Docker container on a GitHub-hosted Ubuntu runner.
2. Configures only the three anonymous keyless providers listed above.
3. Configures the anonymous providers and declares the documented Kilo Auto Free alias `kilo-auto/free` as a user-owned model row. This avoids relying on stale individual Kilo IDs in the free monthly catalog snapshot.
4. Runs five small specialist tasks (topic brief, narration, two scene batches, and review) through that keyless Kilo Auto Free route, with one retry per stage.
5. Rejects results whose reported route is not one of the approved keyless providers.
6. Scores returned JSON for basic structure, narration length, scene count, and timing.
7. Uploads a Markdown and JSON comparison report as a workflow artifact.
8. Stops and removes the temporary gateway container.

Your personal computer does not need to be on. The gateway exists only during the workflow run; it is not a permanent cloud service.

## Automated local pipeline tests

Before contacting any provider, the workflow runs local tests. These tests make no external AI requests and verify:
- the temporary config contains only the three approved keyless providers and declares `kilo-auto/free` without a provider key;
- all five small tasks can be assembled into a four-scene, 20-second output;
- a failed Kilo Auto Free request can be retried;
- partial stage outputs remain in the report when a later stage fails;
- a valid response attributed to an unapproved provider route is rejected by the keyless-only guard.

## Run the experiment

1. Open the **Actions** tab.
2. Select **Manual FreeLLMAPI model evaluation**.
3. Click **Run workflow**.
4. Enter a violin topic, or keep the default.
5. Start the run.

The workflow is manual only. It does not run on every push and does not publish anything.

## Read the report

When the workflow finishes, download the **violin-prince-ai-evaluation** artifact from the run page. It contains:

- `evaluation.md` — readable model comparison.
- `evaluation.json` — machine-readable results, including the active cost policy and route checks.

The score is a structural heuristic, not proof that musical/scientific claims are correct or that output is production-approved. Verify factual claims separately.

## What is evaluated

The evaluator uses a five-stage small-task pipeline. It does not ask every model to generate the complete video plan.

1. **Topic brief:** one model identifies the focused idea, a maximum of two candidate claims, an analogy, and claims requiring verification.
2. **Narration:** another model turns the brief into a 38–56-word voiceover with a hook.
3. **Opening scenes:** a specialist creates scenes 1–2, five seconds each.
4. **Closing scenes:** a specialist continues the visual action with scenes 3–4, five seconds each.
5. **Quality review:** a final model checks continuity, timing, and claims that still need source verification.

Each task uses a small output-token budget (420, 430, 650, 650, and 380 tokens respectively). For this zero-personal-key baseline, every stage requests the explicit `kilo-auto/free` model. Kilo chooses a currently available anonymous upstream model behind that alias, avoiding the stale individual Kilo model IDs found in the free monthly snapshot. Each stage can retry once after a short backoff. The workflow assembles the four scenes locally and checks that the final plan is 20 seconds long and includes observable motion directions.

**Routing limitation:** this is a keyless Kilo Auto Free baseline, not cross-provider model diversity. OVH and AI Horde remain configured as keyless providers, but this evaluator does not claim to have successfully used them. Broader multi-provider routing should only be re-enabled after the lab verifies a current, ready free model from those providers.

The quality reviewer does not browse the web or independently verify facts. All factual claims listed in the report still require external checking.

It does **not** generate images, animate a character, render a video, approve production assets, or publish to YouTube.

## Important limitations

- Anonymous provider availability, queues, model rosters, and rate limits are controlled by the upstream providers and may change.
- FreeLLMAPI's free install uses a monthly catalog snapshot; the live catalog can contain newer model aliases than the free snapshot. The lab's user-declared `kilo-auto/free` row is a targeted workaround for the stale Kilo IDs observed during testing.
- The temporary router database and its usage history disappear when the workflow ends.
- GitHub-hosted runners are independent of your PC. Rendering full cinematic videos is deliberately outside this lab.
- The keyless-only safeguard is designed to prevent this workflow from using your personal API credentials; it does not guarantee that third-party free services will always be available.

## Repository boundaries

This lab may produce evidence for a future integration proposal. It must not automatically merge code into, push to, or publish from the main Violin Prince Autopilot repository.

Any future integration must be separately reviewed and retain every existing production approval gate.

## Project links

- [FreeLLMAPI source](https://github.com/tashfeenahmed/freellmapi)
- [FreeLLMAPI supported platforms](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/providers/01-supported-platforms.md)
- [FreeLLMAPI install guide](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/install/01-install.md)
- [FreeLLMAPI API reference](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/api/01-rest-api.md)
