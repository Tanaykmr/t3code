// @effect-diagnostics nodeBuiltinImport:off - bounded reads of native scene files.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  BOARD_IMPORT_MAX_BYTES,
  BoardImportError,
  isExcalidrawFileName,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { sceneTooLarge } from "./BoardImport.ts";

const fail = (message: string) => new BoardImportError({ message });
const isImportError = Schema.is(BoardImportError);

const readSceneFile = async (filePath: string) => {
  const file = await NodeFSP.open(
    filePath,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw fail("Choose a regular .excalidraw file.");
    if (stat.size > BOARD_IMPORT_MAX_BYTES) throw sceneTooLarge();
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) return buffer.subarray(0, length);
      length += bytesRead;
    }
    throw fail("The Excalidraw file changed while reading it. Try again.");
  } finally {
    await file.close();
  }
};

const readFailure = (cause: unknown) =>
  isImportError(cause) ? cause : fail("The Excalidraw file could not be read.");

export const readBoardAttachment = Effect.fn("BoardImport.readAttachment")(function* (input: {
  readonly threadId: ThreadId;
  readonly attachmentsDir: string;
  readonly selector: string;
  readonly byName?: boolean;
}) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { messages } = yield* projections
    .getThreadRecords(input.threadId, ["messages"])
    .pipe(Effect.mapError(() => fail("This thread's attachments could not be read.")));
  const files = messages
    .flatMap((message) => message.attachments)
    .filter(
      (file) =>
        file.type === "file" &&
        isExcalidrawFileName(file.name) &&
        (!("downloadable" in file) || file.downloadable !== false),
    );
  const exact = files.find((file) => file.id === input.selector);
  const named = input.byName
    ? new Map(files.filter((file) => file.name === input.selector).map((file) => [file.id, file]))
    : new Map();
  if (!exact && named.size > 1) {
    return yield* fail("More than one attachment has that name. Pass its attachment ID.");
  }
  const file = exact ?? files.find((file) => named.has(file.id));
  if (file === undefined)
    return yield* fail("No matching .excalidraw attachment was found in this thread.");
  const filePath = resolveAttachmentPath({
    attachmentsDir: input.attachmentsDir,
    attachment: file,
  });
  if (filePath === null) return yield* fail("The Excalidraw attachment is unavailable.");
  return yield* Effect.tryPromise({ try: () => readSceneFile(filePath), catch: readFailure });
});

export const readWorkspaceBoard = (workspace: string, file: string) =>
  Effect.tryPromise({
    try: async () => {
      if (!isExcalidrawFileName(file))
        throw fail("Choose a .excalidraw file in this thread's workspace.");
      const root = await NodeFSP.realpath(workspace);
      const target = await NodeFSP.realpath(NodePath.resolve(root, file));
      const relative = NodePath.relative(root, target);
      if (
        relative === ".." ||
        relative.startsWith(`..${NodePath.sep}`) ||
        NodePath.isAbsolute(relative)
      ) {
        throw fail("Choose a .excalidraw file in this thread's workspace.");
      }
      return readSceneFile(target);
    },
    catch: readFailure,
  });
