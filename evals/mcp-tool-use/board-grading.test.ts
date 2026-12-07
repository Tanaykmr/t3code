import { assert, it } from "@effect/vitest";

import { boardApplyFixture, gradeBoard } from "./board-grading.ts";

const expect = {
  shapes: ["Web", "API", "Database"],
  arrows: [
    ["Web", "API"],
    ["API", "Database"],
  ],
} as const;

const box = (id: string, label: string) => ({ op: "create", type: "rectangle", id, label });
const arrow = (start: string, end: string) => ({ op: "create", type: "arrow", start, end });
const passes = (edits: ReadonlyArray<object>, failed = false) =>
  gradeBoard(expect, [{ tool: "board_apply", input: { edits }, failed }])[0]!.pass;

it("passes one successful batch that links the right boxes", () => {
  const boxes = [box("w", "Web"), box("a", " api "), box("d", "Database")];
  assert.isTrue(passes([...boxes, arrow("w", "a"), arrow("a", "d")]));
  assert.isFalse(passes([...boxes, arrow("w", "a"), arrow("a", "d")], true), "failed call");
  assert.isFalse(passes([...boxes, arrow("w", "d"), arrow("a", "d")]), "wrong start");
  assert.isFalse(passes([...boxes, arrow("w", "a")]), "missing arrow");
  assert.isFalse(passes([...boxes, arrow("a", "w"), arrow("d", "a")]), "reversed");
  assert.isFalse(
    passes([...boxes, box("w2", "Web"), arrow("w", "a"), arrow("a", "d")]),
    "two Web boxes",
  );
  assert.isFalse(
    passes([box("x", "Web"), box("x", "API"), box("d", "Database"), arrow("x", "x")]),
    "shared name",
  );
  assert.isFalse(
    passes([
      { op: "create", type: "text", id: "w", text: "Web" },
      box("a", "API"),
      box("d", "Database"),
      arrow("w", "a"),
      arrow("a", "d"),
    ]),
    "text is not a box",
  );
  assert.deepStrictEqual(gradeBoard(undefined, []), []);
});

it("requires a live drawing to build the connected diagram in multiple successful batches", () => {
  const boxes = [box("w", "Web"), box("a", "API"), box("d", "Database")];
  const live = (batches: ReadonlyArray<{ edits: ReadonlyArray<object>; failed?: boolean }>) =>
    gradeBoard(
      { ...expect, live: true },
      batches.map(({ edits, failed = false }, index) => ({
        tool: "board_apply",
        input: { edits },
        failed,
        output: JSON.stringify(boardApplyFixture({ edits }, index + 1)),
      })),
    )[0]!.pass;
  const { ids } = boardApplyFixture({ edits: boxes }, 1);
  assert.deepStrictEqual(Object.keys(ids), ["w", "a", "d"]);
  assert.strictEqual(new Set(Object.values(ids)).size, 3);
  for (const [name, id] of Object.entries(ids)) assert.notStrictEqual(id, name);
  const realArrows = [arrow(ids.w!, ids.a!), arrow(ids.a!, ids.d!)];
  assert.isTrue(live([{ edits: boxes }, { edits: realArrows }]));
  assert.isFalse(
    live([{ edits: boxes }, { edits: [arrow("w", "a"), arrow("a", "d")] }]),
    "a later batch reuses temporary names",
  );
  const first = [box("w", "Web"), box("a", "API"), arrow("w", "a")];
  const api = boardApplyFixture({ edits: first }, 1).ids.a!;
  assert.isTrue(
    live([{ edits: first }, { edits: [box("d", "Database"), arrow(api, "d")] }]),
    "temporary names resolve within their own batch",
  );
  assert.isFalse(live([{ edits: [...boxes, arrow("w", "a"), arrow("a", "d")] }]));
  assert.isFalse(live([{ edits: [...boxes, arrow("w", "a"), arrow("a", "d")] }, { edits: [] }]));
  assert.isFalse(live([{ edits: boxes }, { edits: realArrows, failed: true }]));
});
