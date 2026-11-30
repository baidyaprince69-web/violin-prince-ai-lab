import fs from "node:fs";

const baseUrl = process.env.FRELLMAPI_BASE_URL ?? "http://127.0.0.1:3001";
const email = process.env.FRELLMAPI_ADMIN_EMAIL;
const password = process.env.FRELLMAPI_ADMIN_PASSWORD;
const githubEnv = process.env.GITHUB_ENV;

if (!email || !password || !githubEnv) {
  throw new Error("Missing temporary FreeLLMAPI dashboard credentials or GITHUB_ENV.");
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

// The API key is passed only to later steps in this same ephemeral job.
// Never print it to the workflow log or add it to a committed file.
fs.appendFileSync(githubEnv, `FREELLMAPI_API_KEY=${keyResponse.apiKey}\n`, { mode: 0o600 });
console.log("Temporary gateway is ready; its inference key is available to this job.");
