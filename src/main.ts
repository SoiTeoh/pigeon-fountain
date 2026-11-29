import './style.css';
import { tuning } from './config/tuning';
import { getCampaignLevel } from './content/levels/campaign';
import { STRINGS_ZH } from './content/strings.zh';
import { InputController, toWorldStepInput } from './core/input';
import { ReplayRecorder, type ReplayData } from './core/replay';
import { generateRandomSeed } from './core/rng';
import { SoundEngine } from './game/audio';
import {
  didPlayerWinRace,
  evaluateCampaignStars,
  getMaxRivalControl,
  shouldAdvanceSimulation,
} from './game/rules';
import { PigeonFountainWorld } from './game/world';
import {
  buildDailyChallengeSpec,
  computeDailyChallengeScore,
} from './meta/daily';
import {
  computeMatchSeedReward,
  evaluateNewlyUnlockedDeeds,
  getLocalDateKey,
  SKINS,
  type BadDeedId,
} from './meta/economy';
import {
  buildGhostChallengeFromReplay,
  buildPkShareText,
  decodeGhostToken,
  encodeGhostToken,
  type GhostChallengeSpec,
} from './meta/ghost';
import {
  applyCampaignCompletion,
  applyDailyCompletion,
  applyEndlessCompletion,
  applyMetaMatchRewards,
  consumeDailyPlay,
  getDailyRemainingPlays,
  grantDailyBonusPlay,
  purchaseOrEquipSkin,
  readProgress,
  writeProgress,
  type GameMode,
  type StageId,
} from './platform/storage';
import { createWebPlatformAdapter } from './platform/web';
import { createInitialCameraState, stepCameraState } from './render/camera';
import { drawGameFrame } from './render/painter';
import {
  computeViewportLayout,
  HOME_UI,
  type HomeSubView,
  type PolaroidSnapshot,
} from './render/shared';
import { SceneManager } from './scenes/manager';

function hitRect(
  pt: { x: number; y: number },
  rect: { x: number; y: number; w: number; h: number },
): boolean {
  return pt.x >= rect.x && pt.x <= rect.x + rect.w && pt.y >= rect.y && pt.y <= rect.y + rect.h;
}

function hitCircle(
  pt: { x: number; y: number },
  circle: { x: number; y: number; r: number },
  pad = 6,
): boolean {
  return Math.hypot(pt.x - circle.x, pt.y - circle.y) <= circle.r + pad;
}

async function main(): Promise<void> {
  const canvasEl = document.getElementById('stage');
  if (!(canvasEl instanceof HTMLCanvasElement)) {
    throw new Error('Canvas element #stage not found');
  }
  const maybeCtx = canvasEl.getContext('2d');
  if (!maybeCtx) {
    throw new Error('2D rendering context unavailable');
  }
  const canvas: HTMLCanvasElement = canvasEl;
  const ctx: CanvasRenderingContext2D = maybeCtx;

  const params = new URLSearchParams(window.location.search);
  const debugMode = params.get('debug') === '1';
  const tuneMode = import.meta.env.DEV || params.has('tune');
  let activeTuning = tuning;
  if (tuneMode) {
    const { createRuntimeTuning, loadTuneOverrides, mountTunePanel } = await import(
      './platform/tunePanel'
    );
    activeTuning = createRuntimeTuning(loadTuneOverrides());
    mountTunePanel(activeTuning);
  }

  const sound = new SoundEngine();
  let progress = readProgress();
  let gameMode: GameMode = 'stage';
  let selectedStageId: StageId = 1;
  let selectedCampaignLevel: number = progress.unlockedCampaignLevel;
  let mapChapter: 1 | 2 | 3 = (Math.ceil(selectedCampaignLevel / 8) as 1 | 2 | 3) || 1;
  let world = new PigeonFountainWorld(gameMode, selectedStageId, activeTuning, generateRandomSeed(), selectedCampaignLevel);
  let replayRecorder: ReplayRecorder | null = null;
  const sceneManager = new SceneManager('title');
  let animTimeSec = 0;
  let soakAudioAcc = 0;
  let plugAudioAcc = 0;
  let heartbeatAcc = 0;
  let slowMoTimerSec = 0;
  let zoomOverrideTimerSec = 0;
  let resultAnimSec = 0;
  let worstSnapshot: PolaroidSnapshot | null = null;
  let pendingSnapPriority = 0;
  let pendingSnapCaption = '';
  let plugHintText: string | null = null;
  let plugHintTimerSec = 0;
  let plugGuideShownThisMatch = false;
  let tutContestShown = false;
  let tutSurgeShown = false;
  let showFingerDragHint = false;

  // Unified input controller (touch + keyboard)
  const isTouchOrMobile =
    typeof window !== 'undefined' &&
    (window.innerWidth <= 768 ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));
  const inputController = new InputController(
    isTouchOrMobile ? 'touch' : 'keyboard',
    activeTuning,
  );
  let dpr = 1;
  let logicalHeight: number = tuning.view.height;
  let safeTopPx = 0;
  let camera = createInitialCameraState(activeTuning);
  let homeSubView: HomeSubView = 'home';
  let coopTab: 'skins' | 'deeds' = 'skins';
  let assistActive = false;
  let lastMatchSeeds = 0;
  let lastFirstWinDoubled = false;
  let lastNewDeeds: readonly BadDeedId[] = [];
  const platform = createWebPlatformAdapter();
  let lastFinalReplay: ReplayData | null = null;
  let pkShareToast: string | null = null;
  let rewardTripled = false;
  let lastMatchSeedsRaw = 0;
  let matchesSinceInterstitial = 0;
  let sessionPlayingSec = 0;
  const rawPkToken = params.get('pk');
  let pendingGhost: GhostChallengeSpec | null = rawPkToken ? decodeGhostToken(rawPkToken) : null;
  let activeGhostChallenge: GhostChallengeSpec | null = null;
  platform.analytics.reportEvent('first_open');
  if (pendingGhost) {
    homeSubView = 'pk';
    platform.analytics.reportEvent('share_open', { challenger: pendingGhost.name });
  }

  function measureSafeTopPx(): number {
    try {
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top, 0px);pointer-events:none;visibility:hidden;';
      document.body.appendChild(probe);
      const px = probe.getBoundingClientRect().height;
      probe.remove();
      return Number.isFinite(px) ? Math.max(0, px) : 0;
    } catch {
      return 0;
    }
  }

  function resizeCanvas(): void {
    const vw = Math.max(240, window.innerWidth);
    const vh = Math.max(320, window.innerHeight);
    safeTopPx = measureSafeTopPx();
    logicalHeight = Math.max(640, Math.min(900, Math.round(tuning.view.width * (vh / vw))));
    const aspect = tuning.view.width / logicalHeight;

    let cssWidth = vw;
    let cssHeight = vh;
    if (vw > vh) {
      cssHeight = vh;
      cssWidth = cssHeight * aspect;
      if (cssWidth > vw) {
        cssWidth = vw;
        cssHeight = cssWidth / aspect;
      }
    }

    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = `${Math.floor(cssWidth)}px`;
    canvas.style.height = `${Math.floor(cssHeight)}px`;
    canvas.width = Math.round(tuning.view.width * dpr);
    canvas.height = Math.round(logicalHeight * dpr);
  }

  function toLogicalCoords(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const rx = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
    const ry = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
    return {
      x: Math.max(0, Math.min(tuning.view.width, rx * tuning.view.width)),
      y: Math.max(0, Math.min(logicalHeight, ry * logicalHeight)),
    };
  }

  function clearInputs(): void {
    inputController.clear();
  }

  function syncPreviewWorld(): void {
    const campArg = gameMode === 'stage' ? selectedCampaignLevel : undefined;
    world = new PigeonFountainWorld(gameMode, selectedStageId, activeTuning, generateRandomSeed(), campArg);
    replayRecorder = null;
  }

  function skipCampaignLevel(campIdx: number): void {
    const nextIdx = Math.min(24, campIdx + 1);
    if (progress.unlockedCampaignLevel < nextIdx) {
      progress = {
        ...progress,
        unlockedCampaignLevel: nextIdx,
      };
      writeProgress(progress);
    }
    assistActive = false;
    selectedCampaignLevel = nextIdx;
    selectedStageId = Math.min(4, Math.ceil(nextIdx / 8)) as StageId;
    mapChapter = (Math.ceil(nextIdx / 8) as 1 | 2 | 3) || 1;
    homeSubView = 'prelevel';
    syncPreviewWorld();
    sceneManager.transitionTo('title');
  }

  function startNewGame(
    mode: GameMode = gameMode,
    stageId: StageId = selectedStageId,
    campaignIdx: number = selectedCampaignLevel,
    enableAssist = assistActive,
    ghostChallenge: GhostChallengeSpec | null = activeGhostChallenge,
  ): void {
    sound.unlock();
    gameMode = mode;
    selectedStageId = stageId;
    activeGhostChallenge = ghostChallenge;
    lastFinalReplay = null;
    pkShareToast = null;
    rewardTripled = false;
    lastMatchSeedsRaw = 0;
    let aiReactionDelayBonusSec = 0;
    let useAssist = false;
    let dailyDateKeyArg: string | undefined;
    let matchSeed = ghostChallenge ? ghostChallenge.seed : generateRandomSeed();
    if (ghostChallenge) {
      dailyDateKeyArg = ghostChallenge.dailyDateKey;
      if (ghostChallenge.campaignLevel) {
        selectedCampaignLevel = ghostChallenge.campaignLevel;
      }
    } else if (mode === 'stage') {
      selectedCampaignLevel = Math.max(1, Math.min(24, Math.round(campaignIdx)));
      mapChapter = (Math.ceil(selectedCampaignLevel / 8) as 1 | 2 | 3) || 1;
      const losses = progress.consecutiveLosses[selectedCampaignLevel] ?? 0;
      if (losses >= 2) {
        aiReactionDelayBonusSec = activeTuning.assist.dynamicDelayBonusSec;
      }
      useAssist = losses >= 3 && enableAssist;
    } else if (mode === 'daily') {
      dailyDateKeyArg = getLocalDateKey();
      const spec = buildDailyChallengeSpec(dailyDateKeyArg);
      matchSeed = spec.seed;
      progress = consumeDailyPlay(progress, dailyDateKeyArg);
      writeProgress(progress);
    }
    const campArg = mode === 'stage' ? selectedCampaignLevel : undefined;
    world = new PigeonFountainWorld(mode, stageId, activeTuning, matchSeed, campArg, {
      aiReactionDelayBonusSec,
      assistEnabled: useAssist,
      dailyDateKey: dailyDateKeyArg,
      ghostChallenge: ghostChallenge ?? undefined,
    });
    replayRecorder = new ReplayRecorder(mode, stageId, matchSeed);
    platform.analytics.reportEvent(
      ghostChallenge ? 'pk_start' : mode === 'daily' ? 'daily_play' : 'level_start',
      { mode, stageId: campaignIdx },
    );
    soakAudioAcc = 0;
    plugAudioAcc = 0;
    heartbeatAcc = 0;
    slowMoTimerSec = 0;
    zoomOverrideTimerSec = 0;
    resultAnimSec = 0;
    worstSnapshot = null;
    pendingSnapPriority = 0;
    pendingSnapCaption = '';
    plugHintText = null;
    plugHintTimerSec = 0;
    plugGuideShownThisMatch = false;
    tutContestShown = false;
    tutSurgeShown = false;
    showFingerDragHint = mode === 'tutorial' && stageId === 1;
    if (mode === 'tutorial') {
      if (stageId === 1) {
        plugHintText = STRINGS_ZH.tutorial.tut1Drag;
        plugHintTimerSec = 5.5;
      } else if (stageId === 3) {
        plugHintText = STRINGS_ZH.tutorial.tut3Plug;
        plugHintTimerSec = 3.5;
      }
    }
    clearInputs();
    sceneManager.transitionTo('playing');
  }

  function returnToHome(): void {
    clearInputs();
    activeGhostChallenge = null;
    if (gameMode === 'tutorial') {
      gameMode = 'stage';
      selectedStageId = 1;
    }
    homeSubView = 'home';
    syncPreviewWorld();
    sceneManager.transitionTo('title');
  }

  function togglePause(): void {
    if (sceneManager.mode === 'playing') {
      clearInputs();
      sceneManager.transitionTo('paused');
      sound.playUiClick();
    } else if (sceneManager.mode === 'paused') {
      clearInputs();
      sound.resume();
      sceneManager.transitionTo('playing');
      sound.playUiClick();
    }
  }

  function computeMoveDir(): -1 | 0 | 1 {
    return inputController.peekMoveAxis();
  }

  function onPointerDown(e: PointerEvent): void {
    sound.unlock();
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      inputController.setInputMethod('touch');
    }
    const pt = toLogicalCoords(e.clientX, e.clientY);
    const layout = computeViewportLayout(logicalHeight, safeTopPx, activeTuning);

    if (sceneManager.mode === 'title') {
      if (homeSubView === 'home') {
        const topPt = { x: pt.x, y: pt.y - layout.hudOffsetY };
        if (hitRect(topPt, HOME_UI.dailyBtn)) {
          sound.playUiClick();
          homeSubView = 'daily';
          return;
        }
        if (hitRect(topPt, HOME_UI.coopBtn)) {
          sound.playUiClick();
          homeSubView = 'coop';
          return;
        }
        const botPt = { x: pt.x, y: pt.y - layout.bottomOffsetY };
        if (hitRect(botPt, HOME_UI.ctaBtn)) {
          sound.playUiClick();
          startNewGame('stage', selectedStageId, selectedCampaignLevel, assistActive, null);
          return;
        }
        if (hitRect(botPt, HOME_UI.navMapBtn)) {
          sound.playUiClick();
          homeSubView = 'map';
          return;
        }
        if (hitRect(botPt, HOME_UI.navEndlessBtn)) {
          sound.playUiClick();
          startNewGame('endless', 1, selectedCampaignLevel, false, null);
          return;
        }
        if (hitRect(botPt, HOME_UI.navTutorialBtn)) {
          sound.playUiClick();
          startNewGame('tutorial', 1, selectedCampaignLevel, false, null);
          return;
        }
        return;
      }

      const opt = { x: pt.x, y: pt.y - layout.overlayOffsetY };
      if (homeSubView === 'pk' && pendingGhost) {
        if (hitRect(opt, HOME_UI.preBackBtn)) {
          sound.playUiClick();
          pendingGhost = null;
          homeSubView = 'home';
          return;
        }
        if (hitRect(opt, HOME_UI.preStartBtn)) {
          sound.playUiClick();
          const g = pendingGhost;
          pendingGhost = null;
          startNewGame(g.mode, g.stageId, g.campaignLevel ?? 1, false, g);
        }
        return;
      }

      if (homeSubView === 'daily') {
        if (hitRect(opt, HOME_UI.preBackBtn)) {
          sound.playUiClick();
          homeSubView = 'home';
          return;
        }
        const rem = getDailyRemainingPlays(progress, getLocalDateKey());
        if (hitRect(opt, HOME_UI.preStartBtn)) {
          sound.playUiClick();
          if (rem > 0) {
            startNewGame('daily', 1, selectedCampaignLevel, false, null);
          } else {
            platform.analytics.reportEvent('ad_offer', { placement: 'daily_extra' });
            void platform.ads.showRewardedVideo('daily_extra').then((ok) => {
              if (ok) {
                platform.analytics.reportEvent('ad_complete', { placement: 'daily_extra' });
                progress = grantDailyBonusPlay(progress, getLocalDateKey());
                writeProgress(progress);
              }
            });
          }
        }
        return;
      }

      if (homeSubView === 'coop') {
        if (hitRect(opt, HOME_UI.mapBackBtn)) {
          sound.playUiClick();
          homeSubView = 'home';
          return;
        }
        if (hitRect(opt, HOME_UI.coopSkinsTab)) {
          sound.playUiClick();
          coopTab = 'skins';
          return;
        }
        if (hitRect(opt, HOME_UI.coopDeedsTab)) {
          sound.playUiClick();
          coopTab = 'deeds';
          return;
        }
        if (coopTab === 'skins') {
          for (let idx = 0; idx < SKINS.length; idx++) {
            const ry = 156 + idx * 82;
            const actionBtn = { x: 272, y: ry + 20, w: 72, h: 34 };
            if (hitRect(opt, actionBtn)) {
              const wasUnlocked = progress.unlockedSkins.includes(SKINS[idx].id);
              const nextProg = purchaseOrEquipSkin(progress, SKINS[idx].id);
              if (nextProg !== progress) {
                sound.playUiClick();
                if (!wasUnlocked) {
                  platform.analytics.reportEvent('skin_buy', { skin: SKINS[idx].id });
                }
                progress = nextProg;
                writeProgress(progress);
              }
              return;
            }
          }
        }
        return;
      }

      if (homeSubView === 'map') {
        if (hitRect(opt, HOME_UI.mapBackBtn)) {
          sound.playUiClick();
          homeSubView = 'home';
          return;
        }
        for (const tab of HOME_UI.mapChapterTabs) {
          if (hitRect(opt, tab)) {
            mapChapter = tab.chapter;
            sound.playUiClick();
            return;
          }
        }
        for (const node of HOME_UI.mapNodes) {
          const campIdx = (mapChapter - 1) * 8 + node.indexInChapter;
          if (hitCircle(opt, node, 8) && campIdx <= progress.unlockedCampaignLevel) {
            selectedCampaignLevel = campIdx;
            selectedStageId = Math.min(4, Math.max(1, mapChapter)) as StageId;
            gameMode = 'stage';
            syncPreviewWorld();
            homeSubView = 'prelevel';
            sound.playUiClick();
            return;
          }
        }
        return;
      }

      // prelevel
      if (hitRect(opt, HOME_UI.preBackBtn)) {
        sound.playUiClick();
        assistActive = false;
        homeSubView = 'map';
        return;
      }
      const lossesPre = progress.consecutiveLosses[selectedCampaignLevel] ?? 0;
      if (lossesPre >= 3 && hitRect(opt, HOME_UI.preAssistBtn)) {
        sound.playUiClick();
        assistActive = !assistActive;
        return;
      }
      if (lossesPre >= 3 && selectedCampaignLevel < 24 && hitRect(opt, HOME_UI.preSkipBtn)) {
        sound.playUiClick();
        skipCampaignLevel(selectedCampaignLevel);
        return;
      }
      if (hitRect(opt, HOME_UI.preStartBtn)) {
        sound.playUiClick();
        startNewGame('stage', selectedStageId, selectedCampaignLevel, assistActive);
      }
      return;
    }

    if (sceneManager.mode === 'paused') {
      const ui = tuning.ui.pause;
      const opt = { x: pt.x, y: pt.y - layout.overlayOffsetY };
      if (hitRect(opt, ui.resumeBtn)) {
        togglePause();
      } else if (hitRect(opt, ui.restartBtn)) {
        sound.playUiClick();
        startNewGame(gameMode, selectedStageId, selectedCampaignLevel);
      } else if (hitRect(opt, ui.homeBtn)) {
        sound.playUiClick();
        returnToHome();
      } else if (hitRect(opt, ui.controlToggleBtn)) {
        sound.playUiClick();
        progress = {
          ...progress,
          classicFourButtons: !progress.classicFourButtons,
        };
        writeProgress(progress);
      } else if (hitRect(opt, ui.reducedMotionBtn)) {
        sound.playUiClick();
        progress = {
          ...progress,
          reducedMotion: !progress.reducedMotion,
        };
        writeProgress(progress);
      }
      return;
    }

    if (sceneManager.mode === 'result') {
      const ui = tuning.ui.result;
      const opt = { x: pt.x, y: pt.y - layout.overlayOffsetY };
      const stageCleared =
        world.match.mode === 'stage' && didPlayerWinRace(world.match);
      const wonTut = world.match.mode === 'tutorial' && didPlayerWinRace(world.match);
      const campIdx = world.stage.campaignIndex ?? world.match.stageId;
      const hasNext = (stageCleared && campIdx < 24) || wonTut;

      if (hasNext && hitRect(opt, ui.primaryBtn)) {
        sound.playUiClick();
        if (world.match.mode === 'tutorial') {
          if (world.match.stageId < 3) {
            startNewGame('tutorial', (world.match.stageId + 1) as StageId);
          } else {
            startNewGame('stage', 1, 1);
          }
        } else {
          const nextCamp = Math.min(24, campIdx + 1);
          startNewGame('stage', Math.min(4, Math.ceil(nextCamp / 8)) as StageId, nextCamp);
        }
        return;
      }

      const leftBtn = hasNext ? ui.secondaryLeftBtn : ui.soloLeftBtn;
      const rightBtn = hasNext ? ui.secondaryRightBtn : ui.soloRightBtn;
      const canTriple = Boolean(lastMatchSeedsRaw > 0 && !rewardTripled);
      const maxRivalCtrl = getMaxRivalControl(world.match);
      const canExtra10s =
        world.match.mode === 'stage' &&
        !didPlayerWinRace(world.match) &&
        world.match.endReason === 'time_up' &&
        maxRivalCtrl - world.match.playerControl <= 20 &&
        !world.extraTimeUsed;

      if (hitRect(opt, leftBtn)) {
        if (world.match.mode === 'daily') {
          if (getDailyRemainingPlays(progress, getLocalDateKey()) > 0) {
            sound.playUiClick();
            startNewGame('daily', 1, selectedCampaignLevel, false, null);
          }
          return;
        }
        sound.playUiClick();
        startNewGame(gameMode, selectedStageId, selectedCampaignLevel, assistActive);
      } else if (hitRect(opt, rightBtn)) {
        sound.playUiClick();
        returnToHome();
      } else if (
        lastFinalReplay &&
        hitRect(opt, canTriple ? ui.shareLeftBtn : ui.shareBtn)
      ) {
        sound.playUiClick();
        const spec = buildGhostChallengeFromReplay(lastFinalReplay, {
          name: progress.nickname,
          skin: progress.equippedSkin,
          soakSec: world.match.soakSec,
          playerControl: world.match.playerControl,
          campaignLevel: world.stage.campaignIndex,
          dailyDateKey: world.match.mode === 'daily' ? getLocalDateKey() : undefined,
        });
        const shareUrl = `${window.location.origin}${window.location.pathname}?pk=${encodeGhostToken(spec)}`;
        const shareText = buildPkShareText(world.match.soakSec, shareUrl);
        pkShareToast = STRINGS_ZH.result.sharePkCopied;
        platform.analytics.reportEvent('share_click', { mode: world.match.mode });
        void platform.share.shareChallenge(STRINGS_ZH.title.heading, shareUrl, shareText);
        return;
      } else if (
        canTriple &&
        hitRect(opt, lastFinalReplay ? ui.tripleSeedBtn : ui.shareBtn)
      ) {
        sound.playUiClick();
        platform.analytics.reportEvent('ad_offer', { placement: 'triple_seeds' });
        void platform.ads.showRewardedVideo('triple_seeds').then((ok) => {
          if (ok && !rewardTripled) {
            platform.analytics.reportEvent('ad_complete', { placement: 'triple_seeds' });
            rewardTripled = true;
            const bonusSeeds = lastMatchSeedsRaw * 2;
            lastMatchSeeds += bonusSeeds;
            progress = applyMetaMatchRewards(progress, bonusSeeds, [], null);
            writeProgress(progress);
          }
        });
        return;
      } else if (canExtra10s && hitRect(opt, ui.extraTimeBtn)) {
        sound.playUiClick();
        platform.analytics.reportEvent('ad_offer', { placement: 'extra_10s' });
        void platform.ads.showRewardedVideo('extra_10s').then((ok) => {
          if (ok && world.grantExtraTime(10)) {
            platform.analytics.reportEvent('ad_complete', { placement: 'extra_10s' });
            sceneManager.transitionTo('playing');
          }
        });
        return;
      } else if (
        world.match.mode === 'stage' &&
        !didPlayerWinRace(world.match) &&
        (progress.consecutiveLosses[campIdx] ?? 0) >= 3 &&
        campIdx < 24
      ) {
        if (hitRect(opt, HOME_UI.resultAssistBtn)) {
          sound.playUiClick();
          platform.analytics.reportEvent('ad_offer', { placement: 'assist_buddy' });
          void platform.ads.showRewardedVideo('assist_buddy').then((ok) => {
            if (ok) {
              platform.analytics.reportEvent('ad_complete', { placement: 'assist_buddy' });
              assistActive = true;
              startNewGame('stage', selectedStageId, campIdx, true);
            }
          });
        } else if (hitRect(opt, HOME_UI.resultSkipBtn)) {
          sound.playUiClick();
          platform.analytics.reportEvent('ad_offer', { placement: 'skip_level' });
          void platform.ads.showRewardedVideo('skip_level').then((ok) => {
            if (ok) {
              platform.analytics.reportEvent('ad_complete', { placement: 'skip_level' });
              skipCampaignLevel(campIdx);
            }
          });
        }
      }
      return;
    }

    // Playing state: HUD buttons
    const hudPt = { x: pt.x, y: pt.y - layout.hudOffsetY };
    if (hitCircle(hudPt, tuning.ui.hud.muteBtn, 6)) {
      sound.muted = !sound.muted;
      return;
    }
    if (hitCircle(hudPt, tuning.ui.hud.pauseBtn, 6)) {
      togglePause();
      return;
    }

    const ctrl = tuning.ui.controls;
    const hitPad = ctrl.buttonHitPadPx;
    const rightZoneX = tuning.view.width * ctrl.dragZoneMaxXRatio;
    const botPt = { x: pt.x, y: pt.y - layout.bottomOffsetY };

    if (progress.classicFourButtons) {
      // Classic 4-button layout
      if (hitCircle(botPt, ctrl.jumpBtn, hitPad)) {
        inputController.tryTriggerButton(e.pointerId, 'jump', world.player.airborne, e.pointerType);
        return;
      }
      if (hitCircle(botPt, ctrl.bumpBtn, hitPad)) {
        inputController.tryTriggerButton(e.pointerId, 'bump', world.player.airborne, e.pointerType);
        return;
      }
      if (hitCircle(botPt, ctrl.leftBtn, hitPad)) {
        inputController.setMovePointer(e.pointerId, -1, false, pt.x, e.pointerType);
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events
        }
        return;
      }
      if (hitCircle(botPt, ctrl.rightBtn, hitPad)) {
        inputController.setMovePointer(e.pointerId, 1, false, pt.x, e.pointerType);
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events
        }
        return;
      }
    } else {
      // Right 40%: dual buttons only (no drag); Left 60% lower half: relative horizontal joystick
      if (pt.x >= rightZoneX) {
        if (hitCircle(botPt, ctrl.bumpBtn, hitPad)) {
          inputController.tryTriggerButton(e.pointerId, 'bump', world.player.airborne, e.pointerType);
          return;
        }
        if (hitCircle(botPt, ctrl.jumpBtn, hitPad)) {
          inputController.tryTriggerButton(e.pointerId, 'jump', world.player.airborne, e.pointerType);
          return;
        }
        return;
      }

      if (pt.y >= ctrl.dragZoneMinY + layout.bottomOffsetY * 0.5) {
        if (inputController.startJoystick(e.pointerId, pt.x, pt.y, e.pointerType)) {
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic pointer events
          }
        }
        return;
      }
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (sceneManager.mode !== 'playing') return;
    const pt = toLogicalCoords(e.clientX, e.clientY);
    if (inputController.updateJoystick(e.pointerId, pt.x, pt.y)) {
      return;
    }
    const entry = inputController.getMovePointer(e.pointerId);
    if (!entry) return;
    if (hitCircle(pt, tuning.ui.controls.leftBtn, tuning.ui.controls.buttonHitPadPx)) {
      inputController.updateMovePointer(e.pointerId, -1, pt.x);
    } else if (hitCircle(pt, tuning.ui.controls.rightBtn, tuning.ui.controls.buttonHitPadPx)) {
      inputController.updateMovePointer(e.pointerId, 1, pt.x);
    }
  }

  function onPointerEnd(e: PointerEvent): void {
    inputController.endPointer(e.pointerId);
  }

  function onKeyDown(e: KeyboardEvent): void {
    inputController.setInputMethod('keyboard');
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space'].includes(e.code)) {
      e.preventDefault();
    }

    if (sceneManager.mode === 'title' && (e.code === 'Space' || e.code === 'Enter')) {
      startNewGame(gameMode, selectedStageId);
      return;
    }

    if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
      if (sceneManager.mode === 'playing' || sceneManager.mode === 'paused') {
        togglePause();
        return;
      }
    }

    if (sceneManager.mode === 'paused') {
      if (e.code === 'KeyR' && !e.repeat) {
        startNewGame(gameMode, selectedStageId);
      } else if (e.code === 'Enter' && !e.repeat) {
        togglePause();
      }
      return;
    }

    if (sceneManager.mode === 'result') {
      if (e.code === 'KeyR' && !e.repeat) {
        startNewGame(gameMode, selectedStageId, selectedCampaignLevel);
      } else if (e.code === 'Enter' && !e.repeat) {
        const campIdx = world.stage.campaignIndex ?? world.match.stageId;
        const stageCleared =
          world.match.mode === 'stage' && didPlayerWinRace(world.match);
        if (stageCleared && campIdx < 24) {
          const nextCamp = campIdx + 1;
          startNewGame('stage', Math.min(4, Math.ceil(nextCamp / 8)) as StageId, nextCamp);
        } else {
          startNewGame(gameMode, selectedStageId, selectedCampaignLevel);
        }
      }
      return;
    }

    if (sceneManager.mode !== 'playing') return;

    sound.unlock();
    inputController.onKeyDown(e.code, e.repeat, world.player.airborne);
  }

  function onKeyUp(e: KeyboardEvent): void {
    inputController.onKeyUp(e.code);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerEnd);
  canvas.addEventListener('pointercancel', onPointerEnd);
  canvas.addEventListener('lostpointercapture', onPointerEnd);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => {
    clearInputs();
    sound.suspend();
    if (sceneManager.mode === 'playing') {
      sceneManager.transitionTo('paused');
    }
  });
  window.addEventListener('focus', () => {
    sound.resume();
  });
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearInputs();
      sound.suspend();
      if (sceneManager.mode === 'playing') {
        sceneManager.transitionTo('paused');
      }
    } else {
      sound.resume();
    }
  });

  resizeCanvas();

  let lastTimeMs = performance.now();
  let accumulatorMs = 0;

  function stepTitleDemo(dtMs: number): void {
    if (world.match.finished) {
      syncPreviewWorld();
    }
    const target =
      world.match.nozzles.find((n) => n.phase === 'ACTIVE') ??
      world.match.nozzles.find((n) => n.phase === 'WARNING') ??
      world.match.nozzles[1] ??
      world.match.nozzles[0];
    const dx = (target?.x ?? 195) - world.player.x;
    const nearRival = world.rivals.some(
      (r) => !r.airborne && r.respawnTimerSec <= 0 && Math.abs(r.x - world.player.x) <= activeTuning.pigeon.bumpReachPx - 8,
    );
    world.step(
      {
        moveDir: Math.abs(dx) > 6 ? (dx > 0 ? 1 : -1) : 0,
        bumpPressed: nearRival && world.player.bumpCooldownSec <= 0,
        jumpPressed: false,
      },
      dtMs,
    );
  }

  function stepSimulation(dtMs: number): void {
    if (sceneManager.mode === 'title' && homeSubView === 'home') {
      stepTitleDemo(dtMs);
      return;
    }
    if (!shouldAdvanceSimulation(sceneManager.mode)) return;

    const dtSec = dtMs / 1000;
    animTimeSec += dtSec;
    sessionPlayingSec += dtSec;

    const unifiedInput = inputController.consumeFrameInput();
    replayRecorder?.recordFrame(unifiedInput);
    const events = world.step(toWorldStepInput(unifiedInput), dtMs);

    if (plugHintTimerSec > 0) {
      plugHintTimerSec = Math.max(0, plugHintTimerSec - dtSec);
      if (plugHintTimerSec === 0) plugHintText = null;
    }

    if (
      gameMode === 'tutorial' &&
      selectedStageId === 1 &&
      (world.match.elapsedSec >= 5.5 || Math.abs(world.player.vx) > 40)
    ) {
      showFingerDragHint = false;
    }

    if (gameMode === 'tutorial' && selectedStageId === 2) {
      if (!tutContestShown && events.occupant === 'contested') {
        tutContestShown = true;
        plugHintText = STRINGS_ZH.tutorial.tut2Bump;
        plugHintTimerSec = 3.0;
      }
      if (!tutSurgeShown && events.enteredPhases.includes('SURGE_WARN')) {
        tutSurgeShown = true;
        plugHintText = STRINGS_ZH.tutorial.tut2Dodge;
        plugHintTimerSec = 2.5;
      }
    }

    if (
      !plugGuideShownThisMatch &&
      !(gameMode === 'tutorial' && selectedStageId < 3) &&
      progress.plugSuccessCount < 3 &&
      world.match.nozzles.some((n) => n.phase === 'IDLE' || n.phase === 'WARNING')
    ) {
      plugGuideShownThisMatch = true;
      plugHintText = STRINGS_ZH.hud.plugGuideFirst;
      plugHintTimerSec = 2.5;
    }

    if (events.plugStarted) {
      platform.analytics.reportEvent('plug_used', { mode: world.match.mode });
      if (progress.plugSuccessCount === 0) {
        plugHintText = STRINGS_ZH.hud.plugSuccessFirst;
        plugHintTimerSec = 2.5;
      }
      progress = {
        ...progress,
        plugSuccessCount: progress.plugSuccessCount + 1,
      };
      writeProgress(progress);
    }

    if (events.bumpedHit || events.bumpedWhiff) {
      sound.playBump(events.bumpedHit);
      if (events.bumpedHit && !progress.reducedMotion) {
        platform.haptics.medium();
      }
    }
    if (events.jumped) {
      sound.playJump();
    }
    if (events.slammed) {
      sound.playButtSlam();
    }
    if (events.propSmashed) {
      sound.playPropSmash();
    }
    if (events.cornPickedUp) {
      sound.playCornPickup();
    }
    if (events.redCrestCharged) {
      sound.playRedCrestCharge();
    }
    for (const phase of events.enteredPhases) {
      if (phase === 'WARNING') sound.playBubble();
      else if (phase === 'ACTIVE') sound.playFountainStart();
      else if (phase === 'SURGE_WARN') sound.playSurgeWarn();
      else if (phase === 'SURGE') sound.playSurgeBlast();
    }
    if (events.playerHitBySurge) {
      sound.playLaunchSquawk(false);
    }
    if (events.aiHitBySurge || events.angledCannonLaunch) {
      sound.playLaunchSquawk(true);
    }

    if (events.enteredActiveWater) {
      sound.playPigeonCoo(Math.floor(Math.random() * 3));
    }
    if (events.plugBigUlt) {
      slowMoTimerSec = 0.3;
      zoomOverrideTimerSec = 0.35;
      if (4 >= (worstSnapshot?.priority ?? 0) && 4 > pendingSnapPriority) {
        pendingSnapPriority = 4;
        pendingSnapCaption = STRINGS_ZH.result.snapBigUlt;
      }
    } else if (events.aiHitBySurge || events.angledCannonLaunch) {
      if (3 >= (worstSnapshot?.priority ?? 0) && 3 > pendingSnapPriority) {
        pendingSnapPriority = 3;
        pendingSnapCaption = STRINGS_ZH.result.snapSabotage;
      }
    } else if (events.playerHitBySurge) {
      if (2 >= (worstSnapshot?.priority ?? 0) && 2 > pendingSnapPriority) {
        pendingSnapPriority = 2;
        pendingSnapCaption = STRINGS_ZH.result.snapLaunched;
      }
    } else if (events.occupant === 'player' && world.match.playerControl >= 80) {
      if (1 > (worstSnapshot?.priority ?? 0) && 1 > pendingSnapPriority) {
        pendingSnapPriority = 1;
        pendingSnapCaption = STRINGS_ZH.result.snapWin;
      }
    }
    if (events.angryWarnTriggered) {
      sound.playFountainAngry();
    }
    if (world.plug.activeSlotIndex !== null) {
      plugAudioAcc += dtSec;
      if (plugAudioAcc >= 0.18) {
        plugAudioAcc = 0;
        sound.playPlugChargeTick(world.plug.holdSec / activeTuning.plug.maxDurationSec);
      }
    } else {
      plugAudioAcc = 0;
    }

    const highTension =
      Math.max(world.match.playerControl, getMaxRivalControl(world.match)) >=
      activeTuning.control.flashThreshold;
    sound.stepBgm(dtSec, highTension);
    if (highTension) {
      heartbeatAcc += dtSec;
      if (heartbeatAcc >= 0.55) {
        heartbeatAcc = 0;
        sound.playHeartbeat();
      }
    } else {
      heartbeatAcc = 0;
    }

    if (events.occupant === 'player') {
      soakAudioAcc += dtSec;
      if (soakAudioAcc >= 0.42) {
        soakAudioAcc = 0;
        sound.playSoakTick(events.combo);
      }
    } else {
      soakAudioAcc = 0;
    }

    if (world.match.finished) {
      lastFinalReplay = replayRecorder?.finalize(world.getStateHash()) ?? null;
      resultAnimSec = 0;
      matchesSinceInterstitial += 1;
      if (platform.ads.shouldShowInterstitial(sessionPlayingSec, matchesSinceInterstitial)) {
        platform.ads.recordInterstitialShown();
        matchesSinceInterstitial = 0;
      }
      platform.analytics.reportEvent(
        world.ghostChallenge ? 'pk_end' : 'level_end',
        {
          mode: world.match.mode,
          won: didPlayerWinRace(world.match),
          control: Math.round(world.match.playerControl),
        },
      );
      if (!worstSnapshot && pendingSnapPriority === 0) {
        pendingSnapPriority = 1;
        pendingSnapCaption = didPlayerWinRace(world.match)
          ? STRINGS_ZH.result.snapWin
          : STRINGS_ZH.result.snapLose;
      }
      if (!didPlayerWinRace(world.match)) {
        sound.playLoseCloud();
      }
      sceneManager.transitionTo('result');
      clearInputs();
      if (world.match.mode === 'tutorial') {
        const wonTut = didPlayerWinRace(world.match);
        const today = getLocalDateKey();
        const newly = evaluateNewlyUnlockedDeeds(world.match, wonTut, undefined, progress.unlockedDeeds);
        const reward = computeMatchSeedReward(
          world.match,
          wonTut,
          wonTut ? 3 : 0,
          wonTut && progress.lastFirstWinDate !== today,
          newly,
        );
        lastMatchSeeds = reward.totalSeeds;
        lastMatchSeedsRaw = reward.matchSeeds;
        lastFirstWinDoubled = reward.firstWinDoubled;
        lastNewDeeds = newly;
        if (wonTut) {
          const nextTut =
            world.match.stageId === 1 ? 2 : world.match.stageId === 2 ? 3 : 'done';
          progress = {
            ...progress,
            tutorialStep: nextTut,
          };
        }
        progress = applyMetaMatchRewards(
          progress,
          reward.totalSeeds,
          newly,
          reward.firstWinDoubled ? today : null,
        );
      } else if (world.match.mode === 'stage') {
        const campIdx = world.stage.campaignIndex ?? world.match.stageId;
        const campLevel = getCampaignLevel(campIdx);
        const won = didPlayerWinRace(world.match);
        const { stars } = evaluateCampaignStars(world.match, world.stage, campLevel.goalDefs);
        if (won) {
          assistActive = false;
        }
        progress = applyCampaignCompletion(
          progress,
          campIdx,
          Math.round(world.match.playerControl),
          stars,
          won,
        );
        const today = getLocalDateKey();
        const newly = evaluateNewlyUnlockedDeeds(world.match, won, campIdx, progress.unlockedDeeds);
        const reward = computeMatchSeedReward(
          world.match,
          won,
          stars,
          won && progress.lastFirstWinDate !== today,
          newly,
        );
        lastMatchSeeds = reward.totalSeeds;
        lastMatchSeedsRaw = reward.matchSeeds;
        lastFirstWinDoubled = reward.firstWinDoubled;
        lastNewDeeds = newly;
        progress = applyMetaMatchRewards(
          progress,
          reward.totalSeeds,
          newly,
          reward.firstWinDoubled ? today : null,
        );
      } else if (world.match.mode === 'daily') {
        const today = getLocalDateKey();
        const wonDaily = didPlayerWinRace(world.match);
        const dailyScore = computeDailyChallengeScore(world.match, wonDaily);
        const newly = evaluateNewlyUnlockedDeeds(world.match, wonDaily, undefined, progress.unlockedDeeds);
        const reward = computeMatchSeedReward(
          world.match,
          wonDaily,
          wonDaily ? 3 : 1,
          wonDaily && progress.lastFirstWinDate !== today,
          newly,
        );
        lastMatchSeeds = reward.totalSeeds;
        lastMatchSeedsRaw = reward.matchSeeds;
        lastFirstWinDoubled = reward.firstWinDoubled;
        lastNewDeeds = newly;
        progress = applyDailyCompletion(progress, today, dailyScore);
        progress = applyMetaMatchRewards(
          progress,
          reward.totalSeeds,
          newly,
          reward.firstWinDoubled ? today : null,
        );
      } else {
        const today = getLocalDateKey();
        const newly = evaluateNewlyUnlockedDeeds(world.match, true, undefined, progress.unlockedDeeds);
        const reward = computeMatchSeedReward(
          world.match,
          true,
          1,
          progress.lastFirstWinDate !== today,
          newly,
        );
        lastMatchSeeds = reward.totalSeeds;
        lastMatchSeedsRaw = reward.matchSeeds;
        lastFirstWinDoubled = reward.firstWinDoubled;
        lastNewDeeds = newly;
        progress = applyEndlessCompletion(progress, world.match.score);
        progress = applyMetaMatchRewards(
          progress,
          reward.totalSeeds,
          newly,
          reward.firstWinDoubled ? today : null,
        );
      }
      writeProgress(progress);
    }
  }

  function frame(nowMs: number): void {
    const elapsed = Math.min(tuning.loop.maxFrameDtMs, Math.max(0, nowMs - lastTimeMs));
    lastTimeMs = nowMs;
    const elapsedSec = elapsed / 1000;
    if (slowMoTimerSec > 0) {
      slowMoTimerSec = Math.max(0, slowMoTimerSec - elapsedSec);
      accumulatorMs += elapsed * 0.35;
    } else {
      accumulatorMs += elapsed;
    }
    if (zoomOverrideTimerSec > 0) {
      zoomOverrideTimerSec = Math.max(0, zoomOverrideTimerSec - elapsedSec);
    }

    while (accumulatorMs >= tuning.loop.fixedDtMs) {
      stepSimulation(tuning.loop.fixedDtMs);
      accumulatorMs -= tuning.loop.fixedDtMs;
    }

    if (sceneManager.mode === 'title') {
      animTimeSec += elapsedSec;
    } else if (sceneManager.mode === 'result') {
      resultAnimSec += elapsedSec;
    }

    camera = stepCameraState(
      camera,
      world,
      elapsedSec,
      activeTuning,
      zoomOverrideTimerSec > 0 ? 1.45 : null,
    );

    const activeDir = computeMoveDir();
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawGameFrame(
      ctx,
      world,
      {
        screenMode: sceneManager.mode,
        homeSubView,
        mapChapter,
        selectedCampaignLevel,
        gameMode,
        selectedStageId,
        progress,
        muted: sound.muted,
        debug: debugMode,
        animTimeSec,
        leftPressed: activeDir === -1,
        rightPressed: activeDir === 1,
        lastInputMethod: inputController.getLastInputMethod(),
        classicFourButtons: progress.classicFourButtons,
        joystick: inputController.getJoystickVisual(),
        plugHintText,
        showFingerDragHint,
        logicalHeight,
        safeTopPx,
        camera,
        snapshot: worstSnapshot,
        resultAnimSec,
        assistActive,
        reducedMotion: progress.reducedMotion,
        coopTab,
        lastMatchSeeds,
        lastFirstWinDoubled,
        lastNewDeeds,
        dailyDateKey: getLocalDateKey(),
        pendingGhost,
        pkShareToast,
        hasReplayToShare: Boolean(lastFinalReplay),
        canTripleSeeds: lastMatchSeedsRaw > 0,
        rewardTripled,
      },
      activeTuning,
    );
    ctx.restore();

    if (pendingSnapPriority > (worstSnapshot?.priority ?? 0)) {
      try {
        const snapCanvas = document.createElement('canvas');
        snapCanvas.width = 216;
        snapCanvas.height = 86;
        const sctx = snapCanvas.getContext('2d');
        if (sctx) {
          const layout = computeViewportLayout(logicalHeight, safeTopPx, activeTuning);
          const cropY = Math.max(0, (tuning.scene.groundY - 148 + layout.worldBaselineShiftY) * dpr);
          const cropH = Math.min(canvas.height - cropY, 175 * dpr);
          sctx.drawImage(canvas, 0, cropY, canvas.width, cropH, 0, 0, 216, 86);
          worstSnapshot = {
            canvas: snapCanvas,
            caption: pendingSnapCaption,
            priority: pendingSnapPriority,
          };
        }
      } catch {
        // Ignore offscreen snapshot errors
      }
      pendingSnapPriority = 0;
    }

    window.requestAnimationFrame(frame);
  }

  if (progress.tutorialStep !== 'done') {
    startNewGame('tutorial', progress.tutorialStep);
  }

  window.requestAnimationFrame(frame);
}

void main();
