import {
  STAGES,
  type AiArchetype,
  type AiTier,
  type StageConfig,
  type StageThemeId,
} from '../config/tuning';
import { mulberry32, normalizeSeed } from '../core/rng';
import type { MatchState } from '../game/rulesTypes';

export const DAILY_MAX_FREE_PLAYS = 3;

export type DailyRuleKind = 'low_gravity' | 'moving_nozzle' | 'photo_flash' | 'surge_frenzy';

export interface DailyChallengeSpec {
  readonly dateKey: string;
  readonly seed: number;
  readonly ruleKind: DailyRuleKind;
  readonly ruleName: string;
  readonly ruleDesc: string;
  readonly stageConfig: StageConfig;
}

const DAILY_RULE_DEFS: readonly {
  readonly kind: DailyRuleKind;
  readonly name: string;
  readonly desc: string;
}[] = [
  { kind: 'low_gravity', name: '🫧 苏打低重力日', desc: '全员 0.55× 低重力飘跃，空中下墩需算准落点' },
  { kind: 'moving_nozzle', name: '🤖 扫地机巡逻日', desc: '中心主喷口装上扫地机底座，全场巡游移动' },
  { kind: 'photo_flash', name: '📸 网红连拍日', desc: '定时金色闪拍时段，在场抢泉涨条直接 ×2' },
  { kind: 'surge_frenzy', name: '💥 高压狂欢暴喷', desc: '双喷+高频暴喷来袭，坑飞对手分数狂飙' },
];

const DAILY_THEMES: readonly StageThemeId[] = ['neighborhood', 'park', 'commercial', 'carnival'];

export function hashDateKeyToSeed(dateKey: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < dateKey.length; i++) {
    h ^= dateKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return normalizeSeed(h);
}

export function buildDailyChallengeSpec(dateKey: string): DailyChallengeSpec {
  const seed = hashDateKeyToSeed(dateKey);
  const rng = mulberry32(seed);
  const ruleDef = DAILY_RULE_DEFS[Math.floor(rng() * DAILY_RULE_DEFS.length)];
  const theme = DAILY_THEMES[Math.floor(rng() * DAILY_THEMES.length)];
  const base = theme === 'neighborhood' ? STAGES[1] : theme === 'park' ? STAGES[2] : STAGES[4];

  const archetypes: AiArchetype[] = ['white_pigeon', 'sparrow', 'red_crest'];
  const pickedRivals: AiArchetype[] = [
    archetypes[Math.floor(rng() * archetypes.length)],
    archetypes[Math.floor(rng() * archetypes.length)],
    archetypes[Math.floor(rng() * archetypes.length)],
  ];
  const pickedTiers: AiTier[] = [2, 3, 2];

  const nozzleXs = [82, 138, 195, 252, 308];
  const isFrenzy = ruleDef.kind === 'surge_frenzy';

  const stageConfig: StageConfig = {
    id: 'endless',
    title: `每日挑战 · ${dateKey}`,
    shortName: `每日 ${dateKey.slice(5)}`,
    subtitle: `${ruleDef.name} · ${ruleDef.desc}`,
    theme,
    durationSec: 60,
    targetScore: 1000,
    starThresholds: [600, 1000, 1400],
    rivalGainMult: isFrenzy ? 2.15 : 1.95,
    nozzleXs,
    grateLeftX: 54,
    grateRightX: 336,
    dualActiveChance: isFrenzy ? 0.82 : 0.64,
    angledChance: 0.48,
    surgeChanceEarly: isFrenzy ? 0.65 : 0.45,
    surgeChanceLate: isFrenzy ? 0.9 : 0.72,
    waveMode: isFrenzy,
    cornEnabled: true,
    propRespawnSec: null,
    lowGravity: ruleDef.kind === 'low_gravity',
    movingNozzleSlot: ruleDef.kind === 'moving_nozzle' ? 2 : null,
    photoFlashEnabled: ruleDef.kind === 'photo_flash',
    rivals: pickedRivals,
    aiTiers: pickedTiers,
    props: base.props,
  };

  return {
    dateKey,
    seed,
    ruleKind: ruleDef.kind,
    ruleName: ruleDef.name,
    ruleDesc: ruleDef.desc,
    stageConfig,
  };
}

export function computeDailyChallengeScore(match: MatchState, won: boolean): number {
  return Math.round(
    match.playerControl * 10 +
      (won ? 300 : 0) +
      match.sabotageCount * 80 +
      match.plugCount * 40 +
      match.bigUltCount * 120,
  );
}
