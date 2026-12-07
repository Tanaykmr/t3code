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

/** Like production, each temporary name gets a new element id that only this batch resolves. */
export const boardApplyFixture = (input: unknown, revision: number) => ({
  revision,
  ids: Object.fromEntries(
    readEdits(input).flatMap((edit, position) =>
      edit.op === "create" && typeof edit.id === "string"
        ? [[edit.id, `element-${revision}-${position}`]]
        : [],
    ),
  ),
  elements: [],
});

const returnedIds = (output: string | undefined): Readonly<Record<string, unknown>> => {
  try {
    const value: unknown = JSON.parse(output ?? "");
    return isEdit(value) && isEdit(value.ids) ? value.ids : {};
  } catch {
    return {};
  }
};

/** Rewrites a batch's temporary names to the ids its call returned; other refs stay as given. */
const resolveBatch = (edits: ReadonlyArray<Edit>, output: string | undefined) => {
  const ids = returnedIds(output);
  const resolve = (ref: unknown) =>
    typeof ref === "string" && typeof ids[ref] === "string" ? ids[ref] : ref;
  return edits.map((edit) =>
    edit.op === "create"
      ? { ...edit, id: resolve(edit.id), start: resolve(edit.start), end: resolve(edit.end) }
      : edit,
  );
};

export const gradeBoard = (
  expect: BoardExpect | undefined,
  calls: ReadonlyArray<{
    readonly tool: string;
    readonly input: unknown;
    readonly failed?: boolean;
    readonly output?: string;
  }>,
) => {
  if (expect === undefined) return [];
  const applied = calls.filter((call) => call.tool === "board_apply" && call.failed === false);
  const batches = applied.map((call) => readEdits(call.input));
  return [
    {
      check: `board ${expect.shapes.join(", ")}${expect.live ? " in multiple batches" : ""}`,
      pass: expect.live
        ? batches.filter((edits) => changesDrawing(expect, edits)).length >= 2 &&
          drawsBoard(
            expect,
            applied.flatMap((call) => resolveBatch(readEdits(call.input), call.output)),
          )
        : batches.some((edits) => drawsBoard(expect, edits)),
    },
  ];
};
