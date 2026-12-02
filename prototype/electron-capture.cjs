'use strict';

function copyNativeImageCrop({ thumbnail, sourceX, sourceY, width, height, target, targetX, targetY, targetWidth }) {
  if (!thumbnail || typeof thumbnail.crop !== 'function') throw new TypeError('thumbnail.crop is required');
  const tile = thumbnail.crop({ x: sourceX, y: sourceY, width, height }).toBitmap();
  const expectedLength = width * height * 4;
  if (tile.length !== expectedLength) throw new Error(`裁剪图像字节数 ${tile.length} 与选区尺寸不一致`);
  const source = tile instanceof Uint8Array ? tile : new Uint8Array(tile);
  const destination = target instanceof Uint8Array ? target : new Uint8Array(target);
  if (targetX === 0 && width === targetWidth) {
    destination.set(source, targetY * targetWidth * 4);
    return;
  }
  for (let row = 0; row < height; row++) {
    const sourceOffset = row * width * 4;
    const targetOffset = ((targetY + row) * targetWidth + targetX) * 4;
    destination.set(source.subarray(sourceOffset, sourceOffset + width * 4), targetOffset);
  }
}

module.exports = { copyNativeImageCrop };
