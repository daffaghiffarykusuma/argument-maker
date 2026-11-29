import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectArgumentPreview } from "./argument-preview-projection";
import { createExportFile, parseExportFile } from "./export-file-contract";
import { reviewBoard } from "./review";
import { createWritingExport } from "./writing-export";

// Saved boards written by earlier releases. Never edit or regenerate these files: they stand in for
// files authors already have. If a change makes one fail to open, add a migration instead.
// The snapshots pin each export; review a snapshot diff, then update it with `bun test --update-snapshots`.

const fixtureDir = join(import.meta.dir, "fixtures");
const fixtures = readdirSync(fixtureDir).filter((name) => name.endsWith(".argument.json"));

describe("boards saved by earlier releases", () => {
  test("fixtures are present", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  for (const name of fixtures) {
    describe(name, () => {
      const contents = readFileSync(join(fixtureDir, name), "utf8");
      const result = parseExportFile(contents);

      test("still opens", () => {
        expect(result).toMatchObject({ ok: true });
      });

      test("saves again without losing any data, including fields this release does not know", () => {
        if (!result.ok) throw new Error(result.message);
        expect(JSON.parse(createExportFile(result.board).contents)).toEqual(JSON.parse(contents));
      });

      test("exports, diagram and review are unchanged", () => {
        if (!result.ok) throw new Error(result.message);
        const board = result.board;
        expect({
          markdown: createWritingExport(board, "markdown").contents,
          text: createWritingExport(board, "text", { draft: true }).contents,
          outline: createWritingExport(board, "text", { purpose: "outline" }).contents,
          mermaid: projectArgumentPreview(board).mermaid,
          review: reviewBoard(board).map(({ code, targetId }) => `${code} ${targetId}`),
        }).toMatchSnapshot();
      });
    });
  }
});
