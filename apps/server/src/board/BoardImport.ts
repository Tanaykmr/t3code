import {
  BOARD_IMPORT_MAX_BYTES,
  BOARD_MAX_ELEMENT_BYTES,
  BOARD_MAX_ELEMENTS,
  BOARD_MAX_FILES,
  BoardElementProposal,
  BoardFileData,
  BoardImportError,
  BoardSettings,
  type BoardElement,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { generateKeyBetween } from "fractional-indexing";

const isElement = Schema.is(BoardElementProposal);
const isFile = Schema.is(BoardFileData);
const isSettings = Schema.is(BoardSettings);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNativeElement = (value: unknown): value is BoardElement =>
  isElement(value) &&
  [value.x, value.y, value.width, value.height, value.angle].every(Number.isFinite);

const invalidScene = () =>
  new BoardImportError({ message: "Expected a native Excalidraw scene (.excalidraw, version 2)." });

export const sceneTooLarge = () =>
  new BoardImportError({ message: "The Excalidraw file exceeds the 32 MiB import limit." });

export function parseBoardImport(bytes: Uint8Array, defaults: BoardSettings) {
  if (bytes.byteLength > BOARD_IMPORT_MAX_BYTES) throw sceneTooLarge();
  let scene: unknown;
  try {
    scene = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalidScene();
  }
  if (
    !record(scene) ||
    scene.type !== "excalidraw" ||
    scene.version !== 2 ||
    !Array.isArray(scene.elements) ||
    (scene.appState !== undefined && !record(scene.appState)) ||
    (scene.files !== undefined && !record(scene.files))
  )
    throw invalidScene();

  if (scene.elements.length > BOARD_MAX_ELEMENTS) {
    throw new BoardImportError({
      message: `The scene exceeds the ${BOARD_MAX_ELEMENTS} element limit.`,
    });
  }
  const elements: BoardElement[] = [];
  const ids = new Set<string>();
  let elementBytes = 0;
  for (const raw of scene.elements as unknown[]) {
    const element = record(raw) && raw.index === undefined ? { ...raw, index: null } : raw;
    if (!isNativeElement(element) || ids.has(element.id)) {
      throw new BoardImportError({
        message: "The scene contains an invalid or duplicate Excalidraw element.",
      });
    }
    ids.add(element.id);
    elements.push(element);
    elementBytes += Buffer.byteLength(JSON.stringify(element));
  }
  if (elementBytes > BOARD_MAX_ELEMENT_BYTES) {
    throw new BoardImportError({ message: "The scene exceeds the board's element storage limit." });
  }

  const entries = Object.entries(scene.files ?? {});
  if (entries.length > BOARD_MAX_FILES) {
    throw new BoardImportError({
      message: `The scene exceeds the ${BOARD_MAX_FILES} image limit.`,
    });
  }
  const files = entries.map(([id, value]) => {
    if (
      !record(value) ||
      value.id !== id ||
      !isFile(value) ||
      !Number.isSafeInteger(value.created)
    ) {
      throw new BoardImportError({
        message: "The scene contains an invalid embedded Excalidraw image.",
      });
    }
    return { id, mimeType: value.mimeType, dataURL: value.dataURL, created: Number(value.created) };
  });
  for (const element of elements) {
    if (
      element.type === "image" &&
      !element.isDeleted &&
      element.status === "saved" &&
      (typeof element.fileId !== "string" || !Object.hasOwn(scene.files ?? {}, element.fileId))
    ) {
      throw new BoardImportError({ message: "The scene is missing an embedded Excalidraw image." });
    }
  }
  const settings = {
    viewBackgroundColor: scene.appState?.viewBackgroundColor ?? defaults.viewBackgroundColor,
  };
  if (!isSettings(settings)) throw invalidScene();
  return { elements, files, settings };
}

export function assignImportIndices(elements: ReadonlyArray<BoardElement>) {
  let index: string | null = null;
  return elements.map((element) => {
    index = generateKeyBetween(index, null);
    return { ...element, index };
  });
}
