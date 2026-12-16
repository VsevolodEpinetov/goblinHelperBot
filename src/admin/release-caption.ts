import type { MessageEntity } from 'telegraf/types';

/**
 * Новая подпись поста релиза после правки имени студии или пака.
 *
 * Пост устроен так: строка «**Студия** (Месяц Год)», под ней курсивом пак, дальше теги.
 * Меняем только эти две строки, остальное оставляем как было. Разметку собираем заново:
 * жирная студия и курсивный пак; теги телеграм подсвечивает сам.
 */
export function rewriteCaption(input: {
  text: string;
  oldStudio: string;
  newStudio: string;
  oldPack: string | null;
  newPack: string | null;
}): { text: string; entities: MessageEntity[] } {
  const lines = input.text.split('\n');
  const lowerOld = input.oldStudio.toLowerCase();
  let studioIndex = lines.findIndex((line) => line.toLowerCase().includes(lowerOld));
  if (studioIndex < 0) studioIndex = 0;
  const studioLine = lines[studioIndex] ?? '';
  const studioAt = studioLine.toLowerCase().indexOf(lowerOld);
  if (studioAt >= 0) {
    lines[studioIndex] =
      studioLine.slice(0, studioAt) +
      input.newStudio +
      studioLine.slice(studioAt + input.oldStudio.length);
  } else {
    // Имени в строке нет (подпись правили руками) — меняем всё до скобки с месяцем.
    const bracket = studioLine.indexOf(' (');
    lines[studioIndex] = input.newStudio + (bracket >= 0 ? studioLine.slice(bracket) : '');
  }

  const packIndex = input.oldPack
    ? lines.findIndex((line, index) => index > studioIndex && line.trim() === input.oldPack?.trim())
    : -1;
  const newPack = input.newPack?.trim() || null;
  if (newPack && packIndex >= 0) lines[packIndex] = newPack;
  else if (newPack) lines.splice(studioIndex + 1, 0, newPack);
  else if (packIndex >= 0) lines.splice(packIndex, 1);

  const text = lines.join('\n');
  const lineStart = (index: number): number =>
    lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
  const entities: MessageEntity[] = [];
  const studioOffset = lineStart(studioIndex) + (lines[studioIndex] ?? '').indexOf(input.newStudio);
  if (input.newStudio.length > 0) {
    entities.push({ type: 'bold', offset: studioOffset, length: input.newStudio.length });
  }
  if (newPack) {
    const packLine = lines.indexOf(newPack, studioIndex + 1);
    if (packLine >= 0)
      entities.push({ type: 'italic', offset: lineStart(packLine), length: newPack.length });
  }
  return { text, entities };
}
