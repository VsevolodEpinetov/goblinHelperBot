/**
 * Картинка для новой обложки: что бы ни выбрали (JPEG, PNG, WebP, AVIF), на сервер
 * уходит JPEG не больше POST_MAX_SIDE по длинной стороне — его же получит пост в канале.
 */

const POST_MAX_SIDE = 2560;
const JPEG_QUALITY = 0.92;
// nginx перед админкой принимает тело до 1 МБ: обложка Cast n Play в 3.8 МБ падала с 413.
// Телеграм всё равно пережимает фото поста, так что запас по качеству тут не нужен.
const UPLOAD_MAX_BYTES = 950 * 1024;
const QUALITY_STEPS = [JPEG_QUALITY, 0.86, 0.8, 0.72];
const SHRINK_STEP = 0.8;

const encode = (canvas, quality) => new Promise((resolve, reject) =>
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/jpeg', quality));

/** Сначала снижаем качество, потом размер — пока JPEG не пролезет в лимит загрузки. */
async function encodeUnderLimit(canvas) {
  let current = canvas;
  for (;;) {
    for (const quality of QUALITY_STEPS) {
      const blob = await encode(current, quality);
      if (blob.size <= UPLOAD_MAX_BYTES) return blob;
    }
    const smaller = document.createElement('canvas');
    smaller.width = Math.max(1, Math.round(current.width * SHRINK_STEP));
    smaller.height = Math.max(1, Math.round(current.height * SHRINK_STEP));
    smaller.getContext('2d').drawImage(current, 0, 0, smaller.width, smaller.height);
    current = smaller;
  }
}

export async function toJpeg(source) {
  const bitmap = await createImageBitmap(source);
  const scale = Math.min(1, POST_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  // У JPEG нет прозрачности: без подложки прозрачные места PNG станут чёрными.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return encodeUnderLimit(canvas);
}

export const mediaSrc = (name) => `/api/release/media?name=${name}`;

const SMALL_COLLAGE = 12;
const COLLAGE_GAP = 10;
const COLLAGE_ASPECT = 1.4;
const COLLAGE_CELL = 800;
const CELL_RATIO_MIN = 0.4;
const CELL_RATIO_MAX = 3;
const CORNER_SHARE = 0.02;

/**
 * Раскладка под число кадров, та же, что у бота превью: пустая клетка стоит дороже
 * вытянутой сетки, поэтому три кадра лягут полосой 3×1, а не 2×2 с дыркой.
 * В большом коллаже наоборот: дырка в последнем ряду незаметна, а 26 кадров иначе легли бы лентой 13×2.
 */
function collageGrid(count, targetAspect) {
  let best = null;
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns);
    const empty = columns * rows - count;
    const emptyCost = count > SMALL_COLLAGE ? empty / columns : empty;
    const cost = emptyCost + Math.abs(Math.log(columns / rows / targetAspect));
    if (!best || cost < best.cost) best = { columns, rows, cost };
  }
  return best;
}

/** Фон берём из угла первого кадра: рендеры бывают и на чёрном, и на белом. */
function cornerColor(bitmap) {
  const side = Math.max(4, Math.floor(Math.min(bitmap.width, bitmap.height) * CORNER_SHARE));
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, side, side, 0, 0, side, side);
  const pixels = context.getImageData(0, 0, side, side).data;
  const sums = [0, 0, 0];
  for (let offset = 0; offset < pixels.length; offset += 4) {
    sums[0] += pixels[offset];
    sums[1] += pixels[offset + 1];
    sums[2] += pixels[offset + 2];
  }
  const [red, green, blue] = sums.map((sum) => Math.round(sum / (pixels.length / 4)));
  return `rgb(${red}, ${green}, ${blue})`;
}

async function loadMedia(name) {
  const response = await fetch(mediaSrc(name), { credentials: 'same-origin' });
  if (!response.ok) throw new Error('media');
  return response.blob();
}

/**
 * Обложка из кадров релиза в порядке выбора: один кадр идёт как есть, несколько — коллажем.
 * Ячейка повторяет пропорцию самих кадров (медиану): широкие промо в квадратной клетке
 * оставили бы половину обложки пустой. Неполный ряд — по центру.
 */
export async function buildCover(names) {
  return collageOf(await Promise.all(names.map(loadMedia)));
}

/** Несколько своих файлов — коллаж в порядке имён: порядок выбора в окне файлов браузер не сообщает. */
export function coverFromFiles(files) {
  const sorted = [...files].sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
  return collageOf(sorted);
}

/**
 * Число кадров не ограничено, поэтому в памяти держим по одному раскрытому: рендер 4000×4000
 * занимает 64 МБ, и сотня таких разом роняет вкладку. Отсюда два прохода — размеры, потом рисование.
 */
async function collageOf(blobs) {
  if (blobs.length === 1) return toJpeg(blobs[0]);
  const sizes = [];
  let background = null;
  for (const blob of blobs) {
    const bitmap = await createImageBitmap(blob);
    background ??= cornerColor(bitmap);
    sizes.push({ width: bitmap.width, height: bitmap.height });
    bitmap.close();
  }
  const ratios = sizes.map((size) => size.width / size.height).sort((left, right) => left - right);
  const cellRatio = Math.min(CELL_RATIO_MAX, Math.max(CELL_RATIO_MIN, ratios[Math.floor(ratios.length / 2)]));
  const { columns, rows } = collageGrid(blobs.length, COLLAGE_ASPECT / cellRatio);
  // Не крупнее самих кадров и не шире предела поста: растягивать превью 480 до 800 незачем.
  const longest = Math.max(...sizes.map((size) => Math.max(size.width, size.height)));
  const unit = Math.min(COLLAGE_CELL, longest);
  const fullWidth = cellRatio >= 1 ? unit : unit * cellRatio;
  const fullHeight = cellRatio >= 1 ? unit / cellRatio : unit;
  const fit = Math.min(1, POST_MAX_SIDE / Math.max(columns * fullWidth, rows * fullHeight));
  const cellWidth = Math.round(fullWidth * fit);
  const cellHeight = Math.round(fullHeight * fit);
  const canvas = document.createElement('canvas');
  canvas.width = columns * cellWidth + (columns + 1) * COLLAGE_GAP;
  canvas.height = rows * cellHeight + (rows + 1) * COLLAGE_GAP;
  const context = canvas.getContext('2d');
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (const [index, blob] of blobs.entries()) {
    const bitmap = await createImageBitmap(blob);
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, blobs.length - row * columns);
    const rowWidth = inRow * cellWidth + (inRow - 1) * COLLAGE_GAP;
    const scale = Math.min(cellWidth / bitmap.width, cellHeight / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    const left = (canvas.width - rowWidth) / 2 + (index % columns) * (cellWidth + COLLAGE_GAP);
    const top = COLLAGE_GAP + row * (cellHeight + COLLAGE_GAP);
    context.drawImage(bitmap, left + (cellWidth - width) / 2, top + (cellHeight - height) / 2, width, height);
    bitmap.close();
  }
  return encodeUnderLimit(canvas);
}
