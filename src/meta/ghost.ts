import type { ReplayData, ReplayKeyFrame } from '../core/replay';
import type { SkinId } from './economy';
import { isSkinId } from './economy';
import type { GameMode, StageId } from '../platform/storage';

export interface GhostChallengeSpec {
  readonly v: 1;
  readonly seed: number;
  readonly mode: GameMode;
  readonly stageId: StageId;
  readonly campaignLevel?: number;
  readonly dailyDateKey?: string;
  readonly name: string;
  readonly skin: SkinId;
  readonly soakSec: number;
  readonly playerControl: number;
  readonly totalFrames: number;
  readonly frames: readonly ReplayKeyFrame[];
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64u: string): string {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function buildGhostChallengeFromReplay(
  replay: ReplayData,
  opts: {
    name?: string;
    skin?: SkinId;
    soakSec: number;
    playerControl: number;
    campaignLevel?: number;
    dailyDateKey?: string;
  },
): GhostChallengeSpec {
  return {
    v: 1,
    seed: replay.seed,
    mode: replay.mode,
    stageId: replay.stageId,
    ...(opts.campaignLevel !== undefined ? { campaignLevel: opts.campaignLevel } : {}),
    ...(opts.dailyDateKey ? { dailyDateKey: opts.dailyDateKey } : {}),
    name: (opts.name ?? '神秘坏鸽').trim().slice(0, 12) || '神秘坏鸽',
    skin: opts.skin ?? 'default',
    soakSec: Number(opts.soakSec.toFixed(1)),
    playerControl: Math.round(opts.playerControl),
    totalFrames: replay.totalFrames,
    frames: replay.frames.map((f) => ({ ...f })),
  };
}

export function encodeGhostToken(spec: GhostChallengeSpec): string {
  return toBase64Url(JSON.stringify(spec));
}

export function decodeGhostToken(raw: string): GhostChallengeSpec | null {
  try {
    if (!raw || raw.length > 16384) return null;
    const parsed = JSON.parse(fromBase64Url(raw)) as Partial<GhostChallengeSpec>;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.seed !== 'number' ||
      !Number.isFinite(parsed.seed) ||
      !Array.isArray(parsed.frames) ||
      typeof parsed.totalFrames !== 'number'
    ) {
      return null;
    }
    const mode: GameMode =
      parsed.mode === 'endless' || parsed.mode === 'daily' || parsed.mode === 'tutorial'
        ? parsed.mode
        : 'stage';
    const stageId: StageId =
      parsed.stageId === 2 || parsed.stageId === 3 || parsed.stageId === 4 ? parsed.stageId : 1;
    const cleanName =
      typeof parsed.name === 'string' && parsed.name.trim().length > 0
        ? parsed.name.trim().slice(0, 12)
        : '神秘坏鸽';
    return {
      v: 1,
      seed: parsed.seed >>> 0,
      mode,
      stageId,
      ...(typeof parsed.campaignLevel === 'number' ? { campaignLevel: parsed.campaignLevel } : {}),
      ...(typeof parsed.dailyDateKey === 'string' ? { dailyDateKey: parsed.dailyDateKey } : {}),
      name: cleanName,
      skin: isSkinId(parsed.skin) ? parsed.skin : 'default',
      soakSec: typeof parsed.soakSec === 'number' && Number.isFinite(parsed.soakSec) ? Math.max(0, parsed.soakSec) : 0,
      playerControl:
        typeof parsed.playerControl === 'number' && Number.isFinite(parsed.playerControl)
          ? Math.max(0, Math.min(100, Math.round(parsed.playerControl)))
          : 0,
      totalFrames: Math.max(0, Math.floor(parsed.totalFrames)),
      frames: parsed.frames.slice(0, 4000),
    };
  } catch {
    return null;
  }
}

export function buildPkShareText(soakSec: number, url: string): string {
  return `【坏鸽子抢喷泉】这口泉我霸占了 ${Math.max(1, Math.round(soakSec))} 秒，你敢来抢吗？\n${url}`;
}
