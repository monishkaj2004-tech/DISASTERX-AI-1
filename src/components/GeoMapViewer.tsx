import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Compass, Layers, LocateFixed, Search, AlertCircle } from 'lucide-react';
import type {
  CriticalFacility,
  DamageAssessment,
  DetectionObject,
  EOAnalysisResult,
  EmergencyPriorityItem,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  RoadSegment,
  SatelliteScene,
  VulnerabilityZone,
} from '../types/disaster';

interface GeoMapViewerProps {
  scenes: SatelliteScene[];
  activeSceneId: string;
  onSelectScene: (id: string) => void;
  eoResult: EOAnalysisResult | null;
  detections: DetectionObject[];
  damageAssessments: DamageAssessment[];
  roads: RoadSegment[];
  facilities: CriticalFacility[];
  zones: VulnerabilityZone[];
  priorityItems: EmergencyPriorityItem[];
}

function buildGraticuleGeoJSON(
  extent: [number, number, number, number]
): GeoJSONFeatureCollection {
  const [minLon, minLat, maxLon, maxLat] = extent;
  const pad = 0.01;
  const step = 0.005;
  const startLon = Math.floor((minLon - pad) / step) * step;
  const endLon = Math.ceil((maxLon + pad) / step) * step;
  const startLat = Math.floor((minLat - pad) / step) * step;
  const endLat = Math.ceil((maxLat + pad) / step) * step;

  const features: GeoJSONFeature[] = [];
  for (let lon = startLon; lon <= endLon + 1e-6; lon += step) {
    features.push({
      type: 'Feature',
      properties: { kind: 'meridian', label: `${lon.toFixed(3)}°E` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [lon, startLat],
          [lon, endLat],
        ],
      },
    });
  }
  for (let lat = startLat; lat <= endLat + 1e-6; lat += step) {
    features.push({
      type: 'Feature',
      properties: { kind: 'parallel', label: `${lat.toFixed(3)}°N` },
      geometry: {
        type: 'LineString',
        coordinates: [
          [startLon, lat],
          [endLon, lat],
        ],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

export const GeoMapViewer: React.FC<GeoMapViewerProps> = ({
  scenes,
  activeSceneId,
  onSelectScene,
  eoResult,
  detections,
  damageAssessments,
  roads,
  facilities,
  zones,
  priorityItems,
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [cursorCoords, setCursorCoords] = useState<[number, number] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [rasterOpacity, setRasterOpacity] = useState(0.92);

  const [visibleLayers, setVisibleLayers] = useState({
    satelliteRaster: true,
    floodOverlay: true,
    floodPolygons: true,
    roads: true,
    priorityZones: true,
    facilities: true,
    detections: true,
  });

  const activeScene = scenes.find((s) => s.id === activeSceneId) ?? scenes[0];

  const defaultExtent: [number, number, number, number] = useMemo(() => {
    if (activeScene?.extentWGS84) return activeScene.extentWGS84;
    return [80.605, 16.495, 80.635, 16.525];
  }, [activeScene]);

  const defaultCenter: [number, number] = useMemo(() => {
    return [
      (defaultExtent[0] + defaultExtent[2]) / 2,
      (defaultExtent[1] + defaultExtent[3]) / 2,
    ];
  }, [defaultExtent]);

  // Initialize MapLibre GL JS with strictly offline/local style (no external OSM/CARTO/Google tiles)
  useEffect(() => {
    if (!mapContainerRef.current) return;
    let map: maplibregl.Map;

    try {
      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: 'offline-canvas-bg',
              type: 'background',
              paint: { 'background-color': '#0b1220' },
            },
          ],
        },
        center: defaultCenter,
        zoom: 13.4,
        attributionControl: false,
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
      map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

      map.on('load', () => {
        setMapReady(true);
      });

      map.on('mousemove', (ev: maplibregl.MapMouseEvent) => {
        setCursorCoords([ev.lngLat.lng, ev.lngLat.lat]);
      });

      map.on('error', (e: { error?: { message?: string } }) => {
        if (e?.error?.message) {
          setMapError(`MapLibre rendering notice: ${e.error.message}`);
        }
      });

      mapRef.current = map;
    } catch (err) {
      setMapError(
        err instanceof Error
          ? `Unable to initialize MapLibre WebGL viewer: ${err.message}`
          : 'WebGL context unavailable for MapLibre viewer.'
      );
      return;
    }

    return () => {
      setMapReady(false);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Synchronize geospatial layers whenever scenes, EO outputs, detections, or toggles change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const removeIfExists = (layerId: string, sourceId?: string) => {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (sourceId && map.getSource(sourceId)) map.removeSource(sourceId);
    };

    // 1. Graticule grid
    removeIfExists('graticule-lines', 'graticule-src');
    map.addSource('graticule-src', {
      type: 'geojson',
      data: buildGraticuleGeoJSON(defaultExtent),
    });
    map.addLayer({
      id: 'graticule-lines',
      type: 'line',
      source: 'graticule-src',
      paint: {
        'line-color': '#1e293b',
        'line-width': 1,
      },
    });

    // 2. Georeferenced Satellite Raster Layer (GeoTIFF / GCP-referenced)
    removeIfExists('sat-raster-layer', 'sat-raster-src');
    if (activeScene?.cornerCoordsWGS84 && visibleLayers.satelliteRaster) {
      map.addSource('sat-raster-src', {
        type: 'image',
        url: activeScene.dataUrl,
        coordinates: activeScene.cornerCoordsWGS84,
      });
      map.addLayer({
        id: 'sat-raster-layer',
        type: 'raster',
        source: 'sat-raster-src',
        paint: {
          'raster-opacity': rasterOpacity,
          'raster-fade-duration': 0,
        },
      });
    }

    // 3. Processed EO Flood Raster Overlay
    removeIfExists('eo-overlay-layer', 'eo-overlay-src');
    if (
      activeScene?.cornerCoordsWGS84 &&
      eoResult?.processedOverlayDataUrl &&
      visibleLayers.floodOverlay
    ) {
      map.addSource('eo-overlay-src', {
        type: 'image',
        url: eoResult.processedOverlayDataUrl,
        coordinates: activeScene.cornerCoordsWGS84,
      });
      map.addLayer({
        id: 'eo-overlay-layer',
        type: 'raster',
        source: 'eo-overlay-src',
        paint: {
          'raster-opacity': 0.72,
          'raster-fade-duration': 0,
        },
      });
    }

    // 4. Flood Vector Polygons
    removeIfExists('flood-poly-fill');
    removeIfExists('flood-poly-line', 'flood-poly-src');
    if (eoResult?.floodGeoJSON?.features?.length && visibleLayers.floodPolygons) {
      map.addSource('flood-poly-src', {
        type: 'geojson',
        data: eoResult.floodGeoJSON,
      });
      map.addLayer({
        id: 'flood-poly-fill',
        type: 'fill',
        source: 'flood-poly-src',
        paint: {
          'fill-color': '#0ea5e9',
          'fill-opacity': 0.22,
        },
      });
      map.addLayer({
        id: 'flood-poly-line',
        type: 'line',
        source: 'flood-poly-src',
        paint: {
          'line-color': '#38bdf8',
          'line-width': 1,
        },
      });
    }

    // 5. Priority Zones
    removeIfExists('prio-zone-fill');
    removeIfExists('prio-zone-line', 'prio-zone-src');
    if (zones.length > 0 && visibleLayers.priorityZones) {
      const prioMap = new Map(priorityItems.map((p) => [p.regionName, p]));
      const zoneGeoJSON: GeoJSONFeatureCollection = {
        type: 'FeatureCollection',
        features: zones.map((z) => {
          const p = prioMap.get(z.name);
          return {
            type: 'Feature',
            properties: {
              title: z.name,
              classification: p?.classification ?? 'Unscored',
              score: p?.score ?? 0,
              population: z.estimatedPopulation,
              provenance: z.provenance,
            },
            geometry: {
              type: 'Polygon',
              coordinates: [z.polygon],
            },
          };
        }),
      };
      map.addSource('prio-zone-src', { type: 'geojson', data: zoneGeoJSON });
      map.addLayer({
        id: 'prio-zone-fill',
        type: 'fill',
        source: 'prio-zone-src',
        paint: {
          'fill-color': [
            'match',
            ['get', 'classification'],
            'Critical',
            '#dc2626',
            'High',
            '#d97706',
            'Moderate',
            '#eab308',
            '#0284c7',
          ],
          'fill-opacity': 0.16,
        },
      });
      map.addLayer({
        id: 'prio-zone-line',
        type: 'line',
        source: 'prio-zone-src',
        paint: {
          'line-color': [
            'match',
            ['get', 'classification'],
            'Critical',
            '#ef4444',
            'High',
            '#f59e0b',
            '#38bdf8',
          ],
          'line-width': 2,
          'line-dasharray': [2, 2],
        },
      });
    }

    // 6. Road Network Segments
    removeIfExists('roads-line', 'roads-src');
    if (roads.length > 0 && visibleLayers.roads) {
      const roadGeoJSON: GeoJSONFeatureCollection = {
        type: 'FeatureCollection',
        features: roads.map((r) => ({
          type: 'Feature',
          properties: {
            id: r.id,
            title: r.name,
            status: r.status,
            reason: r.reason,
            provenance: r.provenance,
          },
          geometry: {
            type: 'LineString',
            coordinates: r.coordinates,
          },
        })),
      };
      map.addSource('roads-src', { type: 'geojson', data: roadGeoJSON });
      map.addLayer({
        id: 'roads-line',
        type: 'line',
        source: 'roads-src',
        paint: {
          'line-color': [
            'match',
            ['get', 'status'],
            'severed_or_flooded',
            '#ef4444',
            'potentially_blocked',
            '#f59e0b',
            '#22c55e',
          ],
          'line-width': 3.5,
        },
      });
    }

    // 7. Critical Facilities
    removeIfExists('facilities-circle', 'facilities-src');
    if (facilities.length > 0 && visibleLayers.facilities) {
      const facGeoJSON: GeoJSONFeatureCollection = {
        type: 'FeatureCollection',
        features: facilities.map((f) => ({
          type: 'Feature',
          properties: {
            title: f.name,
            facilityType: f.facilityType,
            capacity: f.capacityLabel,
            provenance: f.provenance,
          },
          geometry: {
            type: 'Point',
            coordinates: f.coordinates,
          },
        })),
      };
      map.addSource('facilities-src', { type: 'geojson', data: facGeoJSON });
      map.addLayer({
        id: 'facilities-circle',
        type: 'circle',
        source: 'facilities-src',
        paint: {
          'circle-radius': 7,
          'circle-color': '#10b981',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });
    }

    // 8. Object Detections & Damage Markers
    removeIfExists('detections-circle', 'detections-src');
    const georefDetections = detections.filter((d) => d.geoCoord !== null);
    if (georefDetections.length > 0 && visibleLayers.detections) {
      const dmgMap = new Map(damageAssessments.map((d) => [d.detectionId, d]));
      const detGeoJSON: GeoJSONFeatureCollection = {
        type: 'FeatureCollection',
        features: georefDetections.map((d) => {
          const dmg = dmgMap.get(d.id);
          return {
            type: 'Feature',
            properties: {
              title: d.displayName,
              category: d.label,
              confidence: `${(d.confidence * 100).toFixed(0)}%`,
              damage: dmg?.classification ?? 'Unassessed',
              evidence: dmg?.supportingEvidence ?? d.visualNotes,
              provenance: d.provenance,
              acquisitionDate: activeScene?.acquisitionDate ?? 'Unknown',
            },
            geometry: {
              type: 'Point',
              coordinates: d.geoCoord!,
            },
          };
        }),
      };
      map.addSource('detections-src', { type: 'geojson', data: detGeoJSON });
      map.addLayer({
        id: 'detections-circle',
        type: 'circle',
        source: 'detections-src',
        paint: {
          'circle-radius': 6,
          'circle-color': [
            'match',
            ['get', 'damage'],
            'Severe visible damage',
            '#dc2626',
            'Moderate visible damage',
            '#f59e0b',
            'Potential damage',
            '#eab308',
            'No visible damage',
            '#22c55e',
            '#38bdf8',
          ],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#0f172a',
        },
      });
    }

    // Interactive Popups on Click
    const clickableLayers = [
      'detections-circle',
      'facilities-circle',
      'roads-line',
      'prio-zone-fill',
    ];
    const handleLayerClick = (e: maplibregl.MapLayerMouseEvent) => {
      const feat = e.features?.[0];
      if (!feat) return;
      const props = feat.properties ?? {};
      const wrapper = document.createElement('div');
      wrapper.className = 'text-xs space-y-1 max-w-[240px]';
      const titleEl = document.createElement('div');
      titleEl.className = 'font-semibold';
      titleEl.textContent = String(props.title || 'Geospatial Feature');
      wrapper.appendChild(titleEl);

      Object.entries(props).forEach(([k, v]) => {
        if (k === 'title' || v === undefined || v === null) return;
        const row = document.createElement('div');
        row.className = 'text-[11px] opacity-85';
        row.textContent = `${k}: ${String(v)}`;
        wrapper.appendChild(row);
      });

      new maplibregl.Popup({ closeButton: true })
        .setLngLat(e.lngLat)
        .setDOMContent(wrapper)
        .addTo(map);
    };

    clickableLayers.forEach((lid) => {
      if (map.getLayer(lid)) {
        map.on('click', lid, handleLayerClick);
        map.on('mouseenter', lid, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', lid, () => {
          map.getCanvas().style.cursor = '';
        });
      }
    });

    return () => {
      clickableLayers.forEach((lid) => {
        if (map.getLayer(lid)) {
          map.off('click', lid, handleLayerClick);
        }
      });
    };
  }, [
    mapReady,
    activeScene,
    eoResult,
    detections,
    damageAssessments,
    roads,
    facilities,
    zones,
    priorityItems,
    visibleLayers,
    rasterOpacity,
    defaultExtent,
  ]);

  const handleFitExtent = () => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [defaultExtent[0], defaultExtent[1]],
        [defaultExtent[2], defaultExtent[3]],
      ],
      { padding: 36, duration: 500 }
    );
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim().toLowerCase();
    if (!q || !mapRef.current) return;

    const detMatch = detections.find(
      (d) =>
        d.geoCoord &&
        (d.displayName.toLowerCase().includes(q) || d.label.toLowerCase().includes(q))
    );
    if (detMatch?.geoCoord) {
      mapRef.current.flyTo({ center: detMatch.geoCoord, zoom: 15.5 });
      return;
    }

    const facMatch = facilities.find((f) => f.name.toLowerCase().includes(q));
    if (facMatch) {
      mapRef.current.flyTo({ center: facMatch.coordinates, zoom: 15.5 });
      return;
    }

    const zoneMatch = zones.find((z) => z.name.toLowerCase().includes(q));
    if (zoneMatch) {
      mapRef.current.flyTo({ center: zoneMatch.centroid, zoom: 14.8 });
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Sidebar: Layer & Provenance Controls */}
      <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            07. Geospatial Intelligence Map
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Self-contained MapLibre GL JS viewer rendering georeferenced satellite rasters directly without Google Maps, OSM, or CARTO dependencies.
          </p>
        </div>

        {/* Geographic Search */}
        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search facility, bridge, zone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded focus:outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded whitespace-nowrap"
          >
            Locate
          </button>
        </form>

        {/* Active Raster Scene Selector */}
        <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Active Satellite Raster Base
          </label>
          <select
            value={activeSceneId}
            onChange={(e) => onSelectScene(e.target.value)}
            className="w-full px-2.5 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded"
          >
            {scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.geotransform ? s.crsCode : 'Unreferenced'})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-3 pt-1 text-xs">
            <span className="text-slate-500 whitespace-nowrap">Raster Opacity:</span>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={rasterOpacity}
              onChange={(e) => setRasterOpacity(Number(e.target.value))}
              className="flex-1 accent-sky-600"
            />
            <span className="font-mono tabular-nums w-9 text-right">
              {Math.round(rasterOpacity * 100)}%
            </span>
          </div>
        </div>

        {/* Layer Visibility Toggles */}
        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" />
            Map Layers & Provenance
          </div>

          <div className="space-y-2 text-xs">
            {(
              [
                {
                  key: 'satelliteRaster',
                  label: 'Georeferenced Satellite Raster',
                  meta: activeScene
                    ? `${activeScene.sourcePlatform} · ${activeScene.acquisitionDate}`
                    : 'None',
                  swatch: 'bg-sky-500',
                },
                {
                  key: 'floodOverlay',
                  label: 'EO Processed Flood / Change Mask',
                  meta: eoResult ? eoResult.acquisitionDates.join(', ') : 'Not yet computed',
                  swatch: 'bg-cyan-400',
                },
                {
                  key: 'floodPolygons',
                  label: 'Extracted Flood Extent Polygons',
                  meta: `${eoResult?.floodGeoJSON.features.length ?? 0} grid cells`,
                  swatch: 'bg-sky-400',
                },
                {
                  key: 'roads',
                  label: 'Road & Bridge Network Status',
                  meta: `${roads.length} segments (Green=Open, Amber=Impeded, Red=Blocked)`,
                  swatch: 'bg-amber-500',
                },
                {
                  key: 'priorityZones',
                  label: 'Emergency Priority Sectors',
                  meta: `${zones.length} sectors`,
                  swatch: 'bg-rose-500',
                },
                {
                  key: 'facilities',
                  label: 'Critical Facilities & Hospitals',
                  meta: `${facilities.length} facilities`,
                  swatch: 'bg-emerald-500',
                },
                {
                  key: 'detections',
                  label: 'AI Vision & Damage Markers',
                  meta: `${detections.filter((d) => d.geoCoord).length} georeferenced`,
                  swatch: 'bg-sky-600',
                },
              ] as const
            ).map((item) => (
              <label
                key={item.key}
                className="flex items-start gap-2.5 p-2 rounded border border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={visibleLayers[item.key]}
                  onChange={(e) =>
                    setVisibleLayers((prev) => ({ ...prev, [item.key]: e.target.checked }))
                  }
                  className="mt-0.5 accent-sky-600"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
                    <span className={`w-2.5 h-2.5 rounded-sm inline-block shrink-0 ${item.swatch}`} />
                    <span className="truncate">{item.label}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {item.meta}
                  </div>
                </div>
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Right: MapLibre GL JS Canvas */}
      <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 font-mono tabular-nums text-slate-600 dark:text-slate-300">
            <Compass className="w-4 h-4 text-sky-600" />
            {cursorCoords
              ? `Cursor: ${cursorCoords[1].toFixed(5)}°N, ${cursorCoords[0].toFixed(5)}°E · EPSG:4326`
              : `Center: ${defaultCenter[1].toFixed(5)}°N, ${defaultCenter[0].toFixed(5)}°E · EPSG:4326`}
          </div>
          <button
            type="button"
            onClick={handleFitExtent}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded transition-colors whitespace-nowrap"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            Fit Scene Extent
          </button>
        </div>

        {!activeScene?.cornerCoordsWGS84 && (
          <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded p-3 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Selected scene <strong>{activeScene?.name}</strong> is unreferenced. Return to{' '}
              <strong>Overview & Data</strong> to supply GeoTIFF tags or ≥ 3 Ground Control Points before overlaying it on the geospatial map.
            </span>
          </div>
        )}

        {mapError && (
          <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded p-3">
            {mapError}
          </div>
        )}

        <div
          ref={mapContainerRef}
          className="w-full h-[600px] rounded border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-950"
        />

        <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span>
            Displayed Basemap: Offline Cartographic Graticule + Direct Raster Overlay (Zero external tile server dependency)
          </span>
          <span>Click any marker, road, facility, or priority sector to inspect provenance & evidence.</span>
        </div>
      </div>
    </div>
  );
};
