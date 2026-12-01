export type ProvenanceType =
  | 'actual_satellite'
  | 'imported_dataset'
  | 'demonstration_dataset';

export type ImageryModality = 'optical' | 'sar';

export type SceneRole = 'pre' | 'post' | 'sar';

export type SourcePlatform =
  | 'Local GeoTIFF Upload'
  | 'Local Image Upload'
  | 'ISRO Bhuvan (Authorized)'
  | 'NRSC DMS (Authorized)'
  | 'Bhoonidhi (Authorized)'
  | 'MOSDAC (Authorized)'
  | 'Demonstration Dataset';

export interface AffineGeoTransform {
  method: 'geotiff_affine' | 'gcp_least_squares';
  originX: number;
  originY: number;
  pixelSizeX: number;
  pixelSizeY: number;
  rotationX: number;
  rotationY: number;
  crsCode: string;
  rmseMeters: number | null;
}

export interface GroundControlPoint {
  id: string;
  label: string;
  pixelX: number;
  pixelY: number;
  lat: number;
  lon: number;
  residualMeters?: number;
}

export interface GroundTruthCheckpoint {
  id: string;
  label: string;
  pixelX: number;
  pixelY: number;
  trueLat: number;
  trueLon: number;
  predictedLat?: number;
  predictedLon?: number;
  errorMeters?: number;
}

export interface GeoreferenceAccuracyReport {
  method: 'geotiff_affine' | 'gcp_least_squares' | 'unreferenced';
  targetMeters: number;
  meanPositionalErrorMeters: number | null;
  rmseMeters: number | null;
  sampleCount: number;
  meetsTenMeterTarget: boolean | null;
  uncertaintyRadiusMeters: number | null;
  note: string;
}

export interface SatelliteScene {
  id: string;
  name: string;
  role: SceneRole;
  modality: ImageryModality;
  provenance: ProvenanceType;
  sourcePlatform: SourcePlatform;
  sensor: string;
  acquisitionDate: string;
  width: number;
  height: number;
  dataUrl: string;
  fileName: string;
  crsCode: string;
  spatialResolutionMeters: number | null;
  geotransform: AffineGeoTransform | null;
  extentWGS84: [number, number, number, number] | null; // [minLon, minLat, maxLon, maxLat]
  cornerCoordsWGS84: [[number, number], [number, number], [number, number], [number, number]] | null; // TL, TR, BR, BL [lon, lat]
  processingStatus: 'ingested' | 'georeferenced' | 'unreferenced' | 'analyzed';
  gcps: GroundControlPoint[];
  checkpoints: GroundTruthCheckpoint[];
  notes: string;
}

export type DetectionCategory =
  | 'building'
  | 'road'
  | 'bridge'
  | 'vehicle'
  | 'person'
  | 'critical_infrastructure'
  | 'flood_region';

export interface DetectionObject {
  id: string;
  sceneId: string;
  label: DetectionCategory;
  displayName: string;
  confidence: number;
  bboxNormalized: [number, number, number, number]; // [ymin, xmin, ymax, xmax] in 0..1000
  bboxPixels: [number, number, number, number]; // [x, y, width, height]
  centerPixel: [number, number];
  geoCoord: [number, number] | null; // [lon, lat]
  uncertaintyMeters: number | null;
  modelSource: string;
  provenance: ProvenanceType;
  visualNotes: string;
}

export type DamageClassification =
  | 'No visible damage'
  | 'Potential damage'
  | 'Moderate visible damage'
  | 'Severe visible damage';

export type InfrastructureCategory =
  | 'Building'
  | 'Road'
  | 'Bridge'
  | 'Other Infrastructure';

export interface DamageAssessment {
  id: string;
  detectionId: string;
  category: InfrastructureCategory;
  targetName: string;
  classification: DamageClassification;
  confidence: number;
  evidenceType: 'visible_imagery' | 'inferred_change';
  supportingEvidence: string;
  imageReference: string;
  geoCoord: [number, number] | null; // [lon, lat]
  timestamp: string;
  safetyNote: string;
  provenance: ProvenanceType;
}

export interface GeoJSONFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'LineString'; coordinates: [number, number][] }
    | { type: 'Polygon'; coordinates: [number, number][][] };
}

export interface GeoJSONFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJSONFeature[];
}

export interface EOAnalysisResult {
  id: string;
  method: string;
  modality: ImageryModality;
  preSceneId: string | null;
  postSceneId: string;
  acquisitionDates: string[];
  dataSource: string;
  floodAreaPercent: number;
  floodAreaSqKm: number | null;
  changedAreaPercent: number;
  processedOverlayDataUrl: string;
  floodGeoJSON: GeoJSONFeatureCollection;
  confidenceNote: string;
  limitations: string;
  timestamp: string;
  provenance: ProvenanceType;
}

export interface RoadSegment {
  id: string;
  name: string;
  roadType: 'highway' | 'arterial' | 'local' | 'bridge_link';
  coordinates: [number, number][]; // [lon, lat][]
  status: 'accessible' | 'potentially_blocked' | 'severed_or_flooded';
  evidenceSource: 'estimated_from_eo' | 'imported_dataset' | 'demonstration_dataset';
  reason: string;
  provenance: ProvenanceType;
}

export interface CriticalFacility {
  id: string;
  name: string;
  facilityType: 'hospital' | 'emergency_hub' | 'relief_shelter' | 'fire_station';
  coordinates: [number, number]; // [lon, lat]
  capacityLabel: string;
  provenance: ProvenanceType;
}

export interface VulnerabilityZone {
  id: string;
  name: string;
  polygon: [number, number][]; // [lon, lat][]
  centroid: [number, number]; // [lon, lat]
  estimatedPopulation: number;
  vulnerabilityIndex: number; // 0..1
  dataSource: string;
  provenance: ProvenanceType;
}

export interface AccessibilityAnalysisItem {
  zoneId: string;
  zoneName: string;
  isolationStatus: 'accessible' | 'restricted' | 'isolated';
  blockedRoadIds: string[];
  nearestFacilityName: string | null;
  nearestFacilityDistanceKm: number | null;
  alternativeRouteNote: string;
  verificationStatus: 'estimated' | 'verified';
  provenance: ProvenanceType;
}

export interface PriorityWeights {
  floodExtent: number;
  damageSeverity: number;
  populationVulnerability: number;
  roadIsolation: number;
  facilityDistance: number;
}

export type PriorityLevel = 'Critical' | 'High' | 'Moderate' | 'Low';

export interface EmergencyPriorityItem {
  id: string;
  regionName: string;
  centroid: [number, number];
  classification: PriorityLevel;
  score: number; // 0..100
  contributingFactors: {
    floodFactor: number;
    damageFactor: number;
    populationFactor: number;
    isolationFactor: number;
    facilityFactor: number;
  };
  supportingEvidence: string[];
  confidence: number;
  dataFreshnessNote: string;
  dataSource: string;
  timestamp: string;
  provenance: ProvenanceType;
}

export type ResourceCategory =
  | 'Rescue Personnel'
  | 'Medical Teams'
  | 'Emergency Supplies'
  | 'Food and Water'
  | 'Temporary Shelter'
  | 'Medical Equipment';

export interface ResourceInventoryItem {
  id: string;
  category: ResourceCategory;
  unitLabel: string;
  availableQuantity: number;
  depotLocation: string;
  provenance: ProvenanceType;
}

export interface ResourceRecommendation {
  id: string;
  category: ResourceCategory;
  suggestedQuantity: number;
  unitLabel: string;
  availableInInventory: number;
  inventoryShortfall: number;
  priorityLocation: string;
  targetCoords: [number, number];
  supportingEvidence: string;
  reasoning: string;
  confidence: number;
  approvalStatus: 'Pending Human Authorization' | 'Authorized by Operator' | 'Held / Insufficient Inventory';
  provenance: ProvenanceType;
}

export type AgentId =
  | 'orchestrator'
  | 'agent_1_vision'
  | 'agent_2_damage'
  | 'agent_3_geospatial'
  | 'agent_4_accessibility'
  | 'agent_5_priority'
  | 'agent_6_resources';

export interface AgentExecutionRecord {
  agentId: AgentId;
  agentName: string;
  roleDescription: string;
  status: 'idle' | 'running' | 'completed' | 'error' | 'skipped';
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  confidence: number | null;
  provenanceSummary: string;
  inputSummary: Record<string, unknown>;
  outputSummary: Record<string, unknown>;
  errorMessage?: string;
}

export interface OrchestratorRunResult {
  runId: string;
  timestamp: string;
  overallStatus: 'completed' | 'partial_error' | 'failed';
  executiveSummary: string;
  usingDemonstrationData: boolean;
  agents: AgentExecutionRecord[];
  detections: DetectionObject[];
  damageAssessments: DamageAssessment[];
  georeferenceReport: GeoreferenceAccuracyReport;
  accessibilityItems: AccessibilityAnalysisItem[];
  updatedRoads: RoadSegment[];
  priorityItems: EmergencyPriorityItem[];
  resourceRecommendations: ResourceRecommendation[];
}

export interface ISROPortalEntry {
  id: 'bhuvan' | 'nrsc_dms' | 'bhoonidhi' | 'mosdac';
  name: string;
  agency: string;
  officialUrl: string;
  purpose: string;
  authRequirement: string;
  configuredEndpoint: string;
  hasToken: boolean;
  lastChecked: string | null;
  connectionNote: string;
}
