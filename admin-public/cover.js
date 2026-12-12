/**
 * Картинка для новой обложки: что бы ни выбрали (JPEG, PNG, WebP, AVIF), на сервер
 * уходит JPEG не больше POST_MAX_SIDE по длинной стороне — его же получит пост в канале.
 */

const POST_MAX_SIDE = 2560;
const JPEG_QUALITY = 0.92;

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
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/jpeg', JPEG_QUALITY),
  );
}

export const mediaSrc = (name) => `/api/release/media?name=${name}`;
