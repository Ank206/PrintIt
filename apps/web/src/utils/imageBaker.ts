/**
 * WYSIWYG Client-Side Photo Slot Baking Engine.
 * Renders photos onto an off-screen HTML5 <canvas> matching the slot's 300 DPI geometry.
 * Mirrors CSS transforms (zoom, rotate, pan, fitMode) pixel-for-pixel before Libsodium E2EE encryption.
 */

export interface SlotBakeConfig {
  fitMode?: 'cover' | 'contain';
  rotation?: number;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface BakeSlotParams {
  file: File;
  config: SlotBakeConfig;
  slotDimensionsMm: {
    widthMm: number;
    heightMm: number;
  };
  screenSlotDimensions?: {
    width: number;
    height: number;
  };
}

export async function bakeSlotImage(params: BakeSlotParams): Promise<Uint8Array> {
  const { file, config, slotDimensionsMm, screenSlotDimensions } = params;

  return new Promise<Uint8Array>((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = async () => {
      URL.revokeObjectURL(objectUrl);
      try {
        // Calculate high-resolution slot dimensions at 300 DPI (approx 11.81 px/mm)
        const targetW = Math.max(1, Math.round((slotDimensionsMm.widthMm * 300) / 25.4));
        const targetH = Math.max(1, Math.round((slotDimensionsMm.heightMm * 300) / 25.4));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { alpha: false });

        if (!ctx) {
          throw new Error('Failed to create canvas 2D rendering context');
        }

        // Fill background with clean white (matching A4 paper)
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);

        const imgW = img.naturalWidth || img.width;
        const imgH = img.naturalHeight || img.height;

        // Base fit scale (cover vs contain)
        const fitMode = config.fitMode || 'cover';
        const baseScale =
          fitMode === 'cover'
            ? Math.max(targetW / imgW, targetH / imgH)
            : Math.min(targetW / imgW, targetH / imgH);

        const baseW = imgW * baseScale;
        const baseH = imgH * baseScale;

        // Proportional screen-to-canvas pan offset
        const screenW =
          screenSlotDimensions?.width && screenSlotDimensions.width > 0
            ? screenSlotDimensions.width
            : targetW;
        const screenH =
          screenSlotDimensions?.height && screenSlotDimensions.height > 0
            ? screenSlotDimensions.height
            : targetH;

        const offsetX = config.offsetX || 0;
        const offsetY = config.offsetY || 0;
        const deltaX = (offsetX / screenW) * targetW;
        const deltaY = (offsetY / screenH) * targetH;

        ctx.save();
        // 1. Move to slot center (matches CSS transform-origin: center center)
        ctx.translate(targetW / 2, targetH / 2);

        // 2. Apply pan translation
        ctx.translate(deltaX, deltaY);

        // 3. Apply rotation (in radians)
        const rotationDeg = config.rotation || 0;
        ctx.rotate((rotationDeg * Math.PI) / 180);

        // 4. Apply zoom scale
        const zoomScale = config.scale || 1.0;
        ctx.scale(zoomScale, zoomScale);

        // High quality bicubic / lanczos smoothing
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // 5. Draw image centered
        ctx.drawImage(img, -baseW / 2, -baseH / 2, baseW, baseH);
        ctx.restore();

        // Export as high-quality sRGB JPEG blob (0.95 quality)
        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              reject(new Error('Failed to serialize canvas to JPEG blob'));
              return;
            }
            try {
              const arrayBuffer = await blob.arrayBuffer();
              resolve(new Uint8Array(arrayBuffer));
            } catch (err) {
              reject(err);
            }
          },
          'image/jpeg',
          0.95
        );
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Failed to decode image file "${file.name}" for slot baking`));
    };

    img.src = objectUrl;
  });
}
