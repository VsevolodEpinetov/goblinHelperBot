import { z } from 'zod';

/**
 * Callback-схемы автопилота. Payload держим крошечным: у Telegram лимит
 * 64 байта на callback_data, а роутер ещё добавляет имя действия.
 */
export const autopilotCallback = z.discriminatedUnion('a', [
  // Превью поста: p — id поста.
  z.object({ a: z.literal('apGo'), p: z.number().int() }), // пустить сейчас
  z.object({ a: z.literal('apRw'), p: z.number().int() }), // переписать
  z.object({ a: z.literal('apDl'), p: z.number().int() }), // сдвинуть на сутки
  z.object({ a: z.literal('apKl'), p: z.number().int() }), // убить
  // Панель управления.
  z.object({ a: z.literal('apMenu') }),
  z.object({ a: z.literal('apMute'), s: z.enum(['all', 'chat', 'posts']), h: z.number().int() }),
  z.object({ a: z.literal('apUnmute') }),
  z.object({ a: z.literal('apQueue') }),
]);

export type AutopilotCallback = z.infer<typeof autopilotCallback>;
