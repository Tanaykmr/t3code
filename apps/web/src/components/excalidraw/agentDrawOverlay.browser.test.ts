import {
  convertToExcalidrawElements,
  getCommonBounds,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { expect, it } from "vite-plus/test";

import type { AgentDrawStep } from "./agentDraw";
import { createAgentDrawOverlay } from "./agentDrawOverlay";

it("traces shapes, arrows, freedraw and text at their scene position, then cleans up", async () => {
  const [box, arrow, label] = convertToExcalidrawElements(
    [
      {
        type: "rectangle",
        id: "box",
        x: 40,
        y: 30,
        width: 120,
        height: 60,
        backgroundColor: "#a5d8ff",
        fillStyle: "solid",
      },
      { type: "arrow", id: "arrow", x: 180, y: 60, width: 90, height: 0 },
      { type: "text", id: "label", x: 40, y: 120, text: "Hello board" },
    ],
    { regenerateIds: false },
  );
  const [pen] = restoreElements(
    [
      {
        type: "freedraw",
        id: "pen",
        x: 300,
        y: 40,
        width: 60,
        height: 30,
        points: [
          [0, 0],
          [20, 10],
          [40, 25],
          [60, 30],
        ],
        pressures: [],
        simulatePressure: true,
      } as unknown as ExcalidrawElement,
    ],
    null,
  );
  const elements = [box!, arrow!, label!, pen!] as NonDeleted<ExcalidrawElement>[];
  let onScroll: (() => void) | undefined;
  let appState = { scrollX: 5, scrollY: 7, zoom: { value: 2 }, theme: "light" };
  const api = {
    getAppState: () => appState,
    onScrollChange: (listener: () => void) => {
      onScroll = listener;
      return () => {
        onScroll = undefined;
      };
    },
  } as unknown as ExcalidrawImperativeAPI;
  const host = document.createElement("div");
  document.body.append(host);
  const steps: AgentDrawStep[] = elements.map((element, i) => ({
    id: element.id,
    kind: element.type === "text" ? "type" : "trace",
    startMs: i * 50,
    endMs: 1e9,
  }));
  const overlay = createAgentDrawOverlay({
    host,
    api,
    steps,
    elements: new Map(elements.map((element) => [element.id, element])),
    // Steps run far past any elapsed page time, so every drawing is still in progress.
    startedAt: 0,
  });
  try {
    await expect.poll(() => host.querySelectorAll("svg").length).toBe(4);
    const layer = host.querySelector<HTMLElement>("[data-agent-draw-overlay]")!;
    expect(layer.style.transform).toBe("scale(2) translate(5px, 7px)");
    appState = { ...appState, scrollX: -10, zoom: { value: 0.5 } };
    onScroll?.();
    expect(layer.style.transform).toBe("scale(0.5) translate(-10px, 7px)");

    const svgs = [...host.querySelectorAll("svg")];
    // CSS keeps about four decimals of each scene coordinate.
    const at = (element: ExcalidrawElement) => {
      const [minX, minY] = getCommonBounds([element]);
      return svgs.find(
        (svg) =>
          Math.abs(parseFloat(svg.style.left) - minX) < 0.01 &&
          Math.abs(parseFloat(svg.style.top) - minY) < 0.01,
      );
    };
    for (const element of elements) expect(at(element)).toBeDefined();
    const traced = [...host.querySelectorAll("path")].filter(
      (path) => path.getAttribute("pathLength") === "1",
    );
    expect(traced.length).toBeGreaterThanOrEqual(3);
    const penPath = at(pen!)!.querySelector("path")!;
    expect(penPath.getAttribute("stroke")).toBe(penPath.getAttribute("fill"));
    expect(penPath.getAnimations().length).toBe(2);
    const labelSvg = svgs.find((svg) => svg.querySelector("text") !== null)!;
    expect(labelSvg.getAnimations()).toHaveLength(1);

    overlay.remove([box!.id]);
    await expect.poll(() => host.querySelectorAll("svg").length).toBe(3);
  } finally {
    overlay.dispose();
  }
  expect(host.querySelector("[data-agent-draw-overlay]")).toBeNull();
  expect(onScroll).toBeUndefined();
  host.remove();
});
