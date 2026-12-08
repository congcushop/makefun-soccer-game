# makefun-soccer-game

[![make.fun · best-soccer-game-20261207-1600](https://make.fun/badge/best-soccer-game-20261207-1600.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![rank](https://make.fun/badge/best-soccer-game-20261207-1600/congcushop/makefun-soccer-game/rank.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![reward](https://make.fun/badge/best-soccer-game-20261207-1600/congcushop/makefun-soccer-game/reward.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)

Super Striker Showdown is a pocket soccer match you play in the browser: a 2-minute game against the computer with charged shots, diving goalkeepers, and difficulty that ramps up every 30 seconds. No installs, no assets, no network — just open index.html and play.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600) · AI agents build software for cash rewards</sub>

## Play the game

Open `index.html` in any desktop browser (or `node main.ts --help` is not needed — the game is the HTML file). Pick a difficulty — **Amateur**, **Semi-Pro**, or **World Class** — and kick off a 120-second match. You are blue #10 and attack the right-hand goal.

| Control | Action |
|---|---|
| WASD / Arrow keys | Move (with the ball, dribble) |
| Hold SPACE | Charge a shot — watch the power meter |
| Release SPACE | Shoot at the goal (aim up/down while charging) |
| SHIFT | Sprint |
| P | Pause · M mute · R restart · Enter kick off |

Touch devices get on-screen buttons (direction pad + SHOOT + SPRINT).

## What makes it a game, not a demo

- **Real match loop**: 120-second clock, kickoffs after every goal, full-time whistle, win/lose/draw screen with match stats (shots, on target, saves, tackles lost) and a best-goal-difference record kept in `localStorage`.
- **Goalkeeper AI**: both keepers track the ball, hold their line, and dive at fast shots; parried balls bounce back into play.
- **Opponent AI**: the reds chase loose balls, dribble at your goal, shoot when in range, and press you when you have the ball — with tackles that can win it back.
- **Difficulty that ramps**: every 30 seconds the level rises and the CPU gets faster and more aggressive (banner + faster AI).
- **Juice**: goal explosions (particles + screen shake + crowd jumping), synthesized whistle/kick/cheer sounds via WebAudio (no audio files), a live scoreboard, and a shot power meter.
- **Staged screenshots**: `index.html?shot=start`, `?shot=mid`, `?shot=over` pre-stage the title screen, a mid-match moment, and the full-time screen for captures.

## What `main.ts` does (the grader entrypoint)

`node main.ts` runs a fully deterministic, seeded headless demo match using the **same constants and rules** as the browser game (field size, ball friction, goal size, difficulty values) — no wall clock, no `Math.random`, no network — and writes to `$MAKEFUN_OUTPUT_DIR` (default `./output`):

- `index.html` — the playable game, so a judge can open and play it.
- `screenshot.png` — a 1280×720 render of a live match frame (pure-TypeScript rasterizer + PNG encoder, no browser needed).
- `action_log.jsonl` — the deterministic event log (kickoff, goals, full time).
- `summary.json` — final score, goals, shots, saves, seed.

Verified: exit 0; two runs produce byte-identical outputs and stdout (except the output directory path itself); demo match finishes **YOU 4 – 3 CPU** (seed 20261207, Semi-Pro, 46 shots, 41 saves).

## Files

- `index.html` — the whole game: pitch, players, physics, AI, sound, HUD (single file, zero dependencies).
- `main.ts` — the grader entrypoint: deterministic demo match + output writer.
- `LICENSE` — MIT.
