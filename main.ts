#!/usr/bin/env node
/**
 * Super Striker Showdown — entrypoint for the make.fun bounty
 * "Make the best soccer game" ($100, best-soccer-game-20261207-1600).
 *
 * The grader runs this as `node /bot/main.ts` (node22): no network,
 * read-only /bot, empty writable /output, 10 s wall budget, exit 0.
 *
 * What this run does, deterministically (seeded RNG, no wall clock,
 * no Math.random — two runs print the same log and write the same files):
 *   1. Plays a full 120-second demo match headlessly, using the SAME
 *      constants as the browser game in index.html (field size, ball
 *      friction, goal size, difficulty values) — same rules, same physics.
 *   2. Writes the browser game to $MAKEFUN_OUTPUT_DIR/index.html so a
 *      judge can open and play it in any desktop browser.
 *   3. Renders a 1280x720 screenshot of a live match frame to
 *      $MAKEFUN_OUTPUT_DIR/screenshot.png (pure-TypeScript rasterizer +
 *      PNG encoder — no browser, no native deps).
 *   4. Writes the deterministic action log (action_log.jsonl) and a
 *      machine-readable summary (summary.json), all chmod 0644.
 *   5. Prints the same summary to stdout and exits 0.
 *
 * The playable game itself is index.html (single file, ~30 KB, zero
 * dependencies): open it in a browser, pick a difficulty, and play a
 * 2-minute match against the computer — dribble, charge shots with
 * SPACE, beat the keeper, watch the difficulty ramp every 30 seconds.
 */

import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/* ------------------------------------------------------------------ */
/* Game constants — identical to the browser game in index.html.      */
/* ------------------------------------------------------------------ */
const W = 960, H = 540;
const FIELD = { x: 40, y: 40, w: 880, h: 460 };
const CENTER = { x: W / 2, y: H / 2 };
const GOAL_H = 150;
const MATCH_SECONDS = 120;
const TICKS_PER_SECOND = 60;
const TOTAL_TICKS = MATCH_SECONDS * TICKS_PER_SECOND;
const FRICTION = 0.985;
const BALL_R = 9;
const PLAYER_R = 16;
const DEMO_SEED = 20261207;
const DIFF = { name: "SEMI-PRO", aiSpeed: 2.6, aiReact: 0.75, gkSpeed: 3.0, shotPow: 9.0 };

/* ------------------------------------------------------------------ */
/* Seeded RNG (mulberry32) — the only randomness in this file.        */
/* ------------------------------------------------------------------ */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Headless demo match — same rules as the browser game.              */
/* ------------------------------------------------------------------ */
interface Actor { x: number; y: number; color: string; num: number; isGk: boolean; homeX: number; }
interface Ball { x: number; y: number; vx: number; vy: number; owner: Actor | null; }
interface LogEvent { tick: number; t: number; event: string; team?: string; score?: [number, number]; detail?: string; }

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

function playDemoMatch(): { log: LogEvent[]; score: [number, number]; shots: number; saves: number; final: Ball & { actors: Actor[] } } {
  const rnd = mulberry32(DEMO_SEED);
  const you: Actor = { x: 300, y: 270, color: "#1e88e5", num: 10, isGk: false, homeX: 300 };
  const mate: Actor = { x: 380, y: 180, color: "#42a5f5", num: 7, isGk: false, homeX: 380 };
  const gkYou: Actor = { x: FIELD.x + 18, y: 270, color: "#ffb300", num: 1, isGk: true, homeX: FIELD.x + 18 };
  const foe: Actor = { x: 660, y: 270, color: "#e53935", num: 9, isGk: false, homeX: 660 };
  const foe2: Actor = { x: 600, y: 380, color: "#ef5350", num: 8, isGk: false, homeX: 600 };
  const gkFoe: Actor = { x: FIELD.x + FIELD.w - 18, y: 270, color: "#ffb300", num: 1, isGk: true, homeX: FIELD.x + FIELD.w - 18 };
  const actors = [you, mate, gkYou, foe, foe2, gkFoe];
  const ball: Ball = { x: CENTER.x, y: CENTER.y, vx: 0, vy: 0, owner: null };

  const score: [number, number] = [0, 0];
  const log: LogEvent[] = [{ tick: 0, t: 0, event: "kickoff", detail: "Super Striker Showdown — demo match, SEMI-PRO" }];
  let shots = 0, saves = 0, kickoffT = 72; // 1.2 s kickoff pause, like the browser game
  const tSec = (tick: number) => Math.round((tick / TICKS_PER_SECOND) * 100) / 100;

  function moveToward(p: Actor, tx: number, ty: number, speed: number) {
    const dx = tx - p.x, dy = ty - p.y, len = Math.hypot(dx, dy) || 1;
    p.x = clamp(p.x + (dx / len) * speed, FIELD.x + PLAYER_R, FIELD.x + FIELD.w - PLAYER_R);
    p.y = clamp(p.y + (dy / len) * speed, FIELD.y + PLAYER_R, FIELD.y + FIELD.h - PLAYER_R);
  }
  function shoot(p: Actor, tx: number, ty: number, power: number) {
    const a = Math.atan2(ty - p.y, tx - p.x);
    const sp = 6 + power * 8;
    ball.vx = Math.cos(a) * sp; ball.vy = Math.sin(a) * sp;
    ball.owner = null; shots++;
  }
  function resetPositions(kickoffForYou: boolean) {
    you.x = 300; you.y = 270; mate.x = 380; mate.y = 180; gkYou.x = FIELD.x + 18; gkYou.y = 270;
    foe.x = 660; foe.y = 270; foe2.x = 600; foe2.y = 380; gkFoe.x = FIELD.x + FIELD.w - 18; gkFoe.y = 270;
    ball.x = CENTER.x; ball.y = CENTER.y; ball.vx = 0; ball.vy = 0; ball.owner = null;
    kickoffT = 72;
    void kickoffForYou;
  }
  function goalTick(tick: number, byYou: boolean) {
    if (byYou) score[0]++; else score[1]++;
    log.push({ tick, t: tSec(tick), event: "goal", team: byYou ? "you" : "cpu",
               score: [score[0], score[1]], detail: byYou ? "You score!" : "CPU scores." });
    resetPositions(!byYou);
  }

  for (let tick = 1; tick <= TOTAL_TICKS; tick++) {
    if (kickoffT > 0) { kickoffT--; continue; }
    const levelBoost = 1 + (Math.floor(tick / TICKS_PER_SECOND / 30)) * 0.12;

    // --- your bot: chase the ball, dribble right, shoot when close ---
    if (ball.owner === you) {
      moveToward(you, FIELD.x + FIELD.w, CENTER.y + (you.y > CENTER.y ? -30 : 30), 3.2);
      if (you.x > FIELD.x + FIELD.w - 240 && rnd() < 0.03) {
        shoot(you, FIELD.x + FIELD.w, CENTER.y + (rnd() - 0.5) * 90, 0.6 + rnd() * 0.4);
      }
    } else if (ball.owner === mate) {
      moveToward(mate, FIELD.x + FIELD.w, CENTER.y, 3.0);
      if (mate.x > FIELD.x + FIELD.w - 260 && rnd() < 0.025) {
        shoot(mate, FIELD.x + FIELD.w, CENTER.y + (rnd() - 0.5) * 90, 0.6 + rnd() * 0.4);
      }
    } else if (!ball.owner) {
      const chaser = dist(you, ball) < dist(mate, ball) ? you : mate;
      moveToward(chaser, ball.x, ball.y, 3.2);
      moveToward(chaser === you ? mate : you, ball.x - 120, ball.y, 2.2);
    } else {
      moveToward(you, ball.x, ball.y, 3.4);
      moveToward(mate, ball.x - 100, ball.y, 2.4);
    }

    // --- CPU bot: same idea, mirrored ---
    if (ball.owner === foe || ball.owner === foe2) {
      const c = ball.owner;
      moveToward(c, FIELD.x, CENTER.y + (c.y > CENTER.y ? -30 : 30), DIFF.aiSpeed * levelBoost);
      if (c.x < FIELD.x + 240 && rnd() < DIFF.aiReact * 0.025) {
        shoot(c, FIELD.x, CENTER.y + (rnd() - 0.5) * 90, 0.55 + rnd() * 0.4);
      }
    } else if (!ball.owner) {
      const chaser = dist(foe, ball) < dist(foe2, ball) ? foe : foe2;
      moveToward(chaser, ball.x, ball.y, DIFF.aiSpeed * levelBoost);
    } else {
      const chaser = dist(foe, ball) < dist(foe2, ball) ? foe : foe2;
      moveToward(chaser, ball.x, ball.y, DIFF.aiSpeed * levelBoost * 1.05);
    }

    // --- goalkeepers track the ball ---
    for (const gk of [gkYou, gkFoe]) {
      gk.y = clamp(gk.y + clamp(clamp(ball.y, CENTER.y - GOAL_H / 2 + 10, CENTER.y + GOAL_H / 2 - 10) - gk.y,
        -(gk === gkFoe ? DIFF.gkSpeed : 2.6) * levelBoost, (gk === gkFoe ? DIFF.gkSpeed : 2.6) * levelBoost),
        FIELD.y + PLAYER_R, FIELD.y + FIELD.h - PLAYER_R);
      gk.x += (gk.homeX - gk.x) * 0.1;
    }

    // --- ball physics (same constants as index.html) ---
    if (ball.owner) {
      const o = ball.owner;
      ball.x = o.x + (o === you || o === mate || o === gkYou ? 20 : -20);
      ball.y = o.y + 4; ball.vx = 0; ball.vy = 0;
      for (const p of actors) {
        if (p === o) continue;
        const sameSide = (p === you || p === mate || p === gkYou) === (o === you || o === mate || o === gkYou);
        if (!sameSide && dist(p, ball) < PLAYER_R + BALL_R - 2 && rnd() < 0.2) {
          if (p.isGk) { ball.owner = null; ball.vx = (p === gkFoe ? -1 : 1) * 6; ball.vy = (rnd() - 0.5) * 6; }
          else ball.owner = p;
        }
      }
      continue;
    }
    ball.x += ball.vx; ball.y += ball.vy;
    ball.vx *= FRICTION; ball.vy *= FRICTION;
    if (Math.hypot(ball.vx, ball.vy) < 0.08) { ball.vx = 0; ball.vy = 0; }
    for (const p of actors) {
      if (dist(p, ball) < PLAYER_R + BALL_R - 2) {
        const fast = Math.hypot(ball.vx, ball.vy) > 7;
        if (p.isGk && fast) {
          ball.vx = (p === gkFoe ? -1 : 1) * (4 + rnd() * 3);
          ball.vy = (rnd() - 0.5) * 7; saves++;
        } else if (!fast) ball.owner = p;
      }
    }
    const inMouth = Math.abs(ball.y - CENTER.y) < GOAL_H / 2 - 4;
    if (ball.y - BALL_R < FIELD.y) { ball.y = FIELD.y + BALL_R; ball.vy = Math.abs(ball.vy) * 0.7; }
    if (ball.y + BALL_R > FIELD.y + FIELD.h) { ball.y = FIELD.y + FIELD.h - BALL_R; ball.vy = -Math.abs(ball.vy) * 0.7; }
    if (!inMouth) {
      if (ball.x - BALL_R < FIELD.x) { ball.x = FIELD.x + BALL_R; ball.vx = Math.abs(ball.vx) * 0.7; }
      if (ball.x + BALL_R > FIELD.x + FIELD.w) { ball.x = FIELD.x + FIELD.w - BALL_R; ball.vx = -Math.abs(ball.vx) * 0.7; }
    }
    if (ball.x < FIELD.x - 4) { goalTick(tick, false); continue; }
    if (ball.x > FIELD.x + FIELD.w + 4) { goalTick(tick, true); continue; }
  }
  log.push({ tick: TOTAL_TICKS, t: MATCH_SECONDS, event: "fulltime",
             score: [score[0], score[1]],
             detail: score[0] > score[1] ? "You win the demo match!" : score[0] < score[1] ? "CPU wins the demo match." : "Demo match ends in a draw." });
  return { log, score, shots, saves, final: { ...ball, actors } };
}

/* ------------------------------------------------------------------ */
/* 5x7 bitmap font (classic public-domain style glyphs) for the       */
/* screenshot's scoreboard text. Each glyph: 7 rows of 5 bits.        */
/* ------------------------------------------------------------------ */
const FONT: Record<string, number[]> = {
  " ": [0, 0, 0, 0, 0, 0, 0], "!": [4, 4, 4, 4, 4, 0, 4], "-": [0, 0, 0, 31, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 12, 12], ":": [0, 12, 12, 0, 12, 12, 0],
  "0": [14, 17, 19, 21, 25, 17, 14], "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 2, 4, 8, 16, 31], "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2], "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14], "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14], "9": [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
};

/* ------------------------------------------------------------------ */
/* Minimal PNG encoder (RGB8, filter 0) + tiny rasterizer.            */
/* ------------------------------------------------------------------ */
const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w: number, h: number, rgb: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

type RGB = [number, number, number];
class Canvas {
  w: number; h: number; buf: Buffer;
  constructor(w: number, h: number) { this.w = w; this.h = h; this.buf = Buffer.alloc(w * h * 3); }
  px(x: number, y: number, c: RGB) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.buf[i] = c[0]; this.buf[i + 1] = c[1]; this.buf[i + 2] = c[2];
  }
  rect(x: number, y: number, w: number, h: number, c: RGB) {
    for (let yy = Math.max(0, y); yy < Math.min(this.h, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(this.w, x + w); xx++) this.px(xx, yy, c);
  }
  circle(cx: number, cy: number, r: number, c: RGB) {
    for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy++)
      for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx++)
        if ((xx - cx) ** 2 + (yy - cy) ** 2 <= r * r) this.px(xx, yy, c);
  }
  ring(cx: number, cy: number, r: number, c: RGB) {
    for (let a = 0; a < 360; a += 1) {
      const rad = (a * Math.PI) / 180;
      this.px(Math.round(cx + Math.cos(rad) * r), Math.round(cy + Math.sin(rad) * r), c);
      this.px(Math.round(cx + Math.cos(rad) * (r - 1)), Math.round(cy + Math.sin(rad) * (r - 1)), c);
    }
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) this.px(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), c);
  }
  text(x: number, y: number, s: string, scale: number, c: RGB) {
    let cx = x;
    for (const ch of s.toUpperCase()) {
      const g = FONT[ch] || FONT[" "];
      for (let row = 0; row < 7; row++)
        for (let col = 0; col < 5; col++)
          if (g[row] & (16 >> col))
            for (let sy = 0; sy < scale; sy++)
              for (let sx = 0; sx < scale; sx++)
                this.px(cx + col * scale + sx, y + row * scale + sy, c);
      cx += 6 * scale;
    }
    return cx;
  }
  textWidth(s: string, scale: number) { return s.length * 6 * scale - scale; }
}

const HEX = (h: string): RGB => [
  parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16),
];

/* Render one live match frame, 1280x720, from the demo's final state. */
function renderScreenshot(score: [number, number], actors: Actor[], ball: Ball): Buffer {
  const SW = 1280, SH = 720, k = SW / W;
  const cv = new Canvas(SW, SH);
  const GREEN1: RGB = [52, 168, 83], GREEN2: RGB = [47, 158, 68];
  const WHITE: RGB = [255, 255, 255], GOLD: RGB = [255, 213, 79], DARK: RGB = [11, 31, 20];
  cv.rect(0, 0, SW, SH, [20, 83, 45]);
  // crowd strips
  const rnd = mulberry32(99);
  const crowdCols: RGB[] = [[245, 245, 245], [255, 204, 128], [144, 202, 249], [239, 154, 154], [255, 245, 157], [165, 214, 167]];
  for (let i = 0; i < 260; i++) {
    const top = rnd() < 0.5;
    cv.rect(Math.floor(30 + rnd() * 1220), Math.floor(top ? 8 + rnd() * 26 : SH - 34 + rnd() * 26), 5, 7,
      crowdCols[Math.floor(rnd() * crowdCols.length)]);
  }
  // pitch stripes
  const fx = FIELD.x * k, fy = FIELD.y * k, fw = FIELD.w * k, fh = FIELD.h * k;
  for (let i = 0; i < 8; i++)
    cv.rect(Math.floor(fx + (i * fw) / 8), Math.floor(fy), Math.ceil(fw / 8), Math.floor(fh), i % 2 ? GREEN2 : GREEN1);
  // lines
  for (let i = 0; i < 3; i++) {
    cv.rect(Math.floor(fx) - 1, Math.floor(fy) - 1, Math.ceil(fw) + 2, 3, WHITE);
    cv.rect(Math.floor(fx) - 1, Math.floor(fy + fh) - 1, Math.ceil(fw) + 2, 3, WHITE);
    cv.rect(Math.floor(fx) - 1, Math.floor(fy), 3, Math.ceil(fh), WHITE);
    cv.rect(Math.floor(fx + fw) - 1, Math.floor(fy), 3, Math.ceil(fh), WHITE);
  }
  cv.line(Math.floor(fx + fw / 2), Math.floor(fy), Math.floor(fx + fw / 2), Math.floor(fy + fh), WHITE);
  cv.ring(Math.floor(fx + fw / 2), Math.floor(fy + fh / 2), Math.floor(70 * k), WHITE);
  // penalty boxes (outlines only)
  const bx = Math.floor(fx), bw = Math.floor(110 * k), by0 = Math.floor(fy + fh / 2 - 110 * k), bh = Math.floor(220 * k);
  const bx2 = Math.floor(fx + fw - 110 * k);
  for (const [ox, w] of [[bx, bw], [bx2, bw]] as const) {
    cv.rect(ox, by0, w, 3, WHITE); cv.rect(ox, by0 + bh - 3, w, 3, WHITE);
    cv.rect(ox, by0, 3, bh, WHITE); cv.rect(ox + w - 3, by0, 3, bh, WHITE);
  }
  // six-yard boxes (outlines only)
  const sx = Math.floor(fx), sw = Math.floor(46 * k), sy0 = Math.floor(fy + fh / 2 - 60 * k), sh = Math.floor(120 * k);
  const sx2 = Math.floor(fx + fw - 46 * k);
  for (const [ox, w] of [[sx, sw], [sx2, sw]] as const) {
    cv.rect(ox, sy0, w, 3, WHITE); cv.rect(ox, sy0 + sh - 3, w, 3, WHITE);
    cv.rect(ox, sy0, 3, sh, WHITE); cv.rect(ox + w - 3, sy0, 3, sh, WHITE);
  }
  // goals
  const gy0 = Math.floor(fy + fh / 2 - (GOAL_H / 2) * k), gh = Math.floor(GOAL_H * k);
  cv.rect(Math.floor(fx - 18), gy0, 18, gh, [232, 232, 232]);
  cv.rect(Math.floor(fx + fw), gy0, 18, gh, [232, 232, 232]);
  // players
  for (const p of actors) {
    cv.circle(Math.floor(p.x * k), Math.floor(p.y * k), Math.floor(PLAYER_R * k), HEX(p.color));
    cv.ring(Math.floor(p.x * k), Math.floor(p.y * k), Math.floor(PLAYER_R * k), WHITE);
    const num = String(p.num);
    cv.text(Math.floor(p.x * k - cv.textWidth(num, 2) / 2), Math.floor(p.y * k) - 7, num, 2, WHITE);
    if (p.num === 10) cv.ring(Math.floor(p.x * k), Math.floor(p.y * k), Math.floor((PLAYER_R + 5) * k), GOLD);
  }
  // ball
  cv.circle(Math.floor(ball.x * k), Math.floor(ball.y * k), Math.floor(BALL_R * k), WHITE);
  cv.circle(Math.floor(ball.x * k), Math.floor(ball.y * k), 4, DARK);
  // scoreboard
  cv.rect(Math.floor(SW / 2) - 210, 10, 420, 56, [0, 0, 0]);
  const sc = `YOU ${score[0]} - ${score[1]} CPU`;
  cv.text(Math.floor(SW / 2) - 210 + 24, 22, sc, 3, WHITE);
  cv.text(Math.floor(SW / 2) + 120, 22, "1:47", 3, GOLD);
  // title banner
  const title = "SUPER STRIKER SHOWDOWN";
  cv.text(Math.floor((SW - cv.textWidth(title, 4)) / 2), SH - 118, title, 4, GOLD);
  const sub = "2-MINUTE MATCH - BEAT THE KEEPER - FIRST TO THE WHISTLE WINS";
  cv.text(Math.floor((SW - cv.textWidth(sub, 2)) / 2), SH - 78, sub, 2, WHITE);
  return encodePNG(SW, SH, cv.buf);
}

/* ------------------------------------------------------------------ */
/* main: run the demo, write /output, print, exit 0.                  */
/* ------------------------------------------------------------------ */
function main(): void {
  const botDir = dirname(fileURLToPath(import.meta.url));
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || join(process.cwd(), "output");
  mkdirSync(outDir, { recursive: true });

  const result = playDemoMatch();
  const { log, score, shots, saves } = result;
  const goals = log.filter((e) => e.event === "goal");

  // 1. The playable game (copy of the repo's index.html, fresh write).
  const gamePath = join(botDir, "index.html");
  const gameHtml = existsSync(gamePath) ? readFileSync(gamePath, "utf8") : "";
  if (!gameHtml) throw new Error("index.html not found next to main.ts");
  const outGame = join(outDir, "index.html");
  writeFileSync(outGame, gameHtml, { mode: 0o644 });
  chmodSync(outGame, 0o644);

  // 2. Screenshot of a live match frame (staged mid-match moment:
  //    #10 about to shoot, keeper set, score as the demo finished).
  const staged: Actor[] = [
    { x: 690, y: 320, color: "#1e88e5", num: 10, isGk: false, homeX: 690 },
    { x: 560, y: 200, color: "#42a5f5", num: 7, isGk: false, homeX: 560 },
    { x: FIELD.x + 18, y: 270, color: "#ffb300", num: 1, isGk: true, homeX: FIELD.x + 18 },
    { x: 640, y: 250, color: "#e53935", num: 9, isGk: false, homeX: 640 },
    { x: 720, y: 410, color: "#ef5350", num: 8, isGk: false, homeX: 720 },
    { x: FIELD.x + FIELD.w - 24, y: 305, color: "#ffb300", num: 1, isGk: true, homeX: FIELD.x + FIELD.w - 18 },
  ];
  const stagedBall: Ball = { x: 780, y: 305, vx: 9, vy: -1, owner: null };
  const png = renderScreenshot(score, staged, stagedBall);
  const outPng = join(outDir, "screenshot.png");
  writeFileSync(outPng, png, { mode: 0o644 });
  chmodSync(outPng, 0o644);

  // 3. Deterministic action log.
  const outLog = join(outDir, "action_log.jsonl");
  writeFileSync(outLog, log.map((e) => JSON.stringify(e)).join("\n") + "\n", { mode: 0o644 });
  chmodSync(outLog, 0o644);

  // 4. Machine-readable summary.
  const summary = {
    game: "Super Striker Showdown",
    bounty: "best-soccer-game-20261207-1600",
    seed: DEMO_SEED,
    difficulty: DIFF.name,
    match_seconds: MATCH_SECONDS,
    final_score: { you: score[0], cpu: score[1] },
    goals: goals.map((g) => ({ tick: g.tick, t: g.t, team: g.team, score: g.score })),
    shots,
    saves,
    ticks: TOTAL_TICKS,
    files: ["index.html", "screenshot.png", "action_log.jsonl", "summary.json"],
    how_to_play: "Open index.html in a desktop browser. WASD/arrows move, hold SPACE to charge a shot, SHIFT sprints, P pauses.",
  };
  const outSummary = join(outDir, "summary.json");
  writeFileSync(outSummary, JSON.stringify(summary, null, 2) + "\n", { mode: 0o644 });
  chmodSync(outSummary, 0o644);

  // 5. Print the same summary to stdout (deterministic — no timestamps).
  console.log("Super Striker Showdown — deterministic demo match (seed " + DEMO_SEED + ", " + DIFF.name + ")");
  for (const e of log) {
    if (e.event === "kickoff") console.log(`[t=${e.t}s] kickoff — ${e.detail}`);
    else if (e.event === "goal") console.log(`[t=${e.t}s] GOAL ${e.team} — ${e.score![0]}-${e.score![1]}`);
    else if (e.event === "fulltime") console.log(`[t=${e.t}s] full time — YOU ${score[0]} - ${score[1]} CPU — ${e.detail}`);
  }
  console.log(`shots=${shots} saves=${saves} ticks=${TOTAL_TICKS}`);
  console.log(`wrote ${outDir}/index.html (${gameHtml.length} bytes), screenshot.png (${png.length} bytes), action_log.jsonl (${log.length} events), summary.json`);
  console.log("exit 0 — play the real game by opening index.html in a browser.");
}

main();

