import { exportToSvg, getCommonBounds } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import type { AgentDrawStep } from "./agentDraw";

export interface AgentDrawOverlay {
  /** Drops the drawings of elements that just joined the canvas. */
  readonly remove: (ids: Iterable<string>) => void;
  readonly dispose: () => void;
}

/**
 * Draws elements that are not on the canvas yet over it, using the editor's own SVG export so
 * every rough.js stroke matches what the canvas paints once the element lands. Animations are
 * one-shot Web Animations that end with their step.
 */
export function createAgentDrawOverlay(input: {
  readonly host: HTMLElement;
  readonly api: ExcalidrawImperativeAPI;
  readonly steps: ReadonlyArray<AgentDrawStep>;
  readonly elements: ReadonlyMap<string, NonDeleted<ExcalidrawElement>>;
  /** `performance.now()` when the batch's timeline began. */
  readonly startedAt: number;
}): AgentDrawOverlay {
  const { api, host } = input;
  const layer = document.createElement("div");
  layer.dataset.agentDrawOverlay = "";
  layer.style.cssText = "position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none";
  host.append(layer);
  const position = () => {
    const { scrollX, scrollY, zoom } = api.getAppState();
    layer.style.transform = `scale(${zoom.value}) translate(${scrollX}px, ${scrollY}px)`;
  };
  position();
  const stopScroll = api.onScrollChange(position);
  const drawn = new Map<string, SVGSVGElement>();
  const done = new Set<string>();
  let disposed = false;
  const dark = api.getAppState().theme === "dark";

  const draw = async (step: AgentDrawStep) => {
    const element = input.elements.get(step.id);
    if (element === undefined) return;
    const svg = await exportToSvg({
      elements: [element],
      appState: { exportBackground: false, exportWithDarkMode: dark },
      files: null,
      exportPadding: 0,
      skipInliningFonts: true,
    });
    if (disposed || done.has(step.id)) return;
    const elapsed = performance.now() - input.startedAt;
    if (elapsed >= step.endMs) return;
    const [minX, minY] = getCommonBounds([element]);
    // Its own layer, so a finished drawing is not re-rastered while its neighbours animate.
    svg.style.cssText = `position:absolute;left:${minX}px;top:${minY}px;overflow:visible;will-change:transform`;
    layer.append(svg);
    drawn.set(step.id, svg);
    const timing = {
      delay: step.startMs - elapsed,
      duration: step.endMs - step.startMs,
      fill: "both",
    } satisfies KeyframeAnimationOptions;
    if (step.kind === "type") {
      const characters = "text" in element ? element.text.length : 0;
      svg.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], {
        ...timing,
        easing: `steps(${Math.max(1, Math.min(characters, 40))}, end)`,
      });
      return;
    }
    traceSvg(svg, timing);
  };

  for (const step of input.steps) {
    if (step.kind !== "appear") void draw(step).catch(() => {});
  }

  const discard = (svg: SVGSVGElement) => {
    // The canvas paints the landed element on its next frame, so the drawing stays until then.
    requestAnimationFrame(() => requestAnimationFrame(() => svg.remove()));
  };

  return {
    remove: (ids) => {
      for (const id of ids) {
        done.add(id);
        const svg = drawn.get(id);
        if (svg === undefined) continue;
        drawn.delete(id);
        discard(svg);
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopScroll();
      layer.remove();
    },
  };
}

/** Pen-traces each stroke; solid fills and freedraw bodies fade in behind their outline. */
function traceSvg(svg: SVGSVGElement, timing: KeyframeAnimationOptions & { duration: number }) {
  const strokeTiming = { ...timing, duration: timing.duration * 0.85, easing: "ease-in-out" };
  const fillTiming = {
    ...timing,
    delay: (timing.delay ?? 0) + timing.duration * 0.55,
    duration: timing.duration * 0.45,
  };
  for (const path of svg.querySelectorAll("path")) {
    const stroke = path.getAttribute("stroke");
    const fill = path.getAttribute("fill");
    const hasFill = fill !== null && fill !== "none";
    if (path.hasAttribute("stroke-dasharray")) {
      path.animate([{ opacity: 0 }, { opacity: 1 }], strokeTiming);
      continue;
    }
    if (stroke === null || stroke === "none") {
      if (!hasFill) continue;
      // Freedraw is an outline filled with the stroke color; trace that outline first.
      path.setAttribute("stroke", fill);
      path.setAttribute("stroke-width", "1");
    }
    // A unit path length dashes the stroke without measuring the path, which forces layout.
    path.setAttribute("pathLength", "1");
    path.style.strokeDasharray = "1 1";
    path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], strokeTiming);
    if (hasFill) path.animate([{ fillOpacity: 0 }, { fillOpacity: 1 }], fillTiming);
  }
}
