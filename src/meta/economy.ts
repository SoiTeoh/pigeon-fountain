import type { MatchState } from '../game/rulesTypes';

export type SkinId =
  | 'default'
  | 'sunglasses'
  | 'gold_chain'
  | 'auntie_scarf'
  | 'delivery_helmet';

export type BadDeedId =
  | 'first_win'
  | 'triple_ult'
  | 'sabotage_master'
  | 'clean_winner'
  | 'prop_smasher'
  | 'boss_slayer';

export interface SkinDef {
  readonly id: SkinId;
  readonly name: string;
  readonly desc: string;
  readonly cost: number;
  readonly badgeColor: string;
}

export interface BadDeedDef {
  readonly id: BadDeedId;
  readonly title: string;
  readonly condition: string;
  readonly rewardSeeds: number;
  readonly icon: string;
}

export const SKINS: readonly SkinDef[] = [
  {
    id: 'default',
    name: '黑小坏原装',
    desc: '广场一霸原皮，脖子自带炫彩蓝紫项圈',
    cost: 0,
    badgeColor: '#64748B',
  },
  {
    id: 'sunglasses',
    name: '街头墨镜',
    desc: '太阳再晒也要眯眼盯着中间那口喷泉',
    cost: 60,
    badgeColor: '#0F172A',
  },
  {
    id: 'gold_chain',
    name: '大哥大金链',
    desc: '沉甸甸纯金质感（纯装饰，不增加体重）',
    cost: 100,
    badgeColor: '#FACC15',
  },
  {
    id: 'auntie_scarf',
    name: '大妈花头巾',
    desc: '抢瓜子摊抢到顺手戴上的广场时尚单品',
    cost: 140,
    badgeColor: '#FB7185',
  },
  {
    id: 'delivery_helmet',
    name: '外卖小黄盔',
    desc: '全广场跑最快的鸽（依然纯装饰，公平对战）',
    cost: 200,
    badgeColor: '#F59E0B',
  },
];

export const BAD_DEEDS: readonly BadDeedDef[] = [
  {
    id: 'first_win',
    title: '首战制霸',
    condition: '任意闯关或教学首次获胜',
    rewardSeeds: 25,
    icon: '🏆',
  },
  {
    id: 'triple_ult',
    title: '憋到爆表',
    condition: '单局堵泉憋满 2.0s 触发 1 次大招',
    rewardSeeds: 30,
    icon: '💥',
  },
  {
    id: 'sabotage_master',
    title: '广场老六',
    condition: '单局使坏暴喷轰飞对手 ≥ 3 次',
    rewardSeeds: 30,
    icon: '😈',
  },
  {
    id: 'clean_winner',
    title: '零湿身霸主',
    condition: '自己 0 次被暴喷轰飞且赢得对局',
    rewardSeeds: 35,
    icon: '☔',
  },
  {
    id: 'prop_smasher',
    title: '摊位拆迁办',
    condition: '单局将对手送进喷口并砸毁 ≥ 1 个道具',
    rewardSeeds: 30,
    icon: '🍉',
  },
  {
    id: 'boss_slayer',
    title: 'Boss 克星',
    condition: '击败第 8 / 16 / 24 关任意 Boss',
    rewardSeeds: 50,
    icon: '👑',
  },
];

export function isSkinId(raw: unknown): raw is SkinId {
  return (
    raw === 'default' ||
    raw === 'sunglasses' ||
    raw === 'gold_chain' ||
    raw === 'auntie_scarf' ||
    raw === 'delivery_helmet'
  );
}

export function isBadDeedId(raw: unknown): raw is BadDeedId {
  return (
    raw === 'first_win' ||
    raw === 'triple_ult' ||
    raw === 'sabotage_master' ||
    raw === 'clean_winner' ||
    raw === 'prop_smasher' ||
    raw === 'boss_slayer'
  );
}

export function getSkinDef(id: SkinId): SkinDef {
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}

export function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function evaluateNewlyUnlockedDeeds(
  match: MatchState,
  won: boolean,
  campaignIndex: number | undefined,
  existing: readonly BadDeedId[],
): BadDeedId[] {
  const earned = new Set<BadDeedId>(existing);
  const newly: BadDeedId[] = [];
  const grant = (id: BadDeedId, cond: boolean) => {
    if (cond && !earned.has(id)) {
      earned.add(id);
      newly.push(id);
    }
  };

  grant('first_win', won);
  grant('triple_ult', match.bigUltCount >= 1);
  grant('sabotage_master', match.sabotageCount >= 3);
  grant('clean_winner', won && match.playerSurgeHits === 0);
  grant('prop_smasher', match.propSmashCount >= 1);
  grant(
    'boss_slayer',
    won && match.mode === 'stage' && (campaignIndex === 8 || campaignIndex === 16 || campaignIndex === 24),
  );

  return newly;
}

export function computeMatchSeedReward(
  match: MatchState,
  won: boolean,
  stars: 0 | 1 | 2 | 3,
  isFirstWinToday: boolean,
  newlyUnlockedDeeds: readonly BadDeedId[],
): { matchSeeds: number; deedSeeds: number; totalSeeds: number; firstWinDoubled: boolean } {
  const base = won ? 20 : 10;
  const starBonus = stars * 5;
  const sabotageBonus = Math.min(20, match.sabotageCount * 4);
  const rawMatchSeeds = base + starBonus + sabotageBonus;
  const firstWinDoubled = won && isFirstWinToday;
  const matchSeeds = firstWinDoubled ? rawMatchSeeds * 2 : rawMatchSeeds;

  let deedSeeds = 0;
  for (const id of newlyUnlockedDeeds) {
    const def = BAD_DEEDS.find((d) => d.id === id);
    if (def) deedSeeds += def.rewardSeeds;
  }

  return {
    matchSeeds,
    deedSeeds,
    totalSeeds: matchSeeds + deedSeeds,
    firstWinDoubled,
  };
}
