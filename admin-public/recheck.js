import { clock, html, icon } from './ops.js';

/**
 * Кнопка «перепроверь сейчас» и судьба последней просьбы. Агент забирает просьбы раз в минуту;
 * пока он занят большим прогоном, просьба ждёт его конца.
 */
export function recheckControl({ recheck, action, label }) {
  if (recheck && !recheck.doneAt) {
    return recheck.takenAt
      ? html`<span class="ops-status warn">${icon('hourglass')}агент проверяет</span>`
      : html`<span class="ops-status">${icon('clock')}ждёт агента с ${clock(recheck.requestedAt)}</span>`;
  }
  return html`<button type="button" class="ops-btn sm" data-action="${action}">${icon('refresh-cw')}${label}</button>
    ${recheck
      ? recheck.ok
        ? html`<span class="t3">проверено в ${clock(recheck.doneAt)}${recheck.note ? `: ${recheck.note}` : ''}</span>`
        : html`<span class="ops-status danger">${icon('circle-alert')}не вышло${recheck.note ? `: ${recheck.note}` : ''}</span>`
      : ''}`;
}

export const RECHECK_HINT = 'Агент возьмётся в течение пары минут, а если занят сборкой — сразу после неё';
