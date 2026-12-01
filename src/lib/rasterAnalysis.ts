import type {
  DamageAssessment,
  DetectionObject,
  EOAnalysisResult,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  SatelliteScene,
} from '../types/disaster';
import { haversineDistanceMeters, pixelToWorldWGS84 } from './geospatial';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Unable to load satellite image: ${src.slice(0, 64)}`));
    img.src = src;
  });
}

function estimateSceneAreaSqKm(scene: SatelliteScene): number | null {
  if (!scene.geotransform) return null;
  const tl = pixelToWorldWGS84(0, 0, scene.geotransform);
  const tr = pixelToWorldWGS84(scene.width, 0, scene.geotransform);
  const bl = pixelToWorldWGS84(0, scene.height, scene.geotransform);
  const widthMeters = haversineDistanceMeters(tl[1], tl[0], tr[1], tr[0]);
  const heightMeters = haversineDistanceMeters(tl[1], tl[0], bl[1], bl[0]);
  const sqKm = (widthMeters * heightMeters) / 1_000_000;
  return Number.isFinite(sqKm) && sqKm > 0 ? sqKm : null;
}

function buildFloodGridGeoJSON(
  maskGrid: Uint8Array,
  gridSize: number,
  scene: SatelliteScene,
  cellSize: number
): GeoJSONFeatureCollection {
  if (!scene.geotransform) {
    return { type: 'FeatureCollection', features: [] };
  }

  const features: GeoJSONFeature[] = [];
  const scaleX = scene.width / gridSize;
  const scaleY = scene.height / gridSize;

  // Coarse block aggregation (e.g. 16x16 blocks -> clean vector polygons for MapLibre)
  const blockCount = Math.floor(gridSize / cellSize);
  for (let by = 0; by < blockCount; by++) {
    for (let bx = 0; bx < blockCount; bx++) {
      let waterHits = 0;
      const total = cellSize * cellSize;
      for (let dy = 0; dy < cellSize; dy++) {
        for (let dx = 0; dx < cellSize; dx++) {
          const idx = (by * cellSize + dy) * gridSize + (bx * cellSize + dx);
          if (maskGrid[idx] === 1) waterHits++;
        }
      }
      const ratio = waterHits / total;
      if (ratio >= 0.42) {
        const px0 = bx * cellSize * scaleX;
        const py0 = by * cellSize * scaleY;
        const px1 = (bx + 1) * cellSize * scaleX;
        const py1 = (by + 1) * cellSize * scaleY;

        const c0 = pixelToWorldWGS84(px0, py0, scene.geotransform);
        const c1 = pixelToWorldWGS84(px1, py0, scene.geotransform);
        const c2 = pixelToWorldWGS84(px1, py1, scene.geotransform);
        const c3 = pixelToWorldWGS84(px0, py1, scene.geotransform);

        features.push({
          type: 'Feature',
          properties: {
            layerType: 'flood_extent',
            waterFraction: Number(ratio.toFixed(2)),
            source: scene.sourcePlatform,
            acquisitionDate: scene.acquisitionDate,
            provenance: scene.provenance,
          },
          geometry: {
            type: 'Polygon',
            coordinates: [[c0, c1, c2, c3, c0]],
          },
        });
      }
    }
  }

  return { type: 'FeatureCollection', features };
}

export async function runOpticalChangeAndFloodAnalysis(
  preScene: SatelliteScene | null,
  postScene: SatelliteScene
): Promise<EOAnalysisResult> {
  const N = 256;
  const postImg = await loadImage(postScene.dataUrl);
  const preImg = preScene ? await loadImage(preScene.dataUrl) : null;

  const postCanvas = document.createElement('canvas');
  postCanvas.width = N;
  postCanvas.height = N;
  const postCtx = postCanvas.getContext('2d')!;
  postCtx.drawImage(postImg, 0, 0, N, N);
  const postData = postCtx.getImageData(0, 0, N, N).data;

  let preData: Uint8ClampedArray | null = null;
  if (preImg) {
    const preCanvas = document.createElement('canvas');
    preCanvas.width = N;
    preCanvas.height = N;
    const preCtx = preCanvas.getContext('2d')!;
    preCtx.drawImage(preImg, 0, 0, N, N);
    preData = preCtx.getImageData(0, 0, N, N).data;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = N;
  outCanvas.height = N;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(N, N);

  const floodMask = new Uint8Array(N * N);
  let floodPixels = 0;
  let changedPixels = 0;

  for (let i = 0; i < N * N; i++) {
    const idx = i * 4;
    const r = postData[idx];
    const g = postData[idx + 1];
    const b = postData[idx + 2];

    // Spectral water/silt-laden flood heuristic (distinguishes smooth silty brown floodwater & dark open water from green vegetation/white roofs)
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const isDarkWater = b >= r && maxC < 105;
    const isSiltyFlood =
      r > 135 &&
      g > 105 &&
      b > 75 &&
      r > g &&
      g > b &&
      chroma > 22 &&
      chroma < 78 &&
      Math.abs(r - g) < 42;

    let delta = 0;
    if (preData) {
      const pr = preData[idx];
      const pg = preData[idx + 1];
      const pb = preData[idx + 2];
      delta = (Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb)) / 3;
    }

    const isChanged = preData ? delta > 34 : false;
    const isFlood = isDarkWater || (isSiltyFlood && (!preData || delta > 18));

    if (isFlood) {
      floodMask[i] = 1;
      floodPixels++;
      outImg.data[idx] = 14;
      outImg.data[idx + 1] = 165;
      outImg.data[idx + 2] = 233;
      outImg.data[idx + 3] = 135;
    } else if (isChanged) {
      changedPixels++;
      outImg.data[idx] = 245;
      outImg.data[idx + 1] = 158;
      outImg.data[idx + 2] = 11;
      outImg.data[idx + 3] = 105;
    } else {
      outImg.data[idx + 3] = 0;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const floodPercent = Number(((floodPixels / (N * N)) * 100).toFixed(2));
  const changedPercent = Number(
    (((floodPixels + changedPixels) / (N * N)) * 100).toFixed(2)
  );

  const sceneAreaSqKm = estimateSceneAreaSqKm(postScene);
  const floodAreaSqKm =
    sceneAreaSqKm !== null
      ? Number(((floodPercent / 100) * sceneAreaSqKm).toFixed(3))
      : null;

  const floodGeoJSON = buildFloodGridGeoJSON(floodMask, N, postScene, 8);

  return {
    id: `eo-opt-${Date.now()}`,
    method: preScene
      ? 'Bitemporal Optical Differencing + Spectral Silt/Water Masking'
      : 'Single-Date Optical Spectral Flood Extraction',
    modality: 'optical',
    preSceneId: preScene?.id ?? null,
    postSceneId: postScene.id,
    acquisitionDates: [
      ...(preScene ? [`Pre: ${preScene.acquisitionDate}`] : []),
      `Post: ${postScene.acquisitionDate}`,
    ],
    dataSource: postScene.sourcePlatform,
    floodAreaPercent: floodPercent,
    floodAreaSqKm,
    changedAreaPercent: changedPercent,
    processedOverlayDataUrl: outCanvas.toDataURL('image/png'),
    floodGeoJSON,
    confidenceNote:
      'Pixel-level RGB spectral + bitemporal delta computation. Accuracy depends on co-registration alignment and cloud-free illumination.',
    limitations:
      'Optical imagery cannot penetrate dense cloud cover or tree canopy; shadow regions may exhibit elevated spectral similarity to dark water.',
    timestamp: new Date().toISOString(),
    provenance: postScene.provenance,
  };
}

export async function runSARBackscatterAnalysis(
  sarScene: SatelliteScene
): Promise<EOAnalysisResult> {
  const N = 256;
  const img = await loadImage(sarScene.dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = N;
  canvas.height = N;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, N, N);
  const raw = ctx.getImageData(0, 0, N, N).data;

  // Convert to grayscale amplitude & apply 3x3 Lee-approximation speckle smoothing
  const gray = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * raw[idx] + 0.587 * raw[idx + 1] + 0.114 * raw[idx + 2];
  }

  const smoothed = new Float32Array(N * N);
  const hist = new Uint32Array(256);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < N && nx >= 0 && nx < N) {
            sum += gray[ny * N + nx];
            count++;
          }
        }
      }
      const val = sum / count;
      smoothed[y * N + x] = val;
      hist[Math.min(255, Math.max(0, Math.round(val)))]++;
    }
  }

  // Otsu adaptive threshold for dark specular water vs terrain/urban double-bounce
  const total = N * N;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 65;
  for (let t = 0; t < 160; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }
  const effectiveThreshold = Math.min(82, Math.max(32, threshold * 0.72));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = N;
  outCanvas.height = N;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(N, N);
  const floodMask = new Uint8Array(N * N);
  let floodPixels = 0;
  let brightUrbanPixels = 0;

  for (let i = 0; i < N * N; i++) {
    const idx = i * 4;
    const v = smoothed[i];
    if (v <= effectiveThreshold) {
      floodMask[i] = 1;
      floodPixels++;
      outImg.data[idx] = 6;
      outImg.data[idx + 1] = 182;
      outImg.data[idx + 2] = 212;
      outImg.data[idx + 3] = 140;
    } else if (v >= 185) {
      brightUrbanPixels++;
      outImg.data[idx] = 249;
      outImg.data[idx + 1] = 115;
      outImg.data[idx + 2] = 22;
      outImg.data[idx + 3] = 95;
    } else {
      outImg.data[idx + 3] = 0;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const floodPercent = Number(((floodPixels / total) * 100).toFixed(2));
  const urbanPercent = Number(((brightUrbanPixels / total) * 100).toFixed(2));
  const sceneAreaSqKm = estimateSceneAreaSqKm(sarScene);
  const floodAreaSqKm =
    sceneAreaSqKm !== null
      ? Number(((floodPercent / 100) * sceneAreaSqKm).toFixed(3))
      : null;

  return {
    id: `eo-sar-${Date.now()}`,
    method: `SAR 3x3 Speckle Filter + Adaptive Otsu Specular Threshold (T=${effectiveThreshold.toFixed(1)})`,
    modality: 'sar',
    preSceneId: null,
    postSceneId: sarScene.id,
    acquisitionDates: [`SAR: ${sarScene.acquisitionDate}`],
    dataSource: sarScene.sourcePlatform,
    floodAreaPercent: floodPercent,
    floodAreaSqKm,
    changedAreaPercent: Number((floodPercent + urbanPercent * 0.25).toFixed(2)),
    processedOverlayDataUrl: outCanvas.toDataURL('image/png'),
    floodGeoJSON: buildFloodGridGeoJSON(floodMask, N, sarScene, 8),
    confidenceNote:
      'SAR amplitude specular water extraction works day/night and through cloud cover; double-bounce high-backscatter clusters highlighted in amber.',
    limitations:
      'Smooth paved highways or radar shadow behind tall ridges can exhibit low backscatter similar to calm water; urban floodwater under building layover may be obscured.',
    timestamp: new Date().toISOString(),
    provenance: sarScene.provenance,
  };
}

export async function renderAnnotatedAssessmentDataUrl(
  scene: SatelliteScene,
  eoResult: EOAnalysisResult | null,
  detections: DetectionObject[],
  damages: DamageAssessment[]
): Promise<string> {
  const baseImg = await loadImage(scene.dataUrl);
  const width = 1024;
  const height = Math.round((baseImg.naturalHeight / Math.max(1, baseImg.naturalWidth)) * width);
  const footerHeight = 64;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height + footerHeight;
  const ctx = canvas.getContext('2d')!;

  ctx.drawImage(baseImg, 0, 0, width, height);

  if (eoResult?.processedOverlayDataUrl) {
    try {
      const ovImg = await loadImage(eoResult.processedOverlayDataUrl);
      ctx.globalAlpha = 0.65;
      ctx.drawImage(ovImg, 0, 0, width, height);
      ctx.globalAlpha = 1;
    } catch {
      // Ignore overlay failure
    }
  }

  const damageMap = new Map(damages.map((d) => [d.detectionId, d]));

  detections.forEach((det) => {
    const [ymin, xmin, ymax, xmax] = det.bboxNormalized;
    const x = (xmin / 1000) * width;
    const y = (ymin / 1000) * height;
    const w = ((xmax - xmin) / 1000) * width;
    const h = ((ymax - ymin) / 1000) * height;

    const dmg = damageMap.get(det.id);
    let color = '#0EA5E9';
    if (dmg?.classification === 'Severe visible damage') color = '#DC2626';
    else if (dmg?.classification === 'Moderate visible damage') color = '#D97706';
    else if (dmg?.classification === 'Potential damage') color = '#EAB308';
    else if (dmg?.classification === 'No visible damage') color = '#16A34A';

    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(x, y, w, h);

    const tag = `${det.displayName} ${(det.confidence * 100).toFixed(0)}%${
      dmg ? ` · ${dmg.classification}` : ''
    }`;
    ctx.font = '600 12px monospace';
    const textW = ctx.measureText(tag).width + 10;
    const labelY = Math.max(18, y);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.fillRect(x, labelY - 18, textW, 18);
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(tag, x + 5, labelY - 5);
  });

  // Provenance & Metadata Footer Strip
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, height, width, footerHeight);
  ctx.fillStyle = '#F8FAFC';
  ctx.font = '600 13px sans-serif';
  const provenanceLabel =
    scene.provenance === 'demonstration_dataset'
      ? 'DEMONSTRATION DATASET (NON-OPERATIONAL)'
      : 'ACTUAL SATELLITE / IMPORTED IMAGERY';
  ctx.fillText(
    `DISASTERX AI — ${scene.name} | ${provenanceLabel}`,
    16,
    height + 24
  );
  ctx.fillStyle = '#94A3B8';
  ctx.font = '12px monospace';
  ctx.fillText(
    `Source: ${scene.sourcePlatform} | Sensor: ${scene.sensor} | Date: ${scene.acquisitionDate} | CRS: ${scene.crsCode} | Detections: ${detections.length}`,
    16,
    height + 46
  );

  return canvas.toDataURL('image/png');
}
