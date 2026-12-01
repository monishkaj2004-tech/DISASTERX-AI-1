import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Route,
  ShieldAlert,
  Sliders,
  Truck,
} from 'lucide-react';
import type {
  AccessibilityAnalysisItem,
  AgentExecutionRecord,
  EmergencyPriorityItem,
  OrchestratorRunResult,
  PriorityWeights,
  ResourceInventoryItem,
  ResourceRecommendation,
  RoadSegment,
} from '../types/disaster';

interface AgentsAndResponseViewProps {
  orchestratorRun: OrchestratorRunResult | null;
  agents: AgentExecutionRecord[];
  accessibilityItems: AccessibilityAnalysisItem[];
  roads: RoadSegment[];
  priorityItems: EmergencyPriorityItem[];
  priorityWeights: PriorityWeights;
  onUpdatePriorityWeights: (w: PriorityWeights) => void;
  inventory: ResourceInventoryItem[];
  onUpdateInventory: (items: ResourceInventoryItem[]) => void;
  recommendations: ResourceRecommendation[];
  onAuthorizeRecommendation: (id: string, authorized: boolean) => void;
  onRunPipeline: () => void;
  pipelineBusy: boolean;
  pipelineError: string | null;
}

export const AgentsAndResponseView: React.FC<AgentsAndResponseViewProps> = ({
  orchestratorRun,
  agents,
  accessibilityItems,
  roads,
  priorityItems,
  priorityWeights,
  onUpdatePriorityWeights,
  inventory,
  onUpdateInventory,
  recommendations,
  onAuthorizeRecommendation,
  onRunPipeline,
  pipelineBusy,
  pipelineError,
}) => {
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>('orchestrator');

  const handleInventoryQtyChange = (id: string, val: number) => {
    const clean = Math.max(0, Math.round(val));
    onUpdateInventory(
      inventory.map((item) =>
        item.id === id
          ? { ...item, availableQuantity: clean, provenance: 'actual_satellite' }
          : item
      )
    );
  };

  return (
    <div className="space-y-8">
      {/* Module 6: Orchestrator & 6 Specialized Agents */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              06. Multi-Agent Orchestrator & Execution Trace
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Server-side execution of Orchestrator + 6 specialized agents exchanging structured JSON payloads.
            </p>
          </div>
          <button
            type="button"
            disabled={pipelineBusy}
            onClick={onRunPipeline}
            className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
          >
            <Cpu className="w-3.5 h-3.5 inline mr-1.5" />
            {pipelineBusy ? 'Executing 6 Agents...' : 'Execute Full Agent Pipeline'}
          </button>
        </div>

        {pipelineError && (
          <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded p-3">
            ✖ {pipelineError}
          </div>
        )}

        {orchestratorRun && (
          <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Unified Operational Summary · Run {orchestratorRun.runId}
              </span>
              <span className="font-mono text-slate-500">
                {orchestratorRun.usingDemonstrationData
                  ? '▲ Contains Demonstration Dataset'
                  : '● Actual Ingested Datasets'}{' '}
                · {new Date(orchestratorRun.timestamp).toLocaleTimeString()}
              </span>
            </div>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {orchestratorRun.executiveSummary}
            </p>
          </div>
        )}

        {/* Agent Activity Rows */}
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
          {agents.map((agent) => {
            const isExpanded = expandedAgentId === agent.agentId;
            const statusText =
              agent.status === 'completed'
                ? '● Completed'
                : agent.status === 'running'
                ? '◐ Running'
                : agent.status === 'error'
                ? '✖ Error'
                : '○ Idle';
            const statusTone =
              agent.status === 'completed'
                ? 'text-emerald-600 dark:text-emerald-400'
                : agent.status === 'running'
                ? 'text-sky-600 dark:text-sky-400'
                : agent.status === 'error'
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-slate-400';

            return (
              <div key={agent.agentId} className="bg-white dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setExpandedAgentId(isExpanded ? null : agent.agentId)}
                  className="w-full p-3.5 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {agent.agentName}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {agent.roleDescription}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 text-xs font-mono tabular-nums shrink-0">
                    {agent.confidence !== null && (
                      <span className="text-slate-500">
                        Conf {(agent.confidence * 100).toFixed(0)}%
                      </span>
                    )}
                    {agent.durationMs !== null && (
                      <span className="text-slate-500">
                        <Clock className="w-3 h-3 inline mr-1" />
                        {agent.durationMs} ms
                      </span>
                    )}
                    <span className={`font-semibold ${statusTone}`}>{statusText}</span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                    <div>
                      <div className="font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Structured JSON Input
                      </div>
                      <pre className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto font-mono text-slate-700 dark:text-slate-300 max-h-40">
                        {JSON.stringify(agent.inputSummary, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div className="font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Structured JSON Output
                      </div>
                      <pre className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto font-mono text-slate-700 dark:text-slate-300 max-h-40">
                        {agent.errorMessage
                          ? JSON.stringify({ error: agent.errorMessage }, null, 2)
                          : JSON.stringify(agent.outputSummary, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Module 8 & Module 9 Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Module 8: Geographic Accessibility Analysis */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Route className="w-4 h-4 text-sky-600" />
              08. Road & Facility Accessibility
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Connectivity estimated from EO flood overlap & damaged bridge proximity. Not live traffic telemetry.
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Road Corridor Assessments ({roads.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded text-xs">
              {roads.map((r) => {
                const badge =
                  r.status === 'severed_or_flooded'
                    ? 'text-rose-600 dark:text-rose-400'
                    : r.status === 'potentially_blocked'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400';
                const label =
                  r.status === 'severed_or_flooded'
                    ? '✖ Severed / Flooded (Est.)'
                    : r.status === 'potentially_blocked'
                    ? '▲ Potentially Blocked (Est.)'
                    : '● Accessible (Est.)';
                return (
                  <div key={r.id} className="p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {r.name}
                      </span>
                      <span className={`font-medium shrink-0 ${badge}`}>{label}</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{r.reason}</p>
                  </div>
                );
              })}
            </div>
          </div>

          {accessibilityItems.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Sector Isolation & Nearest Critical Facilities
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded text-xs">
                {accessibilityItems.map((item) => (
                  <div key={item.zoneId} className="p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {item.zoneName}
                      </span>
                      <span className="font-mono uppercase text-[11px] text-slate-600 dark:text-slate-300">
                        {item.isolationStatus} · {item.verificationStatus}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Nearest Facility: {item.nearestFacilityName ?? 'None'}{' '}
                      {item.nearestFacilityDistanceKm !== null
                        ? `(${item.nearestFacilityDistanceKm} km)`
                        : ''}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                      {item.alternativeRouteNote}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Module 9: Explainable Emergency Prioritisation */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600" />
              09. Explainable Emergency Prioritisation
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Transparent, configurable weighted priority methodology. Adjust factor weights and re-run pipeline to update sector rankings.
            </p>
          </div>

          {/* Configurable Weight Sliders */}
          <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-3.5 space-y-2.5">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5" />
              Configurable Scoring Weights
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
              {(
                [
                  { key: 'floodExtent', label: 'Flood Extent' },
                  { key: 'damageSeverity', label: 'Infrastructure Damage' },
                  { key: 'populationVulnerability', label: 'Population & Vulnerability' },
                  { key: 'roadIsolation', label: 'Road Isolation' },
                  { key: 'facilityDistance', label: 'Facility Distance' },
                ] as const
              ).map((w) => (
                <div key={w.key} className="flex items-center gap-2">
                  <span className="w-36 text-slate-600 dark:text-slate-400 truncate">{w.label}</span>
                  <input
                    type="range"
                    min={0}
                    max={0.5}
                    step={0.05}
                    value={priorityWeights[w.key]}
                    onChange={(e) =>
                      onUpdatePriorityWeights({
                        ...priorityWeights,
                        [w.key]: Number(e.target.value),
                      })
                    }
                    className="flex-1 accent-sky-600"
                  />
                  <span className="w-10 text-right font-mono tabular-nums">
                    {Math.round(priorityWeights[w.key] * 100)}%
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Priority Ranking List */}
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded">
            {priorityItems.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                Execute the 6-Agent Pipeline to calculate sector emergency priority scores.
              </div>
            ) : (
              priorityItems.map((p) => {
                const clsTone =
                  p.classification === 'Critical'
                    ? 'text-rose-600 dark:text-rose-400'
                    : p.classification === 'High'
                    ? 'text-amber-600 dark:text-amber-400'
                    : p.classification === 'Moderate'
                    ? 'text-yellow-700 dark:text-yellow-400'
                    : 'text-emerald-600 dark:text-emerald-400';

                return (
                  <div key={p.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {p.regionName}
                        </span>
                        <span className="text-xs text-slate-500 ml-2 font-mono tabular-nums">
                          ({p.centroid[1].toFixed(4)}°N, {p.centroid[0].toFixed(4)}°E)
                        </span>
                      </div>
                      <div className="flex items-center gap-3 font-mono tabular-nums text-xs">
                        <span className={`font-semibold ${clsTone}`}>{p.classification}</span>
                        <span className="text-base font-bold text-slate-900 dark:text-slate-100">
                          {p.score}/100
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-5 gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      <div>Flood: {p.contributingFactors.floodFactor}</div>
                      <div>Damage: {p.contributingFactors.damageFactor}</div>
                      <div>Pop/Vuln: {p.contributingFactors.populationFactor}</div>
                      <div>Isolation: {p.contributingFactors.isolationFactor}</div>
                      <div>Fac Dist: {p.contributingFactors.facilityFactor}</div>
                    </div>

                    <ul className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5 list-disc list-inside">
                      {p.supportingEvidence.map((ev, idx) => (
                        <li key={idx}>{ev}</li>
                      ))}
                    </ul>

                    <div className="text-[11px] text-slate-400 font-mono">
                      Source: {p.dataSource} · {p.dataFreshnessNote} · Conf {(p.confidence * 100).toFixed(0)}% ·{' '}
                      {p.provenance === 'demonstration_dataset'
                        ? '▲ Demonstration Data'
                        : '● Actual/Imported Data'}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Module 10: Emergency Resource Inventory & Recommendations */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Truck className="w-4 h-4 text-sky-600" />
              10. Emergency Resource Inventory & Deployment Proposals
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Recommendations are strictly bounded by verified/entered depot inventory and require explicit human authorization before dispatch.
            </p>
          </div>
        </div>

        {/* Editable Inventory Strip */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Available Depot Inventory (Editable — enter verified stock quantities)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {inventory.map((item) => (
              <div
                key={item.id}
                className="p-3 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/50 dark:bg-slate-950/40 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {item.category}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {item.unitLabel}
                  </div>
                </div>
                <input
                  type="number"
                  min={0}
                  value={item.availableQuantity}
                  onChange={(e) => handleInventoryQtyChange(item.id, Number(e.target.value))}
                  className="w-20 px-2 py-1 text-xs font-mono tabular-nums text-right bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Recommendations Table */}
        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-medium">Resource Category</th>
                <th className="py-2.5 px-3 font-medium">Priority Sector</th>
                <th className="py-2.5 px-3 font-medium text-right">Suggested</th>
                <th className="py-2.5 px-3 font-medium text-right">Inventory</th>
                <th className="py-2.5 px-3 font-medium">Evidence & Reasoning</th>
                <th className="py-2.5 px-3 font-medium">Human Authorization</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {recommendations.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-4 text-slate-500">
                    Run the 6-Agent Pipeline to generate location-based resource recommendations.
                  </td>
                </tr>
              ) : (
                recommendations.map((rec) => {
                  const isApproved = rec.approvalStatus === 'Authorized by Operator';
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100">
                        {rec.category}
                        <div className="text-[11px] font-normal text-slate-500">{rec.unitLabel}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                        {rec.priorityLocation}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {rec.suggestedQuantity}
                        {rec.inventoryShortfall > 0 && (
                          <div className="text-[10px] text-rose-600">
                            Shortfall: {rec.inventoryShortfall}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {rec.availableInInventory}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 max-w-xs">
                        <div>{rec.reasoning}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Conf {(rec.confidence * 100).toFixed(0)}% · {rec.supportingEvidence}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onAuthorizeRecommendation(rec.id, !isApproved)}
                            className={`px-2.5 py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                              isApproved
                                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            {isApproved ? (
                              <>
                                <CheckCircle2 className="w-3 h-3 inline mr-1" />
                                Authorized
                              </>
                            ) : (
                              'Authorize'
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
