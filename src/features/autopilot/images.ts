import { createCanvas, loadImage, registerFont } from 'canvas';

import { logger } from '../../core/observability';
import { db } from '../../db/client';

import { autopilotConfig } from './config';
import { logEvent } from './repo';

/**
 * Картинки для постов.
 *
 * Основной путь — КОМПОЗИЦИЯ из настоящего материала: рендеров студий, обложек,
 * цифр. Аудитория смотрит на рендеры каждый день и опознаёт сгенерированный
 * фэнтези-арт мгновенно, поэтому генерация — исключение, а не правило: мемы,
 * лор, баннеры.
 *
 * Кириллический текст всегда кладётся `canvas`-ом. Генераторы до сих пор
 * коверкают кириллицу, и текст на картинке — единственное, что читатель
 * рассматривает вблизи.
 */

export interface ImageProvider {
  readonly name: string;
  generate(prompt: string): Promise<Buffer>;
}

class NoopProvider implements ImageProvider {
  readonly name = 'none';
  generate(): Promise<Buffer> {
    return Promise.reject(new Error('image provider is not configured (IMAGE_PROVIDER=none)'));
  }
}

/** FLUX через fal.ai. Тонкая обёртка: провайдер меняется одной строкой. */
class FalProvider implements ImageProvider {
  readonly name = 'fal';
  constructor(private readonly key: string) {}

  async generate(prompt: string): Promise<Buffer> {
    const res = await fetch('https://fal.run/fal-ai/flux/schnell', {
      method: 'POST',
      headers: {
        Authorization: `Key ${this.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt, image_size: 'landscape_4_3', num_images: 1 }),
    });
    if (!res.ok) {
      throw new Error(`fal.ai responded ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as { images?: { url: string }[] };
    const url = data.images?.[0]?.url;
    if (!url) throw new Error('fal.ai returned no image');
    const img = await fetch(url);
    return Buffer.from(await img.arrayBuffer());
  }
}

let provider: ImageProvider | undefined;

export function imageProvider(): ImageProvider {
  if (!provider) {
    const cfg = autopilotConfig();
    provider =
      cfg.image.provider === 'fal' && cfg.image.falKey
        ? new FalProvider(cfg.image.falKey)
        : new NoopProvider();
  }
  return provider;
}

export function setImageProvider(p: ImageProvider | undefined): void {
  provider = p;
}

/** Суточный потолок генераций — картинки платные, и молча их жечь нельзя. */
async function withinDailyLimit(): Promise<boolean> {
  const cfg = autopilotConfig();
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = (await db('autopilot_events')
    .where('kind', 'spend')
    .where('created_at', '>=', since)
    .whereRaw(`detail->>'what' = 'image'`)
    .count<{ count: string }[]>('id as count')) as { count: string }[];
  return Number(rows[0]?.count ?? 0) < cfg.image.dailyLimit;
}

export async function generateImage(prompt: string): Promise<Buffer | null> {
  const p = imageProvider();
  if (p.name === 'none') return null;
  if (!(await withinDailyLimit())) {
    await logEvent(db, {
      kind: 'guard_block',
      summary: 'суточный лимит генерации картинок исчерпан',
    });
    return null;
  }
  try {
    const buf = await p.generate(prompt);
    await logEvent(db, {
      kind: 'spend',
      summary: 'сгенерирована картинка',
      detail: { what: 'image', provider: p.name },
    });
    return buf;
  } catch (err) {
    logger.error({ err }, 'autopilot: image generation failed');
    return null;
  }
}

let fontsReady = false;
function ensureFonts(): void {
  if (fontsReady) return;
  fontsReady = true;
  // Системные шрифты Windows/Linux с кириллицей. Отсутствие файла не фатально:
  // canvas упадёт обратно на дефолт.
  for (const [path, family] of [
    ['C:\\Windows\\Fonts\\segoeuib.ttf', 'UI Bold'],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 'UI Bold'],
  ] as const) {
    try {
      registerFont(path, { family });
    } catch {
      /* шрифта нет — не беда */
    }
  }
}

export interface ComposeOptions {
  title: string;
  subtitle?: string;
  /** Пути или URL картинок-обложек. Раскладываются сеткой. */
  covers?: string[];
  width?: number;
  height?: number;
}

/**
 * Композиция карточки: сетка обложек + заголовок поверх. Это основной способ
 * получить картинку к посту — из настоящего материала, а не из фантазии модели.
 */
export async function composeCard(opts: ComposeOptions): Promise<Buffer> {
  ensureFonts();
  const width = opts.width ?? 1200;
  const height = opts.height ?? 800;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#14110f';
  ctx.fillRect(0, 0, width, height);

  const covers = opts.covers ?? [];
  if (covers.length) {
    const cols = Math.ceil(Math.sqrt(covers.length));
    const rows = Math.ceil(covers.length / cols);
    const cw = width / cols;
    const ch = height / rows;
    for (let i = 0; i < covers.length; i += 1) {
      const cover = covers[i];
      if (!cover) continue;
      try {
        const img = await loadImage(cover);
        const x = (i % cols) * cw;
        const y = Math.floor(i / cols) * ch;
        // cover-вписывание: без искажения пропорций.
        const scale = Math.max(cw / img.width, ch / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, x + (cw - dw) / 2, y + (ch - dh) / 2, dw, dh);
      } catch (err) {
        logger.debug({ err, cover }, 'composeCard: cover skipped');
      }
    }
  }

  // Затемнение снизу, чтобы текст читался на любой обложке.
  const grad = ctx.createLinearGradient(0, height * 0.45, 0, height);
  grad.addColorStop(0, 'rgba(20,17,15,0)');
  grad.addColorStop(1, 'rgba(20,17,15,0.92)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, height * 0.45, width, height * 0.55);

  ctx.fillStyle = '#f3e9d2';
  ctx.font = 'bold 64px "UI Bold", sans-serif';
  wrapText(ctx, opts.title, 60, height - (opts.subtitle ? 150 : 90), width - 120, 70);

  if (opts.subtitle) {
    ctx.fillStyle = '#b9a888';
    ctx.font = '34px "UI Bold", sans-serif';
    ctx.fillText(opts.subtitle, 60, height - 60);
  }

  return canvas.toBuffer('image/png');
}

function wrapText(
  ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
): void {
  const words = text.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  // Рисуем снизу вверх: заголовок прижат к нижнему краю независимо от числа строк.
  lines.forEach((l, i) => ctx.fillText(l, x, y - (lines.length - 1 - i) * lineHeight));
}
