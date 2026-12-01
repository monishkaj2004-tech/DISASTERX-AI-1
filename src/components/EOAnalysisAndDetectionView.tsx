import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Eye,
  Layers,
  ScanSearch,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  DamageAssessment,
  DetectionObject,
  EOAnalysisResult,
  SatelliteScene,
} from '../types/disaster';
import { pixelToWorldWGS84 } from '../lib/geospatial';
import {
  runOpticalChangeAndFloodAnalysis,
  runSARBackscatterAnalysis,
} from '../lib/rasterAnalysis';

interface EOAnalysisAndDetectionViewProps {
  scenes: SatelliteScene[];
  preSceneId: string | null;
  postSceneId: string;
  sarSceneId: string | null;
  onSelectPreScene: (id: string | null) => void;
  onSelectPostScene: (id: string) => void;
  onSelectSarScene: (id: string | null) => void;
  eoResult: EOAnalysisResult | null;
  onSetEOResult: (res: EOAnalysisResult) => void;
  detections: DetectionObject[];
  onSetDetections: (dets: DetectionObject[]) => void;
  damageAssessments: DamageAssessment[];
  onRunFullPipeline: () => void;
  pipelineBusy: boolean;
}

export const EOAnalysisAndDetectionView: React.FC<EOAnalysisAndDetectionViewProps> = ({
  scenes,
  preSceneId,
  postSceneId,
  sarSceneId,
  onSelectPreScene,
  onSelectPostScene,
  onSelectSarScene,
  eoResult,
  onSetEOResult,
  detections,
  onSetDetections,
  damageAssessments,
  onRunFullPipeline,
  pipelineBusy,
}) => {
  const [viewMode, setViewMode] = useState<'swipe' | 'overlay' | 'sar'>('swipe');
  const [swipePercent, setSwipePercent] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(0.65);
  const [showBoxes, setShowBoxes] = useState(true);
  const [eoBusy, setEoBusy] = useState(false);
  const [detectBusy, setDetectBusy] = useState(false);
  const [yoloEndpointUrl, setYoloEndpointUrl] = useState('');
  const [showYoloConfig, setShowYoloConfig] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedDetectionId, setSelectedDetectionId] = useState<string | null>(null);

  const preScene = scenes.find((s) => s.id === preSceneId) ?? null;
  const postScene = scenes.find((s) => s.id === postSceneId) ?? scenes[0];
  const sarScene = scenes.find((s) => s.id === sarSceneId) ?? null;

  const activeTargetScene = viewMode === 'sar' && sarScene ? sarScene : postScene;

  const handleRunOpticalEO = async () => {
    if (!postScene) return;
    setEoBusy(true);
    setErrorMsg(null);
    try {
      const result = await runOpticalChangeAndFloodAnalysis(preScene, postScene);
      onSetEOResult(result);
      setViewMode('overlay');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Optical analysis failed.');
    } finally {
      setEoBusy(false);
    }
  };

  const handleRunSAREO = async () => {
    const target = sarScene ?? postScene;
    if (!target) return;
    setEoBusy(true);
    setErrorMsg(null);
    try {
      const result = await runSARBackscatterAnalysis(target);
      onSetEOResult(result);
      setViewMode('sar');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SAR backscatter extraction failed.');
    } finally {
      setEoBusy(false);
    }
  };

  const handleRunObjectDetectionOnly = async () => {
    if (!activeTargetScene) return;
    setDetectBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/vision/detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          primaryScene: activeTargetScene,
          preScene: viewMode !== 'sar' ? preScene : null,
          yoloEndpointUrl: yoloEndpointUrl.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Detection failed (HTTP ${res.status})`);
      }

      const projected = (data.detections ?? []).map((det: DetectionObject) => {
        if (!activeTargetScene.geotransform) return det;
        const [lon, lat] = pixelToWorldWGS84(
          det.centerPixel[0],
          det.centerPixel[1],
          activeTargetScene.geotransform
        );
        return {
          ...det,
          geoCoord: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] as [number, number],
          uncertaintyMeters:
            activeTargetScene.geotransform.rmseMeters ??
            activeTargetScene.spatialResolutionMeters ??
            null,
          modelSource: data.modelUsed || det.modelSource,
        };
      });

      onSetDetections(projected);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Vision detection error.');
    } finally {
      setDetectBusy(false);
    }
  };

  const damageByDetection = new Map(damageAssessments.map((d) => [d.detectionId, d]));

  const categoryCounts = detections.reduce<Record<string, number>>((acc, d) => {
    acc[d.label] = (acc[d.label] ?? 0) + 1;
    return acc;
  }, {});

  const getBoxColor = (det: DetectionObject): string => {
    const dmg = damageByDetection.get(det.id);
    if (dmg?.classification === 'Severe visible damage') return '#DC2626';
    if (dmg?.classification === 'Moderate visible damage') return '#D97706';
    if (dmg?.classification === 'Potential damage') return '#EAB308';
    if (dmg?.classification === 'No visible damage') return '#16A34A';
    if (det.label === 'flood_region') return '#0EA5E9';
    return '#0284C7';
  };

  return (
    <div className="space-y-8">
      {/* Control Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                Pre-Disaster Reference
              </label>
              <select
                value={preSceneId ?? ''}
                onChange={(e) => onSelectPreScene(e.target.value || null)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded max-w-[220px]"
              >
                <option value="">None (Single-date)</option>
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                Post-Disaster Optical
              </label>
              <select
                value={postSceneId}
                onChange={(e) => onSelectPostScene(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded max-w-[220px]"
              >
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                SAR Radar Pass
              </label>
              <select
                value={sarSceneId ?? ''}
                onChange={(e) => onSelectSarScene(e.target.value || null)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded max-w-[220px]"
              >
                <option value="">None</option>
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={eoBusy}
              onClick={handleRunOpticalEO}
              className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5 inline mr-1.5" />
              {eoBusy ? 'Processing...' : 'Optical Change & Flood'}
            </button>
            <button
              type="button"
              disabled={eoBusy}
              onClick={handleRunSAREO}
              className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5 inline mr-1.5" />
              SAR Water Mask
            </button>
            <button
              type="button"
              disabled={detectBusy}
              onClick={handleRunObjectDetectionOnly}
              className="px-3.5 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <ScanSearch className="w-3.5 h-3.5 inline mr-1.5" />
              {detectBusy ? 'Running Vision...' : 'Detect Objects'}
            </button>
            <button
              type="button"
              disabled={pipelineBusy}
              onClick={onRunFullPipeline}
              className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              {pipelineBusy ? 'Orchestrating...' : 'Run All 6 Agents'}
            </button>
          </div>
        </div>

        {/* Optional YOLO weights config disclosure */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="text-slate-500 dark:text-slate-400">
            Vision Engine:{' '}
            <span className="font-medium text-slate-800 dark:text-slate-200">
              {yoloEndpointUrl.trim()
                ? 'Custom YOLO Weights HTTP Service'
                : 'Gemini-4-Hydrogen Multimodal Satellite Vision'}
            </span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>No synthetic/random bounding boxes generated</span>
          </div>
          <button
            type="button"
            onClick={() => setShowYoloConfig((v) => !v)}
            className="text-sky-600 dark:text-sky-400 hover:underline font-medium whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3 h-3 inline mr-1" />
            {showYoloConfig ? 'Hide YOLO Endpoint' : 'Configure YOLO Endpoint'}
          </button>
        </div>

        {showYoloConfig && (
          <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-3 space-y-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Optional Self-Hosted YOLO / ONNX Inference HTTPS Endpoint
            </label>
            <input
              type="url"
              placeholder="https://your-yolo-inference-service.example.com/detect (leave blank to use Gemini-4-Hydrogen Vision)"
              value={yoloEndpointUrl}
              onChange={(e) => setYoloEndpointUrl(e.target.value)}
              className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Local YOLO `.pt`/`.onnx` binary weights are not bundled in browser memory; provide an HTTPS inference URL or use server-side Gemini-4-Hydrogen multimodal detection.
            </p>
          </div>
        )}

        {errorMsg && (
          <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded p-3 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Main EO Viewport + Object Detection Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Interactive Satellite Viewport (7 cols) */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                03. Satellite Comparison & Vision Overlay
              </h2>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {activeTargetScene?.provenance === 'demonstration_dataset'
                  ? '▲ Demonstration Dataset'
                  : '● Actual Satellite Data'}{' '}
                · {activeTargetScene?.sensor} · {activeTargetScene?.acquisitionDate}
              </div>
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              <button
                type="button"
                onClick={() => setViewMode('swipe')}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                  viewMode === 'swipe'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Pre / Post Swipe
              </button>
              <button
                type="button"
                onClick={() => setViewMode('overlay')}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                  viewMode === 'overlay'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Flood & Boxes
              </button>
              <button
                type="button"
                onClick={() => setViewMode('sar')}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                  viewMode === 'sar'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                SAR Pass
              </button>
            </div>
          </div>

          {/* Raster Canvas Stage */}
          {activeTargetScene && (
            <div className="relative w-full aspect-square bg-slate-950 rounded border border-slate-200 dark:border-slate-800 overflow-hidden select-none">
              {/* Base post or SAR image */}
              <img
                src={activeTargetScene.dataUrl}
                alt={activeTargetScene.name}
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-contain"
              />

              {/* Pre-disaster swipe layer */}
              {viewMode === 'swipe' && preScene && (
                <div
                  style={{ clipPath: `inset(0 ${100 - swipePercent}% 0 0)` }}
                  className="absolute inset-0"
                >
                  <img
                    src={preScene.dataUrl}
                    alt={preScene.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                </div>
              )}

              {/* Swipe divider line */}
              {viewMode === 'swipe' && preScene && (
                <div
                  style={{ left: `${swipePercent}%` }}
                  className="absolute inset-y-0 w-0.5 bg-sky-400 pointer-events-none"
                >
                  <div className="absolute top-3 left-2 bg-slate-950/90 text-slate-100 text-[10px] font-mono px-1.5 py-0.5 rounded whitespace-nowrap">
                    Post ({postScene?.acquisitionDate})
                  </div>
                  <div className="absolute top-3 right-2 bg-slate-950/90 text-sky-300 text-[10px] font-mono px-1.5 py-0.5 rounded whitespace-nowrap">
                    Pre ({preScene.acquisitionDate})
                  </div>
                </div>
              )}

              {/* Processed Flood / Change Overlay */}
              {eoResult?.processedOverlayDataUrl && viewMode !== 'swipe' && (
                <img
                  src={eoResult.processedOverlayDataUrl}
                  alt="Processed Earth Observation flood and change mask"
                  style={{ opacity: overlayOpacity }}
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                />
              )}

              {/* Bounding Boxes SVG Layer */}
              {showBoxes && detections.length > 0 && (
                <svg
                  viewBox="0 0 1000 1000"
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-auto"
                >
                  {detections.map((det) => {
                    const [ymin, xmin, ymax, xmax] = det.bboxNormalized;
                    const color = getBoxColor(det);
                    const isSelected = selectedDetectionId === det.id;
                    return (
                      <g
                        key={det.id}
                        onClick={() => setSelectedDetectionId(det.id)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={xmin}
                          y={ymin}
                          width={xmax - xmin}
                          height={ymax - ymin}
                          fill={isSelected ? `${color}33` : 'transparent'}
                          stroke={color}
                          strokeWidth={isSelected ? 4 : 2.2}
                        />
                        <rect
                          x={xmin}
                          y={Math.max(0, ymin - 24)}
                          width={Math.min(420, (det.displayName.length + 6) * 11)}
                          height={22}
                          fill="rgba(15, 23, 42, 0.88)"
                        />
                        <text
                          x={xmin + 6}
                          y={Math.max(15, ymin - 8)}
                          fill="#F8FAFC"
                          fontSize="14"
                          fontFamily="monospace"
                        >
                          {det.displayName} {(det.confidence * 100).toFixed(0)}%
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </div>
          )}

          {/* Controls under viewport */}
          <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
            {viewMode === 'swipe' && preScene ? (
              <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                <span className="text-slate-600 dark:text-slate-400 whitespace-nowrap">
                  Pre / Post Split:
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={swipePercent}
                  onChange={(e) => setSwipePercent(Number(e.target.value))}
                  className="flex-1 accent-sky-600"
                />
                <span className="font-mono tabular-nums w-10 text-right">{swipePercent}%</span>
              </div>
            ) : (
              <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                <span className="text-slate-600 dark:text-slate-400 whitespace-nowrap">
                  EO Mask Opacity:
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  className="flex-1 accent-sky-600"
                />
                <span className="font-mono tabular-nums w-10 text-right">
                  {Math.round(overlayOpacity * 100)}%
                </span>
              </div>
            )}

            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={showBoxes}
                onChange={(e) => setShowBoxes(e.target.checked)}
                className="accent-sky-600"
              />
              <Eye className="w-3.5 h-3.5" />
              Show Detection Boxes ({detections.length})
            </label>
          </div>

          {/* EO Analysis Quantitative Readout */}
          {eoResult && (
            <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-2">
              <div className="grid grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Flood Inundation</div>
                  <div className="text-lg font-mono tabular-nums font-semibold text-sky-600 dark:text-sky-400">
                    {eoResult.floodAreaPercent}%
                    {eoResult.floodAreaSqKm !== null && (
                      <span className="text-xs text-slate-500 ml-1.5">
                        ({eoResult.floodAreaSqKm} km²)
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Total Surface Change</div>
                  <div className="text-lg font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                    {eoResult.changedAreaPercent}%
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Modality / Method</div>
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-1">
                    {eoResult.modality.toUpperCase()} · {eoResult.acquisitionDates.join(' vs ')}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                <strong className="text-slate-700 dark:text-slate-300">Method:</strong> {eoResult.method}.{' '}
                <strong className="text-slate-700 dark:text-slate-300">Limitations:</strong> {eoResult.limitations}
              </p>
            </div>
          )}
        </div>

        {/* Right: Module 4 & 5 — Object Detection & Damage Assessment Tables (5 cols) */}
        <div className="lg:col-span-5 space-y-6">
          {/* Object Detection Summary */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                04. AI Object Detections ({detections.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                {detections[0]?.modelSource ?? 'Awaiting inference'}
              </span>
            </div>

            {Object.keys(categoryCounts).length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 border-b border-slate-100 dark:border-slate-800 pb-2 font-mono tabular-nums">
                {Object.entries(categoryCounts).map(([cat, count]) => (
                  <span key={cat}>
                    {cat}: <strong className="text-slate-900 dark:text-slate-100">{count}</strong>
                  </span>
                ))}
              </div>
            )}

            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded text-xs">
              {detections.length === 0 ? (
                <div className="p-4 text-slate-500 dark:text-slate-400">
                  Click <strong>Detect Objects</strong> or <strong>Run All 6 Agents</strong> to run real Gemini Vision object detection on the active satellite scene.
                </div>
              ) : (
                detections.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setSelectedDetectionId(d.id)}
                    className={`w-full text-left p-3 transition-colors ${
                      selectedDetectionId === d.id
                        ? 'bg-sky-50 dark:bg-sky-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {d.displayName}
                      </span>
                      <span className="font-mono tabular-nums text-sky-700 dark:text-sky-400">
                        {(d.confidence * 100).toFixed(1)}% conf
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-1">
                      px ({d.centerPixel[0]}, {d.centerPixel[1]})
                      {d.geoCoord
                        ? ` → ${d.geoCoord[1].toFixed(5)}°N, ${d.geoCoord[0].toFixed(5)}°E${
                            d.uncertaintyMeters ? ` (±${d.uncertaintyMeters}m)` : ''
                          }`
                        : ' · Unreferenced pixel coords'}
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                      {d.visualNotes}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Module 5: Infrastructure Damage Assessment */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                05. Infrastructure Damage Assessment ({damageAssessments.length})
              </h3>
              <span className="text-[11px] text-slate-500">Agent 2 Output</span>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded text-xs">
              {damageAssessments.length === 0 ? (
                <div className="p-4 text-slate-500 dark:text-slate-400">
                  Run the <strong>6-Agent Pipeline</strong> to generate evidence-based structural damage classifications for detected buildings, roads, and bridges.
                </div>
              ) : (
                damageAssessments.map((dmg) => {
                  const tone =
                    dmg.classification === 'Severe visible damage'
                      ? 'text-rose-600 dark:text-rose-400'
                      : dmg.classification === 'Moderate visible damage'
                      ? 'text-amber-600 dark:text-amber-400'
                      : dmg.classification === 'Potential damage'
                      ? 'text-yellow-700 dark:text-yellow-400'
                      : 'text-emerald-600 dark:text-emerald-400';

                  return (
                    <div key={dmg.id} className="p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {dmg.category}: {dmg.targetName}
                        </span>
                        <span className={`font-semibold ${tone}`}>
                          {dmg.classification}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {dmg.evidenceType === 'visible_imagery'
                          ? 'Direct Visible Evidence'
                          : 'Inferred Flood/Change Risk'}{' '}
                        · {(dmg.confidence * 100).toFixed(0)}% conf ·{' '}
                        {dmg.geoCoord
                          ? `${dmg.geoCoord[1].toFixed(4)}°N, ${dmg.geoCoord[0].toFixed(4)}°E`
                          : 'Pixel space'}
                      </div>
                      <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                        {dmg.supportingEvidence}
                      </p>
                    </div>
                  );
                })
              )}
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-2.5">
              Remote Sensing Disclaimer: Satellite imagery observes surface/roofline anomalies and flood proximity only; it never establishes internal structural safety or load-bearing integrity without field engineering inspection.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
