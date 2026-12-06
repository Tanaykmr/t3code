import * as Schema from "effect/Schema";

export const BoardExpect = Schema.Struct({
  /** Shape labels, each on exactly one created shape. */
  shapes: Schema.Array(Schema.String),
  /** `[from, to]` shape labels an arrow connects. */
  arrows: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  live: Schema.optional(Schema.Boolean),
});
export type BoardExpect = typeof BoardExpect.Type;

const SHAPES = new Set(["rectangle", "diamond", "ellipse"]);

type Edit = { readonly [key: string]: unknown };
const isEdit = (value: unknown): value is Edit => typeof value === "object" && value !== null;
const readEdits = (input: unknown) =>
  isEdit(input) && Array.isArray(input.edits) ? input.edits.filter(isEdit) : [];

/** Whether one board_apply's edits draw the expected shapes and link them with arrows. */
const drawsBoard = (expect: BoardExpect, edits: ReadonlyArray<Edit>) => {
  const creates = edits.filter((edit) => edit.op === "create");
  const names = new Map<string, string>();
  for (const label of expect.shapes) {
    const shapes = creates.filter(
      (edit) =>
        typeof edit.type === "string" &&
        SHAPES.has(edit.type) &&
        typeof edit.label === "string" &&
        edit.label.trim().toLowerCase() === label.toLowerCase(),
    );
    const name = shapes[0]?.id;
    if (shapes.length !== 1 || typeof name !== "string") return false;
    names.set(label, name);
  }
  if (new Set(names.values()).size !== names.size) return false;
  return expect.arrows.every(([from, to]) =>
    creates.some(
      (edit) =>
        edit.type === "arrow" && edit.start === names.get(from) && edit.end === names.get(to),
    ),
  );
};

const changesDrawing = (expect: BoardExpect, edits: ReadonlyArray<Edit>) =>
  edits.some(
    (edit) =>
      edit.op === "create" &&
      ((typeof edit.type === "string" &&
        SHAPES.has(edit.type) &&
        typeof edit.label === "string" &&
        expect.shapes.some(
          (label) => label.toLowerCase() === String(edit.label).trim().toLowerCase(),
        )) ||
        (edit.type === "arrow" && typeof edit.start === "string" && typeof edit.end === "string")),
  );

export const boardApplyFixture = (input: unknown, revision: number) => ({
  revision,
  ids: Object.fromEntries(
    readEdits(input).flatMap((edit) =>
      edit.op === "create" && typeof edit.id === "string" ? [[edit.id, edit.id]] : [],
    ),
  ),
  elements: [],
});

export const gradeBoard = (
  expect: BoardExpect | undefined,
  calls: ReadonlyArray<{
    readonly tool: string;
    readonly input: unknown;
    readonly failed?: boolean;
  }>,
) => {
  if (expect === undefined) return [];
  const batches = calls
    .filter((call) => call.tool === "board_apply" && call.failed === false)
    .map((call) => readEdits(call.input));
  return [
    {
      check: `board ${expect.shapes.join(", ")}${expect.live ? " in multiple batches" : ""}`,
      pass: expect.live
        ? batches.filter((edits) => changesDrawing(expect, edits)).length >= 2 &&
          drawsBoard(expect, batches.flat())
        : batches.some((edits) => drawsBoard(expect, edits)),
    },
  ];
};
