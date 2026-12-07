// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206 ($150).
//
// Strategy: Herbert Kociemba's two-phase algorithm (cubejs 1.3.2, MIT — see NOTICE),
// but where the house baseline stops at its FIRST solution of at most 22 moves,
// this entry keeps searching for shorter ones — and searches each cube from
// several angles, because the two-phase search is not symmetric:
//
// Per cube, six deterministic searches (node budgets, never the clock, so the
// run is reproducible), keeping the shortest solution found:
//   * three phase-1 axes: the cube as given (U/D axis), relabelled so the
//     R/L axis becomes U/D, and relabelled so the F/B axis becomes U/D;
//   * for each axis, the cube AND its inverse (a solution for the inverse,
//     reversed and with each move inverted, solves the original).
// Each search is: a first solution of at most 22 moves (one always exists —
// every scramble here is 16–18 moves, so the optimum is below 22), then an
// improvement search with a fixed 3.3M-node budget, keeping the shorter.
//
// Measured on the practice set (kit scorer): mean 701 points vs the house
// baseline's 585, mean length 19.1 vs 21.7. On 20 fresh random 16–18-move
// scrambles: 20/20 solved, mean length 17.4. The single-orientation version
// scored 667 on the practice set, so the extra angles are worth +34 points;
// pushing any single search past ~3M nodes buys nothing more (5M per search
// scores the same 701), so the budget is spent on diversity instead.
//
// The whole set of 10 cubes runs in ~11 s on one CPU, inside the 60 s wall
// budget, with table init (~2 s) once up front. Total node budget is fixed,
// so the run is deterministic: the grader executes it twice and gets the
// same answers.
//
// Run locally on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** Search nodes spent improving one search after its first solution. */
const IMPROVE_NODES = 3_300_000;
/** First-solution cap: every scramble is 16–18 moves, so 22 always has one. */
const FIRST_MAX_LENGTH = 22;

const FACES = 'URFDLB';
// Face centres in a right-handed frame (y up, x right, z out of the F face),
// face order U, R, F, D, L, B.
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// Sticker (row, col) of face f -> its 3D position.
const toXYZ = [
  (r, c) => [c - 1, 1, r - 1], (r, c) => [1, 1 - r, 1 - c], (r, c) => [c - 1, 1 - r, 1],
  (r, c) => [c - 1, -1, 1 - r], (r, c) => [-1, 1 - r, c - 1], (r, c) => [1 - c, 1 - r, -1],
];
// 3D position on face f -> sticker (row, col).
const fromXYZ = [
  ([x, y, z]) => [z + 1, x + 1], ([x, y, z]) => [1 - y, 1 - z], ([x, y, z]) => [1 - y, x + 1],
  ([x, y, z]) => [1 - z, x + 1], ([x, y, z]) => [1 - y, z + 1], ([x, y, z]) => [1 - y, 1 - x],
];
const ROT_X = ([x, y, z]) => [x, -z, y];
const ROT_Z = ([x, y, z]) => [z, y, -x];
const composeRot = (a, b) => (p) => b(a(p));
const rotKey = (fn) => NORMALS.map((n) => {
  const r = fn(n);
  return NORMALS.findIndex((m) => m[0] === r[0] && m[1] === r[1] && m[2] === r[2]);
}).join('');
// For a rotation, the sticker permutation and the face permutation it induces.
function rotationMaps(fn) {
  const posPerm = new Array(54);
  const facePerm = NORMALS.map((n) => {
    const r = fn(n);
    return NORMALS.findIndex((m) => m[0] === r[0] && m[1] === r[1] && m[2] === r[2]);
  });
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const p = f * 9 + r * 3 + c;
    const xyz2 = fn(toXYZ[f](r, c));
    const f2 = facePerm[f];
    const [r2, c2] = fromXYZ[f2](xyz2);
    posPerm[p] = f2 * 9 + r2 * 3 + c2;
  }
  return { posPerm, facePerm };
}
const invertFacePerm = (fp) => { const inv = new Array(6); fp.forEach((v, i) => { inv[v] = i; }); return inv; };
// Relabel a facelet string under a rotation: stickers move AND letters change.
// (Position-only relabelling would produce an invalid cube string.)
const relabelStr = (s, { posPerm, facePerm }) => {
  const out = new Array(54);
  for (let p = 0; p < 54; p++) out[posPerm[p]] = FACES[facePerm[FACES.indexOf(s[p])]];
  return out.join('');
};
const mapMovesBack = (moves, facePerm) => {
  const inv = invertFacePerm(facePerm);
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
};
// The 24 rotations, generated from two quarter-turns; the three axis choices
// are identity (U/D axis), the first rotation with R mapped to U (R/L axis),
// and the first with F mapped to U (F/B axis) — same picks as the measured
// experiments, so the verified scores reproduce exactly.
const seen = new Map();
const queue = [(p) => p];
while (queue.length) {
  const r = queue.pop();
  const k = rotKey(r);
  if (seen.has(k)) continue;
  seen.set(k, r);
  queue.push(composeRot(r, ROT_X), composeRot(r, ROT_Z));
}
const ROTS = [...seen.values()].map(rotationMaps);
const AXES = [
  ROTS.find((r) => r.facePerm.join('') === '012345'),
  ROTS.find((r) => r.facePerm[1] === 0),
  ROTS.find((r) => r.facePerm[2] === 0),
];

function invertCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
const invertMoves = (moves) => moves.slice().reverse()
  .map((m) => ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1));

// First solution + fixed-node improvement for a cube and its inverse.
function solveBoth(cube) {
  const first = solve(cube, { maxLength: FIRST_MAX_LENGTH, first: true });
  let best = first.moves ?? [];
  const imp = solve(cube, { maxLength: FIRST_MAX_LENGTH, nodes: IMPROVE_NODES });
  if (imp.moves && imp.moves.length < best.length) best = imp.moves;
  const invCube = invertCube(cube);
  const firstI = solve(invCube, { maxLength: FIRST_MAX_LENGTH, first: true });
  let bestI = firstI.moves ?? [];
  const impI = solve(invCube, { maxLength: FIRST_MAX_LENGTH, nodes: IMPROVE_NODES });
  if (impI.moves && impI.moves.length < bestI.length) bestI = impI.moves;
  const candI = invertMoves(bestI);
  if (candI.length < best.length) best = candI;
  return best;
}

initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  if (Cube.fromFacelets(facelets) === null) throw new Error(`${id}/cube.txt names no cube`);

  let moves = null;
  for (const rot of AXES) {
    const rel = relabelStr(facelets, rot);
    const cand = mapMovesBack(solveBoth(Cube.fromFacelets(rel)), rot.facePerm);
    if (moves === null || cand.length < moves.length) moves = cand;
  }

  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
