import {
  canShowInterstitialAd,
  type AdPlacement,
  type AnalyticsEventName,
  type PlatformAdapter,
} from './index';

export function createWebPlatformAdapter(): PlatformAdapter {
  const eventLog: { name: AnalyticsEventName; ts: number }[] = [];

  return {
    kind: 'web',
    ads: {
      isAvailable(): boolean {
        return true;
      },
      async showRewardedVideo(placement: AdPlacement): Promise<boolean> {
        // Web preview adapter grants the rewarded outcome after logging the hook;
        // M5 WeChat build swaps this implementation for wx.createRewardedVideoAd.
        void placement;
        return true;
      },
      shouldShowInterstitial(sessionSec: number, matchesSinceLast: number): boolean {
        return canShowInterstitialAd(sessionSec, matchesSinceLast);
      },
      recordInterstitialShown(): void {
        // Hook for M5 wx.createInterstitialAd
      },
    },
    share: {
      async shareChallenge(
        title: string,
        url: string,
        text: string,
      ): Promise<'shared' | 'copied' | 'failed'> {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            await navigator.share({ title, text, url });
            return 'shared';
          }
        } catch {
          // User cancelled native share sheet or unavailable -> fallback to clipboard
        }
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return 'copied';
          }
        } catch {
          // Clipboard restricted
        }
        return 'failed';
      },
    },
    analytics: {
      reportEvent(name: AnalyticsEventName, props?: Record<string, string | number | boolean>): void {
        eventLog.push({ name, ts: Date.now() });
        if (eventLog.length > 100) {
          eventLog.shift();
        }
        if (import.meta.env?.DEV) {
          console.debug('[analytics]', name, props ?? {});
        }
      },
      getRecentEvents() {
        return eventLog;
      },
    },
    haptics: {
      light(): void {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(14);
          }
        } catch {
          // Ignore unsupported vibrate
        }
      },
      medium(): void {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(28);
          }
        } catch {
          // Ignore unsupported vibrate
        }
      },
    },
  };
}
