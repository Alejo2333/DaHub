# DEVELOPMENT_PROGRESS.md — Artillery (2D turn-based artillery game)

## Project overview
Worms/DDTank-inspired turn-based artillery game, built as a **game module** inside the user's Trystero-based
multiplayer host app (template: `_template/` → `index.ts` + `ui/*.tsx`). Master prompt rules: ONE phase at a time,
wait for approval, no future-phase features, update this file every phase.

## Technology stack
- TypeScript + React (host app), HTML5 Canvas 2D rendering, no extra dependencies.
- Multiplayer: host-authoritative via the template's `GameNet` (`isState`, `isAction`, `createHost`). Trystero is
  handled by the host app (`multiplayer/party`); the game never touches it directly.
- Game logic lives in `core/` (pure TS, zero host imports) → unit-testable in Node, reusable by AI/host.
- Tests: `node:test` via tsx (`npx tsx --test artillery/tests/core.check.ts`).

## Current phase: PHASE 10 — COMPLETE (awaiting approval for Phase 11)

NOTE: the master prompt was not in the upload. Phase 9 (AI opponents) was the Phase 8 notes' best guess; Phase 10 was scoped by the user as "add what you think is missing and make it more realistic" (= fall damage + cosmetic effects below). If the master prompt's phases differ, say so.

## Completed phases
- Phase 1: project setup, battlefield, rendering, camera, config.
- Phase 2: characters, left/right movement, jumping, gravity, terrain collision.
- Phase 3: 2 m per-turn movement allowance, indicator, reset, exploit prevention.
- Phase 4: aiming (0-180), power, trajectory preview, fire controls (no projectile yet).
- Phase 5: real projectiles, wind, hit detection (terrain / character / water / out / timeout). No explosions or damage yet.
- Phase 6: explosions: circular craters (destructible terrain, partial re-render), knockback (unmetered), characters re-settle. No damage yet.
- Phase 8: weapons: Shell/Heavy/Mini/Grenade, per-weapon params, ammo, weapon selection (keys/click/network), bouncing fuse grenade.
- Phase 10: realism: fall damage (core), debris/smoke/spark particles, screen shake, hit sparks, shell smoke trails, water droplets (cosmetic, `core/fx.ts`).
- Phase 9: AI opponents (`core/ai.ts`): dry-run exact shot search, 3 difficulty levels, drives the normal Match commands; replaces the idle bot.
- Phase 7: match flow: host-authoritative turn manager, per-turn timer, health + damage, death/drowning, win/draw, networked intents + snapshots, lobby, solo idle bot.

## Implemented features (Phase 1)
- Seeded deterministic terrain (island, noise heightmap, floating platforms). Same seed => identical map on all clients.
- Pixel-mask terrain = single source of truth for collision AND rendering (`Terrain.mask`, `isSolid`, `surfaceY`, `version`).
- Cached cartoon terrain render (grass / dirt / rock by depth), parallax sky, clouds, animated water hazard line.
- Camera: drag-pan, arrow keys, wheel zoom at cursor, smooth `focusOn`, clamped (never shows void), `reset`.
- Debug overlay (G): 5 m grid, seed, zoom, fps. Scale: 1 m = 40 px (`CONFIG.world.pixelsPerMeter`).
- Module wrapper: host picks seed once; state `{phase:1, seed}` published to all players.

## Implemented features (Phase 2)
- `core/character.ts`: `Character` (feet-position model), `stepCharacter(terrain, c, input, dt)`, `spawnCharacters`, `respawn`.
- Walk left/right (90 px/s), facing, edge-triggered jump (~82 px peak), gravity with terminal velocity, reduced air control (0.6).
- Pixel collision vs `Terrain.isSolid`: walls/ceilings (body box), ground (narrow feet box so ledges work), walkable slopes up
  to ~45deg (`climb`), glued to ground downhill (`snapDown`), falls off ledges, head bump, auto-unstick when buried.
- Falling consumes no horizontal distance. ALL horizontal travel goes through `stepX()`/`moveX()` — the single choke point
  Phase 3 will meter for the 2 m allowance (incl. air movement) so jumping can't bypass it.
- Water stub: body center under `waterLevel` => `submerged` (frozen). Sandbox respawns after 1.5 s. No damage yet (Phase 7).
- Sandbox in `ui/Battlefield.tsx`: 4 local characters, fixed 60 Hz timestep, camera follows the active one.
  Controls: A/D move, W/Space jump, Tab switch character, F re-follow, arrows/drag/wheel free camera, G debug, Home reset.
- Simple cartoon character drawing with walk/jump/idle motion and name + active marker (full animation set is Phase 11/13).

## Implemented features (Phase 3)
- `Character.moveAllowance` (default `CONFIG.character.moveAllowanceMeters` = 2 m = 80 px; configurable globally and per character)
  and `Character.moveLeft` (remaining px this turn).
- Metering lives in `moveX()` (the single horizontal choke point): charges |dx| for every step that actually moved, in either
  direction, on the ground or in the air. Result: turning around never refunds, oscillation/jumping can't extend range,
  blocked steps (walls) cost nothing, slopes charge horizontal distance only, falling/jumping never touch the meter.
- `beginTurn(c)` is the ONLY thing that increases `moveLeft`; `endTurn(c)` zeroes it. Characters start at 0 (can't move outside
  a turn); `respawn` doesn't refill. Moving less than max is fine; remainder is kept.
- Facing can still change with 0 allowance left (aiming direction later). Jumping with 0 left is vertical-only.
- Indicator: small bar under the active character + screen HUD "NAME · MOVE 1.5 / 2.0 m" (turns red at 0).
- Sandbox: Tab = end current turn + begin next character's turn (refills their allowance). Real turn flow is Phase 7.
- Knockback (Phase 6) MUST NOT go through `moveX`; it needs its own unmetered path so explosions don't consume allowance.

## Implemented features (Phase 4)
- `core/aim.ts`: `stepAim` (held keys), `aimAtPoint` (mouse), `fire`, `launchVelocity`, `muzzlePosition`, `worldAngleDeg`, `FireEvent`.
- Angle is stored RELATIVE to facing (`Character.aimAngle`, 0 = straight ahead, 90 = up, 180 = straight behind); turning around
  mirrors the aim, so you can aim/shoot both directions. World angle (0 right .. 180 left) is derived. Power `Character.power` 0-100 %.
  Both persist between turns.
- `Character.turnActive` / `hasFired` / `canAct`: move, jump, aim, mouse-aim and fire are ALL refused unless `canAct`
  (`stepCharacter` ignores input otherwise; physics still runs). `fire()` = one shot per turn, zeroes `moveLeft`, locks the character
  until the next `beginTurn()`. Shots below `CONFIG.aim.minFirePower` (5 %) are refused.
- `core/ballistics.ts`: `stepBall` (semi-implicit Euler, gravity only), `marchHit` (2 px sampled segment test, no tunnelling),
  `simulateTrajectory` (ends: terrain / water / out / timeout). Fixed step = `CONFIG.projectile.fixedDt` (1/60).
  **Phase 5 real projectiles must use the same `stepBall` + `marchHit` at the same step so preview == actual flight.**
- Renderer: dotted preview with impact marker, aim arrow, ANGLE/POWER HUD (gradient meter), FIRE button, status banner.
- Controls: A/D or Left/Right move - W jump - Up/Down angle (Shift = fine) - Q/E power (Shift = fine) - Right-mouse drag aims
  (angle from cursor, power from distance) - Space or FIRE button fires - Tab next turn - drag/I,J,K,L pan camera (arrows no longer pan,
  Space no longer jumps) - wheel zoom - F follow - G debug - Home reset.
- Sandbox "fire" only produces a banner; no projectile exists until Phase 5.

## Implemented features (Phase 5)
- `core/wind.ts`: `windForTurn(seed, turn)` -> signed fraction in [-1,1] (quantised to 1%, ~10% calm turns), `windAccel(f)` -> px/s^2
  (`CONFIG.wind.maxAccel` = 300; gravity is 900). **Deviation from the Phase 4 plan:** wind is NOT rolled/published by the host as state.
  It is a pure function of (seed, turn index), so every client computes the identical value and there is nothing extra to sync or desync.
  Phase 7's host turn manager only has to publish the turn number (`ArtilleryState` is unchanged in Phase 5).
- `core/ballistics.ts`: `stepBall(b, dt, wind)` adds `wind * CONFIG.projectile.windInfluence * dt` to vx; `simulateTrajectory(..., maxTime, wind)`
  takes the wind (new optional last arg), so the preview is wind-aware and identical to the real flight against terrain.
- `core/projectile.ts`: `Projectile` (ball + age + trail), `stepProjectile(p, terrain, chars, windAccel, dt)` -> `Impact | null`
  (`kind: terrain|character|water|out|timeout`, `x,y`, `targetId`). Same stepBall + same 2 px segment march as the preview; per sample:
  terrain first, then character hit boxes, first sample on the path wins (no tunnelling at max speed).
- Character hit box = body rect (`wallHalfWidth` x `height`) + `CONFIG.projectile.hitRadius` (2 px). Submerged characters are untargetable
  (Phase 7 must also skip dead ones: edit `targetable()`).
- Shooter immunity: ignored while the shell is still inside their own box AND for `shooterGrace` (0.25 s); afterwards the shooter CAN be hit
  (a straight-up shot falls back on you).
- Config added: `projectile.{windInfluence, lifetime 8 s, radius, hitRadius, shooterGrace, trailLength}`, `wind.{maxAccel, steps, calmChance}`.
  `windInfluence` and `lifetime` are the hooks for per-weapon values in Phase 8.
- Renderer: shell with fading trail, expanding impact ring (red = character, blue = water, yellow = ground; placeholder for Phase 6),
  WIND gauge (top-right, below Leave: arrow + % + bar from the centre), camera follows the shell in flight, preview includes wind.
- Sandbox: Tab = next turn also advances the turn counter => new wind. A banner reports the impact ("Direct hit on X! (no damage yet)").
  A hit does nothing to the target; no knockback (Phase 6 knockback must not use `moveX`).

## Implemented features (Phase 6)
- `Terrain.carveCircle(cx, cy, r)`: removes a disc from the mask (integer math => identical on all clients), clamps at edges, bumps `version`
  only if something changed, returns the dirty `Rect` and appends it to `Terrain.dirtyLog` (last 64). Below the map bottom still counts as solid.
- Partial re-render: `Terrain.toRGBARegion(x0,y0,x1,y1)` shades any rectangle identically to `toRGBA()` (shading only depends on the first
  `SHADE_DEPTH` = 70 px below the surface, so it scans that far above the rect). The dirty rect = disc + 70 px band below it (the new surface
  re-shades the ground under it). `TerrainLayer.refresh()` now patches the logged rects with `putImageData`; falls back to a full rebuild
  if it missed versions (first build, log overflow).
- `core/explosion.ts`: `explode(terrain, chars, x, y, params?)` = carve crater + knock back every non-submerged character whose body centre
  is within `blastRadius`; returns `Explosion {x,y,craterRadius,blastRadius,dirty,affected:[{id,dist,strength}]}`. `strength` is 0..1
  (linear falloff) — **Phase 7 should turn `affected[].strength` into damage.** `explodeImpact(terrain, chars, impact)` explodes only
  `terrain` and `character` impacts (`impactExplodes`); water/out/timeout do nothing. `ExplosionParams` (`craterRadius, blastRadius,
  knockbackSpeed, lift`) default from `CONFIG.explosion`; Phase 8 weapons pass their own.
- Knockback (`applyKnockback`, `Character.kvx`): horizontal push is a velocity `kvx` that moves the character through `knockX()` — the same
  `stepX` collision as walking but **never `moveX`, so it can never touch `moveLeft`** (tested at 37.5 left, 0 left, and outside a turn).
  Vertical push is an instant `vy` change; every blast adds `lift` so you pop off the ground. Friction on the ground (`groundFriction`), drag in the
  air (`airDrag`), stops below `stopSpeed`. A wall hit zeroes `kvx`. Pushes are clamped to `maxKnockSpeed`. `respawn` clears `kvx`.
- `Character.settled` (getter): on ground with `vy == 0 && kvx == 0`, or submerged. **Phase 7's turn manager should wait for every character
  to be `settled` before starting the next turn.**
- Terrain removed under a character just makes normal physics drop them into the crater; a destroyed platform drops its occupant.
- Bug found by fuzzing and fixed in `unstick()`: a character that landed on a ledge pixel with a steep wall inside its half-width popped up,
  fell, re-landed, forever (jitter). `unstick` now first slides a squeezed-but-not-buried character sideways (`nudgeOut`, smallest shift,
  physics correction, unmetered), and only lifts when actually buried. Regression test included.
- Renderer: explosion fireball + shockwave ring out to the blast radius + sparks (cosmetic, `fxDuration` 0.9 s); blue ring for water splashes.
  Camera follows the shell, then lingers on the blast for `cameraHold` (1.2 s) before returning to the active character.
- Sandbox: Tab = next turn is still allowed at any time (no waiting for settle until Phase 7). Banner lists who was knocked back.
- Config added: `CONFIG.explosion.{craterRadius 45, blastRadius 100, knockbackSpeed 520, lift 200, maxKnockSpeed 700, groundFriction 9,
  airDrag 0.25, stopSpeed 10, fxDuration, cameraHold}`.

## Implemented features (Phase 7)
- `core/match.ts` — `Match`: the authoritative simulation (pure TS, deterministic). Phases: `turn` -> (fire | pass | timer | active char dies) -> `resolving`
  -> (no live shell AND every char `settled` for `settleHold` 0.5 s, or `resolveTimeout` 10 s) -> `between` (`turnGap` 1 s) -> next `turn`; or `over`.
  One shot per turn, timer (`CONFIG.match.turnSeconds` 30) stops at the shot. Turn order = spawn order, dead skipped. `turn` index only grows; wind = `windForTurn(seed, turn)` (unchanged).
- Commands (all return accepted?): `setInput(id, partial held keys)`, `jump`, `aimPoint`, `fire`, `pass`; accepted ONLY for the active character during `turn`
  (`forActive`). `removeOwner(owner)` forfeits a leaver's characters. `snapshot()` -> JSON-safe `MatchSnapshot`. Events (`MatchEvent`, monotonically numbered, last 24 kept):
  turn / fire / explosion / splash / damage / death / pass / over.
- Health: `Character.hp/maxHp/alive`. Damage = `max(1, ceil(strength * CONFIG.match.maxDamage))` (60 at blast centre, linear falloff, min 1 anywhere inside the radius), self-damage included.
  Drowning (`submerged`) = instant death. Dead characters stay as gravestones: physics still runs, but `targetable()`, `explode()` and `canAct` all skip them.
- Win: last character alive wins; nobody alive => draw (`winnerId = null`). If the match has human owners and none are alive, it also ends (bots alone never keep it running).
- Solo: `Match` players with `owner: null` are idle bots: they wait `botThinkSeconds` then pass (placeholder for Phase 9 AI). Host adds `soloBots` (1) when < 2 humans start.
- `core/view.ts` — `MatchView`: client mirror. `apply(snapshot)` carves the SAME craters (list of [x,y,r], not bitmaps) into its own terrain, copies chars/shells, returns only NEW events
  (none on the first snapshot, so late joiners don't replay history). `update(dt)` smooths positions (snap if >120 px away) and flies shells between snapshots (visual only).
  Match and MatchView expose the same fields (terrain, chars, projectiles, wind, phase, turn, timeLeft, winnerId, currentId, current) so the renderer reads either.
- `index.ts` — host: `ArtilleryState = {v:7, seed, stage:"lobby"|"play", lobby:[hostPlayerIds], match: MatchSnapshot|null}`.
  Actions: `JOIN{id?}`, `START`, `RESTART` (after match over), `INPUT{left,right,angleUp,angleDown,powerUp,powerDown,fine}`, `JUMP`, `AIM{x,y}` (mouse aim, world coords), `FIRE`, `PASS`.
  Host steps the Match at fixed 60 Hz (setInterval, real-time accumulator, max 0.25 s catch-up) and publishes ~20 Hz (`CONFIG.match.snapshotHz`); timer cleared in `dispose()`.
  Only the owner of the ACTIVE character is obeyed; the Match re-validates the turn. Seed chosen on host per match.
- UI: `ui/Artillery.tsx` (lobby: JOIN re-sent every 3 s, Start button, "Hot-seat practice" button = local sandbox), `ui/Battlefield.tsx` (props `mode:"local"|"net"`: local = a real `Match`
  with 4 hot-seat characters, R = new match; net = `MatchView` + intents; same controls code for both), `ui/hostBridge.ts` (the ONLY file with guessed host API names: `sendAction`, `useSelfId`).
- Renderer: health bars, gravestones, floating damage numbers, scoreboard (top-left), turn banner + countdown (top-centre, red <=5 s), "Resolving…/Next turn…", game-over overlay with winner. Move/aim HUD + FIRE only for the local controller.
  Debug overlay moved to top-right. Controls: Enter = pass the turn; Tab (sandbox turn skip) is gone — the turn manager owns turns. R = rematch/new match once over.
- Config: `CONFIG.match.{startHealth 100, maxDamage 60, turnSeconds 30, settleHold 0.5, resolveTimeout 10, turnGap 1, botThinkSeconds 1.2, soloBots 1, eventLog 24, snapshotHz 20}`.
- Removed: the sandbox respawn-after-drowning (a drowned character is dead now).

## Implemented features (Phase 10)
- **Fall damage** (simulation, host-authoritative): `stepCharacter` records the hardest landing speed in `Character.landSpeed` (both landing paths: `moveY` and the grounded pre-check). `fallDamage(speed)` = 0 up to `CONFIG.character.fallSafeSpeed` (560 px/s: normal jumps and ~110 px drops are free), then `ceil((speed - safe) * fallDamagePerSpeed 0.12)`, min 1, capped at `maxFallDamage` 50. `Match.step` converts it once per landing into a `damage` event with `cause: "fall"` (no `by`) and kills with cause `"fall"` when hp hits 0 ("X fell to their death!"). Dead / drowned characters just clear the record. Floating number is orange for falls. Snapshot format unchanged (`landSpeed` is host-only); `v` still 7.
- **`core/fx.ts`** `Fx` (pure TS, own seeded rng, NEVER feeds the simulation; the host never creates one, each client does): `explosion(x,y,crater,blast)` debris (terrain-coloured chunks, gravity, spin) + smoke + sparks + screen-shake trauma; `hit(x,y,amount)` red sparks + small trauma; `splash(x,y)` water droplets; `trail(x,y,dt)` shell smoke at a fixed rate; `update(dt)`; `shake(t)` screen-space offset = trauma^2 * `shakeMax`; cap `maxParticles` 600 (oldest dropped). Tunables: `CONFIG.fx`.
- Renderer: `RenderState.fx?` (optional); `render()` shifts the world layer by the shake offset (background stays still) and draws particles under shells/impacts (`drawParticles`). `ui/Battlefield.tsx` owns one `Fx`, feeds it from the same match events as the impact rings (explosion / splash / damage), updates it per frame, adds shell trail smoke, clears it on rematch.

## Implemented features (Phase 9)
- `core/ai.ts` (pure TS, no host imports): `planShot(world, me, level, rng) -> AiPlan | null`, `simulateShot`, `scoreImpact`, `AiLevel = easy|normal|hard`.
  The AI plays by the human rules: it only reads terrain/characters/wind and acts through `Match.select / aimPoint / fire / pass`.
  `simulateShot` dry-runs the REAL flight (`fire()` on a throw-away clone of the shooter + `stepProjectile`, which never mutates terrain or characters), so predictions are exact for every weapon incl. the bouncing grenade and direct hits.
  Search per usable weapon: both facings x angle 5..85 step 10 x power 15..100 step 10 (coarse), then the best `refineTop` (4) cells are refined in 3 halving passes. Value = damage dealt (capped at target hp, `killBonus`) - self damage (x `selfWeight`, + `suicidePenalty` if it would kill itself) + a small `shaping` pull towards enemies (gives the coarse search a gradient). Limited-ammo weapons (heavy, grenade) are scored x `ammoThrift` 0.85.
  Plan time ~60-80 ms worst case (4 characters, all weapons).
- Difficulty (`CONFIG.ai.levels`): easy = angle error 7 deg / power error 9 %, ignores self-damage mostly, only shell+mini, picks among its top 4 ideas; normal = 2.5 deg / 4 %, all weapons, top 2; hard = 0.6 deg / 1.2 %, all weapons, self-damage x1.5, always the best idea. Error = gaussian noise on the final dialled angle/power.
- If no shot has value > `CONFIG.ai.minValue` (e.g. every shot would hurt the bot more than enemies) it passes (`pass` event reason `"bot"`).
- `Match` integration: `MatchPlayer.level?` (default `CONFIG.ai.defaultLevel` = normal); `owner: null` now means AI. `runBot()` in the turn phase: at `thinkSeconds/2` (0.8 s) it plans, selects the weapon and aims (visible to players), at `thinkSeconds` (1.6 s) it fires. RNG is `mulberry32(seed*7919 + turn*104729 + 1)` so AI matches replay identically. Host-only; clients still just mirror snapshots (no new net actions, snapshot format unchanged, `v` still 7).
- Host `index.ts`: solo start adds `CONFIG.match.soloBots` AI players named "AI". UI strings updated (lobby hint, pass banner). `CONFIG.match.botThinkSeconds` is now unused (kept so old configs compile).

## Implemented features (Phase 8)
- `core/weapons.ts`: `WeaponId = shell|heavy|mini|grenade`, `WEAPONS[id]` (`name, ammo (-1 = unlimited), speedScale, windInfluence, lifetime, explosion: ExplosionParams, maxDamage, radius, color, bounce?`),
  `WEAPON_ORDER`, `isWeaponId`, `startingAmmo()`, `selectWeapon(c, id)` (only while `canAct`, never an empty weapon), `nextWeapon(c)`. Numbers live in `CONFIG.weapons` (shell keeps the old `projectile/explosion/match` values, so Phase 4-7 behaviour is unchanged).
  | weapon | ammo | speed | wind | crater | blast | max dmg | notes |
  | Shell | inf | 1.0 | 1.0 | 45 | 100 | 60 | default |
  | Heavy | 2 | 0.9 | 1.2 | 80 | 150 | 90 | big crater |
  | Mini | inf | 1.15 | 0.6 | 22 | 55 | 30 | small, fast, wind-resistant |
  | Grenade | 3 | 0.8 | 0.3 | 55 | 120 | 70 | bounces, 3 s fuse |
- `Character.weapon` / `Character.ammo` persist between turns (ammo is never refilled in a match). `fire()` consumes ammo, refuses (WITHOUT spending the turn) if the weapon is empty, `FireEvent.weapon`.
  `launchVelocity` = power * maxSpeed * `speedScale`. `stepBall` / `simulateTrajectory` take an optional wind-influence arg, so the preview is exact per weapon for non-bouncing weapons.
- Grenade (`WEAPONS.grenade.bounce = {restitution .55, fuse 3, restSpeed 25}`): `stepProjectile` bounces off terrain instead of ending. Normal = away from solid pixels in a 7x7 box (deterministic); the shell is put back on the last free sample,
  normal speed * restitution, tangential * 0.8, stops below `restSpeed`. It explodes when the fuse runs out (`ImpactKind "fuse"`, `impactExplodes` includes it) or on touching a character (shooter grace as before); water / out end it as usual.
  It is never left inside terrain (tested). Preview for a grenade shows the flight to the FIRST contact only.
- `Match.select(id, w)`, per-weapon explosion params + damage in `Match.step`; snapshot carries `weapon` + `ammo` per character and `weapon` per shell; `MatchView` mirrors them. Net action `SELECT{w}` (validated by `isWeaponId`).
- UI: weapon bar (bottom centre, only for the local controller; keys 1-4, Tab = next weapon with ammo, or click a slot), per-weapon shell colour/size, blinking fuse light on grenades (faster as it burns).

## File structure
```
artillery/
  index.ts                 GameModule + GameNet (host-authoritative; seed only for now)
  config.ts                CONFIG (world, terrain, camera tunables)
  core/rng.ts              mulberry32, value noise, lerp/smoothstep
  core/terrain.ts          Terrain mask, generation, toRGBA
  core/camera.ts           Camera
  core/renderer.ts         TerrainLayer, Background, render(), drawCharacters
  core/character.ts        Character, stepCharacter, spawnCharacters, beginTurn/endTurn (Phase 2-4)
  core/aim.ts              aiming, power, fire(), FireEvent (Phase 4)
  core/ballistics.ts       stepBall (gravity+wind), marchHit, simulateTrajectory (Phase 4; wind added Phase 5)
  core/wind.ts             windForTurn, windAccel (Phase 5)
  core/explosion.ts        explode, explodeImpact, ExplosionParams (Phase 6)
  core/projectile.ts       Projectile, stepProjectile, pointHitsCharacter, Impact (Phase 5)
  core/weapons.ts          WEAPONS table, ammo, selectWeapon (Phase 8)
  core/match.ts            Match turn manager, damage, win, snapshot (Phase 7; AI driver runBot Phase 9)
  core/fx.ts               Cosmetic particles + screen shake (Phase 10)
  core/ai.ts               AI planner: exact dry-run shot search, difficulty levels (Phase 9)
  core/view.ts             MatchView client mirror of snapshots (Phase 7)
  ui/Battlefield.tsx       Host-independent canvas view (props: seed)
  ui/Artillery.tsx         Host-bound screen (lobby / net match / hot-seat practice + Leave)
  ui/hostBridge.ts         sendAction + useSelfId (guessed host API names; Phase 7)
  tests/core.check.ts      5 unit checks (terrain/camera)
  tests/character.check.ts 11 unit checks (character physics, fuzz, determinism)
  tests/movement.check.ts  13 unit checks (allowance + exploit cases, fuzz)
  tests/aim.check.ts       13 unit checks (aim, power, fire gating, mouse aim, trajectory)
  tests/projectile.check.ts 13 unit checks (wind, projectile, hits, fuzz)
  tests/explosion.check.ts 18 unit checks (carve, partial render == full render, knockback, settling, fuzz)
  tests/weapons.check.ts   12 unit checks (table, select, ammo, speed, preview==flight, wind, crater/damage, grenade bounce/fuse/fuzz, match+view)
  tests/realism.check.ts   10 unit checks (fall damage thresholds/scaling/kill/determinism, fx spawn/expiry/cap/shake/determinism)
  tests/ai.check.ts        13 unit checks (purity, determinism, aim-point round trip, hit rate, difficulty, weapon limits, AI-only matches finish + replay, speed)
  tests/match.check.ts     22 unit checks (turns, timer, settle wait, damage, death, drowning, win/draw, leave, snapshot==host, fuzz)
  tests/render-preview.ts  headless PNG render of terrain (dev helper)
  DEVELOPMENT_PROGRESS.md
```

## Important technical decisions
- Out-of-bounds: left/right/top = air (fall into water); below bottom = solid.
- Water line y=910 is only visual now; drowning/hazard damage comes in Phase 7.
- Terrain render rebuilds whole offscreen canvas on `version` change. Phase 6 should switch to partial/dirty-rect updates.
- Seed is chosen on host only; clients never roll their own (prevents desync).
- Placeholder action `{t:"NOOP"}` exists only because `GameNet` requires `isAction`.

## Testing done (Phase 10)
- 131/131 tests pass (10 new in realism.check.ts; all 121 earlier ones unchanged and green). Strict `tsc` (with dom lib) clean on config + core incl. renderer.
- NOT run: particles / shake / smoke are NOT looked at in a real browser (draw code type-checks; fx logic is unit-tested). `ui/Battlefield.tsx` edits are not compiled (host stubs only).

## Testing done (Phase 9)
- 121/121 tests pass (`npx tsx --test artillery/tests/*.check.ts`; 13 new in ai.check.ts, the old solo-bot test in match.check.ts was rewritten for the AI, the other 107 untouched). Strict `tsc` clean on config + core.
- Hard AI damages an enemy on >= 75 % of 12 random maps on its first shot; hard > easy in total predicted damage; 6 seeds of 3-AI matches all finish (no stalls); identical replays; worst plan 58-80 ms.
- NOT run: in a browser or over a real network (the AI runs inside the host's Match; clients see ordinary snapshots).

## Testing done (Phase 8)
- 108/108 tests pass (`npx tsx --test artillery/tests/*.check.ts`; 12 new in weapons.check.ts, all 96 earlier ones unchanged and green). Strict `tsc` clean on config + core; index/ui type-check against host STUBS only.
- Fuzz: 200 random grenade throws on 10 seeds always end as fuse/water/out and are never inside terrain. Headless Chromium render of the weapon bar + grenade looked right; input handling (keys/click) NOT run in a browser.
## Testing done (Phase 7)
- 96/96 tests pass (`npx tsx --test artillery/tests/*.check.ts`). New (match.check.ts, 22): start state; commands only for the active char/turn; inactive chars can't move even with queued input;
  fire locks input and waits for shell + settle before the next turn; next turn waits for a sliding character; resolveTimeout; turn timer pass + new wind; manual pass; order skips dead;
  damage monotonic with distance, >=1 inside radius, 0 outside; real end-to-end shot (found by brute force over angle/power) damages, logs crater, advances turn; lethal shot -> death event, winner,
  gravestone not targetable/pushed; drowning kills (and ends an active char's turn); draw; solo bot passes; leaving forfeits (and a leaving ACTIVE char doesn't stall); blast doesn't touch another char's allowance;
  **snapshot -> JSON -> MatchView gives byte-identical terrain mask + identical char state**; events delivered once / none replayed to late joiners; smoothing converges; determinism; 12-seed fuzz (always progresses, state finite).
- Strict `tsc` clean on config + all core. `index.ts` + all `ui/*` type-check ONLY against hand-written stubs of the host (`multiplayer/*`, `stores/app`, `types/game`, react), not the real host types.
- Real Chromium (Playwright) smoke render of the new HUD (scoreboard, turn banner, hp bars, gravestone, damage number, explosion) looked correct. Battlefield/Artillery (input, net) were NOT run in a browser.
## Testing done (Phase 6)
- 74/74 tests pass (`npx tsx --test artillery/tests/*.check.ts`). New (explosion.check.ts): carve removes exactly the disc and nothing else,
  no-op carves don't bump version, edge clipping, bottom stays solid; `toRGBARegion` == slice of `toRGBA` on 4 rects; **patching only dirty rects
  == full re-render after 30 random craters on 5 seeds (edges + stacked)**; dirtyLog versions; push direction/falloff/radius; centre blast goes up;
  knockback never touches `moveLeft` (3 cases); slide-and-rest with friction; wall stops the push without embedding; crater drops the occupant;
  destroyed platform drops its occupant; island-edge fling; `impactExplodes`; determinism; the ledge/wall jitter regression; 20-seed fuzz
  (6 blasts each: finite, never buried, always settled).
- Strict `tsc` clean on config + all core + both new test files. `ui/Battlefield.tsx` parses only (not type-checked or run).
- Headless render of 5 craters via dirty-rect patching on seed 42 looked correct (grass rim on the new edge, no seams, ground below re-shaded).
## Testing done (Phase 5)
- 55/55 tests pass (`npx tsx --test artillery/tests/*.check.ts`). New: wind determinism/range/quantisation/both directions/calm turns;
  stepBall wind only affects vx; wind shifts landing the right way and monotonically; **real flight ends exactly (1e-9) where the preview ends
  on 15 seeds x 10 random shots with random wind**; shell matches preview point-for-point; character hit before terrain behind it; hit-box edges;
  no tunnelling at max speed across the whole body height; shooter immunity at the muzzle + self-hit on return; submerged ignored;
  water / out / timeout endings and dead-shell no-op; 20-seed fuzz (finite impacts, within lifetime, trail capped).
- Strict `tsc` clean on config + all core + the new test. `ui/Battlefield.tsx` parses (esbuild) but is NOT type-checked/run (host types missing).
- Headless shot on seed 42 (wind 0, 40 deg, 70%) travels and hits a character at x~1397 after 1.13 s, as expected.
## Testing done (Phase 4 additions)
- 42/42 tests pass (`npx tsx --test artillery/tests/*.check.ts`). Aim tests: relative/world angle + mirroring, 0-180 / 0-100 clamps,
  Shift fine control, launch velocity in both facings, muzzle position, one-shot-per-turn + lock + persistence, nothing works outside
  a turn (fire/aim/mouse/move/jump), min power, mouse aim (facing, clamp, power), analytic parabola (landing + apex), first-solid-pixel
  impact, no tunnelling through a 3 px wall at max speed, out-of-bounds/timeout ends, preview step == `stepBall`, preview == fired shot.
- Strict `tsc` clean on config + core (it caught one literal-type slip in the new renderer code, fixed). UI files parse only.
- Headless render of preview arcs on seed 42 looked correct (arcs stop on the platform/hill surfaces).
## Testing done (Phase 3)
- 29/29 tests pass (`npx tsx --test artillery/tests/*.check.ts`). Movement tests: exact 80 px stop, turning-around no refund,
  partial moves, left/right oscillation, repeated jumping, air drift charged, falling free, wall-blocked free, slope = horizontal
  only, beginTurn/endTurn/respawn/new-character, per-character override, facing at 0 left, 20-seed fuzz over many turns.
- Phase 2 physics tests now set `moveLeft = Infinity` in their helper (they test physics, not the allowance).
- Strict `tsc` clean on core; UI/index files only syntax-checked (parse OK), not type-checked or run.
## Testing done (Phase 2)
- 16/16 tests total pass. Character tests: landing, walk speed/facing, wall vs small step, 45deg up/down slopes, jump height =
  v^2/2g, no double jump, reduced air control, head bump, falling when ground removed, unstick, drowning at island edge,
  fuzz (20 seeds x 4 chars x 25 s random input: no NaN, never buried), determinism.
- Strict `tsc` clean on config + core. Headless render confirms feet sit flush on terrain.
## Testing done (Phase 1)
- 5/5 core tests pass (determinism, 50 seeds playable land + water edges, isSolid bounds, RGBA==mask, camera invariants).
- Strict `tsc` clean on `config.ts` + `core/*.ts`.
- Visual check of headless terrain render (seed 42).

## Known issues / NOT verified
- Phase 10: fall damage uses landing SPEED, so being blasted high and landing hard also hurts (on top of the blast damage). The AI does not account for fall damage (its own or its targets'). Effects are purely visual: no sound, no scorch marks on terrain, no ragdoll/death animation, no character art/animation yet (placeholder blobs). Shake is applied to the world layer only (HUD stays steady). Particle counts/colours are untuned; low-end devices may want a lower `CONFIG.fx.maxParticles`.
- Not done (ideas for later): disconnected terrain chunks collapsing, AI walking/jumping, lobby difficulty picker, teams, spectators, sound (Phase 11+), maps (Phase 11), network impact events (Phase 12).
- Phase 9: the AI never walks or jumps (it always shoots from where it stands), so it can't escape a bad spot or flank. It plans one turn only (no look-ahead / terrain-digging strategy), ignores that a blast could knock an enemy into the water, and its predictions assume enemies stay put (true during a shot; knockback is not modelled). Free-for-all: it targets whoever its best shot hurts most, including other AIs.
- Phase 9: no difficulty picker in the lobby UI (all AIs use `CONFIG.ai.defaultLevel`); adding one needs a lobby action + state field. Bots are only added in solo (host starts with < 2 humans); hot-seat practice has no bots.
- Phase 9: AI aim timing (`thinkSeconds`) and error numbers are untuned by feel; tune in `CONFIG.ai`.
- Phase 8: grenade bounce is simple (one normal estimate per contact, no rolling): it can settle in narrow crater slits or jitter in place until the fuse; numbers (`CONFIG.weapons`) are untuned. A grenade lying on a character's head explodes on contact.
- Phase 8: weapons are per character, not per team; no pickups/crates; ammo not shown to other players' HUD except via the (local controller's) bar. Weapon can be changed any time before firing, movement doesn't lock it.
- **HOST API ASSUMPTIONS (Phase 7, must be verified first):** (1) `onAction`/`onPlayerLeave` receive the sender/leaver id as a string argument (found by type, order-agnostic); (2) clients can send an action via a function named
  one of `sendAction|sendGameAction|send|act|action|dispatch` exported by `multiplayer/party` (`ui/hostBridge.ts`); (3) `useApp` exposes this player's id as `selfId|myId|playerId|peerId|me.id`, equal to the id the host sees;
  (4) the host's own client can send actions to its own `onAction`; (5) `GameNet.createHost` `ctx.publish()` is cheap enough to call at 20 Hz (state() is rebuilt each call; craters list grows but stays small).
  If any is wrong: JOIN never lands / nobody "controls" the active character (shows as spectator) — see `console.error` from hostBridge. Fix in `index.ts` `parse()` and `ui/hostBridge.ts` only.
- Phase 7 networking is untested over a real connection. Input latency = round trip + up to 50 ms snapshot interval (no client-side prediction yet; mouse aim feels laggy on slow links).
- Players are not named from the host (characters keep colour names Red/Blue/...); no spectators (joining mid-match = ignored; the UI would render as a spectator once snapshots arrive).
- No fall damage, no per-turn HP regen, no teams (free-for-all, one character per player). Turn order is lobby order.
- Idle bot only passes. A solo player can't lose except by drowning/self-damage.
- Shell in flight extrapolated on clients with `stepBall` (no collision) can visibly poke into terrain for a frame before the next snapshot.
- Dead characters can still block nothing and be walked through, but a shell still hits terrain under them; gravestone slides down craters like a living body.
- `Tab` skipping turns was removed with the sandbox; hot-seat practice uses the real turn manager (Enter = pass).
- (Earlier phases' known issues below still apply where not superseded.)
- Phase 6 visuals (fireball, shockwave, camera hold, `putImageData` patching in a real browser) are untested in a browser; the patching logic
  itself is tested on raw RGBA. No screen shake, no debris, no sound (Phase 11+).
- Craters are perfect circles; deep stacked craters can leave thin pillars and 1-px slivers of ground that floating-point fall through fine
  but may look odd. No "floating island cleanup" (disconnected chunks of ground stay put, like Worms).
- Terrain in the bottom 90 px (below the water) can be carved out; the world floor below the map is still solid so nothing falls out.
- The preview line ignores craters-to-be and characters (as before); it only reflects the CURRENT terrain.
- Only `terrain`/`character` impacts explode; a shell hitting terrain below the water line counts as `water` (splash, no crater).
- Knockback is computed from the body CENTRE distance, so a blast right under your feet pushes you less than one beside you at the same distance
  from your feet; tune `blastRadius`/`lift`. Characters are pushed even by their own shots (shooter included) — intentional.
- Clients must run `explode` in the same order with the same inputs to stay identical; Phase 12 should send impact events (or run the sim from
  the same FireEvent) rather than terrain bitmaps.
- Phase 5 UI (projectile drawing, impact rings, wind gauge, camera follow, banner text) is untested in a real browser. The wind gauge sits at
  top-right under the host's Leave button (y=48) and may overlap host chrome. Wind HUD does not yet scale for narrow screens.
- Preview still ignores characters (shows terrain impact only); the real shell can hit a character earlier than the marker. Intentional for now.
- Tab during a shell's flight starts the next turn while the old shell keeps flying under the NEW wind (sandbox only; Phase 7 will wait for resolution).
- Wind stronger than ~60% with low power can push shells backwards noticeably; tune `CONFIG.wind.maxAccel` after you try it.
- Phase 4 UI (key/mouse handling, FIRE button hit-test, HUD layout, right-click aiming) is untested in a real browser. On narrow
  screens the bottom HUDs (aim / move / fire) can overlap.
- Right-mouse aiming may behave differently on touch devices (no touch aiming yet; FIRE button is clickable though).
- Preview shows the full path; Phase 5 adds wind (and must update the preview) and Phase 8 weapon-specific behaviour (grenade bounce etc).
- Preview ignores characters (only terrain stops it); character hits arrive with Phase 5/7.
- Fixed-step Euler means the preview differs from the continuous parabola by a few px (expected; test bounds it to 15 px).
- Phase 3 HUD/bar rendering and Tab turn-switch are untested in a real browser (logic itself is unit-tested).
- Sandbox Tab lets you refill a character's allowance by cycling back to them; that's the "next turn" rule, not a bug, but
  real turns arrive in Phase 7.
- Allowance is measured in horizontal px of actual displacement; very low frame-rate is unaffected (fixed 60 Hz sim).
- Phase 2 UI wiring (keyboard, camera follow, fixed-step loop in `Battlefield.tsx`) is untested in a real browser.
- Sandbox characters are all local and not synced over the network; networked movement is Phase 7/12 (host-authoritative).
- Slopes steeper than ~45deg block uphill walking by design; collision sampling is every 2 px (1 px spikes could be missed).
- Feet hover up to ~4 px on the downhill side of steep slopes (feet box is 9 px wide).
- Character art is a placeholder blob; no hurt/aim/shoot/death animations yet.
- `index.ts`, `ui/Artillery.tsx`, `ui/Battlefield.tsx` were NOT compiled or run: the host app (`multiplayer/*`, `stores/app`,
  `types/game`) was not in the template zip. Canvas/UI behaviour is untested in a real browser.
- `category: "Party"` copied from template; may need a different value if the host's type is a union.
- Module is not registered in the host's registry (template says new games must be added there manually).
- Container height is `100vh`; adjust if the host has a header.
- Terrain is fairly gentle; tune `CONFIG.terrain` later (Phase 11 maps).

## Remaining tasks
Phases 11–13 per master prompt.

## Exact next steps
1. User runs it in the host app and reports: compile errors, whether the lobby JOIN/START works, whether the active player can control (see "HOST API ASSUMPTIONS"), and feel (turn timer, damage numbers: `CONFIG.match`, `CONFIG.explosion`).
   Quick no-host check: lobby -> "Hot-seat practice" (all 4 characters on one screen; Enter passes).
2. Try the AI: lobby -> Start alone. Report whether it feels fair per level (`CONFIG.ai.levels`), and whether it is quick enough in your browser.
3. On approval: PHASE 11 — per the master prompt (notes mention maps and sound).

## Continuing in a fresh conversation
Upload the `artillery/` folder (or zip) + this file and say: "Inspect the project and DEVELOPMENT_PROGRESS.md, then do PHASE 2 only."
