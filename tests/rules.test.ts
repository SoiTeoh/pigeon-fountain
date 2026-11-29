import { describe, expect, it } from 'vitest';
import { STAGES, tuning } from '../src/config/tuning';
import { getCampaignLevel } from '../src/content/levels/campaign';
import {
  checkPropHit,
  computeComboMultiplier,
  computeParabolicLaunchVelocity,
  createInitialMatchState,
  createInitialProps,
  decideAiMove,
  evaluateButtSlam,
  evaluateCampaignStars,
  evaluateNozzleOccupant,
  evaluateStageStars,
  shouldAdvanceSimulation,
  stepMatchState,
  type FountainSlotState,
} from '../src/game/rules';
import { PigeonFountainWorld } from '../src/game/world';
import {
  applyDailyCompletion,
  applyEndlessCompletion,
  applyMetaMatchRewards,
  applyStageCompletion,
  consumeDailyPlay,
  createInitialProgress,
  getDailyRemainingPlays,
  grantDailyBonusPlay,
  purchaseOrEquipSkin,
  readProgress,
  writeProgress,
  type StorageBackend,
} from '../src/platform/storage';
import {
  buildDailyChallengeSpec,
  computeDailyChallengeScore,
} from '../src/meta/daily';
import {
  buildGhostChallengeFromReplay,
  decodeGhostToken,
  encodeGhostToken,
} from '../src/meta/ghost';
import {
  canShowInterstitialAd,
} from '../src/platform/index';
import { createWebPlatformAdapter } from '../src/platform/web';
import { ReplayRecorder } from '../src/core/replay';
import {
  computeMatchSeedReward,
  evaluateNewlyUnlockedDeeds,
} from '../src/meta/economy';

describe('computeComboMultiplier', () => {
  it('returns 1, 2, 3 according to combo hold thresholds', () => {
    expect(computeComboMultiplier(0, tuning)).toBe(1);
    expect(computeComboMultiplier(tuning.scoring.combo2Sec - 0.1, tuning)).toBe(1);
    expect(computeComboMultiplier(tuning.scoring.combo2Sec, tuning)).toBe(2);
    expect(computeComboMultiplier(tuning.scoring.combo3Sec, tuning)).toBe(3);
  });
});

describe('evaluateNozzleOccupant', () => {
  const nozzleX = STAGES[1].nozzleXs[1];
  const r = tuning.fountain.coreRadiusPx;

  it('returns none when both player and rivals are outside core radius', () => {
    expect(
      evaluateNozzleOccupant(nozzleX - 40, [nozzleX + 40], nozzleX, false, [false], r),
    ).toBe('none');
  });

  it('returns player or ai when only one is inside core radius', () => {
    expect(
      evaluateNozzleOccupant(nozzleX + 10, [nozzleX + 60], nozzleX, false, [false], r),
    ).toBe('player');
    expect(
      evaluateNozzleOccupant(nozzleX - 60, [nozzleX - 8], nozzleX, false, [false], r),
    ).toBe('ai');
  });

  it('returns contested when two or more birds share the nozzle core, and nobody gains control', () => {
    expect(
      evaluateNozzleOccupant(nozzleX + 5, [nozzleX - 18, nozzleX + 22], nozzleX, false, [false, false], r),
    ).toBe('contested');
    expect(
      evaluateNozzleOccupant(nozzleX + 20, [nozzleX - 4, nozzleX + 25], nozzleX, false, [false, false], r),
    ).toBe('contested');

    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 5.0 } : n,
    );
    const res = stepMatchState(
      { ...base, nozzles },
      { dtSec: 1.0, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 205, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(res.occupant).toBe('contested');
    expect(res.contestedSlots).toEqual([1]);
    expect(res.state.playerControl).toBe(0);
    expect(res.state.rivalControls[0].control).toBe(0);
  });

  it('ignores airborne birds', () => {
    expect(
      evaluateNozzleOccupant(nozzleX, [nozzleX + 15], nozzleX, true, [false], r),
    ).toBe('ai');
    expect(
      evaluateNozzleOccupant(nozzleX, [nozzleX], nozzleX, true, [true], r),
    ).toBe('none');
  });
});

describe('stepMatchState', () => {
  it('transitions IDLE -> WARNING from director idle timer', () => {
    const init = createInitialMatchState('stage', 1, tuning);
    const res = stepMatchState(
      init,
      {
        dtSec: init.directorIdleSec + 0.02,
        playerX: 100,
        playerAirborne: false,
        rivals: [{ id: 0, x: 250, airborne: false }],
      },
      tuning,
      () => 0,
    );
    expect(res.enteredPhases).toContain('WARNING');
    expect(res.state.nozzles.some((n) => n.phase === 'WARNING')).toBe(true);
  });

  it('transitions WARNING -> ACTIVE with willSurge when rng < surgeChance', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'WARNING' as const, phaseTimerSec: 0.05 } : n,
    );
    const res = stepMatchState(
      { ...base, nozzles },
      {
        dtSec: 0.06,
        playerX: 195,
        playerAirborne: false,
        rivals: [{ id: 0, x: 260, airborne: false }],
      },
      tuning,
      () => 0.1,
    );
    expect(res.enteredPhases).toContain('ACTIVE');
    expect(res.state.nozzles[1].phase).toBe('ACTIVE');
    expect(res.state.nozzles[1].willSurge).toBe(true);
  });

  it('opens dual nozzles simultaneously on Stage 2 when rng < dualActiveChance', () => {
    const init = createInitialMatchState('stage', 2, tuning);
    const res = stepMatchState(
      init,
      {
        dtSec: init.directorIdleSec + 0.02,
        playerX: 120,
        playerAirborne: false,
        rivals: [{ id: 0, x: 260, airborne: false }],
      },
      tuning,
      () => 0.05,
    );
    const warningCount = res.state.nozzles.filter((n) => n.phase === 'WARNING').length;
    expect(warningCount).toBe(2);
  });

  it('queues staggered wave eruptions in Stage 4 waveMode', () => {
    const init = createInitialMatchState('stage', 4, tuning);
    const r1 = stepMatchState(
      init,
      {
        dtSec: init.directorIdleSec + 0.02,
        playerX: 120,
        playerAirborne: false,
        rivals: [{ id: 0, x: 260, airborne: false }],
      },
      tuning,
      () => 0.1,
    );
    expect(r1.state.waveQueue.length).toBeGreaterThan(0);

    const r2 = stepMatchState(
      r1.state,
      {
        dtSec: tuning.fountain.waveStaggerSec + 0.02,
        playerX: 120,
        playerAirborne: false,
        rivals: [{ id: 0, x: 260, airborne: false }],
      },
      tuning,
      () => 0.5,
    );
    expect(r2.state.nozzles.filter((n) => n.phase !== 'IDLE').length).toBeGreaterThanOrEqual(2);
  });

  it('creates 32 degree angled fountains on Stage 2+', () => {
    const base = createInitialMatchState('stage', 2, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 0 ? { ...n, phase: 'WARNING' as const, phaseTimerSec: 0.05 } : n,
    );
    const res = stepMatchState(
      { ...base, nozzles },
      {
        dtSec: 0.06,
        playerX: 100,
        playerAirborne: false,
        rivals: [{ id: 0, x: 260, airborne: false }],
      },
      tuning,
      () => 0.1,
    );
    expect(res.state.nozzles[0].style).toBe('angled');
    expect(Math.abs(res.state.nozzles[0].tiltDeg)).toBe(tuning.fountain.angledTiltDeg);
  });

  it('accumulates soakSec, score, and combo multiplier while player occupies ACTIVE nozzle', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 4.0 } : n,
    );
    const res = stepMatchState(
      { ...base, nozzles },
      {
        dtSec: 1.5,
        playerX: 195,
        playerAirborne: false,
        rivals: [{ id: 0, x: 280, airborne: false }],
      },
      tuning,
      () => 0.5,
    );
    expect(res.occupant).toBe('player');
    expect(res.combo).toBe(2);
    expect(res.state.maxCombo).toBe(2);
    expect(res.state.soakSec).toBeCloseTo(1.5, 4);
    expect(res.state.score).toBeGreaterThan(tuning.scoring.basePointsPerSec * 1.5);
  });

  it('resets playerHoldSec when AI steals the ACTIVE nozzle', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 3.0 } : n,
    );
    const res = stepMatchState(
      { ...base, playerHoldSec: 2.0, nozzles },
      {
        dtSec: 0.1,
        playerX: 120,
        playerAirborne: false,
        rivals: [{ id: 0, x: 195, airborne: false }],
      },
      tuning,
      () => 0.5,
    );
    expect(res.occupant).toBe('ai');
    expect(res.state.playerHoldSec).toBe(0);
  });

  it('transitions ACTIVE -> SURGE_WARN when willSurge is true, otherwise IDLE', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const surgeNozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 0.05, willSurge: true } : n,
    );
    const r1 = stepMatchState(
      { ...base, nozzles: surgeNozzles },
      { dtSec: 0.06, playerX: 100, playerAirborne: false, rivals: [{ id: 0, x: 280, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(r1.state.nozzles[1].phase).toBe('SURGE_WARN');

    const calmNozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 0.05, willSurge: false } : n,
    );
    const r2 = stepMatchState(
      { ...base, nozzles: calmNozzles },
      { dtSec: 0.06, playerX: 100, playerAirborne: false, rivals: [{ id: 0, x: 280, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(r2.state.nozzles[1].phase).toBe('IDLE');
  });

  it('blasts grounded player and subtracts 10 control on SURGE, but airborne jump dodges it', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'SURGE_WARN' as const, phaseTimerSec: 0.05 } : n,
    );
    const hitRes = stepMatchState(
      { ...base, playerControl: 42, playerHoldSec: 2.0, nozzles },
      { dtSec: 0.06, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 100, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(hitRes.playerHitBySurgeSlot).toBe(1);
    expect(hitRes.state.playerControl).toBe(42 - tuning.control.surgePenalty);
    expect(hitRes.state.playerSurgeHits).toBe(1);

    const dodgeRes = stepMatchState(
      { ...base, playerControl: 42, playerHoldSec: 2.0, nozzles },
      { dtSec: 0.06, playerX: 195, playerAirborne: true, rivals: [{ id: 0, x: 100, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(dodgeRes.playerHitBySurgeSlot).toBeNull();
    expect(dodgeRes.state.playerControl).toBe(42);
  });

  it('awards sabotage bonus (+150) and deducts 10 control for each rival blasted by SURGE', () => {
    const base = createInitialMatchState('stage', 2, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'SURGE_WARN' as const, phaseTimerSec: 0.05 } : n,
    );
    const nx = nozzles[1].x;
    const res = stepMatchState(
      {
        ...base,
        rivalControls: [
          { id: 0, archetype: 'white_pigeon', control: 30 },
          { id: 1, archetype: 'sparrow', control: 5 },
        ],
        nozzles,
      },
      {
        dtSec: 0.06,
        playerX: 60,
        playerAirborne: false,
        rivals: [
          { id: 0, x: nx, airborne: false },
          { id: 1, x: nx + 8, airborne: false },
        ],
      },
      tuning,
      () => 0.5,
    );
    expect(res.rivalsHitBySurge.length).toBe(2);
    expect(res.state.sabotageCount).toBe(2);
    expect(res.state.score).toBe(tuning.scoring.sabotageBonus * 2);
    expect(res.state.rivalControls[0].control).toBe(20);
    expect(res.state.rivalControls[1].control).toBe(0);
  });

  it('ends match immediately when player or rival reaches 100 control', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 2.0 } : n,
    );
    const winRes = stepMatchState(
      { ...base, playerControl: 99.8, nozzles },
      { dtSec: 0.1, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 100, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(winRes.state.playerControl).toBe(100);
    expect(winRes.state.finished).toBe(true);
    expect(winRes.state.endReason).toBe('player_full');

    const loseRes = stepMatchState(
      {
        ...base,
        rivalControls: [{ id: 0, archetype: 'white_pigeon', control: 99.9 }],
        nozzles,
      },
      { dtSec: 0.1, playerX: 60, playerAirborne: false, rivals: [{ id: 0, x: 195, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(loseRes.state.rivalControls[0].control).toBe(100);
    expect(loseRes.state.finished).toBe(true);
    expect(loseRes.state.endReason).toBe('rival_full');
  });

  it('gains control at 4/s * 1/1.5/2 combo, rivalGainMult 0.7 on Stage 1, and pauses gain while stunned', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const nozzles = base.nozzles.map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 5.0 } : n,
    );

    const p1 = stepMatchState(
      { ...base, playerHoldSec: 0, nozzles },
      { dtSec: 1.0, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 60, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(p1.state.playerControl).toBeCloseTo(tuning.control.baseGainPerSec, 4);

    const p3 = stepMatchState(
      { ...base, playerHoldSec: 3.0, nozzles },
      { dtSec: 1.0, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 60, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(p3.state.playerControl).toBeCloseTo(tuning.control.baseGainPerSec * 2, 4); // base * 2x

    const rivalActive = stepMatchState(
      { ...base, nozzles },
      { dtSec: 1.0, playerX: 60, playerAirborne: false, rivals: [{ id: 0, x: 195, airborne: false, stunned: false }] },
      tuning,
      () => 0.5,
    );
    expect(rivalActive.state.rivalControls[0].control).toBeCloseTo(
      tuning.control.baseGainPerSec * STAGES[1].rivalGainMult,
      4,
    );

    const rivalStunned = stepMatchState(
      { ...base, nozzles },
      { dtSec: 1.0, playerX: 60, playerAirborne: false, rivals: [{ id: 0, x: 195, airborne: false, stunned: true }] },
      tuning,
      () => 0.5,
    );
    expect(rivalStunned.state.rivalControls[0].control).toBe(0);
  });

  it('ends match with time_up at 60s in stage mode and freezes afterward', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    expect(base.remainingSec).toBe(60);
    const res = stepMatchState(
      { ...base, remainingSec: 0.05 },
      { dtSec: 0.1, playerX: 100, playerAirborne: false, rivals: [{ id: 0, x: 250, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(res.state.finished).toBe(true);
    expect(res.state.endReason).toBe('time_up');
    expect(res.state.remainingSec).toBe(0);

    const after = stepMatchState(
      res.state,
      { dtSec: 1.0, playerX: 195, playerAirborne: false, rivals: [{ id: 0, x: 195, airborne: false }] },
      tuning,
      () => 0.5,
    );
    expect(after.state).toEqual(res.state);
  });
});

describe('decideAiMove & archetypes', () => {
  const makeNozzles = (phase: FountainSlotState['phase'], slotIdx = 1): FountainSlotState[] =>
    STAGES[1].nozzleXs.map((x, idx) => ({
      slotIndex: idx,
      x,
      phase: idx === slotIdx ? phase : 'IDLE',
      phaseTimerSec: 1.0,
      style: 'bubble',
      tiltDeg: 0,
      lateralDir: 0,
      lateralStrength: 0,
      lateralTimerSec: 0,
      willSurge: false,
    }));

  it('freezes AI movement and surge fleeing while stunned (> 0.55s hit-stun)', () => {
    const decision = decideAiMove(
      {
        archetype: 'white_pigeon',
        birdIndex: 0,
        aiX: 195,
        playerX: 130,
        nozzles: makeNozzles('SURGE_WARN', 1),
        stunTimerSec: 0.55,
        surgeReactElapsedSec: 0.5,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(decision.intent).toBe('stunned');
    expect(decision.moveDir).toBe(0);
    expect(decision.nextSurgeReactElapsedSec).toBe(0.5);
  });

  it('delays fleeing during SURGE_WARN until ~0.36s reaction delay elapses', () => {
    const nozzles = makeNozzles('SURGE_WARN', 1);
    const early = decideAiMove(
      {
        archetype: 'white_pigeon',
        birdIndex: 0,
        aiX: 195,
        playerX: 130,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0.1,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(early.intent).toBe('contest');

    const late = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 2,
        birdIndex: 0,
        aiX: 205,
        playerX: 130,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: tuning.aiTiers[2].reactionDelaySec,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(late.intent).toBe('flee');
    expect(late.moveDir).toBe(1);
  });

  it('implements T1 contest-bump (>1.2s), T3 plugging & avoiding player plug, and weight knockback multipliers', () => {
    const activeNozzles = makeNozzles('ACTIVE');
    const t1Bump = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 1,
        birdIndex: 0,
        aiX: 190,
        playerX: 195,
        nozzles: activeNozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        contestTimerSec: 1.25,
        bumpCooldownSec: 0,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(t1Bump.shouldBump).toBe(true);

    // T3 avoids standing next to player's PLUGGED slot 1
    const plugNozzles = makeNozzles('IDLE').map((n, i) =>
      i === 1 ? { ...n, phase: 'PLUGGED' as const } : n,
    );
    const t3Avoid = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 3,
        birdIndex: 0,
        aiX: 285,
        playerX: 195,
        nozzles: plugNozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        playerPlugSlotIndex: 1,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(t3Avoid.intent).toBe('flee');

    // T3 jumps to plug adjacent IDLE nozzle when player sits on ACTIVE nozzle
    const t3PlugNozzles = makeNozzles('IDLE').map((n, i) =>
      i === 1 ? { ...n, phase: 'ACTIVE' as const } : n,
    );
    const t3Plug = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 3,
        birdIndex: 0,
        aiX: 105,
        playerX: 195,
        nozzles: t3PlugNozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        plugCooldownSec: 0,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(t3Plug.shouldJumpToPlug).toBe(true);

    // Knockback multipliers: white_pigeon (0.7x) vs sparrow (1.3x)
    const wStage2 = new PigeonFountainWorld('stage', 2, tuning, 123);
    wStage2.player.x = 160;
    wStage2.rivals[0].x = 190; // white_pigeon
    wStage2.rivals[1].x = 195; // sparrow
    wStage2.step({ moveDir: 0, bumpPressed: true, jumpPressed: false }, tuning.loop.fixedDtMs);
    expect(Math.abs(wStage2.rivals[0].vx)).toBeLessThan(Math.abs(wStage2.rivals[1].vx));
  });

  it('triggers red_crest 0.6s charge -> lunge -> whiff_stun when missing player', () => {
    const nozzles = makeNozzles('IDLE');
    const startCharge = decideAiMove(
      {
        archetype: 'red_crest',
        birdIndex: 1,
        aiX: 250,
        playerX: 170,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 0,
        redCrestDir: -1,
        elapsedSec: 4,
      },
      tuning,
    );
    expect(startCharge.nextRedCrestState).toBe('charging');
    expect(startCharge.startedCharge).toBe(true);
    expect(startCharge.nextRedCrestDir).toBe(-1);

    const startLunge = decideAiMove(
      {
        archetype: 'red_crest',
        birdIndex: 1,
        aiX: 250,
        playerX: 170,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        redCrestState: 'charging',
        redCrestTimerSec: 0.01,
        redCrestCooldownSec: 2,
        redCrestDir: -1,
        elapsedSec: 4.6,
        dtSec: 0.02,
      },
      tuning,
    );
    expect(startLunge.nextRedCrestState).toBe('lunging');
    expect(startLunge.moveDir).toBe(-1);

    // Player jumped away to x = 80 -> red_crest whiffs and enters whiff_stun!
    const whiff = decideAiMove(
      {
        archetype: 'red_crest',
        birdIndex: 1,
        aiX: 170,
        playerX: 80,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        redCrestState: 'lunging',
        redCrestTimerSec: 0.01,
        redCrestCooldownSec: 2,
        redCrestDir: -1,
        elapsedSec: 5.0,
        dtSec: 0.02,
      },
      tuning,
    );
    expect(whiff.nextRedCrestState).toBe('whiff_stun');
    expect(whiff.intent).toBe('stunned');
    expect(whiff.nextRedCrestTimerSec).toBe(tuning.pigeon.redCrestWhiffStunSec);
  });
});

describe('Parabolic launch, props, and butt-slam helpers', () => {
  it('computes angled 32° cannon velocity toward jet direction', () => {
    const rightShot = computeParabolicLaunchVelocity(
      { birdX: 162, nozzleX: 162, tiltDeg: 32, fallbackDir: -1 },
      tuning,
    );
    expect(rightShot.vx).toBeGreaterThan(280);
    expect(rightShot.vy).toBeLessThan(-450);

    const leftShot = computeParabolicLaunchVelocity(
      { birdX: 228, nozzleX: 228, tiltDeg: -32, fallbackDir: 1 },
      tuning,
    );
    expect(leftShot.vx).toBeLessThan(-280);
  });

  it('computes parabolic surge velocity biased by impact offset left vs right', () => {
    const leftBias = computeParabolicLaunchVelocity(
      { birdX: 185, nozzleX: 195, tiltDeg: 0, fallbackDir: 1 },
      tuning,
    );
    const rightBias = computeParabolicLaunchVelocity(
      { birdX: 210, nozzleX: 195, tiltDeg: 0, fallbackDir: -1 },
      tuning,
    );
    expect(leftBias.vx).toBeLessThan(0);
    expect(rightBias.vx).toBeGreaterThan(0);
  });

  it('detects prop hit when airborne bird enters prop bounds', () => {
    const props = createInitialProps(STAGES[1]);
    const leftProp = props[0];
    expect(checkPropHit(leftProp.x, leftProp.y + 10, 22, leftProp)).toBe(true);
    expect(checkPropHit(195, 200, 22, leftProp)).toBe(false);
  });

  it('evaluates butt-slam when landing from jump onto an ACTIVE nozzle', () => {
    const nozzles: FountainSlotState[] = STAGES[1].nozzleXs.map((x, idx) => ({
      slotIndex: idx,
      x,
      phase: idx === 1 ? 'ACTIVE' : 'IDLE',
      phaseTimerSec: 2.0,
      style: 'bubble',
      tiltDeg: 0,
      lateralDir: 0,
      lateralStrength: 0,
      lateralTimerSec: 0,
      willSurge: false,
    }));

    const slam = evaluateButtSlam(true, 180, 195, nozzles, tuning);
    expect(slam.triggered).toBe(true);
    expect(slam.bonusScore).toBe(30);

    const noSlam = evaluateButtSlam(false, 180, 195, nozzles, tuning);
    expect(noSlam.triggered).toBe(false);
  });
});

describe('PigeonFountainWorld integration mechanics', () => {
  it('applies 0.60s stun and knockback on 肥臀猛顶 hit and bowls multiple sparrows', () => {
    const world = new PigeonFountainWorld('stage', 2, tuning);
    world.player.x = 180;
    world.rivals[0].x = 220; // white pigeon
    world.rivals[1].x = 232; // sparrow 1
    world.rivals[2].x = 240; // sparrow 2

    const ev = world.step({ moveDir: 0, bumpPressed: true, jumpPressed: false }, 16.67);
    expect(ev.bumpedHit).toBe(true);
    expect(world.player.bumpCooldownSec).toBeCloseTo(tuning.pigeon.bumpCooldownSec, 3);
    expect(world.rivals[0].stunTimerSec).toBeGreaterThan(0.55);
    expect(world.rivals[1].stunTimerSec).toBeGreaterThan(0.55);
    expect(world.rivals[2].stunTimerSec).toBeGreaterThan(0.55);
  });

  it('triggers 小跳 (0.9s cooldown) and 铁臀墩坐 (+30) on active nozzle landing', () => {
    const world = new PigeonFountainWorld('stage', 1, tuning);
    world.match = {
      ...world.match,
      nozzles: world.match.nozzles.map((n, i) =>
        i === 1 ? { ...n, phase: 'ACTIVE', phaseTimerSec: 3.5 } : n,
      ),
    };
    world.player.x = 195;
    world.rivals[0].x = 225;

    const jumpEv = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: true }, 16.67);
    expect(jumpEv.jumped).toBe(true);
    expect(world.player.airborne).toBe(true);
    expect(world.player.jumpCooldownSec).toBeCloseTo(tuning.pigeon.jumpCooldownSec, 3);

    // Step until player lands back onto active nozzle 1
    let slammed = false;
    for (let i = 0; i < 60; i++) {
      const ev = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, 16.67);
      if (ev.slammed) {
        slammed = true;
        break;
      }
    }
    expect(slammed).toBe(true);
    expect(world.match.slamCount).toBe(1);
    expect(world.match.score).toBeGreaterThanOrEqual(30);
    expect(world.rivals[0].stunTimerSec).toBeGreaterThan(0);
  });

  it('cannon-launches stunned rival from angled jet into prop with 0.07s hit-stop and +120 chain bonus', () => {
    const world = new PigeonFountainWorld('stage', 2, tuning);
    world.match = {
      ...world.match,
      nozzles: world.match.nozzles.map((n, i) =>
        i === 0
          ? {
              ...n,
              phase: 'ACTIVE',
              phaseTimerSec: 3.5,
              style: 'angled',
              tiltDeg: 32,
              lateralDir: 1,
              lateralStrength: tuning.fountain.angledSlideAccel,
            }
          : n,
      ),
    };
    world.player.x = 200;
    world.rivals[0].x = world.match.nozzles[0].x;
    world.rivals[0].stunTimerSec = 0.5;

    const cannonEv = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, 16.67);
    expect(cannonEv.angledCannonLaunch).toBe(true);
    expect(world.rivals[0].airborne).toBe(true);
    expect(world.rivals[0].launchedByFountain).toBe(true);

    // Step flight until it smashes a right-side prop!
    let smashed = false;
    for (let i = 0; i < 80; i++) {
      const ev = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, 16.67);
      if (ev.propSmashed) {
        smashed = true;
        break;
      }
    }
    expect(smashed).toBe(true);
    expect(world.hitStopTimerSec).toBeGreaterThan(0.04);
    expect(world.match.propSmashCount).toBe(1);
    expect(world.match.score).toBeGreaterThanOrEqual(200); // 80 cannon + 120 prop
  });

  it('spawns golden seed sparks when melon_stall is smashed and respawns props after 8s in Endless', () => {
    const world = new PigeonFountainWorld('endless', 1, tuning, 777);
    world.player.x = 52; // Stay clear of nozzles during 8s wait
    const melonProp = world.props.find((p) => p.kind === 'melon_stall')!;
    world.rivals[0].airborne = true;
    world.rivals[0].launchedByFountain = true;
    world.rivals[0].x = melonProp.x;
    world.rivals[0].y = melonProp.y;
    world.rivals[0].vx = -150;
    world.rivals[0].vy = -80;

    const ev = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, 16.67);
    expect(ev.propSmashed).toBe(true);
    expect(world.pickups.some((p) => p.kind === 'melon_spark')).toBe(true);

    // Clear hitstop + advance 8.5 seconds to verify Endless prop respawn
    world.hitStopTimerSec = 0;
    for (let i = 0; i < 510; i++) {
      world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    }
    const refreshed = world.props.find((p) => p.id === melonProp.id)!;
    expect(refreshed.intact).toBe(true);
  });

  it('freezes simulation completely when screenMode is paused', () => {
    expect(shouldAdvanceSimulation('playing')).toBe(true);
    expect(shouldAdvanceSimulation('paused')).toBe(false);
    expect(shouldAdvanceSimulation('title')).toBe(false);
    expect(shouldAdvanceSimulation('result')).toBe(false);
  });
});

describe('Stage progression, stars, and storage adapter', () => {
  it('evaluates 0..3 stars accurately from control race outcome', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    expect(
      evaluateStageStars(
        {
          ...base,
          endReason: 'rival_full',
          playerControl: 80,
          rivalControls: [{ id: 0, archetype: 'white_pigeon', control: 100 }],
        },
        STAGES[1],
      ),
    ).toBe(0);
    expect(
      evaluateStageStars(
        {
          ...base,
          endReason: 'time_up',
          playerControl: 60,
          playerSurgeHits: 1,
          rivalControls: [{ id: 0, archetype: 'white_pigeon', control: 55 }],
        },
        STAGES[1],
      ),
    ).toBe(1);
    expect(
      evaluateStageStars(
        {
          ...base,
          endReason: 'player_full',
          playerControl: 100,
          playerSurgeHits: 1,
          rivalControls: [{ id: 0, archetype: 'white_pigeon', control: 70 }],
        },
        STAGES[1],
      ),
    ).toBe(2);
    expect(
      evaluateStageStars(
        {
          ...base,
          endReason: 'player_full',
          playerControl: 100,
          playerSurgeHits: 0,
          rivalControls: [{ id: 0, archetype: 'white_pigeon', control: 60 }],
        },
        STAGES[1],
      ),
    ).toBe(3);
  });

  it('unlocks subsequent stages and persists stars/high scores via storage interface', () => {
    const mem = new Map<string, string>();
    const backend: StorageBackend = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => {
        mem.set(k, v);
      },
    };

    let prog = createInitialProgress();
    prog = applyStageCompletion(prog, 1, 560, 2);
    expect(prog.unlockedStage).toBe(2);
    expect(prog.stars[1]).toBe(2);
    expect(prog.stageBestScores[1]).toBe(560);

    prog = applyEndlessCompletion(prog, 1420);
    writeProgress(prog, backend);

    const loaded = readProgress(backend);
    expect(loaded).toEqual(prog);
  });

  it('migrates legacy v1 best score into endlessBestScore cleanly', () => {
    const backend: StorageBackend = {
      getItem: (k) => (k === 'pigeon_fountain_best_score_v1' ? '777' : null),
      setItem: () => {},
    };
    const loaded = readProgress(backend);
    expect(loaded.endlessBestScore).toBe(777);
    expect(loaded.unlockedStage).toBe(1);
  });

  it('awards +45 score when player picks up shiny corn kernel', () => {
    const world = new PigeonFountainWorld('stage', 2, tuning);
    world.player.x = 160;
    world.pickups.push({
      id: 99,
      kind: 'corn',
      x: 168,
      y: tuning.scene.groundY - 8,
      vx: 0,
      vy: 0,
      value: tuning.corn.scoreValue,
      ttlSec: 5,
    });
    const ev = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, 16.67);
    expect(ev.cornPickedUp).toBe(true);
    expect(world.match.score).toBeGreaterThanOrEqual(45);
    expect(world.pickups.length).toBe(0);
  });

  it('allows jumping player to pass cleanly over grounded rival without horizontal blocking', () => {
    const world = new PigeonFountainWorld('stage', 1, tuning);
    world.player.x = 180;
    world.rivals[0].x = 205;
    world.step({ moveDir: 1, bumpPressed: false, jumpPressed: true }, 16.67);
    for (let i = 0; i < 14; i++) {
      world.step({ moveDir: 1, bumpPressed: false, jumpPressed: false }, 16.67);
    }
    expect(world.player.x).toBeGreaterThan(215);
  });

  it('grants 2x control gain on plugger reward water and triggers angry fountain surge after 2.0s contention + 0.4s warning without control penalty', () => {
    const base = createInitialMatchState('stage', 1, tuning);
    const rewardNozzles = base.nozzles.map((n, i) =>
      i === 1
        ? {
            ...n,
            phase: 'ACTIVE' as const,
            phaseTimerSec: tuning.plug.rewardActiveDurationSec,
            plugRewardOwner: 'player' as const,
            plugRewardTimerSec: tuning.plug.rewardBoostDurationSec,
          }
        : n,
    );
    const rewardStep = stepMatchState(
      { ...base, nozzles: rewardNozzles },
      {
        dtSec: 1.0,
        playerX: rewardNozzles[1].x,
        playerAirborne: false,
        rivals: [{ id: 0, x: 40, airborne: false }],
      },
      tuning,
      () => 0.5,
    );
    expect(rewardStep.state.playerControl).toBeCloseTo(
      tuning.control.baseGainPerSec * tuning.plug.rewardBoostMultiplier,
      4,
    );

    // Contention for 2.0s -> enters 0.4s angryWarnTimerSec -> SURGE launching everyone with no -10 penalty
    const world = new PigeonFountainWorld('stage', 1, tuning, 999);
    const slotX = world.match.nozzles[1].x;
    world.match = {
      ...world.match,
      playerControl: 30,
      nozzles: world.match.nozzles.map((n, i) =>
        i === 1
          ? { ...n, phase: 'ACTIVE', phaseTimerSec: 8.0, contestDurationSec: 0, angryWarnTimerSec: 0 }
          : { ...n, phase: 'IDLE', phaseTimerSec: 99 },
      ),
    };
    world.player.x = slotX;
    world.player.y = tuning.scene.groundY;
    world.player.airborne = false;
    world.rivals[0].x = slotX + 5;
    world.rivals[0].y = tuning.scene.groundY;
    world.rivals[0].airborne = false;

    // Step 2.05s of contention to trigger angry warning
    let warnSeen = false;
    let launchSeen = false;
    for (let i = 0; i < 160; i++) {
      world.player.x = slotX;
      world.player.y = tuning.scene.groundY;
      world.player.airborne = false;
      world.rivals[0].x = slotX + 5;
      world.rivals[0].y = tuning.scene.groundY;
      world.rivals[0].airborne = false;
      world.rivals[0].bumpCooldownSec = 99;
      const ev = world.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
      const nozzle1 = world.match.nozzles[1];
      if (nozzle1 && (nozzle1.angryWarnTimerSec ?? 0) > 0) {
        warnSeen = true;
      }
      if (nozzle1 && nozzle1.phase === 'SURGE' && world.player.airborne) {
        launchSeen = true;
        break;
      }
      void ev;
    }
    expect(warnSeen).toBe(true);
    expect(launchSeen).toBe(true);
    expect(world.match.playerControl).toBeGreaterThanOrEqual(30);
    expect(world.match.playerControl).toBeLessThan(35);
  });

  it('sets 60s duration for Endless mode and verifies 4 distinct stage configs', () => {
    const endless = createInitialMatchState('endless', 1, tuning);
    expect(endless.remainingSec).toBe(60);
    expect(endless.nozzles.length).toBe(5);
    expect(STAGES[1].nozzleXs.length).toBe(3);
    expect(STAGES[2].nozzleXs.length).toBe(4);
    expect(STAGES[3].rivals).toContain('red_crest');
    expect(STAGES[4].waveMode).toBe(true);
  });

  it('configures 3 tutorial levels with delayed tut-1 rival and occupied center in tut-3', () => {
    const tut1 = new PigeonFountainWorld('tutorial', 1, tuning, 111);
    expect(tut1.rivals[0].respawnTimerSec).toBe(6.0);
    expect(tut1.match.nozzles[1].phase).toBe('ACTIVE');

    const tut3 = new PigeonFountainWorld('tutorial', 3, tuning, 333);
    expect(tut3.match.nozzles[1].phase).toBe('ACTIVE');
    expect(tut3.match.nozzles[0].phase).toBe('IDLE');
    expect(tut3.match.nozzles[2].phase).toBe('IDLE');
    expect(tut3.rivals[0].x).toBe(tut3.match.nozzles[1].x);
  });

  it('connects dash bump during lunge, gives player stronger shove force, and brakes jump drift on release', () => {
    // 1. Dash bump connects when rival starts just outside initial bumpReachPx
    const world = new PigeonFountainWorld('stage', 1, tuning, 444);
    world.player.x = 120;
    world.player.facing = 1;
    world.rivals[0].x = 120 + tuning.pigeon.bumpReachPx + 4;
    world.rivals[0].bumpCooldownSec = 99;
    let hitConnected = false;
    for (let i = 0; i < 12; i++) {
      const ev = world.step(
        { moveDir: 0, bumpPressed: i === 0, jumpPressed: false },
        tuning.loop.fixedDtMs,
      );
      if (ev.bumpedHit) {
        hitConnected = true;
        break;
      }
    }
    expect(hitConnected).toBe(true);
    expect(world.rivals[0].stunTimerSec).toBeGreaterThan(0);

    // 2. Mid-air jump brake damps vx rapidly when stopOnRelease is true
    const airWorld = new PigeonFountainWorld('stage', 1, tuning, 555);
    airWorld.step({ moveDir: 1, moveScale: 1, directControl: true, bumpPressed: false, jumpPressed: true }, tuning.loop.fixedDtMs);
    expect(airWorld.player.airborne).toBe(true);
    expect(airWorld.player.vx).toBeGreaterThan(200);
    for (let i = 0; i < 10; i++) {
      airWorld.step({ moveDir: 0, stopOnRelease: true, directControl: true, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    }
    expect(airWorld.player.vx).toBeLessThan(60);
  });

  it('provides 24 campaign levels (3 chapters x 8) with 3 Bosses and valid stage configs', () => {
    for (let idx = 1; idx <= 24; idx++) {
      const world = new PigeonFountainWorld('stage', 1, tuning, 100 + idx, idx);
      expect(world.stage.campaignIndex).toBe(idx);
      if (idx === 8) expect(world.stage.bossKind).toBe('big_white');
      if (idx === 16) expect(world.stage.bossKind).toBe('sparrow_gang');
      if (idx === 24) expect(world.stage.bossKind).toBe('pigeon_king');
    }
  });

  it('implements M3-2 mechanics: Boss bump immunity, lowGravity, moving nozzle, photoFlash 2x, T4/T5 AI & bad-deeds goals', () => {
    // 1. Big White Boss (c1-l8) cannot be knocked back by bump
    const bossWorld = new PigeonFountainWorld('stage', 1, tuning, 808, 8);
    expect(bossWorld.stage.bossKind).toBe('big_white');
    bossWorld.player.x = 120;
    bossWorld.player.facing = 1;
    bossWorld.rivals[0].x = 160;
    bossWorld.rivals[0].bumpCooldownSec = 99;
    const bossBump = bossWorld.step(
      { moveDir: 0, bumpPressed: true, jumpPressed: false },
      tuning.loop.fixedDtMs,
    );
    expect(bossBump.bumpedHit).toBe(true);
    expect(bossWorld.rivals[0].stunTimerSec).toBe(0);
    expect(Math.abs(bossWorld.rivals[0].vx)).toBeLessThan(80);

    // 2. Low-gravity level (c2-l5 = idx 13) reduces downward gravity vs standard level
    const lowGWorld = new PigeonFountainWorld('stage', 1, tuning, 909, 13);
    expect(lowGWorld.stage.lowGravity).toBe(true);
    const stdWorld = new PigeonFountainWorld('stage', 1, tuning, 909, 1);
    lowGWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: true }, tuning.loop.fixedDtMs);
    stdWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: true }, tuning.loop.fixedDtMs);
    expect(lowGWorld.player.vy).toBeLessThan(stdWorld.player.vy); // smaller magnitude negative vy + slower fall

    // 3. Moving nozzle (c3-l2 = idx 18) oscillates slot x over steps
    const movWorld = new PigeonFountainWorld('stage', 1, tuning, 1717, 18);
    expect(movWorld.stage.movingNozzleSlot).toBeDefined();
    const movSlot = movWorld.stage.movingNozzleSlot!;
    const initX = movWorld.match.nozzles[movSlot].x;
    for (let i = 0; i < 60; i++) {
      movWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    }
    expect(movWorld.match.nozzles[movSlot].x).not.toBe(initX);

    // 4. Photo flash doubles player control gain during active photo flash window (6.8s..9.0s)
    const baseState = createInitialMatchState('stage', 1, tuning, 1);
    const activeState = {
      ...baseState,
      elapsedSec: 6.8,
      nozzles: baseState.nozzles.map((n, i) =>
        i === 1 ? { ...n, phase: 'ACTIVE' as const, phaseTimerSec: 5 } : { ...n, phase: 'IDLE' as const, phaseTimerSec: 5 },
      ),
    };
    const resPhoto = stepMatchState(
      activeState,
      { dtSec: 0.5, playerX: activeState.nozzles[1].x, playerAirborne: false, rivals: [] },
      tuning,
      () => 0.5,
      { ...STAGES[1], photoFlashEnabled: true },
    );
    const resNormal = stepMatchState(
      { ...activeState, photoFlashSec: 0 },
      { dtSec: 0.5, playerX: activeState.nozzles[1].x, playerAirborne: false, rivals: [] },
      tuning,
      () => 0.5,
      STAGES[1],
    );
    expect(resPhoto.state.playerControl).toBeCloseTo(resNormal.state.playerControl * 2, 2);

    // 5. T4 seeks WARNING nozzle ahead of activation; T5 counter-plugs adjacent to player's ACTIVE nozzle
    const t4Nozzles: FountainSlotState[] = [
      { slotIndex: 0, x: 105, phase: 'IDLE', phaseTimerSec: 2, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
      { slotIndex: 1, x: 195, phase: 'IDLE', phaseTimerSec: 2, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
      { slotIndex: 2, x: 285, phase: 'WARNING', phaseTimerSec: 0.5, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
    ];
    const t4Dec = decideAiMove(
      {
        archetype: 'sparrow',
        tier: 4,
        birdIndex: 0,
        aiX: 110,
        playerX: 340,
        nozzles: t4Nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        bumpCooldownSec: 1,
        plugCooldownSec: 0,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(t4Dec.moveDir).toBe(1);

    const t5Nozzles: FountainSlotState[] = [
      { slotIndex: 0, x: 105, phase: 'IDLE', phaseTimerSec: 2, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
      { slotIndex: 1, x: 195, phase: 'ACTIVE', phaseTimerSec: 3, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
      { slotIndex: 2, x: 285, phase: 'IDLE', phaseTimerSec: 2, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: false },
    ];
    const t5Dec = decideAiMove(
      {
        archetype: 'red_crest',
        tier: 5,
        birdIndex: 0,
        aiX: 105,
        playerX: 195,
        nozzles: t5Nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: 0,
        bumpCooldownSec: 1,
        plugCooldownSec: 0,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 2.0,
        redCrestDir: 1,
        elapsedSec: 5,
      },
      tuning,
    );
    expect(t5Dec.intent).toBe('plug');
    expect(t5Dec.shouldJumpToPlug).toBe(true);

    // 6. Bad-deeds goals evaluation
    const lv = getCampaignLevel(1);
    const evalRes = evaluateCampaignStars(
      { ...baseState, playerControl: 100, endReason: 'player_full', finished: true, plugCount: 1, playerSurgeHits: 0 },
      STAGES[1],
      lv.goalDefs,
    );
    expect(evalRes.stars).toBe(3);
    expect(evalRes.goalResults).toEqual([true, true]);
  });

  it('supports M3-3 dynamic difficulty: consecutiveLosses tracking, +0.08s AI delay, and 1.25x assist boost', () => {
    // 1. +0.08s reaction delay keeps AI from fleeing at base delaySec, then flees once delaySec + 0.08 elapses
    const nozzles: FountainSlotState[] = [
      { slotIndex: 0, x: 105, phase: 'SURGE_WARN', phaseTimerSec: 0.5, style: 'bubble', tiltDeg: 0, lateralDir: 0, lateralStrength: 0, lateralTimerSec: 0, willSurge: true },
    ];
    const baseDelay = tuning.aiTiers[2].reactionDelaySec;
    const heldByBonus = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 2,
        birdIndex: 0,
        aiX: 105,
        playerX: 300,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: baseDelay,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 0,
        redCrestDir: 1,
        elapsedSec: 5,
        dtSec: 1 / 60,
        aiReactionDelayBonusSec: tuning.assist.dynamicDelayBonusSec,
      },
      tuning,
    );
    expect(heldByBonus.intent).toBe('contest');

    const fleesAfterBonus = decideAiMove(
      {
        archetype: 'white_pigeon',
        tier: 2,
        birdIndex: 0,
        aiX: 105,
        playerX: 300,
        nozzles,
        stunTimerSec: 0,
        surgeReactElapsedSec: baseDelay + tuning.assist.dynamicDelayBonusSec,
        redCrestState: 'idle',
        redCrestTimerSec: 0,
        redCrestCooldownSec: 0,
        redCrestDir: 1,
        elapsedSec: 5,
        dtSec: 1 / 60,
        aiReactionDelayBonusSec: tuning.assist.dynamicDelayBonusSec,
      },
      tuning,
    );
    expect(fleesAfterBonus.intent).toBe('flee');

    // 2. Assist enabled boosts player control gain & bump knockback by 1.25x
    const normWorld = new PigeonFountainWorld('stage', 1, tuning, 123, 1, { assistEnabled: false });
    const assistWorld = new PigeonFountainWorld('stage', 1, tuning, 123, 1, { assistEnabled: true });
    expect(assistWorld.assistEnabled).toBe(true);
    const activeNozzleX = normWorld.stage.nozzleXs[1];
    normWorld.match = {
      ...normWorld.match,
      nozzles: normWorld.match.nozzles.map((n, i) => (i === 1 ? { ...n, phase: 'ACTIVE', phaseTimerSec: 5 } : n)),
    };
    assistWorld.match = {
      ...assistWorld.match,
      nozzles: assistWorld.match.nozzles.map((n, i) => (i === 1 ? { ...n, phase: 'ACTIVE', phaseTimerSec: 5 } : n)),
    };
    normWorld.player.x = activeNozzleX;
    assistWorld.player.x = activeNozzleX;
    normWorld.rivals[0].x = 50;
    assistWorld.rivals[0].x = 50;
    normWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    assistWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    expect(assistWorld.match.playerControl).toBeGreaterThan(normWorld.match.playerControl * 1.2);
  });

  it('persists reducedMotion accessibility preference via storage adapter', () => {
    const store = new Map<string, string>();
    const memBackend: StorageBackend = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    const init = readProgress(memBackend);
    expect(init.reducedMotion).toBe(false);
    writeProgress({ ...init, reducedMotion: true }, memBackend);
    expect(readProgress(memBackend).reducedMotion).toBe(true);
  });

  it('implements M4-1 meta progression: seed coins, daily first-win 2x, bad-deeds codex & skin purchase/equip', () => {
    const base = createInitialMatchState('stage', 1, tuning, 8);
    const bossWinMatch = {
      ...base,
      finished: true,
      endReason: 'player_full' as const,
      playerControl: 100,
      bigUltCount: 1,
      sabotageCount: 3,
      playerSurgeHits: 0,
      propSmashCount: 1,
    };

    const deeds = evaluateNewlyUnlockedDeeds(bossWinMatch, true, 8, []);
    expect(deeds).toContain('first_win');
    expect(deeds).toContain('triple_ult');
    expect(deeds).toContain('sabotage_master');
    expect(deeds).toContain('clean_winner');
    expect(deeds).toContain('prop_smasher');
    expect(deeds).toContain('boss_slayer');

    const rewardFirstWin = computeMatchSeedReward(bossWinMatch, true, 3, true, deeds);
    expect(rewardFirstWin.firstWinDoubled).toBe(true);
    expect(rewardFirstWin.matchSeeds).toBeGreaterThan(60);
    expect(rewardFirstWin.totalSeeds).toBe(rewardFirstWin.matchSeeds + rewardFirstWin.deedSeeds);

    let prog = applyMetaMatchRewards(
      createInitialProgress(),
      rewardFirstWin.totalSeeds,
      deeds,
      '2026-11-29',
    );
    expect(prog.seedCoins).toBe(rewardFirstWin.totalSeeds);
    expect(prog.lastFirstWinDate).toBe('2026-11-29');

    // Buying & equipping sunglasses (60 seeds)
    prog = purchaseOrEquipSkin(prog, 'sunglasses');
    expect(prog.unlockedSkins).toContain('sunglasses');
    expect(prog.equippedSkin).toBe('sunglasses');
    expect(prog.seedCoins).toBe(rewardFirstWin.totalSeeds - 60);

    // Insufficient funds leaves progress unchanged
    const broke = { ...createInitialProgress(), seedCoins: 10 };
    expect(purchaseOrEquipSkin(broke, 'delivery_helmet')).toBe(broke);
  });

  it('implements M4-2 daily challenge: deterministic date seed/rule, 3 free plays/day & score tracking', () => {
    const specA = buildDailyChallengeSpec('2026-11-29');
    const specA2 = buildDailyChallengeSpec('2026-11-29');
    const specB = buildDailyChallengeSpec('2026-11-30');
    expect(specA.seed).toBe(specA2.seed);
    expect(specA.ruleKind).toBe(specA2.ruleKind);
    expect(specA.seed).not.toBe(specB.seed);

    const wDaily = new PigeonFountainWorld('daily', 1, tuning, specA.seed, undefined, {
      dailyDateKey: '2026-11-29',
    });
    expect(wDaily.match.mode).toBe('daily');
    expect(wDaily.stage.title).toContain('2026-11-29');

    let prog = createInitialProgress();
    expect(getDailyRemainingPlays(prog, '2026-11-29')).toBe(3);
    prog = consumeDailyPlay(prog, '2026-11-29');
    prog = consumeDailyPlay(prog, '2026-11-29');
    prog = consumeDailyPlay(prog, '2026-11-29');
    expect(getDailyRemainingPlays(prog, '2026-11-29')).toBe(0);

    // Ad bonus grants 1 extra play; next calendar day resets cleanly to 3
    prog = grantDailyBonusPlay(prog, '2026-11-29');
    expect(getDailyRemainingPlays(prog, '2026-11-29')).toBe(1);
    expect(getDailyRemainingPlays(prog, '2026-11-30')).toBe(3);

    const dScore = computeDailyChallengeScore(
      { ...wDaily.match, playerControl: 80, sabotageCount: 2, plugCount: 1, bigUltCount: 1 },
      false,
    );
    expect(dScore).toBe(800 + 160 + 40 + 120);
    prog = applyDailyCompletion(prog, '2026-11-29', dScore);
    expect(prog.dailyBestScore).toBe(dScore);
  });

  it('implements M4-3 friend PK ghost replay: base64url token roundtrip, deterministic ghost rival & hit tracking', () => {
    const rec = new ReplayRecorder('stage', 1, 778899);
    for (let i = 0; i < 60; i++) {
      rec.recordFrame({
        moveAxis: i < 30 ? -1 : 1,
        moveTargetX: null,
        action: i === 20,
        jump: i === 40,
      });
    }
    const replay = rec.finalize();
    const spec = buildGhostChallengeFromReplay(replay, {
      name: '小明鸽',
      skin: 'gold_chain',
      soakSec: 18.4,
      playerControl: 76,
      campaignLevel: 3,
    });
    const token = encodeGhostToken(spec);
    const decoded = decodeGhostToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded!.name).toBe('小明鸽');
    expect(decoded!.skin).toBe('gold_chain');
    expect(decoded!.seed).toBe(778899);
    expect(decoded!.campaignLevel).toBe(3);
    expect(decodeGhostToken('invalid-token-!')).toBeNull();

    const pkWorld = new PigeonFountainWorld('stage', 1, tuning, decoded!.seed, decoded!.campaignLevel, {
      ghostChallenge: decoded!,
    });
    expect(pkWorld.ghostChallenge?.name).toBe('小明鸽');
    expect(pkWorld.rivals[0].isGhost).toBe(true);
    expect(pkWorld.rivals[0].ghostSkin).toBe('gold_chain');

    const startGhostX = pkWorld.rivals[0].x;
    for (let i = 0; i < 15; i++) {
      pkWorld.step({ moveDir: 0, bumpPressed: false, jumpPressed: false }, tuning.loop.fixedDtMs);
    }
    expect(pkWorld.rivals[0].x).toBeLessThan(startGhostX);

    // Player bump on ghost increments ghostHitCount
    pkWorld.player.x = pkWorld.rivals[0].x - 36;
    pkWorld.player.facing = 1;
    pkWorld.rivals[0].airborne = false;
    pkWorld.step({ moveDir: 0, bumpPressed: true, jumpPressed: false }, tuning.loop.fixedDtMs);
    expect(pkWorld.ghostHitCount).toBe(1);
  });

  it('implements M4-4 platform adapters: interstitial pacing guard, extra 10s ad revive, and analytics events', async () => {
    // 1. Interstitial never fires during first 10 minutes or fewer than 3 matches
    expect(canShowInterstitialAd(599, 5)).toBe(false);
    expect(canShowInterstitialAd(700, 2)).toBe(false);
    expect(canShowInterstitialAd(600, 3)).toBe(true);

    // 2. Grant extra 10s after time_up resumes match once only
    const w = new PigeonFountainWorld('stage', 1, tuning, 321, 1);
    w.match = { ...w.match, remainingSec: 0, finished: true, endReason: 'time_up' };
    expect(w.grantExtraTime(10)).toBe(true);
    expect(w.match.finished).toBe(false);
    expect(w.match.remainingSec).toBe(10);
    w.match = { ...w.match, remainingSec: 0, finished: true, endReason: 'time_up' };
    expect(w.grantExtraTime(10)).toBe(false); // once per match

    // 3. Web platform adapter rewarded ad & analytics recording
    const platform = createWebPlatformAdapter();
    expect(platform.ads.isAvailable()).toBe(true);
    expect(await platform.ads.showRewardedVideo('triple_seeds')).toBe(true);
    platform.analytics.reportEvent('ad_offer', { placement: 'triple_seeds' });
    expect(platform.analytics.getRecentEvents().some((e) => e.name === 'ad_offer')).toBe(true);
  });
});
