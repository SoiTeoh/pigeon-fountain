export type AdPlacement =
  | 'extra_10s'
  | 'assist_buddy'
  | 'skip_level'
  | 'triple_seeds'
  | 'daily_extra';

export type AnalyticsEventName =
  | 'first_open'
  | 'level_start'
  | 'level_end'
  | 'tutorial_step'
  | 'plug_used'
  | 'share_click'
  | 'share_open'
  | 'pk_start'
  | 'pk_end'
  | 'daily_play'
  | 'ad_offer'
  | 'ad_complete'
  | 'skin_buy';

export interface PlatformAds {
  isAvailable(): boolean;
  showRewardedVideo(placement: AdPlacement): Promise<boolean>;
  shouldShowInterstitial(sessionSec: number, matchesSinceLastInterstitial: number): boolean;
  recordInterstitialShown(): void;
}

export interface PlatformShare {
  shareChallenge(title: string, url: string, text: string): Promise<'shared' | 'copied' | 'failed'>;
}

export interface PlatformAnalytics {
  reportEvent(name: AnalyticsEventName, props?: Record<string, string | number | boolean>): void;
  getRecentEvents(): readonly { readonly name: AnalyticsEventName; readonly ts: number }[];
}

export interface PlatformHaptics {
  light(): void;
  medium(): void;
}

export interface PlatformAdapter {
  readonly kind: 'web' | 'wx';
  readonly ads: PlatformAds;
  readonly share: PlatformShare;
  readonly analytics: PlatformAnalytics;
  readonly haptics: PlatformHaptics;
}

/**
 * Compliant interstitial pacing guard (Section 9):
 * at most once per 3 matches AND never during the first 10 minutes of play.
 */
export function canShowInterstitialAd(
  sessionPlayingSec: number,
  matchesSinceLastInterstitial: number,
): boolean {
  return sessionPlayingSec >= 600 && matchesSinceLastInterstitial >= 3;
}
