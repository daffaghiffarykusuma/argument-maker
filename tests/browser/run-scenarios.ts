// Node entry for browser scenarios: `node tests/browser/run-scenarios.ts [--build] [name ...]`.
// Chromium's pipe hangs under Bun on Windows, so Bun's test runner spawns this under Node.
// --build serves the production bundle in dist/ and defaults to the build scenarios.
import { runScenarios } from "./scenario-harness.ts";
import { buildScenarios, optInScenarios, scenarioNames, scenarios } from "./scenarios.ts";

const build = process.argv.includes("--build");
const registry: Record<string, () => Promise<import("./scenario-harness.ts").Scenario>> = build
  ? buildScenarios
  : { ...scenarios, ...optInScenarios };
const requested = process.argv.slice(2).filter((arg) => arg !== "--build");
const unknown = requested.filter((name) => !(name in registry));
if (unknown.length) {
  console.error(`Unknown scenario: ${unknown.join(", ")}. Known: ${Object.keys(registry).join(", ")}`);
  process.exit(2);
}

const names = requested.length ? requested : build ? Object.keys(buildScenarios) : scenarioNames;
const results = await runScenarios(
  names.map((name) => ({ name, load: registry[name]! })),
  {
    scenarioTimeoutMs: Number(process.env.ARGUMENT_SCENARIO_TIMEOUT ?? 180_000),
    serve: build ? "build" : "dev",
    onResult(result) {
      console.log(result.ok ? `PASS ${result.name} (${result.ms} ms)` : `FAIL ${result.name} (${result.ms} ms)\n${result.error}`);
      process.send?.({ type: "result", result });
    },
  },
);
process.exitCode = results.every((result) => result.ok) ? 0 : 1;
