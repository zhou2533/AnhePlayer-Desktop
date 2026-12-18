// 用最小 DOM/时钟桩验证启动页控制器：偏好同步、品牌缓存、阶段进度与淡出时机。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createElement(tagName = 'div') {
    const attributes = new Map();
    const classes = new Set();
    const children = [];
    const element = {
        tagName: tagName.toUpperCase(),
        id: '',
        textContent: '',
        style: {},
        isConnected: false,
        parentNode: null,
        children,
        classList: {
            add: (name) => classes.add(name),
            remove: (name) => classes.delete(name),
            toggle: (name, force) => {
                const next = force === undefined ? !classes.has(name) : Boolean(force);
                if (next) classes.add(name);
                else classes.delete(name);
                return next;
            },
            contains: (name) => classes.has(name),
        },
        setAttribute: (name, value) => attributes.set(name, String(value)),
        getAttribute: (name) => (attributes.has(name) ? attributes.get(name) : null),
        appendChild(child) {
            child.parentNode = element;
            child.isConnected = true;
            children.push(child);
            return child;
        },
        remove() {
            if (element.parentNode) {
                const index = element.parentNode.children.indexOf(element);
                if (index >= 0) element.parentNode.children.splice(index, 1);
            }
            element.isConnected = false;
            element.parentNode = null;
        },
    };
    return element;
}

function createEnv({ now = 0, reducedMotion = false, i18nInitialized = true } = {}) {
    const clock = { now };
    let timerSeq = 0;
    const timers = new Map();
    const setTimeoutFake = (callback, ms) => {
        const id = ++timerSeq;
        timers.set(id, { at: clock.now + ms, callback });
        return id;
    };
    const clearTimeoutFake = (id) => timers.delete(id);
    const advance = async (ms) => {
        const target = clock.now + ms;
        await flush();
        for (;;) {
            const next = [...timers.entries()].sort(([, left], [, right]) => left.at - right.at)[0];
            if (!next || next[1].at > target) break;
            const [id, timer] = next;
            timers.delete(id);
            clock.now = timer.at;
            timer.callback();
            await flush();
        }
        clock.now = target;
        await flush();
    };

    const storage = new Map();
    const localStorage = {
        getItem: (key) => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key),
    };
    const syncKV = {
        get: (key) => (storage.has(key) ? JSON.parse(storage.get(key)) : null),
        set: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
    };

    const i18nState = { initialized: i18nInitialized };
    const dictionary = {
        'splash.tagline': '译：标语',
        'splash.progress_label': '译：启动进度',
        'splash.stage_config': '译：初始化配置',
        'splash.stage_services': '译：核心服务',
        'splash.stage_player': '译：恢复播放',
        'splash.stage_ready': '译：准备就绪',
    };
    const i18n = {
        isInitialized: () => i18nState.initialized,
        t: (key) => dictionary[key] ?? key,
    };

    const documentElement = createElement('html');
    const body = createElement('body');
    documentElement.appendChild(body);

    const nodes = {
        '#app-splash-brand': createElement('div'),
        '#app-splash-tagline': createElement('div'),
        '#app-splash-stage': createElement('div'),
        '#app-splash-version': createElement('span'),
        '.app-splash__progress': createElement('div'),
        '.app-splash__progress-fill': createElement('div'),
    };
    const splashEl = createElement('div');
    splashEl.id = 'app-splash';
    splashEl.querySelector = (selector) => nodes[selector] ?? null;
    const originalRemove = splashEl.remove.bind(splashEl);
    splashEl.remove = () => {
        originalRemove();
        byId.delete('app-splash');
    };
    body.appendChild(splashEl);
    const byId = new Map([['app-splash', splashEl]]);

    const document = {
        documentElement,
        body,
        getElementById: (id) => byId.get(id) ?? null,
        createElement,
    };
    const window = {
        setTimeout: setTimeoutFake,
        clearTimeout: clearTimeoutFake,
        matchMedia: (query) => ({
            matches: reducedMotion && query.includes('prefers-reduced-motion'),
        }),
        location: { reload: () => {} },
    };
    const customRequire = (request) => {
        if (request === '@infra/i18n/renderer') return { __esModule: true, default: i18n };
        if (request === '@renderer/common/kvStore') return { syncKV };
        throw new Error(`unexpected import: ${request}`);
    };

    const file = path.resolve(__dirname, '../src/renderer/mainWindow/core/splash.ts');
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
    });
    const module = { exports: {} };
    vm.runInNewContext(
        outputText,
        {
            module,
            exports: module.exports,
            require: customRequire,
            performance: { now: () => clock.now },
            window,
            document,
            localStorage,
            setTimeout: setTimeoutFake,
            clearTimeout: clearTimeoutFake,
            Date,
            Math,
            console,
        },
        { filename: 'splash.ts' },
    );

    return {
        splash: module.exports,
        clock,
        advance,
        storage,
        document,
        documentElement,
        window,
        nodes,
        splashEl,
        i18nState,
    };
}

function createConfig(initial) {
    const values = { ...initial };
    let onUpdate = null;
    return {
        api: {
            getConfigByKey: (key) => values[key],
            onConfigUpdated: (callback) => {
                onUpdate = callback;
            },
        },
        update(key, value) {
            values[key] = value;
            onUpdate?.({ [key]: value });
        },
    };
}

test('applySplashPreference 同步开关、品牌缓存并响应配置变化', () => {
    const env = createEnv();
    const config = createConfig({
        'customize.showSplashScreen': true,
        'customize.brandName': '  我的播放器  ',
    });
    const enabled = env.splash.applySplashPreference(config.api);
    assert.equal(enabled, true);
    assert.equal(env.storage.get('app.showSplashScreen'), 'true');
    assert.equal(JSON.parse(env.storage.get('app.showSplashBrandName')), '我的播放器');
    assert.equal(env.documentElement.classList.contains('splash-disabled'), false);

    config.update('customize.showSplashScreen', false);
    assert.equal(env.storage.get('app.showSplashScreen'), 'false');
    assert.equal(env.documentElement.classList.contains('splash-disabled'), true);
    assert.equal(env.splashEl.isConnected, false);

    // 启动页已移除后更新品牌名，仍需写入下次启动的首帧缓存。
    config.update('customize.brandName', '新品牌');
    assert.equal(JSON.parse(env.storage.get('app.showSplashBrandName')), '新品牌');
});

test('updateSplashMeta 更新品牌、版本、标语并回退默认品牌', () => {
    const env = createEnv();
    env.splash.updateSplashMeta({ brandName: 'Anhe Custom', version: '1.2.0' });
    assert.equal(env.nodes['#app-splash-brand'].textContent, 'Anhe Custom');
    assert.equal(env.splashEl.getAttribute('aria-label'), 'Anhe Custom');
    assert.equal(env.nodes['#app-splash-version'].textContent, 'v1.2.0');
    assert.equal(env.nodes['#app-splash-tagline'].textContent, '译：标语');
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-label'), '译：启动进度');
    assert.equal(JSON.parse(env.storage.get('app.showSplashBrandName')), 'Anhe Custom');

    env.splash.updateSplashMeta({ brandName: '   ' });
    assert.equal(env.nodes['#app-splash-brand'].textContent, 'AnhePlayer');
    assert.equal(env.splashEl.getAttribute('aria-label'), 'AnhePlayer');
    assert.equal(JSON.parse(env.storage.get('app.showSplashBrandName')), 'AnhePlayer');
});

test('setSplashStage 更新阶段文案并将进度限制在 0-100', () => {
    const env = createEnv();
    env.splash.setSplashStage('services', 42);
    assert.equal(env.nodes['#app-splash-stage'].textContent, '译：核心服务');
    assert.equal(env.nodes['.app-splash__progress-fill'].style.width, '42%');
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-valuenow'), '42');

    env.splash.setSplashStage('ready', 150);
    assert.equal(env.nodes['#app-splash-stage'].textContent, '译：准备就绪');
    assert.equal(env.nodes['.app-splash__progress-fill'].style.width, '100%');
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-valuenow'), '100');

    env.splash.setSplashStage('config', -10);
    assert.equal(env.nodes['.app-splash__progress-fill'].style.width, '0%');
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-valuenow'), '0');
});

test('i18n 未初始化时使用内置文案回退', () => {
    const env = createEnv({ i18nInitialized: false });
    env.splash.updateSplashMeta({ brandName: 'Test', version: '1.0.0' });
    env.splash.setSplashStage('player', 72);
    assert.equal(env.nodes['#app-splash-tagline'].textContent, '纯净音乐 · 随心播放');
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-label'), '启动进度');
    assert.equal(env.nodes['#app-splash-stage'].textContent, '正在恢复播放状态…');
});

test('dismissSplash 等待最短展示时长后淡出并移除启动层', async () => {
    const env = createEnv();
    env.clock.now = 100;
    let settled = false;
    const pending = env.splash.dismissSplash().then(() => {
        settled = true;
    });

    await env.advance(499);
    assert.equal(settled, false);
    assert.equal(env.splashEl.classList.contains('is-leaving'), false);

    await env.advance(1);
    assert.equal(env.nodes['.app-splash__progress'].getAttribute('aria-valuenow'), '100');
    assert.equal(env.splashEl.getAttribute('aria-hidden'), 'true');
    assert.equal(env.splashEl.classList.contains('is-leaving'), true);
    assert.equal(settled, false);

    await env.advance(319);
    assert.equal(settled, false);
    await env.advance(1);
    await flush();
    assert.equal(settled, true);
    assert.equal(env.splashEl.isConnected, false);
    assert.equal(env.document.getElementById('app-splash'), null);

    // 已移除后重复调用不抛错且立即完成。
    await env.splash.dismissSplash();
});

test('dismissSplash 在减少动态效果时缩短淡出等待', async () => {
    const env = createEnv({ reducedMotion: true });
    const pending = env.splash.dismissSplash();
    await env.advance(600);
    assert.equal(env.splashEl.classList.contains('is-leaving'), true);
    await env.advance(29);
    assert.equal(env.splashEl.isConnected, true);
    await env.advance(1);
    await pending;
    assert.equal(env.splashEl.isConnected, false);
});

test('removeSplashImmediately 立即移除且后续 dismissSplash 安全返回', async () => {
    const env = createEnv();
    env.splash.removeSplashImmediately();
    assert.equal(env.splashEl.isConnected, false);
    assert.equal(env.document.getElementById('app-splash'), null);
    await env.splash.dismissSplash();
});
