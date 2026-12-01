import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Crosshair,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Layers,
  MapPin,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CriticalFacility,
  GeoreferenceAccuracyReport,
  GroundControlPoint,
  GroundTruthCheckpoint,
  ISROPortalEntry,
  RoadSegment,
  SatelliteScene,
  SceneRole,
  VulnerabilityZone,
} from '../types/disaster';
import {
  computeBoundsAndCorners,
  evaluatePositionalAccuracy,
  parseGeoTIFFFile,
  parseImportedCSV,
  parseImportedGeoJSON,
  parseStandardImageFile,
  solveAffineFromGCPs,
} from '../lib/geospatial';

interface IngestionAndGeorefViewProps {
  scenes: SatelliteScene[];
  activeSceneId: string;
  onSelectScene: (id: string) => void;
  onAddScene: (scene: SatelliteScene) => void;
  onUpdateScene: (scene: SatelliteScene) => void;
  onDeleteScene: (id: string) => void;
  onImportVectors: (payload: {
    roads: RoadSegment[];
    facilities: CriticalFacility[];
    zones: VulnerabilityZone[];
    checkpoints: GroundTruthCheckpoint[];
  }) => void;
  onResetToDemo: () => void;
  portals: ISROPortalEntry[];
  onUpdatePortal: (portal: ISROPortalEntry) => void;
  accuracyReport: GeoreferenceAccuracyReport;
}

export const IngestionAndGeorefView: React.FC<IngestionAndGeorefViewProps> = ({
  scenes,
  activeSceneId,
  onSelectScene,
  onAddScene,
  onUpdateScene,
  onDeleteScene,
  onImportVectors,
  onResetToDemo,
  portals,
  onUpdatePortal,
  accuracyReport,
}) => {
  const [uploadRole, setUploadRole] = useState<SceneRole>('post');
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Manual GCP / Checkpoint capture state
  const [captureMode, setCaptureMode] = useState<'gcp' | 'checkpoint'>('gcp');
  const [clickedPx, setClickedPx] = useState<{ x: number; y: number } | null>(null);
  const [pointLabel, setPointLabel] = useState('');
  const [inputLat, setInputLat] = useState('');
  const [inputLon, setInputLon] = useState('');
  const [georefError, setGeorefError] = useState<string | null>(null);

  // ISRO portal endpoint validation state
  const [editingPortalId, setEditingPortalId] = useState<string | null>(null);
  const [endpointDraft, setEndpointDraft] = useState('');
  const [portalBusy, setPortalBusy] = useState(false);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const vectorInputRef = useRef<HTMLInputElement>(null);

  const activeScene = scenes.find((s) => s.id === activeSceneId) ?? scenes[0];

  const handleSatelliteFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadBusy(true);
    setUploadError(null);
    setUploadMessage(null);
    try {
      const lower = file.name.toLowerCase();
      let scene: SatelliteScene;
      if (lower.endsWith('.tif') || lower.endsWith('.tiff')) {
        scene = await parseGeoTIFFFile(file, uploadRole);
      } else if (
        lower.endsWith('.png') ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.webp')
      ) {
        scene = await parseStandardImageFile(file, uploadRole);
      } else {
        throw new Error('Unsupported format. Upload GeoTIFF (.tif/.tiff) or raster image (.png/.jpg).');
      }
      onAddScene(scene);
      onSelectScene(scene.id);
      setUploadMessage(
        `Ingested ${scene.name} (${scene.width}x${scene.height} px · ${
          scene.geotransform ? `Georeferenced ${scene.crsCode}` : 'Unreferenced — add GCPs below'
        }).`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to parse satellite file.');
    } finally {
      setUploadBusy(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleVectorFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    setUploadMessage(null);
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
        const res = parseImportedGeoJSON(text);
        onImportVectors({
          roads: res.roads,
          facilities: res.facilities,
          zones: res.zones,
          checkpoints: [],
        });
        setUploadMessage(
          `Imported GeoJSON (${res.rawCount} features: ${res.roads.length} roads, ${res.facilities.length} facilities, ${res.zones.length} zones).`
        );
      } else if (lower.endsWith('.csv')) {
        const res = parseImportedCSV(text);
        onImportVectors({
          roads: [],
          facilities: res.facilities,
          zones: [],
          checkpoints: res.checkpoints,
        });
        setUploadMessage(
          `Imported CSV (${res.facilities.length} facilities, ${res.checkpoints.length} ground-truth checkpoints).`
        );
      } else {
        throw new Error('Upload .geojson, .json, or .csv geographic data files.');
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to import geographic file.');
    } finally {
      if (vectorInputRef.current) vectorInputRef.current.value = '';
    }
  };

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!activeScene) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
    const px = Math.round(normX * activeScene.width);
    const py = Math.round(normY * activeScene.height);
    setClickedPx({
      x: Math.max(0, Math.min(activeScene.width, px)),
      y: Math.max(0, Math.min(activeScene.height, py)),
    });
    setGeorefError(null);
  };

  const handleAddControlPoint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeScene || !clickedPx) {
      setGeorefError('Click directly on the satellite image to capture pixel coordinates first.');
      return;
    }
    const lat = Number(inputLat);
    const lon = Number(inputLon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      setGeorefError('Enter valid WGS84 latitude (-90..90) and longitude (-180..180).');
      return;
    }

    if (captureMode === 'gcp') {
      const nextGcp: GroundControlPoint = {
        id: `gcp-${Date.now()}`,
        label: pointLabel.trim() || `GCP ${activeScene.gcps.length + 1}`,
        pixelX: clickedPx.x,
        pixelY: clickedPx.y,
        lat,
        lon,
      };
      onUpdateScene({
        ...activeScene,
        gcps: [...activeScene.gcps, nextGcp],
      });
    } else {
      const nextCp: GroundTruthCheckpoint = {
        id: `cp-${Date.now()}`,
        label: pointLabel.trim() || `Checkpoint ${activeScene.checkpoints.length + 1}`,
        pixelX: clickedPx.x,
        pixelY: clickedPx.y,
        trueLat: lat,
        trueLon: lon,
      };
      const updatedCps = [...activeScene.checkpoints, nextCp];
      const evalRes = evaluatePositionalAccuracy(
        updatedCps,
        activeScene.geotransform,
        activeScene.spatialResolutionMeters
      );
      onUpdateScene({
        ...activeScene,
        checkpoints: evalRes.evaluatedCheckpoints,
      });
    }

    setPointLabel('');
    setInputLat('');
    setInputLon('');
    setClickedPx(null);
    setGeorefError(null);
  };

  const handleSolveGCPTransform = () => {
    if (!activeScene) return;
    if (activeScene.gcps.length < 3) {
      setGeorefError('At least 3 non-collinear Ground Control Points are required for affine georeferencing.');
      return;
    }
    const solved = solveAffineFromGCPs(activeScene.gcps);
    if (!solved) {
      setGeorefError('GCPs appear collinear or degenerate; spread points across different corners of the image.');
      return;
    }
    const bounds = computeBoundsAndCorners(
      activeScene.width,
      activeScene.height,
      solved.geotransform
    );
    const evalRes = evaluatePositionalAccuracy(
      activeScene.checkpoints,
      solved.geotransform,
      activeScene.spatialResolutionMeters
    );

    onUpdateScene({
      ...activeScene,
      crsCode: 'EPSG:4326',
      geotransform: solved.geotransform,
      extentWGS84: bounds.extentWGS84,
      cornerCoordsWGS84: bounds.cornerCoordsWGS84,
      processingStatus: 'georeferenced',
      gcps: solved.updatedGcps,
      checkpoints: evalRes.evaluatedCheckpoints,
      notes: `Georeferenced via ${solved.updatedGcps.length}-point least-squares affine fit (GCP RMSE ${solved.rmseMeters} m).`,
    });
    setGeorefError(null);
  };

  const handleValidatePortalEndpoint = async (portal: ISROPortalEntry) => {
    setPortalBusy(true);
    try {
      const res = await fetch('/api/isro/validate-endpoint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portalId: portal.id, endpointUrl: endpointDraft }),
      });
      const data = await res.json();
      onUpdatePortal({
        ...portal,
        configuredEndpoint: data.ok ? endpointDraft.trim() : portal.configuredEndpoint,
        hasToken: data.ok,
        lastChecked: new Date().toISOString(),
        connectionNote: data.message || data.error || 'Validation completed.',
      });
      if (data.ok) setEditingPortalId(null);
    } catch {
      onUpdatePortal({
        ...portal,
        lastChecked: new Date().toISOString(),
        connectionNote: 'Network error while validating endpoint syntax.',
      });
    } finally {
      setPortalBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Section 1: Data Ingestion & Scene Registry */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Upload Controls */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                01. Satellite & Geographic Ingestion
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Ingest GeoTIFF (.tif/.tiff), optical/SAR imagery (.png/.jpg), or vector datasets (.geojson/.csv).
              </p>
            </div>
            <button
              type="button"
              onClick={onResetToDemo}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Restore Demo
            </button>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Assigned Scene Role
            </label>
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
              {(['pre', 'post', 'sar'] as SceneRole[]).map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setUploadRole(role)}
                  className={`px-2 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    uploadRole === role
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {role === 'pre' ? 'Pre-Disaster' : role === 'post' ? 'Post-Disaster' : 'SAR Pass'}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <input
                ref={imageInputRef}
                type="file"
                accept=".tif,.tiff,.png,.jpg,.jpeg,.webp"
                onChange={handleSatelliteFileUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadBusy}
                onClick={() => imageInputRef.current?.click()}
                className="flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                {uploadBusy ? 'Parsing Raster...' : 'Upload GeoTIFF / Image'}
              </button>

              <input
                ref={vectorInputRef}
                type="file"
                accept=".geojson,.json,.csv"
                onChange={handleVectorFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => vectorInputRef.current?.click()}
                className="flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-md transition-colors whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Import GeoJSON / CSV
              </button>
            </div>

            {uploadMessage && (
              <p className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded p-2.5">
                ● {uploadMessage}
              </p>
            )}
            {uploadError && (
              <p className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded p-2.5">
                ✖ {uploadError}
              </p>
            )}
          </div>

          {/* Scene Inventory List */}
          <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Loaded Satellite Scenes ({scenes.length})
              </span>
              <span className="text-xs text-slate-500 font-mono">Provenance tracked</span>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
              {scenes.map((scene) => {
                const isSelected = scene.id === activeScene?.id;
                const isDemo = scene.provenance === 'demonstration_dataset';
                return (
                  <div
                    key={scene.id}
                    className={`p-3 flex items-start justify-between gap-3 transition-colors ${
                      isSelected
                        ? 'bg-sky-50/70 dark:bg-sky-950/30'
                        : 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectScene(scene.id)}
                      className="text-left flex-1 min-w-0"
                    >
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {scene.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        <span className={isDemo ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-emerald-600 dark:text-emerald-400 font-medium'}>
                          {isDemo ? '▲ Demonstration Data' : '● Actual Uploaded Data'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono uppercase">{scene.role}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{scene.acquisitionDate}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{scene.crsCode}</span>
                      </div>
                    </button>
                    {scenes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeleteScene(scene.id)}
                        title="Remove scene"
                        className="p-1.5 text-slate-400 hover:text-rose-600 transition-colors shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Module 2 — GPS-Free Georeferencing & 10m Accuracy Validation */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                02. GPS-Free Georeferencing & Positional Validation
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Zero GPS/GPRS dependency. Uses GeoTIFF affine transforms, proj4 CRS conversions, and manual Ground Control Points.
              </p>
            </div>
            <div className="text-right font-mono tabular-nums text-xs">
              <div className="text-slate-500 dark:text-slate-400">10 m Validation Target</div>
              <div
                className={`font-semibold mt-0.5 ${
                  accuracyReport.meetsTenMeterTarget === true
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : accuracyReport.meetsTenMeterTarget === false
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {accuracyReport.meanPositionalErrorMeters !== null
                  ? `${accuracyReport.meanPositionalErrorMeters} m mean error (n=${accuracyReport.sampleCount})`
                  : 'Unverified (0 checkpoints)'}
              </div>
            </div>
          </div>

          {activeScene && (
            <>
              {/* Metadata Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3 border-y border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Dimensions</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {activeScene.width} × {activeScene.height} px
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">CRS / Projection</div>
                  <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                    {activeScene.crsCode}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Resolution</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {activeScene.spatialResolutionMeters !== null
                      ? `${activeScene.spatialResolutionMeters} m/px`
                      : 'Unknown'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Georef Status</div>
                  <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {activeScene.geotransform ? '● Georeferenced' : '▲ Unreferenced'}
                  </div>
                </div>
              </div>

              {activeScene.extentWGS84 && (
                <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded px-3 py-2">
                  WGS84 Extent: [{activeScene.extentWGS84.map((v) => v.toFixed(5)).join(', ')}]
                  {activeScene.geotransform?.rmseMeters !== null &&
                    activeScene.geotransform?.rmseMeters !== undefined && (
                      <span className="ml-3 text-slate-500">
                        · Affine RMSE: {activeScene.geotransform.rmseMeters} m
                      </span>
                    )}
                </div>
              )}

              {/* Interactive Image Picker + GCP Form */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
                <div className="md:col-span-6 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Click image to sample pixel (X, Y)
                    </span>
                    {clickedPx && (
                      <span className="font-mono tabular-nums text-sky-600 dark:text-sky-400">
                        px ({clickedPx.x}, {clickedPx.y})
                      </span>
                    )}
                  </div>
                  <div className="relative border border-slate-200 dark:border-slate-800 rounded overflow-hidden bg-slate-950">
                    <img
                      src={activeScene.dataUrl}
                      alt={activeScene.name}
                      referrerPolicy="no-referrer"
                      onClick={handleImageClick}
                      className="w-full aspect-square object-contain cursor-crosshair block"
                    />
                    {/* Render existing GCPs and Checkpoints */}
                    {activeScene.gcps.map((g, idx) => (
                      <div
                        key={g.id}
                        title={`GCP: ${g.label} (${g.lat}, ${g.lon})`}
                        style={{
                          left: `${(g.pixelX / activeScene.width) * 100}%`,
                          top: `${(g.pixelY / activeScene.height) * 100}%`,
                        }}
                        className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                      >
                        <div className="w-3 h-3 rounded-full border-2 border-amber-400 bg-slate-950/80" />
                        <span className="text-[10px] font-mono bg-slate-950/90 text-amber-300 px-1 rounded ml-1">
                          G{idx + 1}
                        </span>
                      </div>
                    ))}
                    {activeScene.checkpoints.map((cp, idx) => (
                      <div
                        key={cp.id}
                        title={`Checkpoint: ${cp.label}`}
                        style={{
                          left: `${(cp.pixelX / activeScene.width) * 100}%`,
                          top: `${(cp.pixelY / activeScene.height) * 100}%`,
                        }}
                        className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                      >
                        <div className="w-3 h-3 border-2 border-emerald-400 bg-slate-950/80" />
                        <span className="text-[10px] font-mono bg-slate-950/90 text-emerald-300 px-1 rounded ml-1">
                          C{idx + 1}
                        </span>
                      </div>
                    ))}
                    {clickedPx && (
                      <div
                        style={{
                          left: `${(clickedPx.x / activeScene.width) * 100}%`,
                          top: `${(clickedPx.y / activeScene.height) * 100}%`,
                        }}
                        className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none text-sky-400"
                      >
                        <Crosshair className="w-5 h-5" />
                      </div>
                    )}
                  </div>
                </div>

                <div className="md:col-span-6 space-y-4">
                  <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                    <button
                      type="button"
                      onClick={() => setCaptureMode('gcp')}
                      className={`px-2 py-1.5 text-xs font-medium rounded transition-colors ${
                        captureMode === 'gcp'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Add GCP (Georef)
                    </button>
                    <button
                      type="button"
                      onClick={() => setCaptureMode('checkpoint')}
                      className={`px-2 py-1.5 text-xs font-medium rounded transition-colors ${
                        captureMode === 'checkpoint'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Add Checkpoint (Test)
                    </button>
                  </div>

                  <form onSubmit={handleAddControlPoint} className="space-y-2.5">
                    <input
                      type="text"
                      placeholder={captureMode === 'gcp' ? 'Landmark name (e.g. Bridge Pier)' : 'Ground-truth checkpoint label'}
                      value={pointLabel}
                      onChange={(e) => setPointLabel(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded focus:outline-none focus:border-sky-500"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="any"
                        placeholder="WGS84 Lat (e.g. 16.512)"
                        value={inputLat}
                        onChange={(e) => setInputLat(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded focus:outline-none focus:border-sky-500"
                      />
                      <input
                        type="number"
                        step="any"
                        placeholder="WGS84 Lon (e.g. 80.619)"
                        value={inputLon}
                        onChange={(e) => setInputLon(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded focus:outline-none focus:border-sky-500"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="flex-1 px-3 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-sky-600 hover:bg-slate-800 dark:hover:bg-sky-700 rounded transition-colors whitespace-nowrap"
                      >
                        <MapPin className="w-3.5 h-3.5 inline mr-1.5" />
                        Save {captureMode === 'gcp' ? 'GCP' : 'Checkpoint'}
                      </button>
                      {captureMode === 'gcp' && (
                        <button
                          type="button"
                          onClick={handleSolveGCPTransform}
                          className="px-3 py-2 text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 hover:bg-sky-100 rounded transition-colors whitespace-nowrap"
                        >
                          Solve Affine ({activeScene.gcps.length}/3+)
                        </button>
                      )}
                    </div>
                  </form>

                  {georefError && (
                    <p className="text-xs text-rose-600 dark:text-rose-400">{georefError}</p>
                  )}

                  {/* Measured Checkpoints & GCPs Table */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {captureMode === 'gcp'
                        ? `Ground Control Points (${activeScene.gcps.length})`
                        : `Ground-Truth Accuracy Checkpoints (${activeScene.checkpoints.length})`}
                    </div>
                    <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded divide-y divide-slate-100 dark:divide-slate-800 text-[11px]">
                      {captureMode === 'gcp' ? (
                        activeScene.gcps.length === 0 ? (
                          <div className="p-3 text-slate-400">No manual GCPs recorded on this scene.</div>
                        ) : (
                          activeScene.gcps.map((g, i) => (
                            <div key={g.id} className="p-2 flex items-center justify-between gap-2 font-mono tabular-nums">
                              <span className="truncate font-sans font-medium text-slate-700 dark:text-slate-300">
                                G{i + 1}. {g.label}
                              </span>
                              <span className="text-slate-500 shrink-0">
                                ({g.pixelX},{g.pixelY}) → {g.lat.toFixed(4)},{g.lon.toFixed(4)}
                                {g.residualMeters !== undefined ? ` · ${g.residualMeters}m` : ''}
                              </span>
                            </div>
                          ))
                        )
                      ) : activeScene.checkpoints.length === 0 ? (
                        <div className="p-3 text-slate-400">No ground-truth checkpoints measured yet.</div>
                      ) : (
                        activeScene.checkpoints.map((cp, i) => (
                          <div key={cp.id} className="p-2 flex items-center justify-between gap-2 font-mono tabular-nums">
                            <span className="truncate font-sans font-medium text-slate-700 dark:text-slate-300">
                              C{i + 1}. {cp.label}
                            </span>
                            <span
                              className={
                                (cp.errorMeters ?? 999) <= 10
                                  ? 'text-emerald-600 dark:text-emerald-400 shrink-0'
                                  : 'text-rose-600 dark:text-rose-400 shrink-0'
                              }
                            >
                              {cp.errorMeters !== undefined ? `${cp.errorMeters} m err` : 'Pending transform'}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {accuracyReport.note}
                    </p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Section 2: Official ISRO & NRSC Earth Observation Portal Integration */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Official ISRO & NRSC Satellite Data Portals
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Authorized interfaces only. Download GeoTIFF/GeoJSON products from official portals and ingest above, or configure an authorized institutional HTTPS endpoint.
            </p>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-sky-600" />
            No invented endpoints or unverified feeds
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {portals.map((portal) => (
            <div
              key={portal.id}
              className="border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-2.5 bg-slate-50/50 dark:bg-slate-950/40"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {portal.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {portal.agency} · {portal.hasToken ? '● Endpoint Validated' : '▲ Manual Upload Fallback'}
                  </div>
                </div>
                <a
                  href={portal.officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-700 dark:text-sky-400 whitespace-nowrap shrink-0"
                >
                  Official Portal
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {portal.purpose}
              </p>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Auth: {portal.authRequirement}
              </div>

              {editingPortalId === portal.id ? (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="url"
                    placeholder="https://authorized-gateway.nrsc.gov.in/..."
                    value={endpointDraft}
                    onChange={(e) => setEndpointDraft(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                  />
                  <button
                    type="button"
                    disabled={portalBusy}
                    onClick={() => handleValidatePortalEndpoint(portal)}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded whitespace-nowrap"
                  >
                    {portalBusy ? 'Checking...' : 'Validate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPortalId(null)}
                    className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400 truncate">
                    {portal.connectionNote}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPortalId(portal.id);
                      setEndpointDraft(portal.configuredEndpoint || '');
                    }}
                    className="text-sky-600 dark:text-sky-400 hover:underline whitespace-nowrap shrink-0 font-medium"
                  >
                    <Globe className="w-3 h-3 inline mr-1" />
                    Configure Endpoint
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Provenance legend */}
      <div className="flex flex-wrap items-center gap-6 text-xs text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          Actual Satellite Data: User-uploaded GeoTIFF / Optical / SAR imagery
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-sky-600" />
          Imported Vector Dataset: User-uploaded GeoJSON / CSV roads & facilities
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="text-amber-600 font-semibold">▲</span>
          Demonstration Dataset: Clearly marked synthetic scenes for platform testing
        </span>
      </div>
    </div>
  );
};
