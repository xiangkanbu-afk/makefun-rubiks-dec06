// Rubik's Cube solver: Kociemba two-phase, written from first principles.
// Node 22, standard library only. Deterministic: all search is cut off by a
// fixed node budget, never by the clock. No tables shipped: every move table
// and pruning table is derived at startup (moves geometrically, pruning by BFS).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------- 3D lattice: facelets ----------
// Faces U=0 R=1 F=2 D=3 L=4 B=5. Coordinates: x +R, y +U, z +F.
const FACES = 'URFDLB';
const NORM = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// Position of facelet (face f, row r, col c) as seen from outside, U up
// (F at the bottom of U's picture, F at the top of D's picture).
function faceletPos(f, r, c) {
  switch (f) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
const FPOS = [], FNORM = [], FIDX = new Map();
const key3 = (x, y, z) => `${x},${y},${z}`;
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  const i = f * 9 + r * 3 + c;
  FPOS.push(faceletPos(f, r, c));
  FNORM.push(NORM[f]);
  FIDX.set(key3(...FPOS[i]) + '|' + key3(...NORM[f]), i);
}
// Quarter turn, clockwise as seen from outside: rotate about the face's
// outward axis by -90 degrees (right-hand rule).
const ROT = [
  (x, y, z) => [-z, y, x],  // U: about +y by -90
  (x, y, z) => [x, z, -y],  // R: about +x by -90
  (x, y, z) => [y, -x, z],  // F: about +z by -90
  (x, y, z) => [z, y, -x],  // D: about +y by +90 (axis -y)
  (x, y, z) => [x, -z, y],  // L: about +x by +90 (axis -x)
  (x, y, z) => [-y, x, z],  // B: about +z by +90 (axis -z)
];
const AXIS = [1, 0, 2, 1, 0, 2];
const LAYER = [1, 1, 1, -1, -1, -1];
// Facelet permutation of a quarter turn of face f: perm[i] = destination.
function faceletPerm(f) {
  const rot = ROT[f], ax = AXIS[f], lv = LAYER[f];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = FPOS[i], n = FNORM[i];
    if (p[ax] === lv) {
      const p2 = rot(p[0], p[1], p[2]), n2 = rot(n[0], n[1], n[2]);
      perm[i] = FIDX.get(key3(...p2) + '|' + key3(...n2));
    } else perm[i] = i;
  }
  return perm;
}
function applyPermStr(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}

// ---------- cubie model, derived from the facelet lattice ----------
// Corner positions in order URF UFL ULB UBR DFR DLF DBL DRB; edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR.
const CPOS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
              [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EPOS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
              [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
              [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const NORM_FACE = new Map(NORM.map((n, i) => [key3(...n), FACES[i]]));
// Side normals of a corner in clockwise order seen from its U/D side:
// U picture (F at bottom): B -> R -> F -> L; D picture (F at top): F -> R -> B -> L.
const CYC_U = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]]; // B R F L
const CYC_D = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]]; // F R B L
const cycIdx = (cyc, n) => cyc.findIndex((m) => m[0] === n[0] && m[2] === n[2]);
const CORNER_FACELET = [], CORNER_COLOR = [], EDGE_FACELET = [], EDGE_COLOR = [];
for (let i = 0; i < 8; i++) {
  const p = CPOS[i], y = p[1];
  const ud = [0, y, 0];
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
    .filter((n) => (n[0] !== 0 && n[0] === p[0]) || (n[2] !== 0 && n[2] === p[2]));
  const cyc = y === 1 ? CYC_U : CYC_D;
  // The two side normals are adjacent in the cycle; order them cyclically
  // (a plain index sort breaks on wrap-around pairs such as L -> B).
  const ia = cycIdx(cyc, sides[0]), ib = cycIdx(cyc, sides[1]);
  const ordered = (ia + 1) % 4 === ib ? sides : [sides[1], sides[0]];
  const fl = [ud, ...ordered].map((n) => FIDX.get(key3(...p) + '|' + key3(...n)));
  CORNER_FACELET.push(fl);
  CORNER_COLOR.push(fl.map((k) => NORM_FACE.get(key3(...FNORM[k]))));
}
for (let i = 0; i < 12; i++) {
  const p = EPOS[i];
  const ns = [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]]
    .filter((n) => (n[0] !== 0 && n[0] === p[0]) || (n[1] !== 0 && n[1] === p[1]) || (n[2] !== 0 && n[2] === p[2]));
  // U/D facelet first, else F/B, else R/L.
  const pri = (n) => (n[1] !== 0 ? 0 : n[2] !== 0 ? 1 : 2);
  ns.sort((a, b) => pri(a) - pri(b));
  const fl = ns.map((n) => FIDX.get(key3(...p) + '|' + key3(...n)));
  EDGE_FACELET.push(fl);
  EDGE_COLOR.push(fl.map((k) => NORM_FACE.get(key3(...FNORM[k]))));
}

// Parse a 54-letter facelet string into cubie state, or null if invalid.
function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  const st = { cp, co, ep, eo };
  if (cubeToFacelets(st) !== s) return null;
  return st;
}
function cubeToFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join('');
}

// ---------- the 18 moves, derived from the facelet permutations ----------
// composeMove(A, B) is the cube for "apply A, then apply B".
function composeMove(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = A.cp[B.cp[to]]; co[to] = (A.co[B.cp[to]] + B.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = A.ep[B.ep[to]]; eo[to] = (A.eo[B.ep[to]] + B.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
const SOLVED_STR = 'U'.repeat(9) + 'R'.repeat(9) + 'F'.repeat(9) + 'D'.repeat(9) + 'L'.repeat(9) + 'B'.repeat(9);
const QUARTER = [];
for (let f = 0; f < 6; f++) {
  const q = parseCube(applyPermStr(SOLVED_STR, faceletPerm(f)));
  if (!q) throw new Error('move derivation failed');
  QUARTER.push(q);
}
// Move number m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(QUARTER[f]);
  MOVES.push(composeMove(QUARTER[f], QUARTER[f]));
  MOVES.push(composeMove(composeMove(QUARTER[f], QUARTER[f]), QUARTER[f]));
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const OPP = [3, 4, 5, 0, 1, 2];
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function applyMoves(st, moves) {
  let { cp, co, ep, eo } = st;
  cp = cp.slice(); co = co.slice(); ep = ep.slice(); eo = eo.slice();
  for (const m of moves) {
    const M = MOVES[m];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { ncp[to] = cp[M.cp[to]]; nco[to] = (co[M.cp[to]] + M.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { nep[to] = ep[M.ep[to]]; neo[to] = (eo[M.ep[to]] + M.eo[to]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}
function invertState(st) {
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let p = 0; p < 8; p++) { const j = st.cp[p]; icp[j] = p; ico[j] = (3 - st.co[p]) % 3; }
  for (let p = 0; p < 12; p++) { const j = st.ep[p]; iep[j] = p; ieo[j] = st.eo[p]; }
  return { cp: icp, co: ico, ep: iep, eo: ieo };
}
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => (m / 3 | 0) * 3 + (2 - (m % 3)));
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}


// ---------- coordinates ----------
// twist: corner orientation, 3^7. flip: edge orientation, 2^11.
// slice: positions of the 4 middle-slice edges, C(12,4)=495.
// corner perm: 8! ; UD-edge perm: 8! ; slice perm: 4!.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = [];
for (let n = 0; n <= 12; n++) {
  C.push([]);
  for (let k = 0; k <= 12; k++) C[n].push(k === 0 || k === n ? 1 : n < k ? 0 : C[n - 1][k - 1] + C[n - 1][k]);
}
function twistDecode(t) {
  const co = new Array(8); let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function twistEncode(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipDecode(f) {
  const eo = new Array(12); let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
function flipEncode(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceDecode(idx) {
  const pos = new Array(4);
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (C[p + 1][k + 1] <= idx) p++;
    pos[k] = p; idx -= C[p][k + 1];
  }
  return pos;
}
function sliceEncode(pos) {
  let idx = 0;
  for (let k = 0; k < 4; k++) idx += C[pos[k]][k + 1];
  return idx;
}
function permEncode(a) {
  let idx = 0; const n = a.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function permDecode(idx, n) {
  const a = new Array(n), avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i], c = (idx / f) | 0;
    idx %= f;
    a[i] = avail.splice(c, 1)[0];
  }
  return a;
}
function coordsOf(st) {
  const tw = twistEncode(st.co), fl = flipEncode(st.eo);
  const pos = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) pos.push(i);
  const sl = sliceEncode(pos);
  const cp = permEncode(st.cp);
  const ud = permEncode(st.ep.slice(0, 8));
  const sp = permEncode(st.ep.slice(8).map((e) => e - 8));
  return { tw, fl, sl, cp, ud, sp };
}

// ---------- move tables (built at startup) ----------
function buildMoveTables() {
  const TW = new Uint16Array(2187 * 18), FL = new Uint16Array(2048 * 18);
  const SL = new Uint16Array(495 * 18), CM = new Uint16Array(40320 * 18);
  const EM = new Uint16Array(40320 * 18), SM = new Uint8Array(24 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m], nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[M.cp[to]] + M.co[to]) % 3;
      TW[t * 18 + m] = twistEncode(nc);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = flipDecode(f);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m], ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[M.ep[to]] + M.eo[to]) % 2;
      FL[f * 18 + m] = flipEncode(ne);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = sliceDecode(s), set = new Set(pos);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m], np = [];
      for (let to = 0; to < 12; to++) if (set.has(M.ep[to])) np.push(to);
      SL[s * 18 + m] = sliceEncode(np);
    }
  }
  for (let c = 0; c < 40320; c++) {
    const cp = permDecode(c, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m], nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[M.cp[to]];
      CM[c * 18 + m] = permEncode(nc);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const ud = permDecode(e, 8);
    for (const m of P2MOVES) {
      const M = MOVES[m], nu = new Array(8);
      for (let to = 0; to < 8; to++) nu[to] = ud[M.ep[to]];
      EM[e * 18 + m] = permEncode(nu);
    }
  }
  for (let s = 0; s < 24; s++) {
    const sp = permDecode(s, 4);
    for (const m of P2MOVES) {
      const M = MOVES[m], ns = new Array(4);
      for (let k = 0; k < 4; k++) ns[k] = sp[M.ep[8 + k] - 8];
      SM[s * 18 + m] = permEncode(ns);
    }
  }
  return { TW, FL, SL, CM, EM, SM };
}
function buildPrun(size, table, moves, start) {
  const prun = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let qh = 0, qt = 0;
  prun[start] = 0; q[qt++] = start;
  while (qh < qt) {
    const s = q[qh++], d = prun[s] + 1;
    for (const m of moves) {
      const ns = table[s * 18 + m];
      if (prun[ns] < 0) { prun[ns] = d; q[qt++] = ns; }
    }
  }
  return prun;
}
// Combined pruning table over two coordinates: state index a*sizeB + b.
// The combined distance dominates each separate distance, so it prunes far
// harder than either table alone.
function buildPrun2(sizeA, sizeB, tableA, tableB, moves, startA, startB) {
  const size = sizeA * sizeB;
  const prun = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let qh = 0, qt = 0;
  const start = startA * sizeB + startB;
  prun[start] = 0; q[qt++] = start;
  while (qh < qt) {
    const s = q[qh++], d = prun[s] + 1;
    const a = (s / sizeB) | 0, b = s % sizeB;
    for (const m of moves) {
      const ns = tableA[a * 18 + m] * sizeB + tableB[b * 18 + m];
      if (prun[ns] < 0) { prun[ns] = d; q[qt++] = ns; }
    }
  }
  return prun;
}
const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
let T = null;
function initTables() {
  if (T) return T;
  const mt = buildMoveTables();
  T = {
    ...mt,
    // Solved coordinates are 0 everywhere except slice, whose solved value
    // is the combination index of positions {8,9,10,11} = 494.
    TW_P: buildPrun(2187, mt.TW, ALL18, 0),
    FL_P: buildPrun(2048, mt.FL, ALL18, 0),
    SL_P: buildPrun(495, mt.SL, ALL18, 494),
    CP_P: buildPrun(40320, mt.CM, P2MOVES, 0),
    UD_P: buildPrun(40320, mt.EM, P2MOVES, 0),
    SP_P: buildPrun(24, mt.SM, P2MOVES, 0),
    TS_P: buildPrun2(2187, 495, mt.TW, mt.SL, ALL18, 0, 494),
    FS_P: buildPrun2(2048, 495, mt.FL, mt.SL, ALL18, 0, 494),
    CS_P: buildPrun2(40320, 24, mt.CM, mt.SM, P2MOVES, 0, 0),
    ES_P: buildPrun2(40320, 24, mt.EM, mt.SM, P2MOVES, 0, 0),
  };
  return T;
}

// ---------- search ----------
// Shared node budget: every node visited in either phase counts against it.
// The budget is fixed work, never the clock, so runs are byte-identical.
// A per-attempt cap bounds a single phase-2 attempt so one hard state cannot
// eat the whole budget; the global cap still bounds the whole solve.
let nodes = 0, nodeBudget = 0, aborted = false;
let attemptLimit = Infinity, attemptAborted = false;
function budgetOut() {
  if ((nodes & 1023) === 0) {
    if (nodes > nodeBudget) aborted = true;
    if (nodes > attemptLimit) attemptAborted = true;
  }
  return aborted || attemptAborted;
}

// Phase 1: collect up to K solutions of exactly `bound` moves that drive
// (twist, flip, slice) to zero. DFS with the max-of-tables heuristic.
function dfs1(depth, bound, tw, fl, sl, lastFace, path, out, K) {
  if (out.length >= K || aborted) return;
  nodes++;
  if (budgetOut()) return;
  const h = Math.max(T.TS_P[tw * 495 + sl], T.FS_P[fl * 495 + sl]);
  if (h === 0) { if (depth === bound) out.push(path.slice()); return; }
  if (depth + h > bound) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && OPP[f] === lastFace && f < lastFace) continue;
    path.push(m);
    dfs1(depth + 1, bound, T.TW[tw * 18 + m], T.FL[fl * 18 + m], T.SL[sl * 18 + m], f, path, out, K);
    path.pop();
    if (out.length >= K || aborted) return;
  }
}

// Phase 2: IDA* over the 10 phase-2 moves; returns the shortest move list
// up to `limit` that drives (corner perm, UD-edge perm, slice perm) to zero.
function dfs2(depth, bound, cp, ud, sp, lastFace, path) {
  nodes++;
  if (budgetOut()) return false;
  const h = Math.max(T.CS_P[cp * 24 + sp], T.ES_P[ud * 24 + sp]);
  if (h === 0) return depth === bound;
  if (depth + h > bound) return false;
  for (const m of P2MOVES) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && OPP[f] === lastFace && f < lastFace) continue;
    path.push(m);
    if (dfs2(depth + 1, bound, T.CM[cp * 18 + m], T.EM[ud * 18 + m], T.SM[sp * 18 + m], f, path)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}
function phase2(st, limit, cap) {
  const c = coordsOf(st);
  const h0 = Math.max(T.CS_P[c.cp * 24 + c.sp], T.ES_P[c.ud * 24 + c.sp]);
  attemptLimit = nodes + (cap ?? Infinity);
  attemptAborted = false;
  for (let bound = h0; bound <= limit; bound++) {
    const path = [];
    if (dfs2(0, bound, c.cp, c.ud, c.sp, -1, path)) { attemptLimit = Infinity; return path; }
    if (aborted || attemptAborted) { attemptLimit = Infinity; return null; }
  }
  attemptLimit = Infinity;
  return null;
}

// Solve one cube state within this call's share of the node budget.
// Enumerates phase-1 solutions by increasing length and keeps the shortest
// combined solution found before the budget runs out.
function solveOne(st, budget, K) {
  const savedNodes = nodes, savedBudget = nodeBudget, savedAborted = aborted;
  nodes = 0; nodeBudget = budget; aborted = false;
  const c0 = coordsOf(st);
  const h0 = Math.max(T.TS_P[c0.tw * 495 + c0.sl], T.FS_P[c0.fl * 495 + c0.sl]);
  let best = null, bestLen = Infinity;
  for (let d = h0; d <= 15 && !aborted; d++) {
    if (best && d >= bestLen) break;
    const sols = [];
    attemptLimit = Infinity; attemptAborted = false;
    dfs1(0, d, c0.tw, c0.fl, c0.sl, -1, [], sols, K);
    if (aborted) break;
    for (const p1 of sols) {
      if (best && d + 1 >= bestLen) break;
      const st2 = applyMoves(st, p1);
      const lim = best ? bestLen - 1 - d : 18;
      if (lim < 0) continue;
      const p2 = phase2(st2, lim, 300000);
      if (p2) {
        const total = d + p2.length;
        if (total < bestLen) { bestLen = total; best = p1.concat(p2); }
      }
      if (aborted) break;
    }
  }
  nodes = savedNodes; nodeBudget = savedBudget; aborted = savedAborted;
  return best;
}

// Solve a cube: normal orientation plus the inverse cube, keep the better.
function solveCube(st, budget) {
  const b1 = (budget * 3 / 5) | 0, b2 = budget - b1;
  const a = solveOne(st, b1, 1000);
  const inv = invertState(st);
  const b = solveOne(inv, b2, 1000);
  let best = a;
  if (b) {
    const bi = invertMoves(b);
    if (!best || bi.length < best.length) best = bi;
  }
  return best;
}

// ---------- driver ----------
const PER_CUBE_NODES = 25000000;
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const st = parseCube(s);
    if (!st) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(st, PER_CUBE_NODES);
    if (!moves) throw new Error(`${id}: no solution within node budget`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
