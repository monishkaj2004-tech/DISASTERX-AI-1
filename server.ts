import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import proj4 from 'proj4';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = fs.existsSync(path.join(__dirname, 'src'))
  ? __dirname
  : path.resolve(__dirname);

const PORT = Number(process.env.PORT) || 3000;

// Register Indian & global projections on server
proj4.defs('EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs');
proj4.defs(
  'EPSG:3857',
  '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs'
);
for (let z = 42; z <= 47; z++) {
  proj4.defs(`EPSG:${32600 + z}`, `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`);
}
proj4.defs(
  'EPSG:7755',
  '+proj=lcc +lat_0=24 +lon_0=80 +lat_1=12.472944 +lat_2=35.172806 +x_0=4000000 +y_0=4000000 +datum=WGS84 +units=m +no_defs'
);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isSafeExternalHttpsUrl(rawUrl: string): { ok: boolean; reason?: string; parsed?: URL } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') {
      return { ok: false, reason: 'Only HTTPS endpoints are permitted.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.local')
    ) {
      return { ok: false, reason: 'Private, loopback, or link-local network addresses are blocked.' };
    }
    return { ok: true, parsed };
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
}

function resolveImageToInlinePart(imageInput: string): {
  mimeType: string;
  data: string;
} {
  if (imageInput.startsWith('data:image/')) {
    const commaIdx = imageInput.indexOf(',');
    if (commaIdx === -1) throw new Error('Malformed base64 data URI');
    const header = imageInput.slice(5, commaIdx);
    const mimeType = header.split(';')[0] || 'image/jpeg';
    const data = imageInput.slice(commaIdx + 1);
    return { mimeType, data };
  }

  // Allow strictly confined asset reads from /src/assets/images/
  if (imageInput.startsWith('/src/assets/images/')) {
    const assetsDir = path.resolve(ROOT_DIR, 'src', 'assets', 'images');
    const relName = path.basename(imageInput);
    const resolved = path.resolve(assetsDir, relName);
    if (!resolved.startsWith(assetsDir + path.sep)) {
      throw new Error('Invalid image asset path');
    }
    if (!fs.existsSync(resolved)) {
      // Check dist fallback in production
      const distAssetsDir = path.resolve(ROOT_DIR, 'dist', 'src', 'assets', 'images');
      const distResolved = path.resolve(distAssetsDir, relName);
      if (!distResolved.startsWith(distAssetsDir + path.sep) || !fs.existsSync(distResolved)) {
        throw new Error(`Asset not found: ${relName}`);
      }
      const buf = fs.readFileSync(distResolved);
      const ext = path.extname(relName).toLowerCase();
      return {
        mimeType: ext === '.png' ? 'image/png' : 'image/jpeg',
        data: buf.toString('base64'),
      };
    }
    const buf = fs.readFileSync(resolved);
    const ext = path.extname(relName).toLowerCase();
    return {
      mimeType: ext === '.png' ? 'image/png' : 'image/jpeg',
      data: buf.toString('base64'),
    };
  }

  throw new Error('Unsupported image source format; provide base64 data URL or bundled demonstration asset.');
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function projectPixelToWGS84(
  px: number,
  py: number,
  gt: {
    originX: number;
    originY: number;
    pixelSizeX: number;
    pixelSizeY: number;
    rotationX: number;
    rotationY: number;
    crsCode: string;
  }
): [number, number] {
  const x = gt.originX + px * gt.pixelSizeX + py * gt.rotationX;
  const y = gt.originY + px * gt.rotationY + py * gt.pixelSizeY;
  const crs = (gt.crsCode || 'EPSG:4326').toUpperCase();
  if (crs === 'EPSG:4326' || crs === 'WGS84') return [x, y];
  try {
    const [lon, lat] = proj4(crs, 'EPSG:4326', [x, y]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat];
  } catch {
    // Fallback
  }
  return [x, y];
}

function pointToSegmentDistMeters(
  pt: [number, number],
  a: [number, number],
  b: [number, number]
): number {
  const midLat = (a[1] + b[1]) / 2;
  const mPerDegLat = 111132;
  const mPerDegLon = 111320 * Math.cos((midLat * Math.PI) / 180);
  const px = (pt[0] - a[0]) * mPerDegLon;
  const py = (pt[1] - a[1]) * mPerDegLat;
  const bx = (b[0] - a[0]) * mPerDegLon;
  const by = (b[1] - a[1]) * mPerDegLat;
  const lenSq = bx * bx + by * by;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / lenSq)) : 0;
  const dx = px - t * bx;
  const dy = py - t * by;
  return Math.sqrt(dx * dx + dy * dy);
}

async function runVisionDetectionWithGemini(
  ai: GoogleGenAI,
  primaryScene: {
    id: string;
    name: string;
    modality: string;
    width: number;
    height: number;
    dataUrl: string;
    provenance: string;
  },
  preScene?: { dataUrl: string; name: string } | null
) {
  const primaryPart = resolveImageToInlinePart(primaryScene.dataUrl);
  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];

  if (preScene?.dataUrl) {
    const prePart = resolveImageToInlinePart(preScene.dataUrl);
    parts.push({ inlineData: prePart });
    parts.push({ text: `Image 1 (Pre-disaster reference): ${preScene.name}` });
  }

  parts.push({ inlineData: primaryPart });
  parts.push({
    text:
      `Analyze the ${preScene ? 'second (post-disaster / target)' : 'target'} ${primaryScene.modality.toUpperCase()} satellite image (${primaryScene.name}). ` +
      `Detect all clearly visible disaster-relevant objects and regions. ` +
      `Return up to 14 distinct detections across categories: building, road, bridge, vehicle, person, critical_infrastructure, flood_region. ` +
      `Coordinates ymin, xmin, ymax, xmax MUST be normalized integers 0..1000 relative to the target image dimensions. ` +
      `Only report objects actually visible in the pixels—do not invent unseen items.`,
  });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      systemInstruction:
        'You are Agent 1 (Satellite Vision Agent) in an ISRO-grade disaster intelligence platform. ' +
        'Output precise normalized 0..1000 bounding boxes [ymin, xmin, ymax, xmax] for visible objects in satellite imagery. ' +
        'Be empirically accurate and never hallucinate objects not supported by image pixels.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detections: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: {
                  type: Type.STRING,
                  description:
                    'One of: building, road, bridge, vehicle, person, critical_infrastructure, flood_region',
                },
                displayName: { type: Type.STRING },
                confidence: { type: Type.NUMBER, description: '0.0 to 1.0' },
                ymin: { type: Type.INTEGER },
                xmin: { type: Type.INTEGER },
                ymax: { type: Type.INTEGER },
                xmax: { type: Type.INTEGER },
                visualNotes: { type: Type.STRING },
              },
              required: ['label', 'displayName', 'confidence', 'ymin', 'xmin', 'ymax', 'xmax', 'visualNotes'],
            },
          },
          sceneSummary: { type: Type.STRING },
        },
        required: ['detections', 'sceneSummary'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    detections?: Array<{
      label: string;
      displayName: string;
      confidence: number;
      ymin: number;
      xmin: number;
      ymax: number;
      xmax: number;
      visualNotes: string;
    }>;
    sceneSummary?: string;
  };

  const allowedLabels = new Set([
    'building',
    'road',
    'bridge',
    'vehicle',
    'person',
    'critical_infrastructure',
    'flood_region',
  ]);

  const rawList = Array.isArray(parsed.detections) ? parsed.detections : [];
  const normalized = rawList.map((d, idx) => {
    const ymin = Math.max(0, Math.min(990, Math.round(Number(d.ymin) || 0)));
    const xmin = Math.max(0, Math.min(990, Math.round(Number(d.xmin) || 0)));
    const ymax = Math.max(ymin + 10, Math.min(1000, Math.round(Number(d.ymax) || ymin + 40)));
    const xmax = Math.max(xmin + 10, Math.min(1000, Math.round(Number(d.xmax) || xmin + 40)));
    const px = Math.round(((xmin + xmax) / 2000) * primaryScene.width);
    const py = Math.round(((ymin + ymax) / 2000) * primaryScene.height);
    const bw = Math.round(((xmax - xmin) / 1000) * primaryScene.width);
    const bh = Math.round(((ymax - ymin) / 1000) * primaryScene.height);
    const bx = Math.round((xmin / 1000) * primaryScene.width);
    const by = Math.round((ymin / 1000) * primaryScene.height);

    const cleanLabel = allowedLabels.has(d.label) ? d.label : 'building';

    return {
      id: `det-${Date.now()}-${idx + 1}`,
      sceneId: primaryScene.id,
      label: cleanLabel,
      displayName: d.displayName || cleanLabel,
      confidence: Math.max(0.05, Math.min(0.99, Number(d.confidence) || 0.7)),
      bboxNormalized: [ymin, xmin, ymax, xmax] as [number, number, number, number],
      bboxPixels: [bx, by, bw, bh] as [number, number, number, number],
      centerPixel: [px, py] as [number, number],
      geoCoord: null as [number, number] | null,
      uncertaintyMeters: null as number | null,
      modelSource: 'Gemini-4-Hydrogen Multimodal Satellite Vision',
      provenance: primaryScene.provenance,
      visualNotes: d.visualNotes || 'Detected from satellite pixel features',
    };
  });

  return {
    detections: normalized,
    sceneSummary: parsed.sceneSummary || 'Completed vision inference.',
  };
}

async function runDamageAssessmentWithGemini(
  ai: GoogleGenAI,
  primaryScene: { name: string; dataUrl: string; provenance: string },
  preScene: { name: string; dataUrl: string } | null,
  detections: Array<{
    id: string;
    label: string;
    displayName: string;
    bboxNormalized: [number, number, number, number];
    geoCoord: [number, number] | null;
    visualNotes: string;
  }>
) {
  const infraDetections = detections.filter((d) =>
    ['building', 'road', 'bridge', 'critical_infrastructure'].includes(d.label)
  );
  if (infraDetections.length === 0) {
    return [];
  }

  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [];
  if (preScene?.dataUrl) {
    parts.push({ inlineData: resolveImageToInlinePart(preScene.dataUrl) });
    parts.push({ text: `Pre-disaster imagery: ${preScene.name}` });
  }
  parts.push({ inlineData: resolveImageToInlinePart(primaryScene.dataUrl) });
  parts.push({
    text:
      `Assess visible infrastructure damage in the target satellite image (${primaryScene.name}) for these detected structures:\n` +
      JSON.stringify(
        infraDetections.map((d) => ({
          detectionId: d.id,
          label: d.label,
          name: d.displayName,
          bboxNormalized: d.bboxNormalized,
          notes: d.visualNotes,
        })),
        null,
        2
      ) +
      `\nFor each item, classify strictly as one of: "No visible damage", "Potential damage", "Moderate visible damage", "Severe visible damage". ` +
      `Explicitly state whether evidence is direct visible imagery (e.g. roof collapse, submerged deck, debris) or inferred change (floodwater surrounding perimeter). Never claim internal structural safety.`,
  });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      systemInstruction:
        'You are Agent 2 (Damage Assessment Agent). Provide conservative, evidence-based remote sensing damage assessments. ' +
        'Clearly distinguish visible surface evidence from inferred flood-proximity risk.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          assessments: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                detectionId: { type: Type.STRING },
                category: {
                  type: Type.STRING,
                  description: 'Building, Road, Bridge, or Other Infrastructure',
                },
                classification: {
                  type: Type.STRING,
                  description:
                    'No visible damage, Potential damage, Moderate visible damage, or Severe visible damage',
                },
                confidence: { type: Type.NUMBER },
                evidenceType: {
                  type: Type.STRING,
                  description: 'visible_imagery or inferred_change',
                },
                supportingEvidence: { type: Type.STRING },
              },
              required: [
                'detectionId',
                'category',
                'classification',
                'confidence',
                'evidenceType',
                'supportingEvidence',
              ],
            },
          },
        },
        required: ['assessments'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    assessments?: Array<{
      detectionId: string;
      category: string;
      classification: string;
      confidence: number;
      evidenceType: string;
      supportingEvidence: string;
    }>;
  };

  const validClasses = new Set([
    'No visible damage',
    'Potential damage',
    'Moderate visible damage',
    'Severe visible damage',
  ]);

  const detMap = new Map(infraDetections.map((d) => [d.id, d]));
  const now = new Date().toISOString();

  return (parsed.assessments ?? [])
    .filter((a) => detMap.has(a.detectionId))
    .map((a, idx) => {
      const det = detMap.get(a.detectionId)!;
      const cat =
        a.category === 'Bridge' || a.category === 'Road' || a.category === 'Building'
          ? a.category
          : 'Other Infrastructure';
      return {
        id: `dmg-${Date.now()}-${idx + 1}`,
        detectionId: a.detectionId,
        category: cat,
        targetName: det.displayName,
        classification: validClasses.has(a.classification)
          ? a.classification
          : 'Potential damage',
        confidence: Math.max(0.05, Math.min(0.99, Number(a.confidence) || 0.7)),
        evidenceType:
          a.evidenceType === 'visible_imagery' ? 'visible_imagery' : 'inferred_change',
        supportingEvidence: a.supportingEvidence,
        imageReference: `${primaryScene.name} [bbox ${det.bboxNormalized.join(',')}]`,
        geoCoord: det.geoCoord,
        timestamp: now,
        safetyNote:
          'Remote sensing observation only; on-site engineering inspection required before declaring structural safety.',
        provenance: primaryScene.provenance,
      };
    });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    const geminiConfigured = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({
      status: 'ok',
      geminiConfigured,
      yoloEndpointConfigured: Boolean(process.env.YOLO_INFERENCE_URL),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/isro/validate-endpoint', async (req, res) => {
    const { portalId, endpointUrl } = req.body ?? {};
    if (!endpointUrl || typeof endpointUrl !== 'string') {
      return res.status(400).json({ ok: false, message: 'Endpoint URL is required.' });
    }
    const check = isSafeExternalHttpsUrl(endpointUrl);
    if (!check.ok || !check.parsed) {
      return res.status(400).json({ ok: false, message: check.reason });
    }
    const allowedDomains = ['nrsc.gov.in', 'isro.gov.in', 'mosdac.gov.in', 'gov.in'];
    const host = check.parsed.hostname.toLowerCase();
    const isGovDomain = allowedDomains.some((d) => host === d || host.endsWith('.' + d));
    return res.json({
      ok: true,
      portalId,
      validatedHost: host,
      officialDomainMatch: isGovDomain,
      message: isGovDomain
        ? `HTTPS endpoint validated on official domain (${host}). Ready for authorized token requests or local export ingestion.`
        : `HTTPS endpoint syntax validated (${host}). Note: domain is outside *.gov.in; verify authorization before use.`,
    });
  });

  app.post('/api/vision/detect', async (req, res) => {
    try {
      const { primaryScene, preScene, yoloEndpointUrl } = req.body ?? {};
      if (!primaryScene?.dataUrl) {
        return res.status(400).json({ error: 'primaryScene with dataUrl is required.' });
      }

      // Optional external YOLO inference endpoint if configured by operator
      if (yoloEndpointUrl && typeof yoloEndpointUrl === 'string' && yoloEndpointUrl.trim()) {
        const urlCheck = isSafeExternalHttpsUrl(yoloEndpointUrl);
        if (!urlCheck.ok) {
          return res.status(400).json({ error: `Invalid YOLO endpoint: ${urlCheck.reason}` });
        }
        const imgPart = resolveImageToInlinePart(primaryScene.dataUrl);
        const yoloRes = await fetch(urlCheck.parsed!.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_base64: imgPart.data,
            mime_type: imgPart.mimeType,
            width: primaryScene.width,
            height: primaryScene.height,
          }),
        });
        if (!yoloRes.ok) {
          return res.status(502).json({
            error: `External YOLO model endpoint returned HTTP ${yoloRes.status}. Verify model weights service or switch to Gemini-4-Hydrogen Vision.`,
          });
        }
        const yoloData = await yoloRes.json();
        return res.json({
          modelUsed: 'Configured External YOLO Weights Endpoint',
          detections: yoloData.detections ?? [],
          sceneSummary: yoloData.summary ?? 'Detections returned by configured YOLO weights service.',
        });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured in server environment secrets and no external YOLO endpoint is set. Configure GEMINI_API_KEY or use explicitly labeled Demonstration Mode.',
          code: 'MODEL_UNAVAILABLE',
        });
      }

      const result = await runVisionDetectionWithGemini(ai, primaryScene, preScene);
      return res.json({
        modelUsed: 'Gemini-4-Hydrogen Multimodal Satellite Vision',
        ...result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Object detection failed';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/agents/orchestrate', async (req, res) => {
    const runId = `run-${Date.now()}`;
    const agents: Array<Record<string, unknown>> = [];

    try {
      const {
        primaryScene,
        preScene,
        eoAnalysis,
        roads = [],
        facilities = [],
        zones = [],
        inventory = [],
        priorityWeights = {
          floodExtent: 0.25,
          damageSeverity: 0.25,
          populationVulnerability: 0.22,
          roadIsolation: 0.18,
          facilityDistance: 0.10,
        },
        existingDetections = [],
        useFallbackOnModelError = false,
      } = req.body ?? {};

      if (!primaryScene?.dataUrl) {
        return res.status(400).json({ error: 'No primary satellite scene selected.' });
      }

      const usingDemonstrationData =
        primaryScene.provenance === 'demonstration_dataset' ||
        zones.some((z: { provenance?: string }) => z.provenance === 'demonstration_dataset');

      const ai = getGeminiClient();
      if (!ai && !useFallbackOnModelError) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is missing in server environment secrets. Real AI Vision & Multi-Agent reasoning require a valid server-side GEMINI_API_KEY.',
          code: 'MODEL_UNAVAILABLE',
        });
      }

      const orchStart = Date.now();

      // AGENT 1 — SATELLITE VISION AGENT
      const a1Start = Date.now();
      let detections = existingDetections;
      let visionSummary = '';
      try {
        if (ai) {
          const visionOut = await runVisionDetectionWithGemini(ai, primaryScene, preScene);
          detections = visionOut.detections;
          visionSummary = visionOut.sceneSummary;
        } else {
          throw new Error('GEMINI_API_KEY unavailable for Agent 1');
        }
        agents.push({
          agentId: 'agent_1_vision',
          agentName: 'Agent 1 — Satellite Vision Agent',
          roleDescription: 'Detects buildings, roads, bridges, vehicles, and flood zones from imagery.',
          status: 'completed',
          startedAt: new Date(a1Start).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - a1Start,
          confidence:
            detections.length > 0
              ? Number(
                  (
                    detections.reduce((s: number, d: { confidence: number }) => s + d.confidence, 0) /
                    detections.length
                  ).toFixed(2)
                )
              : 0,
          provenanceSummary: primaryScene.provenance,
          inputSummary: {
            scene: primaryScene.name,
            modality: primaryScene.modality,
            hasPreDisasterReference: Boolean(preScene),
          },
          outputSummary: {
            detectionCount: detections.length,
            summary: visionSummary,
          },
        });
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : 'Agent 1 failure';
        agents.push({
          agentId: 'agent_1_vision',
          agentName: 'Agent 1 — Satellite Vision Agent',
          roleDescription: 'Detects buildings, roads, bridges, vehicles, and flood zones from imagery.',
          status: 'error',
          startedAt: new Date(a1Start).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - a1Start,
          confidence: null,
          provenanceSummary: primaryScene.provenance,
          inputSummary: { scene: primaryScene.name },
          outputSummary: {},
          errorMessage: errMsg,
        });
        return res.status(502).json({ error: errMsg, agents });
      }

      // AGENT 3 (runs georeferencing projection so Agent 2 & Agent 4 receive geographic coordinates)
      const a3Start = Date.now();
      const gt = primaryScene.geotransform;
      const checkpoints = Array.isArray(primaryScene.checkpoints) ? primaryScene.checkpoints : [];
      let georeferenceReport: Record<string, unknown>;

      if (gt) {
        detections = detections.map((det: { centerPixel: [number, number]; [k: string]: unknown }) => {
          const [lon, lat] = projectPixelToWGS84(det.centerPixel[0], det.centerPixel[1], gt);
          const uncertainty =
            gt.rmseMeters !== null
              ? Math.max(gt.rmseMeters, primaryScene.spatialResolutionMeters || 3.2)
              : primaryScene.spatialResolutionMeters || null;
          return {
            ...det,
            geoCoord: [Number(lon.toFixed(6)), Number(lat.toFixed(6))],
            uncertaintyMeters: uncertainty !== null ? Number(uncertainty.toFixed(2)) : null,
          };
        });

        let sumErr = 0;
        let sumSq = 0;
        let validCp = 0;
        for (const cp of checkpoints) {
          const [pLon, pLat] = projectPixelToWGS84(cp.pixelX, cp.pixelY, gt);
          const err = haversineMeters(cp.trueLat, cp.trueLon, pLat, pLon);
          sumErr += err;
          sumSq += err * err;
          validCp++;
        }
        const meanErr = validCp > 0 ? Number((sumErr / validCp).toFixed(2)) : null;
        const rmse = validCp > 0 ? Number(Math.sqrt(sumSq / validCp).toFixed(2)) : gt.rmseMeters;

        georeferenceReport = {
          method: gt.method,
          targetMeters: 10,
          meanPositionalErrorMeters: meanErr,
          rmseMeters: rmse,
          sampleCount: validCp,
          meetsTenMeterTarget: meanErr !== null ? meanErr <= 10 : null,
          uncertaintyRadiusMeters: rmse ?? primaryScene.spatialResolutionMeters ?? null,
          note:
            validCp > 0
              ? `Measured mean error ${meanErr} m over ${validCp} ground-truth checkpoints.`
              : 'Projected via image affine geotransform; add ground-truth checkpoints to verify 10 m target.',
        };
      } else {
        georeferenceReport = {
          method: 'unreferenced',
          targetMeters: 10,
          meanPositionalErrorMeters: null,
          rmseMeters: null,
          sampleCount: 0,
          meetsTenMeterTarget: null,
          uncertaintyRadiusMeters: null,
          note: 'Scene has no GeoTIFF affine transform or GCPs. Detections remain in pixel coordinates only.',
        };
      }

      agents.push({
        agentId: 'agent_3_geospatial',
        agentName: 'Agent 3 — Geospatial Intelligence Agent',
        roleDescription: 'Projects pixel detections to WGS84 coordinates and quantifies positional error.',
        status: 'completed',
        startedAt: new Date(a3Start).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - a3Start,
        confidence: gt ? 0.94 : 0.4,
        provenanceSummary: primaryScene.provenance,
        inputSummary: {
          crsCode: primaryScene.crsCode,
          detectionCount: detections.length,
          checkpointCount: checkpoints.length,
        },
        outputSummary: georeferenceReport,
      });

      // AGENT 2 — DAMAGE ASSESSMENT AGENT
      const a2Start = Date.now();
      let damageAssessments: Array<Record<string, unknown>> = [];
      try {
        if (ai) {
          damageAssessments = await runDamageAssessmentWithGemini(ai, primaryScene, preScene, detections);
        }
        agents.push({
          agentId: 'agent_2_damage',
          agentName: 'Agent 2 — Damage Assessment Agent',
          roleDescription: 'Classifies visible structural damage and separates visible evidence from inferred risk.',
          status: 'completed',
          startedAt: new Date(a2Start).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - a2Start,
          confidence:
            damageAssessments.length > 0
              ? Number(
                  (
                    damageAssessments.reduce((s, d) => s + Number(d.confidence || 0.7), 0) /
                    damageAssessments.length
                  ).toFixed(2)
                )
              : 0.7,
          provenanceSummary: primaryScene.provenance,
          inputSummary: {
            infrastructureCandidates: detections.filter((d: { label: string }) =>
              ['building', 'road', 'bridge', 'critical_infrastructure'].includes(d.label)
            ).length,
          },
          outputSummary: {
            assessedCount: damageAssessments.length,
            severeCount: damageAssessments.filter(
              (d) => d.classification === 'Severe visible damage'
            ).length,
            moderateCount: damageAssessments.filter(
              (d) => d.classification === 'Moderate visible damage'
            ).length,
          },
        });
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : 'Agent 2 failure';
        agents.push({
          agentId: 'agent_2_damage',
          agentName: 'Agent 2 — Damage Assessment Agent',
          roleDescription: 'Classifies visible structural damage and separates visible evidence from inferred risk.',
          status: 'error',
          startedAt: new Date(a2Start).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - a2Start,
          confidence: null,
          provenanceSummary: primaryScene.provenance,
          inputSummary: {},
          outputSummary: {},
          errorMessage: errMsg,
        });
      }

      // AGENT 4 — ACCESSIBILITY ANALYSIS AGENT
      const a4Start = Date.now();
      const floodFeatures: Array<{ geometry?: { coordinates?: number[][][] } }> =
        eoAnalysis?.floodGeoJSON?.features ?? [];
      const floodCentroids: [number, number][] = floodFeatures
        .map((f) => {
          const ring = f.geometry?.coordinates?.[0];
          if (!ring || ring.length === 0) return null;
          const lon = ring.reduce((s, c) => s + c[0], 0) / ring.length;
          const lat = ring.reduce((s, c) => s + c[1], 0) / ring.length;
          return [lon, lat] as [number, number];
        })
        .filter((c): c is [number, number] => Boolean(c));

      const damagedGeoPoints = damageAssessments
        .filter(
          (d) =>
            d.geoCoord &&
            (d.classification === 'Severe visible damage' ||
              d.classification === 'Moderate visible damage')
        )
        .map((d) => d.geoCoord as [number, number]);

      const updatedRoads = roads.map(
        (road: {
          id: string;
          name: string;
          roadType: string;
          coordinates: [number, number][];
          provenance: string;
        }) => {
          let hitsFlood = false;
          let hitsDamage = false;
          for (let i = 0; i < road.coordinates.length - 1; i++) {
            const a = road.coordinates[i];
            const b = road.coordinates[i + 1];
            for (const fc of floodCentroids) {
              if (pointToSegmentDistMeters(fc, a, b) < 160) {
                hitsFlood = true;
                break;
              }
            }
            for (const dp of damagedGeoPoints) {
              if (pointToSegmentDistMeters(dp, a, b) < 180) {
                hitsDamage = true;
                break;
              }
            }
          }

          let status = 'accessible';
          let reason = 'No EO flood mask or severe infrastructure obstruction detected along corridor.';
          if (hitsDamage && hitsFlood) {
            status = 'severed_or_flooded';
            reason = 'Estimated obstructed: intersects EO flood polygon and nearby damaged structure.';
          } else if (hitsFlood || hitsDamage) {
            status = 'potentially_blocked';
            reason = hitsFlood
              ? 'Estimated impeded: passes within 160 m of EO-detected flood extent.'
              : 'Estimated impeded: passes near moderately/severely damaged bridge or road segment.';
          }

          return {
            ...road,
            status,
            evidenceSource: 'estimated_from_eo',
            reason,
          };
        }
      );

      const accessibilityItems = zones.map(
        (z: { id: string; name: string; centroid: [number, number]; provenance: string }) => {
          const nearbyBlocked = updatedRoads.filter(
            (r: { status: string; coordinates: [number, number][] }) => {
              if (r.status === 'accessible') return false;
              return r.coordinates.some(
                (pt) => haversineMeters(z.centroid[1], z.centroid[0], pt[1], pt[0]) < 950
              );
            }
          );

          const accessibleRoads = updatedRoads.filter(
            (r: { status: string }) => r.status === 'accessible'
          );

          let nearestFac: { name: string; distKm: number } | null = null;
          for (const f of facilities) {
            const dKm =
              haversineMeters(
                z.centroid[1],
                z.centroid[0],
                f.coordinates[1],
                f.coordinates[0]
              ) / 1000;
            if (!nearestFac || dKm < nearestFac.distKm) {
              nearestFac = { name: f.name, distKm: Number(dKm.toFixed(2)) };
            }
          }

          const isolationStatus =
            nearbyBlocked.length >= 2 || (nearbyBlocked.length >= 1 && accessibleRoads.length === 0)
              ? 'isolated'
              : nearbyBlocked.length === 1
              ? 'restricted'
              : 'accessible';

          return {
            zoneId: z.id,
            zoneName: z.name,
            isolationStatus,
            blockedRoadIds: nearbyBlocked.map((r: { id: string }) => r.id),
            nearestFacilityName: nearestFac?.name ?? null,
            nearestFacilityDistanceKm: nearestFac?.distKm ?? null,
            alternativeRouteNote:
              isolationStatus === 'isolated'
                ? 'Primary road corridors obstructed; airlift or shallow-draft boat deployment indicated.'
                : accessibleRoads.length > 0
                ? `Alternative corridor available via ${accessibleRoads[0].name} (unverified field condition).`
                : 'No accessible road vectors in loaded dataset.',
            verificationStatus: 'estimated',
            provenance: z.provenance,
          };
        }
      );

      agents.push({
        agentId: 'agent_4_accessibility',
        agentName: 'Agent 4 — Accessibility Analysis Agent',
        roleDescription: 'Evaluates road blockages, isolated zones, and nearest critical facilities.',
        status: 'completed',
        startedAt: new Date(a4Start).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - a4Start,
        confidence: 0.78,
        provenanceSummary: usingDemonstrationData ? 'demonstration_dataset' : 'imported_dataset',
        inputSummary: {
          roadSegments: roads.length,
          facilities: facilities.length,
          floodPolygons: floodCentroids.length,
        },
        outputSummary: {
          blockedOrImpededRoads: updatedRoads.filter(
            (r: { status: string }) => r.status !== 'accessible'
          ).length,
          isolatedZones: accessibilityItems.filter(
            (a: { isolationStatus: string }) => a.isolationStatus === 'isolated'
          ).length,
        },
      });

      // AGENT 5 — EMERGENCY PRIORITY AGENT
      const a5Start = Date.now();
      const wTotal =
        priorityWeights.floodExtent +
          priorityWeights.damageSeverity +
          priorityWeights.populationVulnerability +
          priorityWeights.roadIsolation +
          priorityWeights.facilityDistance || 1;

      const priorityItems = zones
        .map(
          (z: {
            id: string;
            name: string;
            centroid: [number, number];
            estimatedPopulation: number;
            vulnerabilityIndex: number;
            dataSource: string;
            provenance: string;
          }) => {
            const nearFloods = floodCentroids.filter(
              (fc) => haversineMeters(z.centroid[1], z.centroid[0], fc[1], fc[0]) < 850
            ).length;
            const floodFactor = Math.min(
              100,
              Math.round((eoAnalysis?.floodAreaPercent || 15) * 1.4 + nearFloods * 7)
            );

            const nearDamages = damageAssessments.filter((d) => {
              if (!d.geoCoord) return false;
              const gc = d.geoCoord as [number, number];
              return haversineMeters(z.centroid[1], z.centroid[0], gc[1], gc[0]) < 950;
            });
            const dmgScoreRaw = nearDamages.reduce((s, d) => {
              if (d.classification === 'Severe visible damage') return s + 35;
              if (d.classification === 'Moderate visible damage') return s + 22;
              if (d.classification === 'Potential damage') return s + 12;
              return s + 2;
            }, 0);
            const damageFactor = Math.min(100, dmgScoreRaw || (damageAssessments.length > 0 ? 35 : 15));

            const popNorm = Math.min(1, z.estimatedPopulation / 8000);
            const populationFactor = Math.round((popNorm * 0.5 + z.vulnerabilityIndex * 0.5) * 100);

            const acc = accessibilityItems.find((a: { zoneId: string }) => a.zoneId === z.id);
            const isolationFactor =
              acc?.isolationStatus === 'isolated'
                ? 95
                : acc?.isolationStatus === 'restricted'
                ? 65
                : 20;
            const facilityFactor = acc?.nearestFacilityDistanceKm
              ? Math.min(100, Math.round(acc.nearestFacilityDistanceKm * 28))
              : 50;

            const score = Math.round(
              (floodFactor * priorityWeights.floodExtent +
                damageFactor * priorityWeights.damageSeverity +
                populationFactor * priorityWeights.populationVulnerability +
                isolationFactor * priorityWeights.roadIsolation +
                facilityFactor * priorityWeights.facilityDistance) /
                wTotal
            );

            const classification =
              score >= 75
                ? 'Critical'
                : score >= 55
                ? 'High'
                : score >= 35
                ? 'Moderate'
                : 'Low';

            return {
              id: `prio-${z.id}`,
              regionName: z.name,
              centroid: z.centroid,
              classification,
              score,
              contributingFactors: {
                floodFactor,
                damageFactor,
                populationFactor,
                isolationFactor,
                facilityFactor,
              },
              supportingEvidence: [
                `EO Flood overlap: ${nearFloods} flood cells within 850 m (${eoAnalysis?.floodAreaPercent ?? 0}% scene inundation)`,
                `Infrastructure assessments near sector: ${nearDamages.length}`,
                `Population: ${z.estimatedPopulation.toLocaleString()} (Vulnerability index ${z.vulnerabilityIndex})`,
                `Road accessibility: ${acc?.isolationStatus ?? 'unknown'}`,
              ],
              confidence: primaryScene.geotransform ? 0.84 : 0.55,
              dataFreshnessNote: `Imagery dated ${primaryScene.acquisitionDate}`,
              dataSource: `${primaryScene.sourcePlatform} + ${z.dataSource}`,
              timestamp: new Date().toISOString(),
              provenance: z.provenance,
            };
          }
        )
        .sort((a: { score: number }, b: { score: number }) => b.score - a.score);

      agents.push({
        agentId: 'agent_5_priority',
        agentName: 'Agent 5 — Emergency Priority Agent',
        roleDescription: 'Computes transparent weighted priority scores across flood, damage, vulnerability, and isolation.',
        status: 'completed',
        startedAt: new Date(a5Start).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - a5Start,
        confidence: 0.86,
        provenanceSummary: usingDemonstrationData ? 'demonstration_dataset' : 'imported_dataset',
        inputSummary: { zoneCount: zones.length, weights: priorityWeights },
        outputSummary: {
          criticalZones: priorityItems.filter((p: { classification: string }) => p.classification === 'Critical').length,
          topRegion: priorityItems[0]?.regionName ?? 'None',
        },
      });

      // AGENT 6 — RESOURCE ALLOCATION AGENT
      const a6Start = Date.now();
      const remaining = new Map<string, number>(
        inventory.map((item: { category: string; availableQuantity: number }) => [
          item.category,
          item.availableQuantity,
        ])
      );
      const resourceRecommendations: Array<Record<string, unknown>> = [];

      for (const prio of priorityItems) {
        const zone = zones.find((z: { name: string }) => z.name === prio.regionName);
        const pop = zone?.estimatedPopulation || 1500;
        const severityMult =
          prio.classification === 'Critical'
            ? 0.25
            : prio.classification === 'High'
            ? 0.15
            : 0.08;

        const neededList: Array<{ category: string; demand: number; reason: string }> = [
          {
            category: 'Rescue Personnel',
            demand: Math.max(4, Math.round((prio.score / 100) * 24)),
            reason: `Priority score ${prio.score}/100 with ${prio.contributingFactors.isolationFactor}% isolation factor.`,
          },
          {
            category: 'Medical Teams',
            demand: prio.classification === 'Critical' ? 3 : prio.classification === 'High' ? 2 : 1,
            reason: `Trauma & waterborne triage coverage for ~${Math.round(pop * severityMult)} exposed residents.`,
          },
          {
            category: 'Food and Water',
            demand: Math.max(50, Math.round((pop * severityMult) / 4)),
            reason: `72-hour family ration & potable water supply for affected households.`,
          },
          {
            category: 'Temporary Shelter',
            demand: Math.max(10, Math.round((pop * severityMult) / 15)),
            reason: `Displacement shelter units scaled to flood extent & structural damage risk.`,
          },
        ];

        for (const reqItem of neededList) {
          const invItem = inventory.find(
            (i: { category: string }) => i.category === reqItem.category
          );
          const avail = remaining.get(reqItem.category) ?? 0;
          const allocated = Math.min(avail, reqItem.demand);
          const shortfall = Math.max(0, reqItem.demand - avail);
          remaining.set(reqItem.category, Math.max(0, avail - allocated));

          resourceRecommendations.push({
            id: `rec-${prio.id}-${reqItem.category.replace(/\s+/g, '-').toLowerCase()}`,
            category: reqItem.category,
            suggestedQuantity: allocated > 0 ? allocated : reqItem.demand,
            unitLabel: invItem?.unitLabel ?? 'Units',
            availableInInventory: avail,
            inventoryShortfall: shortfall,
            priorityLocation: prio.regionName,
            targetCoords: prio.centroid,
            supportingEvidence: prio.supportingEvidence.slice(0, 2).join('; '),
            reasoning: reqItem.reason,
            confidence: prio.confidence,
            approvalStatus:
              avail === 0 ? 'Held / Insufficient Inventory' : 'Pending Human Authorization',
            provenance: prio.provenance,
          });
        }
      }

      agents.push({
        agentId: 'agent_6_resources',
        agentName: 'Agent 6 — Resource Allocation Agent',
        roleDescription: 'Generates inventory-bounded deployment proposals awaiting human authorization.',
        status: 'completed',
        startedAt: new Date(a6Start).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - a6Start,
        confidence: 0.85,
        provenanceSummary: usingDemonstrationData ? 'demonstration_dataset' : 'imported_dataset',
        inputSummary: {
          priorityZones: priorityItems.length,
          inventoryCategories: inventory.length,
        },
        outputSummary: {
          recommendationsGenerated: resourceRecommendations.length,
          shortfallFlags: resourceRecommendations.filter(
            (r) => Number(r.inventoryShortfall) > 0
          ).length,
        },
      });

      // ORCHESTRATOR SYNTHESIS
      let executiveSummary = `Orchestrator coordinated 6 agents on ${primaryScene.name}. Detected ${detections.length} objects and ${damageAssessments.length} infrastructure damage assessments. Top priority region: ${priorityItems[0]?.regionName ?? 'N/A'} (Score ${priorityItems[0]?.score ?? 0}/100).`;
      if (ai) {
        try {
          const synth = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents:
              `Write a concise 3-sentence operational disaster intelligence briefing based strictly on these verified pipeline metrics:\n` +
              `- Scene: ${primaryScene.name} (${primaryScene.provenance})\n` +
              `- Detections: ${detections.length}\n` +
              `- Severe/Moderate Damage: ${
                damageAssessments.filter(
                  (d) =>
                    d.classification === 'Severe visible damage' ||
                    d.classification === 'Moderate visible damage'
                ).length
              }\n` +
              `- Flood Extent: ${eoAnalysis?.floodAreaPercent ?? 0}%\n` +
              `- Georeference Accuracy: ${JSON.stringify(georeferenceReport)}\n` +
              `- Top Priority Regions: ${priorityItems
                .slice(0, 2)
                .map((p: { regionName: string; classification: string; score: number }) => `${p.regionName} (${p.classification}, ${p.score}/100)`)
                .join(', ')}\n` +
              `Do not invent numbers or claim structural safety.`,
          });
          if (synth.text?.trim()) {
            executiveSummary = synth.text.trim();
          }
        } catch {
          // Keep deterministic summary if synthesis text call fails
        }
      }

      const orchestratorRecord = {
        agentId: 'orchestrator',
        agentName: 'Orchestrator Agent',
        roleDescription: 'Sequences all 6 specialized agents, validates dependencies, and compiles unified intelligence.',
        status: 'completed',
        startedAt: new Date(orchStart).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - orchStart,
        confidence: 0.88,
        provenanceSummary: primaryScene.provenance,
        inputSummary: {
          sceneId: primaryScene.id,
          hasEOAnalysis: Boolean(eoAnalysis),
          roadCount: roads.length,
          zoneCount: zones.length,
        },
        outputSummary: {
          agentsCompleted: agents.filter((a) => a.status === 'completed').length,
          totalAgents: 6,
          usingDemonstrationData,
        },
      };

      return res.json({
        runId,
        timestamp: new Date().toISOString(),
        overallStatus: agents.some((a) => a.status === 'error') ? 'partial_error' : 'completed',
        executiveSummary,
        usingDemonstrationData,
        agents: [orchestratorRecord, ...agents],
        detections,
        damageAssessments,
        georeferenceReport,
        accessibilityItems,
        updatedRoads,
        priorityItems,
        resourceRecommendations,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestrator pipeline error';
      return res.status(500).json({ error: msg, agents });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DISASTERX AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
