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
3. Fetches Kilo's public live model catalogue without authentication, selects up to five text models marked free with exactly zero input/output prices, adds the `kilo-auto/free` safety-listed route, and declares those IDs as user-owned rows. This avoids relying on stale individual IDs in FreeLLMAPI's monthly snapshot.
4. Runs five specialist tasks (topic research, scriptwriting, opening scenes, closing scenes, and quality review). It assigns a different verified zero-priced Kilo text model to each role where enough candidates exist. If the preferred model fails or truncates, it tries a different verified zero-cost model before using FreeLLMAPI's virtual `model=auto` route as the final fallback; each successful response must still report an approved keyless upstream route.
5. Rejects results whose reported route is not one of the approved keyless providers.
6. Scores returned JSON for basic structure, narration length, scene count, and timing.
7. Uploads a Markdown and JSON comparison report as a workflow artifact.
8. Stops and removes the temporary gateway container.

Your personal computer does not need to be on. The gateway exists only during the workflow run; it is not a permanent cloud service.

## Automated local pipeline tests

Before contacting any provider, the workflow runs local tests. These tests make no external AI requests and verify:
- the temporary config contains only the three approved keyless providers and imports only live Kilo catalogue rows marked free with zero input/output prices, including `kilo-auto/free`, without provider keys;
- all five small tasks can be assembled into a four-scene, 20-second output;
- preferred live zero-cost Kilo models are assigned to specialist roles, followed by a different verified model and Auto as the final fallback;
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

The evaluator uses a five-stage specialist pipeline. It does not ask one model to generate the complete video plan.

1. **Topic researcher:** identifies the focused idea, up to two candidate claims, a visual analogy, and claims requiring verification.
2. **Scriptwriter:** turns the brief into a 38–56-word voiceover with a strong hook.
3. **Opening scene director:** plans scenes 1–2, five seconds each, with visible motion, camera, lighting, and transitions.
4. **Closing scene director:** continues the same visual story in scenes 3–4, five seconds each.
5. **Quality reviewer:** checks continuity, timing, narration/visual consistency, and claims that still need source verification.

**Model diversity:** these are five separate specialist AI requests. The system assigns a different live, verified zero-priced Kilo text model to each role when enough distinct candidates are available (up to five). If a preferred model is rate-limited, unavailable, truncated, or returns invalid output, that specialist first retries through another distinct live zero-priced model when one is available, then uses FreeLLMAPI's `auto` router as the final fallback. If the live pool contains fewer than five direct candidates, available models are rotated across roles; if no direct candidates exist, roles use Auto from the outset. This provides genuine model diversity when the free pool supports it without removing the fallback path.

Each task starts with a bounded output-token budget (900, 850, 1,300, 1,300, and 750 tokens respectively), with a low sampling temperature. If a provider explicitly reports `finish_reason=length`, the evaluator retries the stage with the next verified zero-cost model using a larger budget (up to 2,600 tokens); the Auto router is reserved for the final fallback. It does not blindly increase tokens for unrelated errors. Validators reject placeholder or obviously incomplete content. Each stage first requests its assigned direct Kilo model when one is available; failed or truncated attempts first try another verified zero-priced Kilo model when available, with FreeLLMAPI's virtual `auto` model reserved as the final fallback. The response's `X-Routed-Via` header is checked against the approved keyless provider allowlist, and `X-Fallback-Trail` is saved when present so failed hops are visible in the report. At bootstrap, the lab also reads Kilo's unauthenticated live catalogue and imports up to five text models whose catalogue flag is `isFree=true` and whose input and output prices are both exactly zero, plus `kilo-auto/free`. The workflow assembles the four scenes locally and checks that the final plan is 20 seconds long and includes observable motion directions.

**Routing behavior:** Auto may select Kilo, OVH, or AI Horde, depending on current availability and the router's enabled fallback chain. All three are configured without personal API keys, and the evaluator rejects any response whose reported upstream platform is outside that allowlist. Provider availability, queueing, model rosters, and rate limits remain upstream-controlled.

The quality reviewer does not browse the web or independently verify facts. All factual claims listed in the report still require external checking.

It does **not** generate images, animate a character, render a video, approve production assets, or publish to YouTube.

## Important limitations

- Anonymous provider availability, queues, model rosters, and rate limits are controlled by the upstream providers and may change.
- FreeLLMAPI's free install uses a monthly catalog snapshot. The lab now imports the current Kilo free-model IDs from Kilo's public live catalogue at each run, and refuses to add entries unless the catalogue marks them free and both token prices are zero.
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
