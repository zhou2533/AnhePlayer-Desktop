/**
 * 启动画面（Splash）控制器
 *
 * 首帧结构由 mainWindow.html 内联渲染，本模块负责：
 * - 同步配置开关与品牌名到 localStorage 镜像，供下次启动首帧直接应用
 * - 更新品牌名、标语、版本号、启动阶段文案与进度
 * - 初始化完成后按最短展示时长平滑淡出并移除启动层
 */
import i18n from '@infra/i18n/renderer';
import type { IAppConfigReader } from '@appTypes/infra/appConfig';
import { syncKV } from '@renderer/common/kvStore';

export type SplashStage = 'config' | 'services' | 'player' | 'ready';

const SPLASH_MIN_VISIBLE_MS = 600;
const SPLASH_LEAVE_MS = 320;
const DEFAULT_BRAND_NAME = 'AnhePlayer';
const DEFAULT_TAGLINE = '纯净音乐 · 随心播放';
const DEFAULT_PROGRESS_LABEL = '启动进度';

const STAGE_KEY_MAP: Record<SplashStage, string> = {
    config: 'splash.stage_config',
    services: 'splash.stage_services',
    player: 'splash.stage_player',
    ready: 'splash.stage_ready',
};

const STAGE_FALLBACK_MAP: Record<SplashStage, string> = {
    config: '正在初始化配置…',
    services: '正在加载核心服务与音源…',
    player: '正在恢复播放状态…',
    ready: '准备就绪',
};

let splashElement: HTMLElement | null = null;
let leaving = false;
const shownAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

function getSplash(): HTMLElement | null {
    if (splashElement?.isConnected) return splashElement;
    splashElement = document.getElementById('app-splash');
    return splashElement;
}

function translate(key: string, fallback: string): string {
    if (!i18n.isInitialized()) return fallback;
    try {
        const text = i18n.t(key);
        if (text && text !== key) return text;
    } catch {
        // i18n 异常时回退到内置文案，启动流程不能因此中断
    }
    return fallback;
}

function prefersReducedMotion(): boolean {
    return (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
}

function normalizeBrandName(value: string | null | undefined): string {
    return value?.trim() || DEFAULT_BRAND_NAME;
}

function cacheBrandName(value: string | null | undefined): string {
    const brand = normalizeBrandName(value);
    try {
        syncKV.set('app.showSplashBrandName', brand);
    } catch {
        // localStorage 不可用时忽略首帧缓存，仅影响下次启动首帧品牌名
    }
    return brand;
}

function updateProgress(el: HTMLElement, value: number) {
    const clamped = Math.max(0, Math.min(100, value));
    const fill = el.querySelector<HTMLElement>('.app-splash__progress-fill');
    if (fill) fill.style.width = `${clamped}%`;
    el.querySelector<HTMLElement>('.app-splash__progress')?.setAttribute(
        'aria-valuenow',
        String(Math.round(clamped)),
    );
}

function refreshTagline(el: HTMLElement) {
    const tagline = el.querySelector<HTMLElement>('#app-splash-tagline');
    if (!tagline) return;
    const next = translate('splash.tagline', DEFAULT_TAGLINE);
    if (tagline.textContent !== next) tagline.textContent = next;
}

function refreshProgressLabel(el: HTMLElement) {
    const progress = el.querySelector<HTMLElement>('.app-splash__progress');
    if (!progress) return;
    const next = translate('splash.progress_label', DEFAULT_PROGRESS_LABEL);
    if (progress.getAttribute('aria-label') !== next) progress.setAttribute('aria-label', next);
}

/** 根据配置开关决定是否展示启动页，并保持 localStorage 镜像与配置同步 */
export function applySplashPreference(appConfig: IAppConfigReader): boolean {
    const sync = (): boolean => {
        const enabled = appConfig.getConfigByKey('customize.showSplashScreen') !== false;
        syncKV.set('app.showSplashScreen', enabled);
        cacheBrandName(appConfig.getConfigByKey('customize.brandName'));
        document.documentElement.classList.toggle('splash-disabled', !enabled);
        if (!enabled) removeSplashImmediately();
        return enabled;
    };

    const enabled = sync();
    appConfig.onConfigUpdated((patch) => {
        if ('customize.showSplashScreen' in patch) sync();
        if ('customize.brandName' in patch) {
            updateSplashMeta({ brandName: appConfig.getConfigByKey('customize.brandName') });
        }
    });
    return enabled;
}

/** 更新启动页展示的品牌名、版本号（未传的字段保持不变） */
export function updateSplashMeta(meta: { brandName?: string | null; version?: string }): void {
    const el = getSplash();
    if (meta.brandName !== undefined) {
        const brand = cacheBrandName(meta.brandName);
        if (el) {
            const brandEl = el.querySelector<HTMLElement>('#app-splash-brand');
            if (brandEl) brandEl.textContent = brand;
            el.setAttribute('aria-label', brand);
        }
    }
    if (!el) return;

    if (meta.version) {
        const versionEl = el.querySelector<HTMLElement>('#app-splash-version');
        if (versionEl) versionEl.textContent = `v${meta.version}`;
    }

    refreshTagline(el);
    refreshProgressLabel(el);
}

/** 更新启动阶段文案与进度（0-100） */
export function setSplashStage(stage: SplashStage, progress: number): void {
    const el = getSplash();
    if (!el || leaving) return;

    const stageEl = el.querySelector<HTMLElement>('#app-splash-stage');
    if (stageEl) {
        const next = translate(STAGE_KEY_MAP[stage], STAGE_FALLBACK_MAP[stage]);
        if (stageEl.textContent !== next) stageEl.textContent = next;
    }
    refreshTagline(el);
    refreshProgressLabel(el);
    updateProgress(el, progress);
}

/** 立即移除启动层（配置关闭启动页或启动失败时使用） */
export function removeSplashImmediately(): void {
    const el = getSplash();
    if (el) el.remove();
    splashElement = null;
}

/** 初始化完成后淡出并移除启动层；不足最短展示时长时等待补足 */
export function dismissSplash(): Promise<void> {
    const el = getSplash();
    if (!el || leaving) return Promise.resolve();
    leaving = true;
    updateProgress(el, 100);
    refreshProgressLabel(el);

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const wait = Math.max(0, SPLASH_MIN_VISIBLE_MS - (now - shownAt));
    const leaveDelay = prefersReducedMotion() ? 30 : SPLASH_LEAVE_MS;

    return new Promise((resolve) => {
        window.setTimeout(() => {
            if (!el.isConnected) {
                resolve();
                return;
            }
            el.setAttribute('aria-hidden', 'true');
            el.classList.add('is-leaving');
            window.setTimeout(() => {
                el.remove();
                splashElement = null;
                resolve();
            }, leaveDelay);
        }, wait);
    });
}
