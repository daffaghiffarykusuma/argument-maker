import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Config tests: the toolchain versions and deploy settings live in several files that must agree.
// Vercel reads package.json and vercel.json, CI reads ci.yml and .nvmrc, developers read .nvmrc.

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(read("package.json"));
const vercel = JSON.parse(read("vercel.json"));
const ci = read(".github/workflows/ci.yml");

describe("Node.js version", () => {
  const nvmrcMajor = read(".nvmrc").trim().replace(/^v/, "").split(".")[0];

  test("package.json engines uses a major-version range Vercel accepts", () => {
    expect(pkg.engines.node).toMatch(/^\d+\.x$/);
  });

  test(".nvmrc and package.json engines name the same major version", () => {
    expect(pkg.engines.node).toBe(`${nvmrcMajor}.x`);
  });

  test("every CI job that sets up Node reads .nvmrc instead of its own version", () => {
    const setups = ci.match(/uses: actions\/setup-node@[^\n]+\n\s+with:\n\s+[^\n]+/g) ?? [];
    expect(setups.length).toBeGreaterThan(0);
    for (const setup of setups) expect(setup).toContain("node-version-file: .nvmrc");
  });
});

describe("Bun version", () => {
  test("every CI job pins the same Bun release", () => {
    const versions = [...ci.matchAll(/bun-version: ([^\s]+)/g)].map(([, version]) => version);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions).size).toBe(1);
  });

  test("Bun type definitions match the Bun release CI runs", () => {
    const [ciVersion] = [...ci.matchAll(/bun-version: ([^\s]+)/g)].map(([, version]) => version);
    expect(pkg.devDependencies["@types/bun"].replace(/^[\^~]/, "")).toBe(ciVersion);
  });
});

describe("Vercel deploy", () => {
  test("the build command runs a script that exists", () => {
    const [, script] = vercel.buildCommand.match(/^bun run (\S+)$/) ?? [];
    expect(script).toBeDefined();
    expect(pkg.scripts[script!]).toBeDefined();
  });

  test("the output directory is where Vite writes the build", () => {
    // Vite writes to dist/ unless a config file says otherwise.
    const viteConfigs = ["vite.config.ts", "vite.config.js", "vite.config.mjs"].filter((name) => existsSync(join(root, name)));
    expect(viteConfigs).toEqual([]);
    expect(pkg.scripts.build).toBe("vite build");
    expect(vercel.outputDirectory).toBe("dist");
  });

  test("files index.html references from public/ exist", () => {
    const html = read("index.html");
    const publicRefs = [...html.matchAll(/(?:href|src)="\/([^"]+)"/g)].map(([, path]) => path!);
    expect(publicRefs.length).toBeGreaterThan(0);
    for (const path of publicRefs) expect(existsSync(join(root, "public", path))).toBe(true);
  });
});
