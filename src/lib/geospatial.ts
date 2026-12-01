import { fromArrayBuffer } from 'geotiff';
import proj4 from 'proj4';
import type {
  AffineGeoTransform,
  CriticalFacility,
  GeoreferenceAccuracyReport,
  GroundControlPoint,
  GroundTruthCheckpoint,
  RoadSegment,
  SatelliteScene,
  SceneRole,
  VulnerabilityZone,
} from '../types/disaster';

let projectionsRegistered = false;

export function registerCommonProjections(): void {
  if (projectionsRegistered) return;
  projectionsRegistered = true;

  proj4.defs('EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs');
  proj4.defs(
    'EPSG:3857',
    '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs'
  );
  // Indian & South Asian WGS84 UTM Zones (42N to 47N)
  for (let zone = 42; zone <= 47; zone++) {
    proj4.defs(
      `EPSG:${32600 + zone}`,
      `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs`
    );
  }
  // WGS 84 / India NSF Lambert Conformal Conic (ISRO/NRSC common national projection)
  proj4.defs(
    'EPSG:7755',
    '+proj=lcc +lat_0=24 +lon_0=80 +lat_1=12.472944 +lat_2=35.172806 +x_0=4000000 +y_0=4000000 +datum=WGS84 +units=m +no_defs'
  );
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function transformToWGS84(
  x: number,
  y: number,
  sourceCrs: string
): [number, number] {
  registerCommonProjections();
  const normalized = sourceCrs.toUpperCase().trim();
  if (normalized === 'EPSG:4326' || normalized === 'WGS84' || !normalized) {
    return [x, y];
  }
  try {
    const [lon, lat] = proj4(normalized, 'EPSG:4326', [x, y]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      return [lon, lat];
    }
  } catch {
    // Fallback if CRS is unknown; caller treats as unprojected if out of range
  }
  return [x, y];
}

export function transformFromWGS84(
  lon: number,
  lat: number,
  targetCrs: string
): [number, number] {
  registerCommonProjections();
  const normalized = targetCrs.toUpperCase().trim();
  if (normalized === 'EPSG:4326' || normalized === 'WGS84' || !normalized) {
    return [lon, lat];
  }
  try {
    const [x, y] = proj4('EPSG:4326', normalized, [lon, lat]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return [x, y];
    }
  } catch {
    // Fallback
  }
  return [lon, lat];
}

export function pixelToWorldWGS84(
  px: number,
  py: number,
  geotransform: AffineGeoTransform
): [number, number] {
  const x =
    geotransform.originX +
    px * geotransform.pixelSizeX +
    py * geotransform.rotationX;
  const y =
    geotransform.originY +
    px * geotransform.rotationY +
    py * geotransform.pixelSizeY;

  return transformToWGS84(x, y, geotransform.crsCode);
}

export function computeBoundsAndCorners(
  width: number,
  height: number,
  geotransform: AffineGeoTransform
): {
  extentWGS84: [number, number, number, number];
  cornerCoordsWGS84: [[number, number], [number, number], [number, number], [number, number]];
} {
  const tl = pixelToWorldWGS84(0, 0, geotransform);
  const tr = pixelToWorldWGS84(width, 0, geotransform);
  const br = pixelToWorldWGS84(width, height, geotransform);
  const bl = pixelToWorldWGS84(0, height, geotransform);

  const lons = [tl[0], tr[0], br[0], bl[0]];
  const lats = [tl[1], tr[1], br[1], bl[1]];

  return {
    extentWGS84: [
      Math.min(...lons),
      Math.min(...lats),
      Math.max(...lons),
      Math.max(...lats),
    ],
    cornerCoordsWGS84: [tl, tr, br, bl],
  };
}

/**
 * Solves 3x3 linear system A * x = b using partial pivoting Gaussian elimination.
 */
function solveLinear3x3(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivotRow][col])) {
        pivotRow = row;
      }
    }
    if (Math.abs(M[pivotRow][col]) < 1e-12) return null;
    [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    const div = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j < 4; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

/**
 * Computes least-squares 2D affine geotransform directly in EPSG:4326 from >= 3 Ground Control Points.
 */
export function solveAffineFromGCPs(gcps: GroundControlPoint[]): {
  geotransform: AffineGeoTransform;
  updatedGcps: GroundControlPoint[];
  rmseMeters: number;
} | null {
  if (gcps.length < 3) return null;

  // Normal equations for M = [1, px, py]
  const ATA = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const ATbLon = [0, 0, 0];
  const ATbLat = [0, 0, 0];

  for (const g of gcps) {
    const v = [1, g.pixelX, g.pixelY];
    for (let i = 0; i < 3; i++) {
      ATbLon[i] += v[i] * g.lon;
      ATbLat[i] += v[i] * g.lat;
      for (let j = 0; j < 3; j++) {
        ATA[i][j] += v[i] * v[j];
      }
    }
  }

  const coeffLon = solveLinear3x3(ATA, ATbLon);
  const coeffLat = solveLinear3x3(ATA, ATbLat);
  if (!coeffLon || !coeffLat) return null;

  const geotransform: AffineGeoTransform = {
    method: 'gcp_least_squares',
    originX: coeffLon[0],
    pixelSizeX: coeffLon[1],
    rotationX: coeffLon[2],
    originY: coeffLat[0],
    rotationY: coeffLat[1],
    pixelSizeY: coeffLat[2],
    crsCode: 'EPSG:4326',
    rmseMeters: null,
  };

  let sumSq = 0;
  const updatedGcps = gcps.map((g) => {
    const [predLon, predLat] = pixelToWorldWGS84(g.pixelX, g.pixelY, geotransform);
    const err = haversineDistanceMeters(g.lat, g.lon, predLat, predLon);
    sumSq += err * err;
    return {
      ...g,
      residualMeters: Number(err.toFixed(2)),
    };
  });

  const rmse = Math.sqrt(sumSq / gcps.length);
  geotransform.rmseMeters = Number(rmse.toFixed(2));

  return {
    geotransform,
    updatedGcps,
    rmseMeters: Number(rmse.toFixed(2)),
  };
}

export function evaluatePositionalAccuracy(
  checkpoints: GroundTruthCheckpoint[],
  geotransform: AffineGeoTransform | null,
  spatialResolutionMeters: number | null
): {
  report: GeoreferenceAccuracyReport;
  evaluatedCheckpoints: GroundTruthCheckpoint[];
} {
  if (!geotransform) {
    return {
      report: {
        method: 'unreferenced',
        targetMeters: 10,
        meanPositionalErrorMeters: null,
        rmseMeters: null,
        sampleCount: 0,
        meetsTenMeterTarget: null,
        uncertaintyRadiusMeters: null,
        note: 'Image lacks georeferencing metadata or Ground Control Points. Add >= 3 GCPs to compute geographic coordinates.',
      },
      evaluatedCheckpoints: checkpoints,
    };
  }

  if (checkpoints.length === 0) {
    const baseUncertainty =
      geotransform.rmseMeters !== null
        ? Math.max(geotransform.rmseMeters, spatialResolutionMeters ?? 5)
        : spatialResolutionMeters ?? null;

    return {
      report: {
        method: geotransform.method,
        targetMeters: 10,
        meanPositionalErrorMeters: null,
        rmseMeters: geotransform.rmseMeters,
        sampleCount: 0,
        meetsTenMeterTarget: null,
        uncertaintyRadiusMeters: baseUncertainty !== null ? Number(baseUncertainty.toFixed(2)) : null,
        note: 'No ground-truth checkpoints supplied. Positional accuracy against the 10 m target is unverified until ground-truth checkpoints are measured.',
      },
      evaluatedCheckpoints: [],
    };
  }

  let sumErr = 0;
  let sumSq = 0;
  const evaluatedCheckpoints = checkpoints.map((cp) => {
    const [predLon, predLat] = pixelToWorldWGS84(cp.pixelX, cp.pixelY, geotransform);
    const err = haversineDistanceMeters(cp.trueLat, cp.trueLon, predLat, predLon);
    sumErr += err;
    sumSq += err * err;
    return {
      ...cp,
      predictedLon: Number(predLon.toFixed(6)),
      predictedLat: Number(predLat.toFixed(6)),
      errorMeters: Number(err.toFixed(2)),
    };
  });

  const meanErr = sumErr / evaluatedCheckpoints.length;
  const rmse = Math.sqrt(sumSq / evaluatedCheckpoints.length);
  const meets = meanErr <= 10;

  return {
    report: {
      method: geotransform.method,
      targetMeters: 10,
      meanPositionalErrorMeters: Number(meanErr.toFixed(2)),
      rmseMeters: Number(rmse.toFixed(2)),
      sampleCount: evaluatedCheckpoints.length,
      meetsTenMeterTarget: meets,
      uncertaintyRadiusMeters: Number(rmse.toFixed(2)),
      note: meets
        ? `Validated against ${evaluatedCheckpoints.length} ground-truth checkpoint(s): mean error ${meanErr.toFixed(2)} m satisfies <= 10 m target.`
        : `Validated against ${evaluatedCheckpoints.length} ground-truth checkpoint(s): mean error ${meanErr.toFixed(2)} m exceeds 10 m target.`,
    },
    evaluatedCheckpoints,
  };
}

function estimateMetersPerPixel(
  geotransform: AffineGeoTransform,
  width: number,
  height: number
): number | null {
  try {
    const p0 = pixelToWorldWGS84(width / 2, height / 2, geotransform);
    const p1 = pixelToWorldWGS84(width / 2 + 1, height / 2, geotransform);
    const dist = haversineDistanceMeters(p0[1], p0[0], p1[1], p1[0]);
    return Number.isFinite(dist) && dist > 0 ? Number(dist.toFixed(2)) : null;
  } catch {
    return null;
  }
}

export async function parseGeoTIFFFile(
  file: File,
  role: SceneRole
): Promise<SatelliteScene> {
  const buffer = await file.arrayBuffer();
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();

  const width = image.getWidth();
  const height = image.getHeight();
  const samplesPerPixel = image.getSamplesPerPixel();
  const fileDirectory = image.fileDirectory as unknown as Record<string, unknown>;
  const geoKeys = (image.getGeoKeys?.() ?? {}) as Record<string, unknown>;

  // Extract CRS from GeoKeys
  let crsCode = 'EPSG:4326';
  const projectedCode = Number(geoKeys.ProjectedCSTypeGeoKey);
  const geographicCode = Number(geoKeys.GeographicTypeGeoKey);
  if (Number.isFinite(projectedCode) && projectedCode > 0 && projectedCode !== 32767) {
    crsCode = `EPSG:${projectedCode}`;
  } else if (Number.isFinite(geographicCode) && geographicCode > 0 && geographicCode !== 32767) {
    crsCode = `EPSG:${geographicCode}`;
  }

  // Extract affine geotransform from TIFF tags
  let geotransform: AffineGeoTransform | null = null;
  const modelTransformation = fileDirectory.ModelTransformation as number[] | undefined;
  const modelPixelScale = fileDirectory.ModelPixelScale as number[] | undefined;
  const modelTiepoint = fileDirectory.ModelTiepoint as number[] | undefined;

  if (modelTransformation && modelTransformation.length >= 8) {
    geotransform = {
      method: 'geotiff_affine',
      originX: modelTransformation[3],
      pixelSizeX: modelTransformation[0],
      rotationX: modelTransformation[1],
      originY: modelTransformation[7],
      rotationY: modelTransformation[4],
      pixelSizeY: modelTransformation[5],
      crsCode,
      rmseMeters: null,
    };
  } else if (modelPixelScale && modelTiepoint && modelTiepoint.length >= 6) {
    const scaleX = modelPixelScale[0];
    const scaleY = modelPixelScale[1];
    const tiePx = modelTiepoint[0];
    const tiePy = modelTiepoint[1];
    const tieX = modelTiepoint[3];
    const tieY = modelTiepoint[4];
    geotransform = {
      method: 'geotiff_affine',
      originX: tieX - tiePx * scaleX,
      pixelSizeX: scaleX,
      rotationX: 0,
      originY: tieY + tiePy * scaleY,
      rotationY: 0,
      pixelSizeY: -scaleY,
      crsCode,
      rmseMeters: null,
    };
  }

  // Render raster preview (downsample large GeoTIFFs cleanly to max 1024px)
  const maxDim = 1024;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));

  const rasters = await image.readRasters({
    width: outW,
    height: outH,
    interleave: false,
  });

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create 2D canvas context for GeoTIFF rendering');

  const imgData = ctx.createImageData(outW, outH);
  const pixelCount = outW * outH;
  const bandCount = rasters.length;

  const normalizeBand = (arr: ArrayLike<number>): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(pixelCount);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < pixelCount; i++) {
      const v = Number(arr[i]);
      if (Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (!Number.isFinite(min) || max <= min) {
      return out;
    }
    // If already standard 8-bit 0..255 with wide spread, preserve fidelity
    if (min >= 0 && max <= 255 && max - min > 30) {
      for (let i = 0; i < pixelCount; i++) {
        out[i] = Math.max(0, Math.min(255, Number(arr[i])));
      }
      return out;
    }
    const range = max - min;
    for (let i = 0; i < pixelCount; i++) {
      const v = Number(arr[i]);
      out[i] = Number.isFinite(v) ? Math.round(((v - min) / range) * 255) : 0;
    }
    return out;
  };

  if (bandCount >= 3) {
    const r = normalizeBand(rasters[0] as ArrayLike<number>);
    const g = normalizeBand(rasters[1] as ArrayLike<number>);
    const b = normalizeBand(rasters[2] as ArrayLike<number>);
    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      imgData.data[idx] = r[i];
      imgData.data[idx + 1] = g[i];
      imgData.data[idx + 2] = b[i];
      imgData.data[idx + 3] = 255;
    }
  } else {
    const gray = normalizeBand(rasters[0] as ArrayLike<number>);
    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      imgData.data[idx] = gray[i];
      imgData.data[idx + 1] = gray[i];
      imgData.data[idx + 2] = gray[i];
      imgData.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');

  const dateTag =
    (fileDirectory.DateTime as string | undefined) ||
    (fileDirectory.DateTimeOriginal as string | undefined) ||
    new Date(file.lastModified).toISOString().slice(0, 10);

  const sensorTag =
    (fileDirectory.ImageDescription as string | undefined) ||
    (fileDirectory.Software as string | undefined) ||
    (samplesPerPixel === 1 ? 'Single-Band / SAR GeoTIFF' : `${samplesPerPixel}-Band Optical GeoTIFF`);

  let extentWGS84: [number, number, number, number] | null = null;
  let cornerCoordsWGS84: [[number, number], [number, number], [number, number], [number, number]] | null =
    null;
  let spatialResolutionMeters: number | null = null;

  if (geotransform) {
    const computed = computeBoundsAndCorners(width, height, geotransform);
    extentWGS84 = computed.extentWGS84;
    cornerCoordsWGS84 = computed.cornerCoordsWGS84;
    spatialResolutionMeters = estimateMetersPerPixel(geotransform, width, height);
  }

  return {
    id: `scene-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    role,
    modality: role === 'sar' || samplesPerPixel === 1 ? 'sar' : 'optical',
    provenance: 'actual_satellite',
    sourcePlatform: 'Local GeoTIFF Upload',
    sensor: String(sensorTag).slice(0, 80),
    acquisitionDate: String(dateTag).slice(0, 24),
    width,
    height,
    dataUrl,
    fileName: file.name,
    crsCode,
    spatialResolutionMeters,
    geotransform,
    extentWGS84,
    cornerCoordsWGS84,
    processingStatus: geotransform ? 'georeferenced' : 'unreferenced',
    gcps: [],
    checkpoints: [],
    notes: geotransform
      ? `GeoTIFF tags parsed (${crsCode}). Raster rendered at ${outW}x${outH} preview resolution.`
      : 'TIFF file lacks ModelPixelScale/ModelTiepoint GeoKeys. Use manual GCP georeferencing in Module 2.',
  };
}

export async function parseStandardImageFile(
  file: File,
  role: SceneRole
): Promise<SatelliteScene> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Invalid image format'));
    img.src = dataUrl;
  });

  return {
    id: `scene-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    role,
    modality: role === 'sar' ? 'sar' : 'optical',
    provenance: 'actual_satellite',
    sourcePlatform: 'Local Image Upload',
    sensor: role === 'sar' ? 'Uploaded SAR Imagery (Unembedded Metadata)' : 'Uploaded Optical Imagery',
    acquisitionDate: new Date(file.lastModified).toISOString().slice(0, 10),
    width: dims.width,
    height: dims.height,
    dataUrl,
    fileName: file.name,
    crsCode: 'Unreferenced (Pixel Space)',
    spatialResolutionMeters: null,
    geotransform: null,
    extentWGS84: null,
    cornerCoordsWGS84: null,
    processingStatus: 'unreferenced',
    gcps: [],
    checkpoints: [],
    notes: 'Non-georeferenced PNG/JPEG upload. Add >= 3 Ground Control Points to project detections onto real-world coordinates.',
  };
}

interface RawGeoJSONFeature {
  type: 'Feature';
  properties?: Record<string, unknown> | null;
  geometry?: {
    type: string;
    coordinates: unknown;
  } | null;
}

interface RawGeoJSONCollection {
  type: 'FeatureCollection';
  features: RawGeoJSONFeature[];
}

export function parseImportedGeoJSON(text: string): {
  roads: RoadSegment[];
  facilities: CriticalFacility[];
  zones: VulnerabilityZone[];
  rawCount: number;
} {
  const parsed = JSON.parse(text) as RawGeoJSONCollection | RawGeoJSONFeature;
  const features: RawGeoJSONFeature[] =
    parsed.type === 'FeatureCollection' ? parsed.features : [parsed];

  const roads: RoadSegment[] = [];
  const facilities: CriticalFacility[] = [];
  const zones: VulnerabilityZone[] = [];

  features.forEach((f, idx) => {
    if (!f.geometry) return;
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const name = String(props.name || props.title || props.Name || `Imported Feature #${idx + 1}`);

    if (f.geometry.type === 'LineString' && Array.isArray(f.geometry.coordinates)) {
      const coords = (f.geometry.coordinates as number[][]).map(
        (c) => [Number(c[0]), Number(c[1])] as [number, number]
      );
      roads.push({
        id: `imp-road-${idx}-${Date.now()}`,
        name,
        roadType: (props.roadType as RoadSegment['roadType']) || 'arterial',
        coordinates: coords,
        status: 'accessible',
        evidenceSource: 'imported_dataset',
        reason: 'Imported from GeoJSON road vector dataset',
        provenance: 'imported_dataset',
      });
    } else if (f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates)) {
      const pt = f.geometry.coordinates as number[];
      const fType = String(props.facilityType || props.type || '').toLowerCase();
      facilities.push({
        id: `imp-fac-${idx}-${Date.now()}`,
        name,
        facilityType: fType.includes('hosp')
          ? 'hospital'
          : fType.includes('fire')
          ? 'fire_station'
          : fType.includes('shelter')
          ? 'relief_shelter'
          : 'emergency_hub',
        coordinates: [Number(pt[0]), Number(pt[1])],
        capacityLabel: String(props.capacity || props.capacityLabel || 'Imported Vector Point'),
        provenance: 'imported_dataset',
      });
    } else if (
      f.geometry.type === 'Polygon' &&
      Array.isArray(f.geometry.coordinates) &&
      Array.isArray((f.geometry.coordinates as number[][][])[0]) &&
      (f.geometry.coordinates as number[][][])[0].length >= 3
    ) {
      const ring = (f.geometry.coordinates as number[][][])[0].map(
        (c) => [Number(c[0]), Number(c[1])] as [number, number]
      );
      const avgLon = ring.reduce((s, c) => s + c[0], 0) / ring.length;
      const avgLat = ring.reduce((s, c) => s + c[1], 0) / ring.length;
      zones.push({
        id: `imp-zone-${idx}-${Date.now()}`,
        name,
        polygon: ring,
        centroid: [avgLon, avgLat],
        estimatedPopulation: Number(props.population || props.estimatedPopulation || 2500),
        vulnerabilityIndex: Math.min(
          1,
          Math.max(0.1, Number(props.vulnerabilityIndex || props.vulnerability || 0.6))
        ),
        dataSource: 'Imported GeoJSON Vector',
        provenance: 'imported_dataset',
      });
    }
  });

  return { roads, facilities, zones, rawCount: features.length };
}

export function parseImportedCSV(text: string): {
  facilities: CriticalFacility[];
  checkpoints: GroundTruthCheckpoint[];
} {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { facilities: [], checkpoints: [] };

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const latIdx = headers.findIndex((h) => h === 'lat' || h === 'latitude');
  const lonIdx = headers.findIndex((h) => h === 'lon' || h === 'lng' || h === 'longitude');
  const nameIdx = headers.findIndex((h) => h === 'name' || h === 'label' || h === 'title');
  const typeIdx = headers.findIndex((h) => h === 'type' || h === 'category' || h === 'facility_type');
  const pxIdx = headers.findIndex((h) => h === 'pixel_x' || h === 'px');
  const pyIdx = headers.findIndex((h) => h === 'pixel_y' || h === 'py');

  const facilities: CriticalFacility[] = [];
  const checkpoints: GroundTruthCheckpoint[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const lat = latIdx >= 0 ? Number(cols[latIdx]) : NaN;
    const lon = lonIdx >= 0 ? Number(cols[lonIdx]) : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const label = nameIdx >= 0 && cols[nameIdx] ? cols[nameIdx] : `CSV Point ${i}`;

    if (pxIdx >= 0 && pyIdx >= 0 && Number.isFinite(Number(cols[pxIdx])) && Number.isFinite(Number(cols[pyIdx]))) {
      checkpoints.push({
        id: `csv-cp-${i}-${Date.now()}`,
        label,
        pixelX: Number(cols[pxIdx]),
        pixelY: Number(cols[pyIdx]),
        trueLat: lat,
        trueLon: lon,
      });
    } else {
      const t = typeIdx >= 0 ? cols[typeIdx].toLowerCase() : '';
      facilities.push({
        id: `csv-fac-${i}-${Date.now()}`,
        name: label,
        facilityType: t.includes('hosp')
          ? 'hospital'
          : t.includes('fire')
          ? 'fire_station'
          : t.includes('shelter')
          ? 'relief_shelter'
          : 'emergency_hub',
        coordinates: [lon, lat],
        capacityLabel: 'Imported from CSV',
        provenance: 'imported_dataset',
      });
    }
  }

  return { facilities, checkpoints };
}
