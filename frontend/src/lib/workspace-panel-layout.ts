export const MIN_RIGHT_PANEL_WIDTH = 320;
export const DEFAULT_RIGHT_PANEL_MAX_WIDTH = 560;
export const MIN_DESKTOP_PANEL_WIDTH = 420;
export const MIN_DESKTOP_PANEL_WITH_SIDEBAR_WIDTH = 360;

/**
 * Target width when Desktop preview is open and the left sidebar is collapsed:
 * half of the viewport width (clamped to a usable minimum).
 */
export function computeDesktopHalfScreenWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return MIN_DESKTOP_PANEL_WIDTH;
  }
  return Math.max(MIN_DESKTOP_PANEL_WIDTH, Math.round(viewportWidth * 0.5));
}

/**
 * Target right-panel width when the left sidebar is opened while a right panel
 * (especially Desktop preview) is visible, keeping both chat and preview comfortable.
 */
export function computeRightPanelWidthWithLeftSidebar(options: {
  viewportWidth: number;
  leftSidebarWidth: number;
  currentRightWidth: number;
  isDesktopTab: boolean;
}): number {
  const { viewportWidth, leftSidebarWidth, currentRightWidth, isDesktopTab } = options;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return currentRightWidth;
  }
  const available = Math.max(640, viewportWidth - Math.max(0, leftSidebarWidth));
  const maxComfortWidth = Math.floor(available * 0.46);
  const floorWidth = isDesktopTab ? MIN_DESKTOP_PANEL_WITH_SIDEBAR_WIDTH : MIN_RIGHT_PANEL_WIDTH;
  const shrunkTarget = Math.max(floorWidth, maxComfortWidth);

  if (isDesktopTab) {
    // Always shrink slightly from half-screen when the left sidebar opens so chat keeps room
    return Math.min(currentRightWidth, shrunkTarget);
  }
  return currentRightWidth > shrunkTarget ? shrunkTarget : currentRightWidth;
}

/**
 * Maximum user-draggable width for the right panel.
 * Desktop preview can stretch up to 65% of the workspace container; other tools cap at 560px / 50%.
 */
export function computeMaxRightPanelWidth(containerWidth: number, isDesktopTab: boolean): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return DEFAULT_RIGHT_PANEL_MAX_WIDTH;
  }
  if (isDesktopTab) {
    return Math.max(MIN_DESKTOP_PANEL_WIDTH, Math.floor(containerWidth * 0.65));
  }
  return Math.max(MIN_RIGHT_PANEL_WIDTH, Math.min(DEFAULT_RIGHT_PANEL_MAX_WIDTH, Math.floor(containerWidth * 0.5)));
}
