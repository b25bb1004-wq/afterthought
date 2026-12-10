const SVG_NS = "http://www.w3.org/2000/svg";

export type IconName =
  | "brand"
  | "plus"
  | "folder"
  | "refresh"
  | "plug"
  | "search"
  | "x"
  | "save"
  | "trash"
  | "link"
  | "copy"
  | "check"
  | "panelLeft"
  | "panelRight"
  | "moreVertical"
  | "chevronRight"
  | "sparkles"
  | "fileText"
  | "alert"
  | "edit"
  | "network"
  | "info"
  | "minus"
  | "maximize"
  | "spark"
  | "arrowRight";

type ShapeDef =
  | ["path", string]
  | ["circle", number, number, number]
  | ["rect", number, number, number, number, number?]
  | ["line", number, number, number, number]
  | ["polyline", string];

// Crisp Lucide-style stroke icons (24x24 viewBox, 1.75px stroke).
const ICONS: Record<IconName, ShapeDef[]> = {
  brand: [
    ["circle", 6, 12, 2.5],
    ["circle", 18, 6, 2.5],
    ["circle", 18, 18, 2.5],
    ["line", 8.3, 10.9, 15.7, 7.1],
    ["line", 8.3, 13.1, 15.7, 16.9],
  ],
  plus: [
    ["line", 12, 5, 12, 19],
    ["line", 5, 12, 19, 12],
  ],
  folder: [
    [
      "path",
      "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z",
    ],
  ],
  refresh: [
    ["path", "M21 12a9 9 0 1 1-2.64-6.36"],
    ["polyline", "21 3 21 9 15 9"],
  ],
  plug: [
    ["path", "M12 22v-5"],
    ["path", "M9 8V2"],
    ["path", "M15 8V2"],
    ["path", "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z"],
  ],
  search: [
    ["circle", 11, 11, 7],
    ["line", 20, 20, 16.2, 16.2],
  ],
  x: [
    ["line", 18, 6, 6, 18],
    ["line", 6, 6, 18, 18],
  ],
  save: [
    ["path", "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"],
    ["polyline", "17 21 17 13 7 13 7 21"],
    ["polyline", "7 3 7 8 15 8"],
  ],
  trash: [
    ["polyline", "3 6 5 6 21 6"],
    ["path", "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"],
    ["path", "M10 11v6"],
    ["path", "M14 11v6"],
    ["path", "M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"],
  ],
  link: [
    ["path", "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"],
    ["path", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
  ],
  copy: [
    ["rect", 9, 9, 13, 13, 2],
    ["path", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"],
  ],
  check: [["polyline", "20 6 9 17 4 12"]],
  panelLeft: [
    ["rect", 3, 3, 18, 18, 2],
    ["line", 9, 3, 9, 21],
  ],
  panelRight: [
    ["rect", 3, 3, 18, 18, 2],
    ["line", 15, 3, 15, 21],
  ],
  moreVertical: [
    ["circle", 12, 5, 1],
    ["circle", 12, 12, 1],
    ["circle", 12, 19, 1],
  ],
  chevronRight: [["polyline", "9 6 15 12 9 18"]],
  sparkles: [
    ["circle", 12, 12, 3],
    ["line", 12, 2, 12, 6],
    ["line", 12, 18, 12, 22],
    ["line", 4.93, 4.93, 7.76, 7.76],
    ["line", 16.24, 16.24, 19.07, 19.07],
    ["line", 2, 12, 6, 12],
    ["line", 18, 12, 22, 12],
    ["line", 4.93, 19.07, 7.76, 16.24],
    ["line", 16.24, 7.76, 19.07, 4.93],
  ],
  fileText: [
    ["path", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"],
    ["polyline", "14 2 14 8 20 8"],
    ["line", 16, 13, 8, 13],
    ["line", 16, 17, 8, 17],
    ["line", 10, 9, 8, 9],
  ],
  alert: [
    ["circle", 12, 12, 9],
    ["line", 12, 8, 12, 12],
    ["line", 12, 16, 12.01, 16],
  ],
  edit: [
    ["path", "M12 20h9"],
    ["path", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"],
  ],
  network: [
    ["circle", 5, 12, 2.25],
    ["circle", 12, 5, 2.25],
    ["circle", 19, 12, 2.25],
    ["circle", 12, 19, 2.25],
    ["line", 6.6, 10.4, 10.4, 6.6],
    ["line", 13.6, 6.6, 17.4, 10.4],
    ["line", 6.6, 13.6, 10.4, 17.4],
    ["line", 13.6, 17.4, 17.4, 13.6],
  ],
  info: [
    ["circle", 12, 12, 9],
    ["line", 12, 16, 12, 12],
    ["line", 12, 8, 12.01, 8],
  ],
  minus: [["line", 5, 12, 19, 12]],
  maximize: [
    ["polyline", "15 3 21 3 21 9"],
    ["polyline", "9 21 3 21 3 15"],
    ["line", 21, 3, 14, 10],
    ["line", 3, 21, 10, 14],
  ],
  spark: [
    [
      "path",
      "M12 2.5L14.4 9.6L21.5 12L14.4 14.4L12 21.5L9.6 14.4L2.5 12L9.6 9.6Z",
    ],
  ],
  arrowRight: [
    ["line", 5, 12, 19, 12],
    ["polyline", "13 6 19 12 13 18"],
  ],
};

export function createIcon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");

  for (const shape of ICONS[name]) {
    if (shape[0] === "path") {
      const el = document.createElementNS(SVG_NS, "path");
      el.setAttribute("d", shape[1]);
      svg.appendChild(el);
    } else if (shape[0] === "circle") {
      const el = document.createElementNS(SVG_NS, "circle");
      el.setAttribute("cx", String(shape[1]));
      el.setAttribute("cy", String(shape[2]));
      el.setAttribute("r", String(shape[3]));
      svg.appendChild(el);
    } else if (shape[0] === "rect") {
      const el = document.createElementNS(SVG_NS, "rect");
      el.setAttribute("x", String(shape[1]));
      el.setAttribute("y", String(shape[2]));
      el.setAttribute("width", String(shape[3]));
      el.setAttribute("height", String(shape[4]));
      if (shape[5] !== undefined) {
        el.setAttribute("rx", String(shape[5]));
      }
      svg.appendChild(el);
    } else if (shape[0] === "line") {
      const el = document.createElementNS(SVG_NS, "line");
      el.setAttribute("x1", String(shape[1]));
      el.setAttribute("y1", String(shape[2]));
      el.setAttribute("x2", String(shape[3]));
      el.setAttribute("y2", String(shape[4]));
      svg.appendChild(el);
    } else if (shape[0] === "polyline") {
      const el = document.createElementNS(SVG_NS, "polyline");
      el.setAttribute("points", shape[1]);
      svg.appendChild(el);
    }
  }

  return svg;
}
