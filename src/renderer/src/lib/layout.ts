import type { PageMode } from '../../../shared/types';

export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 1.4;
export const ZOOM_STEP = 0.1;

export interface Layout {
  count: number;
  gap: number;
  pageW: number;
  pageH: number;
  padX: number;
  padTop: number;
  padBottom: number;
  footerH: number;
  proseSize: number;
  headingSize: number;
  kickerSize: number;
  ruleSize: number;
  headerGap: number;
  radius: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function derive(n: number, pageW: number, pageH: number, gap: number, zoom: number): Layout {
  return {
    count: n,
    gap,
    pageW,
    pageH,
    padX: clamp(Math.round(pageW * 0.085), 25, 56),
    padTop: clamp(Math.round(pageH * 0.052), 20, 54),
    padBottom: clamp(Math.round(pageH * 0.022), 10, 22),
    footerH: clamp(Math.round(pageH * 0.052), 32, 56),
    proseSize: Math.round(clamp(pageW * 0.025, 15, 18.5) * zoom * 100) / 100,
    headingSize: clamp(Math.round(pageW * 0.068), 24, 44),
    kickerSize: Math.round(clamp(pageW * 0.0188, 10.5, 13) * 10) / 10,
    ruleSize: Math.round(clamp(pageW * 0.0172, 9.5, 12) * 10) / 10,
    headerGap: clamp(Math.round(pageW * 0.03), 14, 24),
    radius: clamp(Math.round(pageW * 0.008), 4, 6),
  };
}

/**
 * 根据舞台可用空间计算纸张几何：
 * - auto：宽屏优先 3 页，其次 2 页，至少 1 页；
 * - 手动：严格显示 1 / 2 / 3 页，窗口变窄时纸张等比缩小。
 */
export function computeLayout(
  availW: number,
  availH: number,
  mode: PageMode,
  zoom: number,
): Layout | null {
  if (availW < 120 || availH < 160) return null;
  if (mode === 'flow') return null;

  const baseHeight = Math.max(240, Math.floor(availH));
  const preferredW = Math.min(Math.floor(baseHeight * 0.62), 760);

  const attempt = (n: number, minFitW: number, allowShort: boolean): Layout | null => {
    const roughGap = clamp(Math.round(Math.min(preferredW, availW / n) * 0.045), 12, 30);
    const fitW = Math.floor((availW - roughGap * (n - 1)) / n);
    if (fitW < minFitW) return null;

    let pageW = Math.min(preferredW, fitW);
    let gap = clamp(Math.round(pageW * 0.045), 12, 30);
    if (pageW * n + gap * (n - 1) > availW + 1) {
      gap = clamp(Math.round(Math.min(pageW, fitW) * 0.045), 12, 30);
      pageW = Math.floor((availW - gap * (n - 1)) / n);
      if (pageW * n + gap * (n - 1) > availW + 1) pageW -= 1;
      if (pageW < minFitW) return null;
    }

    const pageH = Math.min(baseHeight, Math.floor(pageW / 0.58));
    if (!allowShort && pageH < 400) return null;
    if (pageH < 220) return null;

    return derive(n, pageW, pageH, gap, zoom);
  };

  if (mode === 'auto') {
    return (
      attempt(3, 390, false) ??
      attempt(2, 420, false) ??
      attempt(1, 200, true) ?? {
        ...derive(1, Math.max(200, Math.floor(availW)), Math.max(300, baseHeight), 0, zoom),
      }
    );
  }

  if (mode === 1) {
    return (
      attempt(1, 160, true) ??
      derive(1, Math.max(200, Math.floor(availW)), Math.max(300, baseHeight), 0, zoom)
    );
  }

  return (
    attempt(mode, 160, true) ??
    attempt(1, 160, true) ??
    derive(1, Math.max(200, Math.floor(availW)), Math.max(300, baseHeight), 0, zoom)
  );
}

export function clampZoomValue(value: number): number {
  return Math.round(clamp(value, ZOOM_MIN, ZOOM_MAX) * 100) / 100;
}

/**
 * 流式模式排版：单栏居中长页，宽度按浏览器阅读栏习惯封顶 860px，
 * 字号随缩放变化、不参与分页。返回的 Layout 只复用 CSS 变量字段（count 恒为 1）。
 */
export function computeFlowLayout(availW: number, zoom: number): Layout | null {
  if (availW < 120) return null;
  const pageW = clamp(Math.floor(availW - 24), 300, 860);
  return {
    count: 1,
    gap: 0,
    pageW,
    pageH: 0,
    padX: clamp(Math.round(pageW * 0.085), 24, 68),
    padTop: clamp(Math.round(pageW * 0.05), 26, 46),
    padBottom: 24,
    footerH: 0,
    proseSize: Math.round(clamp(17.2 * zoom, 13.5, 24) * 100) / 100,
    headingSize: clamp(Math.round(pageW * 0.048), 26, 36),
    kickerSize: Math.round(clamp(pageW * 0.0165, 11, 12.5) * 10) / 10,
    ruleSize: Math.round(clamp(pageW * 0.015, 10.5, 12) * 10) / 10,
    headerGap: clamp(Math.round(pageW * 0.034), 16, 28),
    radius: 6,
  };
}
