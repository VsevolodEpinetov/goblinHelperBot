/**
 * Создание ссылки-инвойса Telegram Stars для мини-апки.
 *
 * В боте инвойс шлётся через ctx.replyWithInvoice — в вебе чата нет, поэтому
 * берём Bot API createInvoiceLink и отдаём клиенту URL, который он открывает
 * через tg.openInvoice. Это единственное место, где вебу нужен токен бота:
 * отправить сообщение им всё равно нельзя — метод создаёт только ссылку.
 *
 * Выдачу доступа веб НЕ делает: payload тот же, что у бота, и когда телеграм
 * пришлёт боту successful_payment, сработает его processSuccessfulPayment.
 * Это и есть правило «единственная истина об оплате — у бота» (P9).
 */

import type { PaymentPayloadT } from '../features/payments/schemas';
import { encodePayload } from '../features/payments/service';

export interface InvoiceLinkInput {
  botToken: string;
  payload: PaymentPayloadT;
  priceStars: number;
  title: string;
  description: string;
}

export async function createInvoiceLink(input: InvoiceLinkInput): Promise<string> {
  if (input.priceStars <= 0) throw new Error('цена должна быть положительной');

  const response = await fetch(`https://api.telegram.org/bot${input.botToken}/createInvoiceLink`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: input.title,
      description: input.description,
      payload: encodePayload(input.payload),
      provider_token: '', // Telegram Stars
      currency: 'XTR',
      prices: [{ label: input.title, amount: input.priceStars }],
    }),
  });

  const data = (await response.json()) as { ok: boolean; result?: string; description?: string };
  if (!data.ok || !data.result) {
    throw new Error(`createInvoiceLink: ${data.description ?? 'телеграм отказал'}`);
  }
  return data.result;
}
