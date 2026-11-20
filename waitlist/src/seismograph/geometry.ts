// Static geometry of the coverage seismograph, built once with the iso kit.
// World units are about 1 px; x runs along the paper, y toward the viewer, z up.
import * as k from "../iso/iso-kit";
import { PEAK, THRESHOLD, TOPIC, WINDOW_DAYS } from "./model";

export const WIDTH = 640;
export const HEIGHT = 420;

const BASE = { x: -170, y: -52, w: 340, d: 92, r: 8 };
const BASE_H = 12;
const FOOT_H = 5;
const PLINTH = { x: -146, y: -36, w: 258, d: 54, r: 3 };
const PLINTH_TOP = 18;

export const DRUM_Y = -12;
export const DRUM_R = 12;
const FLANGE_R = 15;
export const TAKE_X = -112; // take-up drum: the record winds on here
export const FEED_X = 82; // supply drum: blank paper comes off here
const ROLL_Z0 = 23;
const ROLL_Z1 = 107;
const BRIDGE = { x: -142, y: -24, w: 252, d: 20, r: 3 };
const BRIDGE_Z = 114;

export const PEN_X = 40;
/** Paper travel per day: the 30-day window spans pen to take-up drum. */
export const SPEED = (PEN_X - TAKE_X) / WINDOW_DAYS;
export const SCALE_TOP = 45; // stories at the top grid line
const GRID_Z0 = 27;
const GRID_Z1 = 103;
export const zOfStories = (stories: number) => GRID_Z0 + (stories / SCALE_TOP) * (GRID_Z1 - GRID_Z0);
export const PAPER = { u0: TAKE_X, u1: FEED_X, w0: ROLL_Z0, w1: ROLL_Z1 };
export const HOLE_ROWS = [ROLL_Z0 + 2, ROLL_Z1 - 2];
export const HOLE_STEP = 4;

const RODS = [48, 58];
const ROD_Y = 10;
const BLOCK = { x: 42, y: 4, w: 28, d: 12, r: 2 };
const BRACKET = { x: 42, y: -4, w: 28, d: 20, r: 2 };
const RULER = { x: 64, y: 13, w: 5, d: 1.2, r: 0.3 };

const BOX = { x: 114, y: -32, w: 46, d: 58, r: 3 };
const BOX_H = 60;
const BOX_FRONT = BOX.y + BOX.d;
export const WINDOW = { x0: 120, x1: 154, z0: 34, z1: 50 };
export const LAMP: k.Point3 = [151, BOX_FRONT, 22];

export const P = k.fitProjection(
  [
    ...k.boxCorners(BASE, -BASE_H - FOOT_H, 0),
    ...k.boxCorners(BRIDGE, BRIDGE_Z, BRIDGE_Z + 11),
    [146, -14, 114],
    [66, 10, 128],
  ],
  WIDTH,
  HEIGHT,
  { pad: 14, azimuth: 62 },
);

const at = (point: k.Point3) => k.iso(point, P);
const S = (paths: k.SolidPaths, style?: k.SolidStyle) => k.solidSvg(paths, style);
const L = (d: string, style?: k.LineStyle) => k.lineSvg(d, style);
const D = (points: k.Flat[], style?: { size?: number; tone?: k.Tone }) => k.dotsSvg(points, style);
const byDepth = (points: k.Plane[]) => [...points].sort((a, b) => k.depthOf([a[0], a[1], 0], P) - k.depthOf([b[0], b[1], 0], P));
const face = (points: k.Point3[]) => k.pathOf(points.map(at), true);
/** A closed slot on a face of constant y, from x0 to x1 at height z, 1.2 tall. */
const slotY = (x0: number, x1: number, z: number, y: number) =>
  face([[x0, y, z], [x1, y, z], [x1, y, z + 1.2], [x0, y, z + 1.2]]);
const slotX = (y0: number, y1: number, z: number, x: number) =>
  face([[x, y0, z], [x, y1, z], [x, y1, z + 1.2], [x, y0, z + 1.2]]);

/** Screen matrix for the paper plane: local (u, w) is world (u, 0, w). */
export const PAPER_MATRIX = (() => {
  const o = at([0, 0, 0]);
  const ex = k.axisVector(P, [1, 0, 0]);
  const ez = k.axisVector(P, [0, 0, 1]);
  const f = (n: number) => Math.round(n * 1000) / 1000;
  return `matrix(${f(ex[0])} ${f(ex[1])} ${f(ez[0])} ${f(ez[1])} ${f(o[0])} ${f(o[1])})`;
})();

function base() {
  const out = [`<path class="iso-halo" d="${k.haloOf(BASE, -BASE_H - FOOT_H, BASE_H, P)}"/>`];
  for (const [x, y] of byDepth(k.corners(BASE, 22))) {
    out.push(S(k.cylinder(x, y, 8, -BASE_H - FOOT_H, 1.6, P, 28), { tone: "lo" }));
    out.push(S(k.cylinder(x, y, 6, -BASE_H - FOOT_H + 1.6, FOOT_H - 1.6, P, 28), { tone: "mid" }));
    out.push(L(k.knurl(x, y, 6, -BASE_H - FOOT_H + 1.6, -BASE_H, 22, P), { tone: "lo" }));
  }
  out.push(S(k.slabOf(BASE, -BASE_H, BASE_H, P, 8, 1.6), { tone: "mid", inner: L(k.sideSeam(BASE, -BASE_H + 4, P), { tone: "faint" }) }));
  out.push(L(k.planOutline(k.insetPlan(BASE, 5), 0, P), { tone: "lo" }));
  const screws = k.corners(BASE, 10);
  out.push(L(screws.map(([x, y]) => k.ring(x, y, 2.4, 0, P, 16)).join(""), { tone: "lo" }));
  out.push(D(screws.map(([x, y]) => at([x, y, 0])), { size: 0.55 }));

  // Millimetre strip along the front of the base.
  const strip = { x: -150, y: 28, w: 250, d: 6, r: 1 };
  out.push(S(k.slabOf(strip, 0, 0.6, P, 3), { tone: "lo", crease: "none" }));
  const ticks = k.topTicks(strip.x + 4, strip.x + strip.w - 4, 4, 5, strip.y + 0.8, 0.6, [1.8, 3.4], P);
  out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
  out.push(D([at([strip.x + 2, strip.y + 3, 0.6]), at([strip.x + strip.w - 2, strip.y + 3, 0.6])], { size: 0.45 }));

  // Engraved name plate on the front face.
  const plate = { x: -66, y: BASE.y + BASE.d, w: 132, d: 1.2, r: 0.6 };
  out.push(S(k.slabOf(plate, -BASE_H + 2.2, 7.6, P, 2, 0.3), { tone: "mid" }));
  out.push(L(face([[plate.x + 3, plate.y + 1.2, -BASE_H + 3.4], [plate.x + plate.w - 3, plate.y + 1.2, -BASE_H + 3.4], [plate.x + plate.w - 3, plate.y + 1.2, -BASE_H + 8.6], [plate.x + 3, plate.y + 1.2, -BASE_H + 8.6]]), { tone: "faint" }));
  out.push(D([at([plate.x + 1.6, plate.y + 1.2, -6]), at([plate.x + plate.w - 1.6, plate.y + 1.2, -6])], { size: 0.5, tone: "hi" }));
  out.push(k.faceTextSvg(k.sideMatrix([0, plate.y + 1.2], -BASE_H + 4.4, P, "left"), TOPIC, { size: 4.6, tone: "hi", anchor: "middle" }));
  return out.join("");
}

function plinth() {
  const out: string[] = [];
  out.push(S(k.slabOf(PLINTH, 0, PLINTH_TOP, P, 5, 1), { tone: "mid", inner: L(k.sideSeam(PLINTH, 5, P), { tone: "faint" }) }));
  out.push(D(k.corners(PLINTH, 5).map(([x, y]) => at([x, y, PLINTH_TOP])), { size: 0.5 }));
  // Day ruler under the paper: 30 days from the pen back to the take-up drum, a major every 5.
  const strip = { x: TAKE_X, y: 13, w: PEN_X - TAKE_X, d: 4, r: 0.5 };
  out.push(S(k.slabOf(strip, PLINTH_TOP, 0.6, P, 3), { tone: "lo", crease: "none" }));
  const minor: string[] = [];
  const major: string[] = [];
  for (let day = 0; day <= WINDOW_DAYS; day++) {
    const x = PEN_X - day * SPEED;
    (day % 5 === 0 ? major : minor).push(k.lineOnTop([x, strip.y], [x, strip.y + (day % 5 === 0 ? 3.2 : 1.6)], PLINTH_TOP + 0.6, P));
  }
  out.push(L(minor.join(""), { tone: "lo" }), L(major.join(""), { tone: "mid" }));
  out.push(L(k.lineOnTop([PEN_X, strip.y], [PEN_X, strip.y + 4], PLINTH_TOP + 0.6, P), { tone: "hi" }));
  return out.join("");
}

function post(x: number) {
  return [
    S(k.cylinder(x, -14, 5.5, PLINTH_TOP, 3, P, 24), { tone: "mid" }),
    S(k.cylinder(x, -14, 3.6, PLINTH_TOP + 3, BRIDGE_Z - PLINTH_TOP - 3, P, 24), { tone: "mid", crease: "none" }),
    L([48, 80].map((z) => k.sideArc(x, -14, 3.6, z, P, 14)).join(""), { tone: "faint" }),
  ].join("");
}

/** The lower half of a drum: bearing, bottom flange and the paper roll. */
function drumLow(x: number) {
  return [
    S(k.cylinder(x, DRUM_Y, 7, PLINTH_TOP, 2, P, 32), { tone: "mid" }),
    S(k.cylinder(x, DRUM_Y, FLANGE_R, PLINTH_TOP + 2, 3, P, 56, 0.5), { tone: "mid" }),
    L(k.knurl(x, DRUM_Y, FLANGE_R, PLINTH_TOP + 2, PLINTH_TOP + 5, 60, P, 0.5), { tone: "lo" }),
    S(k.cylinder(x, DRUM_Y, DRUM_R, ROLL_Z0, ROLL_Z1 - ROLL_Z0, P, 56), { tone: "hi", crease: "none", className: "sg-roll" }),
    L([ROLL_Z0 + 2, ROLL_Z1 - 2].map((z) => k.sideArc(x, DRUM_Y, DRUM_R, z, P, 30)).join(""), { tone: "faint" }),
  ].join("");
}

/** The upper half of a drum, drawn after the paper because the flange overhangs it. */
function drumHigh(x: number) {
  return [
    S(k.cylinder(x, DRUM_Y, FLANGE_R, ROLL_Z1, 3, P, 56, 0.5), { tone: "mid" }),
    L(k.knurl(x, DRUM_Y, FLANGE_R, ROLL_Z1, ROLL_Z1 + 3, 60, P, 0.5), { tone: "lo" }),
    L(k.ring(x, DRUM_Y, FLANGE_R - 2.5, ROLL_Z1 + 3, P, 48), { tone: "faint" }),
    S(k.cylinder(x, DRUM_Y, 6, ROLL_Z1 + 3, BRIDGE_Z - ROLL_Z1 - 3, P, 28), { tone: "mid" }),
    L(k.sideArc(x, DRUM_Y, 6, ROLL_Z1 + 5, P, 16), { tone: "faint" }),
  ].join("");
}

function bridge() {
  const out: string[] = [];
  out.push(S(k.slabOf(BRIDGE, BRIDGE_Z, 8, P, 5, 0.8), { tone: "mid" }));
  out.push(L(k.planOutline(k.insetPlan(BRIDGE, 3.5), BRIDGE_Z + 8, P, 4), { tone: "faint" }));
  for (const x of [TAKE_X, FEED_X]) {
    out.push(S(k.cylinder(x, DRUM_Y, 5, BRIDGE_Z + 8, 2.4, P, 6), { tone: "mid" }));
    out.push(S(k.cylinder(x, DRUM_Y, 2.2, BRIDGE_Z + 10.4, 1.2, P, 20), { tone: "mid" }));
  }
  out.push(D([-136, 104].map((x) => at([x, -14, BRIDGE_Z + 8])), { size: 0.55, tone: "hi" }));
  out.push(D([-60, 0, 30].map((x) => at([x, -14, BRIDGE_Z + 8])), { size: 0.45 }));
  return out.join("");
}

function rail() {
  const out: string[] = [];
  out.push(`<path class="iso-halo" d="${k.haloOf(k.insetPlan(BLOCK, 2), PLINTH_TOP, 0.1, P)}" style="filter:blur(3px)"/>`);
  out.push(S(k.slabOf(BLOCK, PLINTH_TOP, 6, P, 3, 0.5), { tone: "mid" }));
  out.push(D([at([BLOCK.x + 3, BLOCK.y + BLOCK.d - 3, PLINTH_TOP + 6]), at([BLOCK.x + BLOCK.w - 3, BLOCK.y + BLOCK.d - 3, PLINTH_TOP + 6])], { size: 0.45 }));
  for (const x of RODS) {
    out.push(S(k.cylinder(x, ROD_Y, 2.6, PLINTH_TOP + 6, 1.4, P, 20), { tone: "mid" }));
    out.push(S(k.cylinder(x, ROD_Y, 1.5, PLINTH_TOP + 7.4, BRIDGE_Z - PLINTH_TOP - 7.4, P, 16), { tone: "hi", crease: "none" }));
  }
  // Story ruler: ticks every 5 stories, a major every 10, the z 3 threshold engraved edge to edge.
  out.push(S(k.slabOf(RULER, PLINTH_TOP + 6, BRIDGE_Z - PLINTH_TOP - 6, P, 2), { tone: "mid", crease: "none" }));
  const face = RULER.y + RULER.d;
  const minor: string[] = [];
  const major: string[] = [];
  for (let stories = 0; stories <= PEAK + 7; stories += 5) {
    const z = zOfStories(stories);
    (stories % 10 === 0 ? major : minor).push(k.segment([RULER.x, face, z], [RULER.x + (stories % 10 === 0 ? 3.2 : 1.8), face, z], P));
  }
  out.push(L(minor.join(""), { tone: "lo" }), L(major.join(""), { tone: "mid" }));
  out.push(L(k.segment([RULER.x, face, zOfStories(THRESHOLD)], [RULER.x + RULER.w, face, zOfStories(THRESHOLD)], P), { tone: "hi", className: "sg-amber-line" }));
  // Top bracket, flush on the bridge's front face.
  out.push(S(k.slabOf(BRACKET, BRIDGE_Z, 6, P, 3, 0.5), { tone: "mid" }));
  out.push(D(RODS.map((x) => at([x, ROD_Y, BRIDGE_Z + 6])), { size: 0.55, tone: "hi" }));
  out.push(L(k.lineOnTop([BRACKET.x, BRACKET.y + 4], [BRACKET.x + BRACKET.w, BRACKET.y + 4], BRIDGE_Z + 6, P), { tone: "faint" }));
  return out.join("");
}

function box() {
  const out: string[] = [`<path class="iso-halo" d="${k.haloOf(BOX, 0, 2, P)}"/>`];
  out.push(S(k.slabOf(BOX, 0, BOX_H, P, 5, 1.2), { tone: "mid", inner: L(k.sideSeam(BOX, 6, P), { tone: "faint" }) }));
  out.push(L(k.planOutline(k.insetPlan(BOX, 4), BOX_H, P, 4), { tone: "faint" }));
  out.push(D(k.corners(BOX, 4).map(([x, y]) => at([x, y, BOX_H])), { size: 0.5, tone: "hi" }));
  const y = BOX_FRONT;
  // Display window: bezel, recess and glass.
  const { x0, x1, z0, z1 } = WINDOW;
  out.push(`<path class="sg-bezel" d="${face([[x0 - 2, y, z0 - 2], [x1 + 2, y, z0 - 2], [x1 + 2, y, z1 + 2], [x0 - 2, y, z1 + 2]])}"/>`);
  out.push(L(face([[x0 - 2, y, z0 - 2], [x1 + 2, y, z0 - 2], [x1 + 2, y, z1 + 2], [x0 - 2, y, z1 + 2]]), { tone: "mid" }));
  out.push(`<path class="sg-glass" d="${face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]])}"/>`);
  out.push(L(face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]), { tone: "lo" }));
  out.push(D([[x0 - 1, z0 - 1], [x1 + 1, z0 - 1], [x1 + 1, z1 + 1], [x0 - 1, z1 + 1]].map(([x, z]) => at([x, y, z])), { size: 0.4 }));
  // Two knobs and the alert lamp.
  for (const x of [123, 135]) {
    out.push(L(k.sideRing([x, y, 22], 3.6, "y", P, 28), { tone: "mid" }));
    out.push(L(k.sideRing([x, y, 22], 2.2, "y", P, 20), { tone: "lo" }));
    out.push(L(k.segment([x, y, 22], [x + 1.6, y, 23.6], P), { tone: "hi" }));
  }
  out.push(L(k.sideRing(LAMP, 3, "y", P, 24), { tone: "mid" }));
  // Vent slots on the front and side.
  out.push(L([9, 12, 15].map((z) => slotY(x0, x1, z, y)).join(""), { tone: "lo" }));
  out.push(L([38, 42, 46, 50].map((z) => slotX(BOX.y + 10, BOX.y + BOX.d - 10, z, BOX.x + BOX.w)).join(""), { tone: "lo" }));
  out.push(D([[BOX.y + 5, 56], [BOX.y + BOX.d - 5, 56], [BOX.y + 5, 10], [BOX.y + BOX.d - 5, 10]].map(([yy, z]) => at([BOX.x + BOX.w, yy, z])), { size: 0.45 }));
  // Antenna: collar, mast, two cross bars; a short whip beside it.
  out.push(S(k.cylinder(146, -14, 5, BOX_H, 3, P, 24), { tone: "mid" }));
  out.push(S(k.cylinder(146, -14, 1.5, BOX_H + 3, 49, P, 14), { tone: "hi", crease: "none" }));
  for (const [z, half] of [[94, 10], [103, 6]] as const) {
    out.push(S(k.slabOf({ x: 146 - half, y: -14.8, w: half * 2, d: 1.6, r: 0.4 }, z, 1.2, P, 2), { tone: "hi", crease: "none" }));
    out.push(D([at([146 - half, -14, z + 1.2]), at([146 + half, -14, z + 1.2])], { size: 0.6, tone: "hi" }));
  }
  out.push(S(k.cylinder(146, -14, 2.2, BOX_H + 52, 1.6, P, 16), { tone: "hi" }));
  out.push(S(k.cylinder(126, -20, 3, BOX_H, 2, P, 20), { tone: "mid" }));
  out.push(S(k.cylinder(126, -20, 0.9, BOX_H + 2, 22, P, 12), { tone: "mid", crease: "none" }));
  out.push(S(k.cylinder(126, -20, 1.8, BOX_H + 24, 1.8, P, 14), { tone: "mid" }));
  return out.join("");
}

function cable() {
  const from = at([132, 6, BOX_H]);
  const to = at([66, 10, BRIDGE_Z + 6]);
  return k.wireSvg(from, to, { via: [at([132, 6, BOX_H + 10]), at([120, 8, 128]), at([70, 10, 128])], tone: "mid", size: 1.1 });
}

/** Pen carriage, built with the nib at z = 0; the live layer lifts it to the trace height. */
function carriage() {
  const out: string[] = [];
  const c = { x: 44, y: 5, w: 18, d: 10, r: 1.5 };
  out.push(S(k.slabOf(c, -4, 9, P, 3, 0.5), { tone: "mid" }));
  out.push(L(k.lineOnTop([c.x, c.y + 5], [c.x + c.w, c.y + 5], 5, P), { tone: "faint" }));
  for (const x of RODS) {
    out.push(S(k.cylinder(x, ROD_Y, 2.4, 5, 1.4, P, 18), { tone: "mid" }));
    out.push(S(k.cylinder(x, ROD_Y, 1.5, 6.4, 2, P, 16), { tone: "hi", crease: "none" }));
  }
  out.push(D([at([c.x + c.w - 2, c.y + c.d, 2]), at([c.x + c.w - 2, c.y + c.d, -2])], { size: 0.45 }));
  out.push(S(k.slabOf({ x: 41.5, y: 3, w: 2.5, d: 3, r: 0.4 }, 4, 2.4, P, 2), { tone: "mid", crease: "none" }));
  // The pen: nib, body and cap.
  out.push(`<g class="sg-pen">`);
  out.push(S(k.cylinder(40, 2.5, 0.7, 0.4, 2.4, P, 12), { tone: "hi", crease: "none", lit: true }));
  out.push(S(k.cylinder(40, 2.5, 1.5, 2.8, 9, P, 16), { tone: "hi", crease: "none", lit: true }));
  out.push(S(k.cylinder(40, 2.5, 1.9, 11.8, 1.6, P, 16), { tone: "hi", lit: true }));
  out.push(L(k.segment([40, 2.5, 0.4], [40, 0, 0], P), { tone: "lit" }));
  out.push(`</g>`);
  return out.join("");
}

export const ART = {
  back: [base(), plinth(), post(-136), post(104), drumLow(TAKE_X), drumLow(FEED_X)].join(""),
  front: [drumHigh(TAKE_X), drumHigh(FEED_X), bridge(), rail()].join(""),
  carriage: carriage(),
  box: box(),
  cable: cable(),
};

/** Paper drum marks: the bolt holes on each top flange and the tape seam on the roll, turned by `angle`. */
export function drumMarks(x: number, angle: number) {
  const [vx, vy] = k.towardViewer(P);
  const holes: string[] = [];
  for (let index = 0; index < 6; index++) {
    const a = angle + (index / 6) * Math.PI * 2;
    holes.push(k.ring(x + Math.cos(a) * 9.5, DRUM_Y + Math.sin(a) * 9.5, 1.3, ROLL_Z1 + 3, P, 12));
  }
  const facing = Math.cos(angle) * vx + Math.sin(angle) * vy;
  const seam = facing > 0.15 ? k.segment([x + Math.cos(angle) * DRUM_R, DRUM_Y + Math.sin(angle) * DRUM_R, ROLL_Z0 + 0.6], [x + Math.cos(angle) * DRUM_R, DRUM_Y + Math.sin(angle) * DRUM_R, ROLL_Z1 - 0.6], P) : "";
  return { holes: holes.join(""), seam, seamAlpha: Math.min(1, (facing - 0.15) / 0.4) };
}

export const DRUM_X = { take: TAKE_X, feed: FEED_X };
export const carriageAt = (z: number) => k.translateAlong(P, [0, 0, z]);
export const windowText = k.sideMatrix([(WINDOW.x0 + WINDOW.x1) / 2, BOX_FRONT], WINDOW.z0 + 4.4, P, "left");
export const lampAt = k.iso(LAMP, P);
export const lampPath = k.sideRing(LAMP, 2.1, "y", P, 20);
