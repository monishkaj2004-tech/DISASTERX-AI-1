import { useEffect, useMemo, useState } from 'react';
import { Moon, Play, Sun } from 'lucide-react';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  DEMO_FACILITIES,
  DEMO_RESOURCE_INVENTORY,
  DEMO_ROADS,
  DEMO_SCENES,
  DEMO_VULNERABILITY_ZONES,
  OFFICIAL_ISRO_PORTALS,
} from './data/demonstrationDatasets';
import type {
  AccessibilityAnalysisItem,
  AgentExecutionRecord,
  CriticalFacility,
  DamageAssessment,
  DetectionObject,
  EOAnalysisResult,
  EmergencyPriorityItem,
  GroundTruthCheckpoint,
  ISROPortalEntry,
  OrchestratorRunResult,
  PriorityWeights,
  ResourceInventoryItem,
  ResourceRecommendation,
  RoadSegment,
  SatelliteScene,
  VulnerabilityZone,
} from './types/disaster';
import { evaluatePositionalAccuracy } from './lib/geospatial';
import { runOpticalChangeAndFloodAnalysis } from './lib/rasterAnalysis';
import { IngestionAndGeorefView } from './components/IngestionAndGeorefView';
import { EOAnalysisAndDetectionView } from './components/EOAnalysisAndDetectionView';
import { GeoMapViewer } from './components/GeoMapViewer';
import { AgentsAndResponseView } from './components/AgentsAndResponseView';
import { AnalyticsAndReportsView } from './components/AnalyticsAndReportsView';

type ActiveTab = 'ingestion' | 'analysis' | 'map' | 'agents' | 'reports';

const INITIAL_AGENTS: AgentExecutionRecord[] = [
  {
    agentId: 'orchestrator',
    agentName: 'Orchestrator Agent',
    roleDescription: 'Coordinates all 6 specialized agents, task dependencies, and unified report generation.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_1_vision',
    agentName: 'Agent 1 — Satellite Vision Agent',
    roleDescription: 'Detects buildings, roads, bridges, vehicles, and flood zones from satellite imagery.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_2_damage',
    agentName: 'Agent 2 — Damage Assessment Agent',
    roleDescription: 'Classifies visible infrastructure damage and separates direct visual evidence from inferred risk.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_3_geospatial',
    agentName: 'Agent 3 — Geospatial Intelligence Agent',
    roleDescription: 'Projects pixel detections to WGS84 coordinates and evaluates 10 m positional accuracy.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_4_accessibility',
    agentName: 'Agent 4 — Accessibility Analysis Agent',
    roleDescription: 'Identifies potentially blocked roads, isolated zones, and nearest critical facilities.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_5_priority',
    agentName: 'Agent 5 — Emergency Priority Agent',
    roleDescription: 'Calculates configurable weighted priority rankings across affected regions.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
  {
    agentId: 'agent_6_resources',
    agentName: 'Agent 6 — Resource Allocation Agent',
    roleDescription: 'Matches location needs against actual inventory and queues proposals for human sign-off.',
    status: 'idle',
    startedAt: null,
    completedAt: null,
    durationMs: null,
    confidence: null,
    provenanceSummary: 'pending',
    inputSummary: {},
    outputSummary: {},
  },
];

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('ingestion');

  // Module 1 & 2 state
  const [scenes, setScenes] = useState<SatelliteScene[]>(() =>
    DEMO_SCENES.map((s) => {
      const evalRes = evaluatePositionalAccuracy(
        s.checkpoints,
        s.geotransform,
        s.spatialResolutionMeters
      );
      return { ...s, checkpoints: evalRes.evaluatedCheckpoints };
    })
  );
  const [activeSceneId, setActiveSceneId] = useState<string>('demo-post-optical');
  const [preSceneId, setPreSceneId] = useState<string | null>('demo-pre-optical');
  const [postSceneId, setPostSceneId] = useState<string>('demo-post-optical');
  const [sarSceneId, setSarSceneId] = useState<string | null>('demo-sar-cband');
  const [portals, setPortals] = useState<ISROPortalEntry[]>(OFFICIAL_ISRO_PORTALS);

  // Vector & Inventory state
  const [roads, setRoads] = useState<RoadSegment[]>(DEMO_ROADS);
  const [facilities, setFacilities] = useState<CriticalFacility[]>(DEMO_FACILITIES);
  const [zones, setZones] = useState<VulnerabilityZone[]>(DEMO_VULNERABILITY_ZONES);
  const [inventory, setInventory] = useState<ResourceInventoryItem[]>(DEMO_RESOURCE_INVENTORY);
  const [priorityWeights, setPriorityWeights] = useState<PriorityWeights>(DEFAULT_PRIORITY_WEIGHTS);

  // Module 3, 4, 5, 6, 8, 9, 10 outputs
  const [eoResult, setEOResult] = useState<EOAnalysisResult | null>(null);
  const [detections, setDetections] = useState<DetectionObject[]>([]);
  const [damageAssessments, setDamageAssessments] = useState<DamageAssessment[]>([]);
  const [accessibilityItems, setAccessibilityItems] = useState<AccessibilityAnalysisItem[]>([]);
  const [priorityItems, setPriorityItems] = useState<EmergencyPriorityItem[]>([]);
  const [recommendations, setRecommendations] = useState<ResourceRecommendation[]>([]);
  const [agents, setAgents] = useState<AgentExecutionRecord[]>(INITIAL_AGENTS);
  const [orchestratorRun, setOrchestratorRun] = useState<OrchestratorRunResult | null>(null);
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [pipelineError, setPipelineError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const activeScene = useMemo(
    () => scenes.find((s) => s.id === activeSceneId) ?? scenes[0],
    [scenes, activeSceneId]
  );

  const accuracyEvaluation = useMemo(() => {
    if (!activeScene) {
      return evaluatePositionalAccuracy([], null, null);
    }
    return evaluatePositionalAccuracy(
      activeScene.checkpoints,
      activeScene.geotransform,
      activeScene.spatialResolutionMeters
    );
  }, [activeScene]);

  const handleAddScene = (scene: SatelliteScene) => {
    setScenes((prev) => [scene, ...prev]);
    if (scene.role === 'pre') setPreSceneId(scene.id);
    if (scene.role === 'post') setPostSceneId(scene.id);
    if (scene.role === 'sar') setSarSceneId(scene.id);
  };

  const handleUpdateScene = (updated: SatelliteScene) => {
    setScenes((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleDeleteScene = (id: string) => {
    setScenes((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (activeSceneId === id && remaining[0]) {
        setActiveSceneId(remaining[0].id);
      }
      if (postSceneId === id && remaining[0]) {
        setPostSceneId(remaining[0].id);
      }
      if (preSceneId === id) setPreSceneId(null);
      if (sarSceneId === id) setSarSceneId(null);
      return remaining;
    });
  };

  const handleImportVectors = (payload: {
    roads: RoadSegment[];
    facilities: CriticalFacility[];
    zones: VulnerabilityZone[];
    checkpoints: GroundTruthCheckpoint[];
  }) => {
    if (payload.roads.length > 0) {
      setRoads((prev) => [
        ...prev.filter((r) => r.provenance !== 'demonstration_dataset'),
        ...payload.roads,
      ]);
    }
    if (payload.facilities.length > 0) {
      setFacilities((prev) => [
        ...prev.filter((f) => f.provenance !== 'demonstration_dataset'),
        ...payload.facilities,
      ]);
    }
    if (payload.zones.length > 0) {
      setZones((prev) => [
        ...prev.filter((z) => z.provenance !== 'demonstration_dataset'),
        ...payload.zones,
      ]);
    }
    if (payload.checkpoints.length > 0 && activeScene) {
      const merged = [...activeScene.checkpoints, ...payload.checkpoints];
      const evalRes = evaluatePositionalAccuracy(
        merged,
        activeScene.geotransform,
        activeScene.spatialResolutionMeters
      );
      handleUpdateScene({
        ...activeScene,
        checkpoints: evalRes.evaluatedCheckpoints,
      });
    }
  };

  const handleResetToDemo = () => {
    const freshScenes = DEMO_SCENES.map((s) => {
      const evalRes = evaluatePositionalAccuracy(
        s.checkpoints,
        s.geotransform,
        s.spatialResolutionMeters
      );
      return { ...s, checkpoints: evalRes.evaluatedCheckpoints };
    });
    setScenes(freshScenes);
    setActiveSceneId('demo-post-optical');
    setPreSceneId('demo-pre-optical');
    setPostSceneId('demo-post-optical');
    setSarSceneId('demo-sar-cband');
    setRoads(DEMO_ROADS);
    setFacilities(DEMO_FACILITIES);
    setZones(DEMO_VULNERABILITY_ZONES);
    setInventory(DEMO_RESOURCE_INVENTORY);
    setEOResult(null);
    setDetections([]);
    setDamageAssessments([]);
    setAccessibilityItems([]);
    setPriorityItems([]);
    setRecommendations([]);
    setAgents(INITIAL_AGENTS);
    setOrchestratorRun(null);
    setPipelineError(null);
  };

  const handleRunFullPipeline = async () => {
    const primary = scenes.find((s) => s.id === postSceneId) ?? activeScene;
    const pre = scenes.find((s) => s.id === preSceneId) ?? null;
    if (!primary) return;

    setPipelineBusy(true);
    setPipelineError(null);
    setAgents((prev) =>
      prev.map((a) => ({ ...a, status: 'running', errorMessage: undefined }))
    );

    try {
      // Ensure EO flood/change analysis has run so Agents 4 & 5 have real raster flood masks
      let currentEO = eoResult;
      if (!currentEO || currentEO.postSceneId !== primary.id) {
        currentEO = await runOpticalChangeAndFloodAnalysis(pre, primary);
        setEOResult(currentEO);
      }

      const res = await fetch('/api/agents/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          primaryScene: primary,
          preScene: pre,
          eoAnalysis: currentEO,
          roads,
          facilities,
          zones,
          inventory,
          priorityWeights,
          existingDetections: detections,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (Array.isArray(data.agents)) {
          setAgents(data.agents);
        }
        throw new Error(data.error || `Pipeline failed with HTTP ${res.status}`);
      }

      const result = data as OrchestratorRunResult;
      setOrchestratorRun(result);
      setAgents(result.agents);
      setDetections(result.detections);
      setDamageAssessments(result.damageAssessments);
      setAccessibilityItems(result.accessibilityItems);
      setRoads(result.updatedRoads);
      setPriorityItems(result.priorityItems);
      setRecommendations(result.resourceRecommendations);
      setActiveTab('agents');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestrator execution failed.';
      setPipelineError(msg);
      setAgents((prev) =>
        prev.map((a) => (a.status === 'running' ? { ...a, status: 'error', errorMessage: msg } : a))
      );
      setActiveTab('agents');
    } finally {
      setPipelineBusy(false);
    }
  };

  const handleAuthorizeRecommendation = (id: string, authorized: boolean) => {
    setRecommendations((prev) =>
      prev.map((r) =>
        r.id === id
          ? {
              ...r,
              approvalStatus: authorized
                ? 'Authorized by Operator'
                : r.availableInInventory === 0
                ? 'Held / Insufficient Inventory'
                : 'Pending Human Authorization',
            }
          : r
      )
    );
  };

  const hasDemoInUse =
    activeScene?.provenance === 'demonstration_dataset' ||
    zones.some((z) => z.provenance === 'demonstration_dataset');

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strictly 3-Zone Top Bar Contract */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('ingestion')}
            className="text-lg font-display font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            DISASTERX AI
          </button>

          {/* Zone 2: 5 Concise Single-Line Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'ingestion', label: 'Overview & Data' },
                { id: 'analysis', label: 'EO & Vision' },
                { id: 'map', label: 'Geospatial Map' },
                { id: 'agents', label: 'Agents & Response' },
                { id: 'reports', label: 'Reports & Export' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === tab.id
                    ? 'border-sky-600 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={pipelineBusy}
              onClick={handleRunFullPipeline}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {pipelineBusy ? 'Running Pipeline...' : 'Run Agent Pipeline'}
            </button>
          </div>
        </div>

        {/* Mobile navigation fallback */}
        <div className="md:hidden border-t border-slate-100 dark:border-slate-800 px-4 py-2 flex items-center gap-4 overflow-x-auto text-xs font-medium">
          {(
            [
              { id: 'ingestion', label: 'Overview & Data' },
              { id: 'analysis', label: 'EO & Vision' },
              { id: 'map', label: 'Geospatial Map' },
              { id: 'agents', label: 'Agents & Response' },
              { id: 'reports', label: 'Reports & Export' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap shrink-0 pb-1 border-b-2 ${
                activeTab === tab.id
                  ? 'border-sky-600 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      {/* Secondary Workspace Context & Calibration Strip */}
      <div className="bg-white/70 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-6 py-2.5 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
            <span
              className={
                hasDemoInUse
                  ? 'text-amber-700 dark:text-amber-400 font-medium'
                  : 'text-emerald-700 dark:text-emerald-400 font-medium'
              }
            >
              {hasDemoInUse
                ? '▲ Demonstration Dataset Active (Upload GeoTIFF/GeoJSON for operational data)'
                : '● Actual Satellite & Imported Datasets Active'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Active Scene: {activeScene?.name ?? 'None'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Detections: {detections.length}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Flood Extent: {eoResult ? `${eoResult.floodAreaPercent}%` : 'Pending'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            {darkMode ? 'Light Console' : 'Dark Console'}
          </button>
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {activeTab === 'ingestion' && (
          <IngestionAndGeorefView
            scenes={scenes}
            activeSceneId={activeSceneId}
            onSelectScene={(id) => {
              setActiveSceneId(id);
              const found = scenes.find((s) => s.id === id);
              if (found?.role === 'post') setPostSceneId(id);
            }}
            onAddScene={handleAddScene}
            onUpdateScene={handleUpdateScene}
            onDeleteScene={handleDeleteScene}
            onImportVectors={handleImportVectors}
            onResetToDemo={handleResetToDemo}
            portals={portals}
            onUpdatePortal={(updated) =>
              setPortals((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
            }
            accuracyReport={accuracyEvaluation.report}
          />
        )}

        {activeTab === 'analysis' && (
          <EOAnalysisAndDetectionView
            scenes={scenes}
            preSceneId={preSceneId}
            postSceneId={postSceneId}
            sarSceneId={sarSceneId}
            onSelectPreScene={setPreSceneId}
            onSelectPostScene={setPostSceneId}
            onSelectSarScene={setSarSceneId}
            eoResult={eoResult}
            onSetEOResult={setEOResult}
            detections={detections}
            onSetDetections={setDetections}
            damageAssessments={damageAssessments}
            onRunFullPipeline={handleRunFullPipeline}
            pipelineBusy={pipelineBusy}
          />
        )}

        {activeTab === 'map' && (
          <GeoMapViewer
            scenes={scenes}
            activeSceneId={activeSceneId}
            onSelectScene={setActiveSceneId}
            eoResult={eoResult}
            detections={detections}
            damageAssessments={damageAssessments}
            roads={roads}
            facilities={facilities}
            zones={zones}
            priorityItems={priorityItems}
          />
        )}

        {activeTab === 'agents' && (
          <AgentsAndResponseView
            orchestratorRun={orchestratorRun}
            agents={agents}
            accessibilityItems={accessibilityItems}
            roads={roads}
            priorityItems={priorityItems}
            priorityWeights={priorityWeights}
            onUpdatePriorityWeights={setPriorityWeights}
            inventory={inventory}
            onUpdateInventory={setInventory}
            recommendations={recommendations}
            onAuthorizeRecommendation={handleAuthorizeRecommendation}
            onRunPipeline={handleRunFullPipeline}
            pipelineBusy={pipelineBusy}
            pipelineError={pipelineError}
          />
        )}

        {activeTab === 'reports' && (
          <AnalyticsAndReportsView
            scenes={scenes}
            activeScene={activeScene}
            eoResult={eoResult}
            detections={detections}
            damageAssessments={damageAssessments}
            priorityItems={priorityItems}
            inventory={inventory}
            recommendations={recommendations}
            agents={agents}
            accuracyReport={accuracyEvaluation.report}
          />
        )}
      </main>
    </div>
  );
}
