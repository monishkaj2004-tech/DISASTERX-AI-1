import React, { useState } from 'react';
import { Download, FileJson, FileSpreadsheet, Image as ImageIcon } from 'lucide-react';
import type {
  AgentExecutionRecord,
  DamageAssessment,
  DetectionObject,
  EOAnalysisResult,
  EmergencyPriorityItem,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  GeoreferenceAccuracyReport,
  ResourceInventoryItem,
  ResourceRecommendation,
  SatelliteScene,
} from '../types/disaster';
import { renderAnnotatedAssessmentDataUrl } from '../lib/rasterAnalysis';

interface AnalyticsAndReportsViewProps {
  scenes: SatelliteScene[];
  activeScene: SatelliteScene | undefined;
  eoResult: EOAnalysisResult | null;
  detections: DetectionObject[];
  damageAssessments: DamageAssessment[];
  priorityItems: EmergencyPriorityItem[];
  inventory: ResourceInventoryItem[];
  recommendations: ResourceRecommendation[];
  agents: AgentExecutionRecord[];
  accuracyReport: GeoreferenceAccuracyReport;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function triggerDataUrlDownload(filename: string, dataUrl: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export const AnalyticsAndReportsView: React.FC<AnalyticsAndReportsViewProps> = ({
  scenes,
  activeScene,
  eoResult,
  detections,
  damageAssessments,
  priorityItems,
  inventory,
  recommendations,
  agents,
  accuracyReport,
}) => {
  const [exportBusy, setExportBusy] = useState(false);

  // Compute statistics
  const damageCounts = [
    {
      label: 'Severe visible damage',
      count: damageAssessments.filter((d) => d.classification === 'Severe visible damage').length,
      color: '#DC2626',
    },
    {
      label: 'Moderate visible damage',
      count: damageAssessments.filter((d) => d.classification === 'Moderate visible damage').length,
      color: '#D97706',
    },
    {
      label: 'Potential damage',
      count: damageAssessments.filter((d) => d.classification === 'Potential damage').length,
      color: '#EAB308',
    },
    {
      label: 'No visible damage',
      count: damageAssessments.filter((d) => d.classification === 'No visible damage').length,
      color: '#16A34A',
    },
  ];
  const maxDamageCount = Math.max(1, ...damageCounts.map((d) => d.count));

  const detectionCountsMap = detections.reduce<Record<string, number>>((acc, d) => {
    acc[d.label] = (acc[d.label] ?? 0) + 1;
    return acc;
  }, {});
  const detectionEntries = Object.entries(detectionCountsMap).sort((a, b) => b[1] - a[1]);
  const maxDetectionCount = Math.max(1, ...detectionEntries.map(([, c]) => c));

  const handleExportCSV = () => {
    const escapeCSV = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows: string[] = [];

    rows.push('SECTION,ID,NAME_OR_CATEGORY,CLASSIFICATION_OR_LABEL,METRIC_OR_CONFIDENCE,LAT,LON,PROVENANCE,NOTES');
    detections.forEach((d) => {
      rows.push(
        [
          'DETECTION',
          d.id,
          d.displayName,
          d.label,
          d.confidence,
          d.geoCoord ? d.geoCoord[1] : '',
          d.geoCoord ? d.geoCoord[0] : '',
          d.provenance,
          d.visualNotes,
        ]
          .map(escapeCSV)
          .join(',')
      );
    });
    damageAssessments.forEach((dm) => {
      rows.push(
        [
          'DAMAGE',
          dm.id,
          `${dm.category}: ${dm.targetName}`,
          dm.classification,
          dm.confidence,
          dm.geoCoord ? dm.geoCoord[1] : '',
          dm.geoCoord ? dm.geoCoord[0] : '',
          dm.provenance,
          dm.supportingEvidence,
        ]
          .map(escapeCSV)
          .join(',')
      );
    });
    priorityItems.forEach((p) => {
      rows.push(
        [
          'PRIORITY',
          p.id,
          p.regionName,
          p.classification,
          p.score,
          p.centroid[1],
          p.centroid[0],
          p.provenance,
          p.supportingEvidence.join(' | '),
        ]
          .map(escapeCSV)
          .join(',')
      );
    });
    recommendations.forEach((r) => {
      rows.push(
        [
          'RESOURCE',
          r.id,
          `${r.category} -> ${r.priorityLocation}`,
          r.approvalStatus,
          `${r.suggestedQuantity} ${r.unitLabel}`,
          r.targetCoords[1],
          r.targetCoords[0],
          r.provenance,
          r.reasoning,
        ]
          .map(escapeCSV)
          .join(',')
      );
    });

    triggerDownload(
      `disasterx-intelligence-${new Date().toISOString().slice(0, 10)}.csv`,
      rows.join('\n'),
      'text/csv;charset=utf-8'
    );
  };

  const handleExportGeoJSON = () => {
    const features: GeoJSONFeature[] = [];
    const dmgMap = new Map(damageAssessments.map((d) => [d.detectionId, d]));

    detections
      .filter((d) => d.geoCoord !== null)
      .forEach((d) => {
        const dmg = dmgMap.get(d.id);
        features.push({
          type: 'Feature',
          properties: {
            featureType: 'object_detection',
            id: d.id,
            label: d.label,
            displayName: d.displayName,
            confidence: d.confidence,
            damageClassification: dmg?.classification ?? null,
            uncertaintyMeters: d.uncertaintyMeters,
            provenance: d.provenance,
          },
          geometry: {
            type: 'Point',
            coordinates: d.geoCoord!,
          },
        });
      });

    if (eoResult?.floodGeoJSON?.features) {
      features.push(...eoResult.floodGeoJSON.features);
    }

    priorityItems.forEach((p) => {
      features.push({
        type: 'Feature',
        properties: {
          featureType: 'emergency_priority_centroid',
          regionName: p.regionName,
          classification: p.classification,
          score: p.score,
          provenance: p.provenance,
        },
        geometry: {
          type: 'Point',
          coordinates: p.centroid,
        },
      });
    });

    const collection: GeoJSONFeatureCollection = {
      type: 'FeatureCollection',
      features,
    };

    triggerDownload(
      `disasterx-geospatial-${new Date().toISOString().slice(0, 10)}.geojson`,
      JSON.stringify(collection, null, 2),
      'application/geo+json;charset=utf-8'
    );
  };

  const handleExportAnnotatedImage = async () => {
    if (!activeScene) return;
    setExportBusy(true);
    try {
      const pngDataUrl = await renderAnnotatedAssessmentDataUrl(
        activeScene,
        eoResult,
        detections,
        damageAssessments
      );
      triggerDataUrlDownload(
        `disasterx-annotated-${activeScene.id}.png`,
        pngDataUrl
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportUnifiedReport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      platform: 'DISASTERX AI',
      georeferenceAccuracy: accuracyReport,
      scenes: scenes.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
        modality: s.modality,
        provenance: s.provenance,
        sourcePlatform: s.sourcePlatform,
        sensor: s.sensor,
        acquisitionDate: s.acquisitionDate,
        crsCode: s.crsCode,
        extentWGS84: s.extentWGS84,
      })),
      eoAnalysis: eoResult
        ? {
            method: eoResult.method,
            floodAreaPercent: eoResult.floodAreaPercent,
            floodAreaSqKm: eoResult.floodAreaSqKm,
            changedAreaPercent: eoResult.changedAreaPercent,
            limitations: eoResult.limitations,
          }
        : null,
      detections,
      damageAssessments,
      priorityItems,
      recommendations,
      agentExecutionLog: agents,
    };
    triggerDownload(
      `disasterx-unified-report-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
  };

  return (
    <div className="space-y-8">
      {/* Export Actions Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            11. Data Visualisations & Operational Exports
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Download verified CSV tables, RFC 7946 GeoJSON vectors, annotated PNG assessments, and unified JSON agent briefings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportGeoJSON}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded transition-colors whitespace-nowrap"
          >
            <FileJson className="w-3.5 h-3.5" />
            Export GeoJSON
          </button>
          <button
            type="button"
            disabled={!activeScene || exportBusy}
            onClick={handleExportAnnotatedImage}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            {exportBusy ? 'Rendering PNG...' : 'Annotated PNG'}
          </button>
          <button
            type="button"
            onClick={handleExportUnifiedReport}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-700 rounded transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Unified JSON Report
          </button>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 1: Infrastructure Damage Severity */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Infrastructure Damage Classification Summary
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              n = {damageAssessments.length}
            </span>
          </div>
          <div className="space-y-3">
            {damageCounts.map((item) => (
              <div key={item.label} className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {item.count}
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                  <div
                    style={{
                      width: `${(item.count / maxDamageCount) * 100}%`,
                      backgroundColor: item.color,
                    }}
                    className="h-full transition-all duration-300"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Chart 2: Object Detection Statistics */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Object Detection Class Distribution
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Total: {detections.length}
            </span>
          </div>
          {detectionEntries.length === 0 ? (
            <p className="text-xs text-slate-500">
              No detections recorded yet. Run AI Object Detection or the 6-Agent Pipeline.
            </p>
          ) : (
            <div className="space-y-3">
              {detectionEntries.map(([label, count]) => (
                <div key={label} className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-slate-700 dark:text-slate-300">{label}</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {count}
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                    <div
                      style={{ width: `${(count / maxDetectionCount) * 100}%` }}
                      className="h-full bg-sky-600 transition-all duration-300"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Chart 3: Emergency Priority Distribution */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Emergency Priority Scores by Sector
            </h3>
            <span className="text-xs font-mono text-slate-500">0–100 Scale</span>
          </div>
          {priorityItems.length === 0 ? (
            <p className="text-xs text-slate-500">Run Agent Pipeline to compute sector priorities.</p>
          ) : (
            <div className="space-y-3">
              {priorityItems.map((p) => {
                const barColor =
                  p.classification === 'Critical'
                    ? '#DC2626'
                    : p.classification === 'High'
                    ? '#D97706'
                    : p.classification === 'Moderate'
                    ? '#EAB308'
                    : '#16A34A';
                return (
                  <div key={p.id} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-700 dark:text-slate-300 font-medium">
                        {p.regionName} ({p.classification})
                      </span>
                      <span className="font-mono tabular-nums font-semibold">{p.score} / 100</span>
                    </div>
                    <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded overflow-hidden">
                      <div
                        style={{ width: `${p.score}%`, backgroundColor: barColor }}
                        className="h-full transition-all duration-300"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Chart 4: Flood & Resource Summary */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Flood Extent & Resource Inventory Snapshot
            </h3>
            <span className="text-xs font-mono text-slate-500">Verified Bounds</span>
          </div>
          <div className="grid grid-cols-2 gap-4 border-b border-slate-100 dark:border-slate-800 pb-4 text-xs">
            <div>
              <div className="text-slate-500">EO Flood Coverage</div>
              <div className="text-2xl font-mono tabular-nums font-semibold text-sky-600 dark:text-sky-400">
                {eoResult ? `${eoResult.floodAreaPercent}%` : '—'}
              </div>
              <div className="text-[11px] text-slate-500">
                {eoResult?.floodAreaSqKm !== null && eoResult?.floodAreaSqKm !== undefined
                  ? `${eoResult.floodAreaSqKm} km² inundated`
                  : 'Run EO analysis for extent'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Authorized Allocations</div>
              <div className="text-2xl font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                {recommendations.filter((r) => r.approvalStatus === 'Authorized by Operator').length}
                <span className="text-xs font-normal text-slate-400 ml-1">
                  / {recommendations.length}
                </span>
              </div>
              <div className="text-[11px] text-slate-500">Human operator sign-off</div>
            </div>
          </div>
          <div className="space-y-1.5 text-xs">
            {inventory.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between font-mono tabular-nums">
                <span className="font-sans text-slate-700 dark:text-slate-300">{inv.category}</span>
                <span className="text-slate-900 dark:text-slate-100 font-semibold">
                  {inv.availableQuantity.toLocaleString()} {inv.unitLabel.split(' ')[0]}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Data Source & Agent Provenance Audit Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Data Provenance & Agent Execution Status
        </h3>
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2 px-3 font-medium">Dataset / Agent</th>
                <th className="py-2 px-3 font-medium">Provenance</th>
                <th className="py-2 px-3 font-medium">Status</th>
                <th className="py-2 px-3 font-medium text-right">Metric / Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {scenes.map((s) => (
                <tr key={s.id}>
                  <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                    {s.name}
                  </td>
                  <td className="py-2 px-3">
                    {s.provenance === 'demonstration_dataset'
                      ? '▲ Demonstration Dataset'
                      : '● Actual Satellite Data'}
                  </td>
                  <td className="py-2 px-3 font-mono">{s.processingStatus}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {s.acquisitionDate} · {s.crsCode}
                  </td>
                </tr>
              ))}
              {agents.map((a) => (
                <tr key={a.agentId}>
                  <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                    {a.agentName}
                  </td>
                  <td className="py-2 px-3 font-mono">{a.provenanceSummary}</td>
                  <td className="py-2 px-3 font-mono">{a.status}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {a.durationMs !== null ? `${a.durationMs} ms` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
