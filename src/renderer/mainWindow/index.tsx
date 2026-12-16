import '@infra/tauriBridge/autoInject';

import React from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';

import bootstrapMainWindow from '../bootstrap/mainWindow';
import { applyPlatformTag } from '@renderer/common/appearance';
import { dismissSplash, removeSplashImmediately } from './core/splash';
import router from './router';

document.body.dataset.window = 'main';
// 平台样式先于启动占位层生效，不等待配置 IPC，避免 macOS 首帧再切换窗口观感。
applyPlatformTag();

const container = document.getElementById('root');
if (!container) {
    throw new Error('Root element not found');
}

const root = createRoot(container);
let appMounted = false;

// 首帧启动画面由 mainWindow.html 内联渲染，这里在 bootstrap 完成后才挂载主界面。
// #root 的底色与圆角由 mainWindow.html 的样式提供，避免白屏和透明四角漏出。

function renderErrorFallback(error: any, mode: 'error' | 'timeout' = 'error') {
    // 启动失败时立即撤掉启动层，保证错误页和重试按钮可见
    removeSplashImmediately();
    const errorMsg =
        error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error);
    const isTimeout = mode === 'timeout';
    root.render(
        <div
            style={{
                padding: 32,
                fontFamily: 'Segoe UI, sans-serif',
                background: '#18181b',
                borderRadius: 'var(--window-radius, 12px)',
                color: '#f4f4f5',
                height: '100vh',
                boxSizing: 'border-box',
                overflow: 'auto',
            }}
        >
            <h2 style={{ color: '#ef4444', marginTop: 0 }}>
                {isTimeout
                    ? '⏱️ 初始化超时 (Bootstrap Timeout)'
                    : '⚠️ 播放器初始化异常 (Renderer Error)'}
            </h2>
            <p style={{ color: '#a1a1aa' }}>
                {isTimeout
                    ? '初始化长时间未完成，可能是磁盘或后台服务响应缓慢。可以点击下方按钮重新加载：'
                    : '如果在启动过程中发生错误，请将以下堆栈信息反馈：'}
            </p>
            <pre
                style={{
                    background: '#09090b',
                    padding: 16,
                    borderRadius: 8,
                    border: '1px solid #27272a',
                    color: '#f87171',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                    fontSize: 13,
                }}
            >
                {errorMsg}
            </pre>
            <button
                style={{
                    marginTop: 16,
                    padding: '8px 16px',
                    borderRadius: 6,
                    background: '#3b82f6',
                    color: '#fff',
                    border: 'none',
                    cursor: 'pointer',
                }}
                onClick={() => window.location.reload()}
            >
                重新加载应用
            </button>
        </div>,
    );
}

window.addEventListener('error', (event) => {
    console.error('[MainWindow Error]', event.error || event.message);
    if (!appMounted) {
        renderErrorFallback(event.error || event.message);
    }
});

window.addEventListener('unhandledrejection', (event) => {
    console.error('[MainWindow UnhandledRejection]', event.reason);
    if (!appMounted) {
        renderErrorFallback(event.reason);
    }
});

// 启动兜底：bootstrap 卡死时给出可重试的出口；若随后初始化成功会自动切换为正常界面
const BOOTSTRAP_TIMEOUT = 20_000;
const bootstrapTimeoutTimer = setTimeout(() => {
    if (appMounted) return;
    console.error('[MainWindow Bootstrap Timeout]');
    renderErrorFallback(
        new Error(`bootstrap 在 ${BOOTSTRAP_TIMEOUT / 1000} 秒内未完成`),
        'timeout',
    );
}, BOOTSTRAP_TIMEOUT);

bootstrapMainWindow()
    .then(() => {
        clearTimeout(bootstrapTimeoutTimer);
        appMounted = true;
        root.render(
            <React.StrictMode>
                <RouterProvider router={router} />
            </React.StrictMode>,
        );
        // 等主界面完成首帧绘制后再淡出启动层，避免启动层先消失造成空窗闪烁
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                void dismissSplash();
            });
        });
    })
    .catch((err) => {
        clearTimeout(bootstrapTimeoutTimer);
        console.error('[MainWindow Bootstrap Failed]', err);
        renderErrorFallback(err);
    });
