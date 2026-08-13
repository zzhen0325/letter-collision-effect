import React, { useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { DialRoot, useDialKitController } from "dialkit";
import "dialkit/styles.css";
import "./styles.css";

const fallback = document.querySelector("#fallback");

if (!window.Matter) {
  fallback.classList.add("is-visible");
  throw new Error("Matter.js failed to load");
}

const {
  Body,
  Bodies,
  Composite,
  Constraint,
  Engine,
  Events,
  Runner,
  Vector,
} = window.Matter;

const canvas = document.querySelector("#world");
const ctx = canvas.getContext("2d");
const dialMount = document.querySelector("#dialkitRoot");

const fontOptions = [
  { value: "Arial Black, Helvetica Neue, PingFang SC", label: "Arial Black" },
  { value: "Helvetica Neue, Arial, PingFang SC", label: "Helvetica Neue" },
  { value: "Avenir Next, Helvetica Neue, PingFang SC", label: "Avenir Next" },
  { value: "Futura, Avenir Next, PingFang SC", label: "Futura" },
  { value: "Impact, Arial Black, PingFang SC", label: "Impact" },
  { value: "Georgia, Times New Roman, Songti SC", label: "Georgia" },
  { value: "Courier New, Menlo, PingFang SC", label: "Courier New" },
  { value: "PingFang SC, Heiti SC, Arial Black", label: "PingFang SC" },
  { value: "Hiragino Sans GB, PingFang SC, Arial Black", label: "Hiragino Sans GB" },
  { value: "Songti SC, SimSun, Georgia", label: "Songti SC" },
  { value: "Kaiti SC, KaiTi, Songti SC", label: "Kaiti SC" },
];

const defaultDialValues = {
  text: "PLAY",
  font: "Arial Black, Helvetica Neue, PingFang SC",
  physics: {
    gravity: 108,
    mouseForce: 34,
    pushRadius: 58,
    breeze: 32,
  },
  module: {
    width: 58,
    height: 74,
    gridPrecision: 50,
    gridGap: 100,
    verticalMerge: 42,
    color: "#1c1c1c",
  },
  line: {
    width: 2,
    color: "#737373",
  },
  stage: {
    background: "#dedede",
  },
};

const BREEZE_FORCE_SCALE = 0.0000025;

let dialRoot = null;
let latestDialValues = structuredClone(defaultDialValues);

const state = {
  width: 0,
  height: 0,
  dpr: 1,
  cell: 44,
  blocks: [],
  links: [],
  anchors: [],
  pointerBody: null,
  pointer: { x: -9999, y: -9999, active: false, radius: defaultDialValues.physics.pushRadius, velocity: 0 },
  lastPointerAt: 0,
  breezeBlend: 0,
  breezeForce: defaultDialValues.physics.breeze * BREEZE_FORCE_SCALE,
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  gravity: defaultDialValues.physics.gravity / 100,
  mouseForce: defaultDialValues.physics.mouseForce * 0.000001,
  moduleWidth: defaultDialValues.module.width / 100,
  moduleHeight: defaultDialValues.module.height / 100,
  gridPrecision: defaultDialValues.module.gridPrecision,
  gridGap: defaultDialValues.module.gridGap / 100,
  verticalMerge: defaultDialValues.module.verticalMerge,
  moduleColor: defaultDialValues.module.color,
  lineWidth: defaultDialValues.line.width,
  lineColor: defaultDialValues.line.color,
  bgColor: defaultDialValues.stage.background,
  runner: null,
  engine: null,
  rebuildQueued: false,
  lastPointer: null,
  variantSeed: 1,
};

function cleanText(value) {
  return value.trim() || "PLAY";
}

function jitter(index, salt = 0) {
  const value = Math.sin((index + 1) * 127.1 + salt * 311.7 + state.variantSeed * 19.9) * 43758.5453;
  return value - Math.floor(value);
}

function smoothNoise(seed, time, salt = 0) {
  const step = Math.floor(time);
  const fraction = time - step;
  const eased = fraction * fraction * (3 - 2 * fraction);
  const from = jitter(seed * 37.1 + step * 101.3, salt) * 2 - 1;
  const to = jitter(seed * 37.1 + (step + 1) * 101.3, salt) * 2 - 1;
  return from + (to - from) * eased;
}

function quoteFontList(value) {
  return value
    .split(",")
    .map((font) => font.trim())
    .filter(Boolean)
    .map((font) => (/^(['"]).*\1$/.test(font) || /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(font) ? font : `"${font.replaceAll('"', '\\"')}"`))
    .join(", ");
}

function cellMap(text) {
  const fontSize = 160;
  const padding = 28;
  const sample = document.createElement("canvas");
  const sampleCtx = sample.getContext("2d", { willReadFrequently: true });
  const fontFamily = quoteFontList(latestDialValues.font) || '"Arial Black", sans-serif';
  sampleCtx.font = `900 ${fontSize}px ${fontFamily}`;
  sampleCtx.textBaseline = "alphabetic";

  const metrics = sampleCtx.measureText(text);
  const left = Math.ceil(Math.max(0, metrics.actualBoundingBoxLeft || 0));
  const right = Math.ceil(Math.max(metrics.width, metrics.actualBoundingBoxRight || metrics.width));
  const ascent = Math.ceil(metrics.actualBoundingBoxAscent || fontSize * 0.82);
  const descent = Math.ceil(metrics.actualBoundingBoxDescent || fontSize * 0.22);

  sample.width = Math.max(80, left + right + padding * 2);
  sample.height = Math.max(80, ascent + descent + padding * 2);
  sampleCtx.font = `900 ${fontSize}px ${fontFamily}`;
  sampleCtx.textBaseline = "alphabetic";
  sampleCtx.fillStyle = "#000";
  sampleCtx.fillText(text, padding + left, padding + ascent);

  const image = sampleCtx.getImageData(0, 0, sample.width, sample.height);
  const bounds = inkBounds(image);
  if (!bounds) {
    return { cells: [], columns: 1, rows: 1 };
  }

  const inkWidth = bounds.maxX - bounds.minX + 1;
  const inkHeight = bounds.maxY - bounds.minY + 1;
  const textLength = Array.from(text).filter((char) => char.trim()).length;
  const baseRows = textLength > 8 ? 5 : textLength > 4 ? 6 : 8;
  const rows = Math.max(3, Math.round(baseRows * (0.55 + state.gridPrecision / 100)));
  const columns = Math.max(1, Math.ceil((inkWidth / Math.max(1, inkHeight)) * rows * 0.84));
  const cells = [];

  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      if (cellHasInk(image, bounds, x, y, columns, rows, textLength)) {
        cells.push({ x, y });
      }
    }
  }

  return { cells, columns, rows };
}

function inkBounds(image) {
  const { data, width, height } = image;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < 32) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  return maxX >= 0 ? { minX, minY, maxX, maxY } : null;
}

function cellHasInk(image, bounds, gridX, gridY, columns, rows, textLength) {
  const { data, width } = image;
  const minX = Math.floor(bounds.minX + ((bounds.maxX - bounds.minX + 1) * gridX) / columns);
  const maxX = Math.ceil(bounds.minX + ((bounds.maxX - bounds.minX + 1) * (gridX + 1)) / columns);
  const minY = Math.floor(bounds.minY + ((bounds.maxY - bounds.minY + 1) * gridY) / rows);
  const maxY = Math.ceil(bounds.minY + ((bounds.maxY - bounds.minY + 1) * (gridY + 1)) / rows);
  let ink = 0;
  let total = 0;

  for (let y = minY; y < maxY; y += 2) {
    for (let x = minX; x < maxX; x += 2) {
      total += 1;
      if (data[(y * width + x) * 4 + 3] > 52) ink += 1;
    }
  }

  const threshold = textLength > 8 ? 0.24 : textLength > 4 ? 0.2 : 0.15;
  return total > 0 && ink / total > threshold;
}

function resetEngine() {
  if (state.runner) {
    Runner.stop(state.runner);
  }

  state.engine = Engine.create({ gravity: { x: 0, y: state.gravity, scale: 0.001 } });
  state.engine.positionIterations = 10;
  state.engine.velocityIterations = 10;
  state.engine.constraintIterations = 5;
  state.runner = Runner.create();
  Runner.run(state.runner, state.engine);
}

function resizeCanvas() {
  state.dpr = Math.min(2, window.devicePixelRatio || 1);
  state.width = window.innerWidth;
  state.height = window.innerHeight;
  canvas.width = Math.floor(state.width * state.dpr);
  canvas.height = Math.floor(state.height * state.dpr);
  canvas.style.width = `${state.width}px`;
  canvas.style.height = `${state.height}px`;
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
}

function addBounds() {
  const wall = 120;
  Composite.add(state.engine.world, [
    Bodies.rectangle(state.width / 2, -wall / 2, state.width + wall * 2, wall, { isStatic: true }),
    Bodies.rectangle(state.width / 2, state.height + wall / 2, state.width + wall * 2, wall, { isStatic: true }),
    Bodies.rectangle(-wall / 2, state.height / 2, wall, state.height + wall * 2, { isStatic: true }),
    Bodies.rectangle(state.width + wall / 2, state.height / 2, wall, state.height + wall * 2, { isStatic: true }),
  ]);
}

function layoutWord(text) {
  const { cells, columns, rows } = cellMap(text);
  const modules = mergeVerticalCells(cells);
  const availableW = state.width * 0.74;
  const availableH = state.height * 0.54;
  const baseCell = Math.max(8, Math.min(54, availableW / columns, availableH / rows));
  const step = baseCell * state.gridGap;
  const startX = state.width / 2 - ((columns - 1) * step) / 2;
  const startY = state.height * 0.52 - ((rows - 1) * step) / 2;
  const cell = baseCell;
  state.cell = cell;

  return modules.map((cellItem, index) => {
    const w = cell * state.moduleWidth;
    const h = cell * state.moduleHeight + Math.max(0, cellItem.rowSpan - 1) * step;

    return {
      x: startX + cellItem.x * step,
      y: startY + (cellItem.y + Math.max(0, cellItem.rowSpan - 1) / 2) * step,
      width: w,
      height: h,
      angle: 0,
      gridX: cellItem.x,
      gridY: cellItem.y,
      rowSpan: cellItem.rowSpan,
    };
  });
}

function mergeVerticalCells(cells) {
  const mergeChance = state.verticalMerge / 100;
  if (mergeChance <= 0) {
    return cells.map((cell) => ({ ...cell, rowSpan: 1 }));
  }

  const byColumn = new Map();
  cells.forEach((cell) => {
    if (!byColumn.has(cell.x)) byColumn.set(cell.x, []);
    byColumn.get(cell.x).push(cell.y);
  });

  const merged = [];
  [...byColumn.entries()].forEach(([x, ys]) => {
    ys.sort((a, b) => a - b);
    let index = 0;

    while (index < ys.length) {
      const startY = ys[index];
      let runEnd = index;
      while (runEnd + 1 < ys.length && ys[runEnd + 1] === ys[runEnd] + 1) {
        runEnd += 1;
      }

      let cursor = index;
      while (cursor <= runEnd) {
        const remaining = runEnd - cursor + 1;
        const seed = x * 31 + ys[cursor] * 17;
        const canMerge = remaining >= 2 && jitter(seed, 14) < mergeChance;
        const maxSpan = jitter(seed, 15) > 0.72 ? 3 : 2;
        const rowSpan = canMerge ? Math.min(remaining, maxSpan) : 1;

        merged.push({ x, y: ys[cursor], rowSpan });
        cursor += rowSpan;
      }

      index = runEnd + 1;
    }
  });

  return merged.sort((a, b) => a.y - b.y || a.x - b.x);
}

function makeBlock(item, index, isColumnTop) {
  const body = Bodies.rectangle(item.x, item.y, item.width, item.height, {
    isStatic: isColumnTop,
    chamfer: { radius: Math.min(item.width, item.height) * 0.16 },
    frictionAir: 0.035,
    friction: 0.06,
    restitution: 0.28,
    density: 0.002,
  });

  Body.setAngle(body, item.angle);
  if (!isColumnTop) {
    Body.setInertia(body, body.inertia * 5);
  }

  body.plugin = {
    home: { x: item.x, y: item.y, angle: item.angle },
    width: item.width,
    height: item.height,
    attachPoint: { x: 0, y: -item.height / 2 },
    index,
    gridX: item.gridX,
    gridY: item.gridY,
    isColumnTop,
  };

  state.blocks.push(body);
  Composite.add(state.engine.world, body);
  return body;
}

function connectBlocksToColumnTops() {
  const byColumn = new Map();

  state.blocks.forEach((body) => {
    if (!byColumn.has(body.plugin.gridX)) byColumn.set(body.plugin.gridX, []);
    byColumn.get(body.plugin.gridX).push(body);
  });

  byColumn.forEach((columnBodies) => {
    columnBodies.sort((a, b) => a.plugin.gridY - b.plugin.gridY);
    const topBody = columnBodies[0];
    const anchorPoint = { x: 0, y: topBody.plugin.height / 2 };

    state.anchors.push({
      x: topBody.position.x,
      y: topBody.position.y + anchorPoint.y,
    });

    columnBodies.slice(1).forEach((body) => {
      const attachWorld = constraintPointToWorld(body, body.plugin.attachPoint);
      const anchorWorld = constraintPointToWorld(topBody, anchorPoint);
      const tether = Constraint.create({
        bodyA: body,
        pointA: body.plugin.attachPoint,
        bodyB: topBody,
        pointB: { ...anchorPoint },
        stiffness: 0.82,
        damping: 0.08,
        length: Vector.magnitude(Vector.sub(attachWorld, anchorWorld)),
      });

      tether.plugin = {
        kind: "tether",
        gridX: body.plugin.gridX,
        anchorBodyId: topBody.id,
      };
      state.links.push(tether);
      Composite.add(state.engine.world, tether);
    });
  });
}

function buildWorld({ scatter = false } = {}) {
  resetEngine();
  resizeCanvas();
  state.blocks = [];
  state.links = [];
  state.anchors = [];
  state.breezeBlend = 0;
  state.lastPointerAt = performance.now();
  addBounds();

  const text = cleanText(latestDialValues.text);
  const modules = layoutWord(text);
  const topGridYByColumn = new Map();
  modules.forEach((item) => {
    const currentTop = topGridYByColumn.get(item.gridX);
    if (currentTop === undefined || item.gridY < currentTop) {
      topGridYByColumn.set(item.gridX, item.gridY);
    }
  });
  modules.forEach((item, index) => {
    makeBlock(item, index, item.gridY === topGridYByColumn.get(item.gridX));
  });
  connectBlocksToColumnTops();

  state.pointerBody = Bodies.circle(-9999, -9999, state.pointer.radius, {
    isStatic: true,
    isSensor: true,
    restitution: 0.1,
    friction: 0,
  });
  Composite.add(state.engine.world, state.pointerBody);

  if (scatter) {
    state.blocks.forEach((body) => {
      if (body.plugin.isColumnTop) return;
      const direction = Vector.normalise(Vector.sub(body.position, { x: state.width / 2, y: state.height / 2 }));
      Body.setVelocity(body, {
        x: direction.x * (1.2 + jitter(body.plugin.index, 7) * 2.2),
        y: direction.y * (1.2 + jitter(body.plugin.index, 8) * 2.2),
      });
      Body.setAngularVelocity(body, (jitter(body.plugin.index, 9) - 0.5) * 0.05);
    });
  }

  Events.on(state.engine, "beforeUpdate", updateAmbientMotion);
}

function updateAmbientMotion(event) {
  state.blocks.forEach((body) => {
    if (body.plugin.isColumnTop) return;
    Body.setAngularVelocity(body, body.angularVelocity * 0.93 - body.angle * 0.006);
  });

  const now = performance.now();
  const pointerIdle = now - state.lastPointerAt > 800;
  const breezeActive = pointerIdle && !state.reducedMotion && document.visibilityState === "visible";
  const delta = Math.min(50, event.delta || 1000 / 60);
  const blendDuration = breezeActive ? 1400 : 180;
  const blendStep = Math.min(1, delta / blendDuration);
  state.breezeBlend += ((breezeActive ? 1 : 0) - state.breezeBlend) * blendStep;

  if (state.breezeBlend < 0.001 || state.breezeForce <= 0) return;

  const time = (event.timestamp || now) / 1000;

  state.blocks.forEach((body) => {
    if (body.plugin.isColumnTop) return;
    const columnFlow = smoothNoise(body.plugin.gridX, time * 0.28 + body.plugin.gridX * 0.23, 21);
    const localEddy = smoothNoise(body.plugin.index, time * 0.72 + body.plugin.gridY * 0.19, 22);
    const fineTurbulence = smoothNoise(body.plugin.index * 2.17, time * 1.35, 23);
    const wind = columnFlow * 0.48 + localEddy * 0.64 + fineTurbulence * 0.2;
    Body.applyForce(body, body.position, {
      x: body.mass * state.breezeForce * state.breezeBlend * wind,
      y: 0,
    });
  });
}

function pointerMove(event) {
  const point = event.touches?.[0] || event;
  const next = { x: point.clientX, y: point.clientY };
  const previous = state.lastPointer;
  if (state.lastPointer) {
    state.pointer.velocity = Vector.magnitude(Vector.sub(next, state.lastPointer));
  }
  state.lastPointer = next;
  state.pointer.x = next.x;
  state.pointer.y = next.y;
  state.pointer.active = true;
  state.lastPointerAt = performance.now();
  if (state.pointerBody) {
    Body.setPosition(state.pointerBody, next);
  }
  if (previous) {
    applyPointerCollision(next, Vector.sub(next, previous));
  }
}

function applyPointerCollision(point, delta) {
  const speed = Math.min(24, Vector.magnitude(delta));
  if (speed < 0.4) return;

  state.blocks.forEach((body) => {
    if (body.plugin.isColumnTop) return;
    const diff = Vector.sub(body.position, point);
    const distance = Math.max(1, Vector.magnitude(diff));
    const reach = state.pointer.radius + Math.max(body.plugin.width, body.plugin.height) * 0.34;
    if (distance > reach) return;

    const overlap = (1 - distance / reach) ** 1.5;
    const travel = Vector.normalise(delta);
    const away = Vector.normalise(diff);
    const direction = Vector.normalise({
      x: travel.x * 0.82 + away.x * 0.18,
      y: travel.y * 0.82 + away.y * 0.18,
    });

    Body.applyForce(body, body.position, {
      x: direction.x * overlap * speed * state.mouseForce,
      y: direction.y * overlap * speed * state.mouseForce,
    });
    Body.setAngularVelocity(body, body.angularVelocity + (jitter(body.plugin.index, 10) - 0.5) * overlap * 0.022);
  });
}

function pointerLeave() {
  state.pointer.active = false;
  state.lastPointerAt = performance.now();
  state.lastPointer = null;
  state.pointer.velocity = 0;
  if (state.pointerBody) {
    Body.setPosition(state.pointerBody, { x: -9999, y: -9999 });
  }
}

function queueRebuild(scatter = false) {
  if (state.rebuildQueued) return;
  state.rebuildQueued = true;
  window.requestAnimationFrame(() => {
    state.rebuildQueued = false;
    pointerLeave();
    buildWorld({ scatter });
  });
}

function roundedRectPath(width, height) {
  const radius = Math.min(width, height) * 0.28;
  ctx.beginPath();
  ctx.roundRect(-width / 2, -height / 2, width, height, radius);
}

function drawLinks() {
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = state.lineColor;

  state.links.forEach((link) => {
    const kind = link.plugin?.kind;
    ctx.beginPath();

    if (kind === "tether") {
      const attach = constraintPointToWorld(link.bodyA, link.pointA);
      const anchor = link.bodyB
        ? constraintPointToWorld(link.bodyB, link.pointB)
        : link.pointB;
      ctx.moveTo(anchor.x, anchor.y);
      ctx.lineTo(attach.x, attach.y);
      ctx.lineWidth = Math.max(0.5, state.lineWidth);
    } else {
      return;
    }

    ctx.stroke();
  });

  ctx.restore();
}

function drawLinkPins() {
  const radius = Math.max(1.2, state.lineWidth * 0.7);

  ctx.save();
  ctx.fillStyle = state.lineColor;

  state.links.forEach((link) => {
    if (link.plugin?.kind !== "tether") return;

    const attach = constraintPointToWorld(link.bodyA, link.pointA);
    ctx.beginPath();
    ctx.arc(attach.x, attach.y, radius, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.restore();
}

function constraintPointToWorld(body, point) {
  // Matter.js rotates a constraint's body-relative point in place while solving.
  // Adding the body position is enough; rotating it again makes the drawn tether
  // drift away from the body's actual attachment point as the body swings.
  return {
    x: body.position.x + (point?.x || 0),
    y: body.position.y + (point?.y || 0),
  };
}

function drawBlock(body) {
  const { width, height } = body.plugin;
  const speed = Math.min(1, body.speed / 18);

  ctx.save();
  ctx.translate(body.position.x, body.position.y);
  ctx.rotate(body.angle);
  ctx.shadowColor = `rgba(0, 0, 0, ${0.16 + speed * 0.08})`;
  ctx.shadowBlur = 3 + speed * 8;
  ctx.shadowOffsetY = 1 + speed * 3;

  roundedRectPath(width, height);
  ctx.fillStyle = state.moduleColor;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.lineWidth = Math.max(1.1, state.cell * 0.028);
  ctx.strokeStyle = state.moduleColor;
  ctx.stroke();
  ctx.restore();
}

function draw() {
  ctx.clearRect(0, 0, state.width, state.height);
  ctx.fillStyle = state.bgColor;
  ctx.fillRect(0, 0, state.width, state.height);
  drawLinks();
  drawLinkPins();
  state.blocks.forEach(drawBlock);
  window.requestAnimationFrame(draw);
}

function bindEvents() {
  window.addEventListener("resize", () => queueRebuild(false));
  canvas.addEventListener("mousemove", pointerMove);
  canvas.addEventListener("touchstart", pointerMove, { passive: true });
  canvas.addEventListener("touchmove", pointerMove, { passive: true });
  canvas.addEventListener("mouseleave", pointerLeave);
  canvas.addEventListener("touchend", pointerLeave);
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotionQuery.addEventListener("change", (event) => {
    state.reducedMotion = event.matches;
  });
}

bindEvents();
buildWorld();
draw();
renderDialKit();

function createDialConfig() {
  return {
    text: { type: "text", default: defaultDialValues.text, placeholder: "Text to sample..." },
    font: {
      type: "select",
      options: fontOptions,
      default: defaultDialValues.font,
    },
    physics: {
      gravity: [defaultDialValues.physics.gravity, 0, 180, 1],
      mouseForce: [defaultDialValues.physics.mouseForce, 0, 100, 1],
      pushRadius: [defaultDialValues.physics.pushRadius, 24, 96, 1],
      breeze: [defaultDialValues.physics.breeze, 0, 100, 1],
    },
    module: {
      width: [defaultDialValues.module.width, 20, 130, 1],
      height: [defaultDialValues.module.height, 20, 150, 1],
      gridPrecision: [defaultDialValues.module.gridPrecision, 0, 100, 1],
      gridGap: [defaultDialValues.module.gridGap, 55, 160, 1],
      verticalMerge: [defaultDialValues.module.verticalMerge, 0, 100, 1],
      color: { type: "color", default: defaultDialValues.module.color },
    },
    line: {
      width: [defaultDialValues.line.width, 0.5, 8, 0.5],
      color: { type: "color", default: defaultDialValues.line.color },
    },
    stage: {
      background: { type: "color", default: defaultDialValues.stage.background },
    },
    realign: { type: "action", label: "Realign" },
    reset: { type: "action", label: "Reset" },
  };
}

function DialKitBridge() {
  const config = useMemo(() => createDialConfig(), []);
  const controller = useDialKitController("Hanging Type", config, {
    id: "hanging-rounded-grid-controls",
    persist: false,
    onAction: (path) => {
      if (path === "realign") {
        state.variantSeed += 1;
        queueRebuild(true);
      }
      if (path === "reset") {
        controller.resetValues();
        applyDialValues(structuredClone(defaultDialValues), { forceRebuild: true });
      }
    },
  });

  useEffect(() => {
    window.letterCollisionDial = controller;
    applyDialValues(controller.values);
  }, [controller.values]);

  return React.createElement(DialRoot, {
    position: "top-left",
    defaultOpen: true,
    theme: "dark",
    productionEnabled: true,
  });
}

function renderDialKit() {
  if (!dialRoot) dialRoot = createRoot(dialMount);
  dialRoot.render(React.createElement(DialKitBridge));
}

function applyDialValues(values, options = {}) {
  const previous = latestDialValues;
  latestDialValues = structuredClone(values);

  state.gravity = Number(values.physics.gravity) / 100;
  state.mouseForce = Number(values.physics.mouseForce) * 0.000001;
  state.pointer.radius = Number(values.physics.pushRadius);
  state.breezeForce = Number(values.physics.breeze) * BREEZE_FORCE_SCALE;
  state.moduleWidth = Number(values.module.width) / 100;
  state.moduleHeight = Number(values.module.height) / 100;
  state.gridPrecision = Number(values.module.gridPrecision);
  state.gridGap = Number(values.module.gridGap) / 100;
  state.verticalMerge = Number(values.module.verticalMerge);
  state.moduleColor = values.module.color;
  state.lineWidth = Number(values.line.width);
  state.lineColor = values.line.color;
  state.bgColor = values.stage.background;

  if (state.engine) {
    state.engine.gravity.y = state.gravity;
  }
  if (state.pointerBody && state.pointerBody.circleRadius) {
    const scale = state.pointer.radius / state.pointerBody.circleRadius;
    Body.scale(state.pointerBody, scale, scale);
  }

  const needsRebuild =
    options.forceRebuild ||
    previous.text !== values.text ||
    previous.font !== values.font ||
    previous.module.width !== values.module.width ||
    previous.module.height !== values.module.height ||
    previous.module.gridPrecision !== values.module.gridPrecision ||
    previous.module.gridGap !== values.module.gridGap ||
    previous.module.verticalMerge !== values.module.verticalMerge;

  if (needsRebuild) {
    queueRebuild(false);
  }
}

window.letterCollisionDebug = {
  positions() {
    return state.blocks.map((body) => ({
      x: Number(body.position.x.toFixed(2)),
      y: Number(body.position.y.toFixed(2)),
      speed: Number(body.speed.toFixed(3)),
      gridX: body.plugin.gridX,
      gridY: body.plugin.gridY,
      fixed: body.plugin.isColumnTop,
    }));
  },
  connections() {
    return state.links.map((link) => {
      const anchor = constraintPointToWorld(link.bodyB, link.pointB);
      const expectedY = link.bodyB.position.y + link.bodyB.plugin.height / 2;
      return {
        gridX: link.bodyA.plugin.gridX,
        fromGridY: link.bodyA.plugin.gridY,
        anchorGridY: link.bodyB.plugin.gridY,
        anchorBodyId: link.bodyB.id,
        anchorX: Number(anchor.x.toFixed(3)),
        anchorY: Number(anchor.y.toFixed(3)),
        expectedX: Number(link.bodyB.position.x.toFixed(3)),
        expectedY: Number(expectedY.toFixed(3)),
      };
    });
  },
  bounds() {
    const positions = this.positions();
    const xs = positions.map((point) => point.x);
    const ys = positions.map((point) => point.y);
    return {
      count: positions.length,
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  },
  controls() {
    return {
      radius: state.pointer.radius,
      gravity: state.gravity,
      mouseForce: state.mouseForce,
      breeze: Number(latestDialValues.physics.breeze),
      breezeBlend: Number(state.breezeBlend.toFixed(3)),
      reducedMotion: state.reducedMotion,
      moduleWidth: state.moduleWidth,
      moduleHeight: state.moduleHeight,
      gridPrecision: state.gridPrecision,
      gridGap: state.gridGap,
      verticalMerge: state.verticalMerge,
      lineWidth: state.lineWidth,
      moduleColor: state.moduleColor,
      lineColor: state.lineColor,
      background: state.bgColor,
      font: latestDialValues.font,
      text: latestDialValues.text,
    };
  },
};
