import React, { useState, useRef, useCallback, useEffect } from 'react';
import LoadingScreen from './components/LoadingScreen';
import Dashboard from './components/Dashboard';
import DevPanel from './components/DevPanel';
import Sidebar from './components/Sidebar';
import MobileSheet from './components/MobileSheet';
import SearchBar from './components/SearchBar';
import TopBar from './components/TopBar';
import MapView from './components/MapView';
import PlaneList from './components/PlaneList';
import StatsPanel from './components/StatsPanel';
import FlightBoard from './components/FlightBoard';

// [2026-10-08] Flight board paused (its fids-board backend is stopped). Build with
// VITE_FLIGHT_BOARD_ENABLED=1 to bring the button and board back.
const FLIGHT_BOARD_ENABLED = import.meta.env.VITE_FLIGHT_BOARD_ENABLED === '1';
import ErrorBoundary from './components/ErrorBoundary';
import { useFlightData } from './hooks/useFlightData';
import { useI18n } from './hooks/useI18n';
import { useAnomalyStream } from './hooks/useAnomalyStream';
import { useFlightPhase } from './hooks/useFlightPhase';
import { logToServer, logger } from './utils/logger';
import { dataManager } from './services/dataManager';
import { initAircraftShapes } from './utils/aircraftIcons';
import { trackStore } from './store/FlightDataStore';
import { flightDetailsCache } from './services/flightDetailsCache';
import './App.css';

// URL Parsing Utility
function parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    return {
        icao:  params.get('icao'),
        stats: params.get('stats') === '1',
        lat:   params.get('lat')  ? parseFloat(params.get('lat'))    : null,
        lng:   params.get('lng')  ? parseFloat(params.get('lng'))    : null,
        zoom:  params.get('zoom') ? parseInt(params.get('zoom'), 10) : null,
    };
}

function setUrlStats(on) {
    const params = new URLSearchParams(window.location.search);
    if (on) params.set('stats', '1');
    else params.delete('stats');
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);
}

export default function App() {
    const { t, translateMetar } = useI18n();
    const [loading, setLoading] = useState(true);
    const [selectedIcao24, setSelectedIcao24] = useState(null);
    const [showFullSidebar, setShowFullSidebar] = useState(false);
    const [showSidebar, setShowSidebar] = useState(false);
    // Mobile/desktop layout switch — must stay in sync with the 768px breakpoint
    // used by MobileSheet.css, MapView.jsx, and every other component's own
    // media queries. A mismatch here previously created a 769-960px dead zone
    // where neither the desktop Sidebar nor the mobile MobileSheet rendered.
    const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 768);
    useEffect(() => {
        const mq = window.matchMedia('(max-width: 768px)');
        const handler = (e) => setIsMobile(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);
    const [trackPoints, setTrackPoints] = useState([]);
    const trailOwnerRef = useRef(null); // 防止舊 timer / 舊 fetch 污染新選取的軌跡
    const [selectedMetadata, setSelectedMetadata] = useState(null);
    const [selectedRoute, setSelectedRoute] = useState(null);
    const [depCoords, setDepCoords] = useState(null); // { lat, lng, iata, name }
    const [filters, setFilters] = useState({
        showGround: true,
        showEmergency: true,
        showLow: true,
        showAirports: true,
    });

    const [zoom, setZoom] = useState(10);
    const [usageStats, setUsageStats] = useState({
        visibleCount: 0,
        totalInView: 0,
        renderLimit: 0,
        throttleFactor: 1.0
    });

    // [v3.0] Theme system (dark = default, light = optional)
    const [theme, setTheme] = useState(() => {
        return localStorage.getItem('radar_theme') || 'dark';
    });
    useEffect(() => {
        const root = document.documentElement;
        if (theme === 'light') {
            root.setAttribute('data-theme', 'light');
        } else {
            root.removeAttribute('data-theme');
        }
        localStorage.setItem('radar_theme', theme);
    }, [theme]);
    const handleToggleTheme = useCallback(() => {
        setTheme(prev => {
            const next = prev === 'dark' ? 'light' : 'dark';
            // Auto-switch map tile to match theme
            const tileMap = { dark: 'dark', light: 'light' };
            const newTile = tileMap[next] || next;
            setMapLayer(newTile);
            localStorage.setItem('radar_map_layer', newTile);
            return next;
        });
    }, []);

    // [v2.9.0] Map tile layer
    const [mapLayer, setMapLayer] = useState(() => {
        const stored = localStorage.getItem('radar_map_layer');
        if (stored) return stored;
        return localStorage.getItem('radar_theme') === 'light' ? 'light' : 'dark';
    });
    const handleMapLayerChange = useCallback((layerId) => {
        setMapLayer(layerId);
        localStorage.setItem('radar_map_layer', layerId);
    }, []);

    // Computed after mapLayer is declared
    const colorScheme = mapLayer === 'light' ? 'ALTITUDE_LIGHT' : 'ALTITUDE';

    // [v4.2.0] Anomaly alerts from server SSE
    const [anomalyAlerts, setAnomalyAlerts] = useState([]);
    const [showStats, setShowStats] = useState(false);
    const [showBoard, setShowBoard] = useState(false);
    // Single entry point for toggling the stats tab so ?stats= in the URL
    // never drifts from the actual panel state. This used to only happen via
    // a TopBar onToggleStats handler that TopBar never actually rendered a
    // button for — the real toggle (PlaneList's tab) called bare setShowStats
    // and never touched the URL, so refreshing the page could silently lose
    // or resurrect a stale ?stats=1.
    const handleSetShowStats = useCallback((next) => {
        setShowStats(next);
        setUrlStats(next);
    }, []);

    const playSquawkAlert = useCallback((severity) => {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const tones = severity === 'critical' ? [880, 660, 880] : [520, 440];
            let t = ctx.currentTime;
            tones.forEach(freq => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.connect(gain); gain.connect(ctx.destination);
                osc.frequency.value = freq;
                osc.type = 'sine';
                gain.gain.setValueAtTime(0.3, t);
                gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
                osc.start(t); osc.stop(t + 0.25);
                t += 0.28;
            });
        } catch (_) { /* AudioContext blocked */ }
    }, []);

    // [v4.2.0] Track mode — map auto-pans to follow selected plane
    const [trackMode, setTrackMode] = useState(false);
    const handleToggleTrackMode = useCallback(() => setTrackMode(p => !p), []);


    const mapInstanceRef = useRef(null);

    // Tracks last WebSocket PLANES_BATCH timestamp — used to suppress false LIVE LOST
    // when SSE hiccups but the WebSocket data channel is still healthy.
    const wsAliveRef = useRef(0);

    const {
        planesDict,
        planeCount,
        airCount,
        groundCount,
        apiStatus,
        apiStatusClass,
        apiErrorDetail,
        latency,
        lastUpdateTime,
        apiStats,
        throttleSeconds,
        fetchPlanes,
        fetchTrack,
        syncViewport,
        trackPointListenerRef,
        sendWorkerMessage,
    } = useFlightData(mapInstanceRef, {
        onWsData: () => { wsAliveRef.current = Date.now(); },
    });

    // Wire live track point push — called by useFlightData when WS delivers a track_point
    // Keep trailOwnerRef in a ref so the callback doesn't become stale
    const trailOwnerRefForWs = trailOwnerRef; // same ref object, alias for clarity
    useEffect(() => {
        trackPointListenerRef.current = ({ icao24, point }) => {
            if (trailOwnerRefForWs.current !== icao24) return; // guard: different plane selected
            setTrackPoints(prev => {
                if (!prev || prev.length === 0) return [point];
                const lastTs = prev[prev.length - 1]?.[0];
                if (point[0] <= lastTs) return prev; // already have this or newer timestamp
                return [...prev, point];
            });
        };
        return () => { trackPointListenerRef.current = null; };
    }, [trackPointListenerRef]);

    // [v2.9.0] SSE EventSource — real-time server push (logic in useAnomalyStream)
    const fetchPlanesRef = useRef(fetchPlanes);
    useEffect(() => { fetchPlanesRef.current = fetchPlanes; }, [fetchPlanes]);
    const { sseStale } = useAnomalyStream({ fetchPlanesRef, setAnomalyAlerts, playSquawkAlert, wsAliveRef });

    // Initial URL Params parsing
    const initializedUrlRef = useRef(false);

    // Dev Panel visibility (Ctrl+D toggle, persisted)
    const [showDevPanel, setShowDevPanel] = useState(
        () => localStorage.getItem('devpanel_visible') === '1'
    );

    // Global Keydown Listener
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                handleDeselectPlane();
            }
            // Ctrl+D — toggle developer monitor panel
            if (e.ctrlKey && e.key === 'd') {
                e.preventDefault();
                setShowDevPanel(v => {
                    const next = !v;
                    localStorage.setItem('devpanel_visible', next ? '1' : '0');
                    return next;
                });
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
        // handleDeselectPlane is intentionally NOT in this deps array: it's a
        // `const` declared further down in this component (via useCallback),
        // so referencing it here — where the array is evaluated immediately,
        // unlike the effect body which only runs later — is a genuine
        // temporal-dead-zone violation. It crashed the entire app in
        // production with "Cannot access 'handleDeselectPlane' before
        // initialization" the moment this component first rendered.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);


    // 初始化飛機形狀 (從後端 API 載入 SVG 輪廓)
    useEffect(() => {
        dataManager.getAircraftShapes().then(shapes => {
            if (shapes.length > 0) initAircraftShapes(shapes);
        });
    }, []);

    // 載入動畫
    useEffect(() => {
        const timer = setTimeout(() => {
            setLoading(false);
        }, 1500);
        return () => clearTimeout(timer);
    }, []);

    // 從 URL ?stats= 自動開啟統計面板
    useEffect(() => {
        const { stats } = parseUrlParams();
        if (stats) setShowStats(true);
    }, []);

    const handleRecenter = useCallback(() => {
        mapInstanceRef.current?.setView([25.17, 121.44], 9);
    }, []);

    // 地圖就緒
    const handleMapReady = useCallback((map) => {
        mapInstanceRef.current = map;
        const urlParams = parseUrlParams();
        if (urlParams.lat !== null && urlParams.lng !== null) {
            map.setView([urlParams.lat, urlParams.lng], urlParams.zoom || 10);
        }
        // If ?icao= is set, fetch its position and pan to it so bbox refresh
        // loads the plane into planesDict (it may be outside the initial view).
        // Uses /api/planes/:icao24 (reads masterStateMap directly) — this used
        // to call /api/flights/live, a legacy endpoint that queries OpenSky
        // directly instead of the same adsb.lol-backed state everything else
        // uses. When the OpenSky account pool's daily quota ran out (a real,
        // observed condition), that call silently returned nothing and a
        // Discord alert's deep link would just never navigate anywhere.
        if (urlParams.icao) {
            fetch(`/api/planes/${urlParams.icao}`)
                .then(r => r.json())
                .then(d => {
                    if (d.found && typeof d.lat === 'number' && typeof d.lng === 'number') {
                        map.setView([d.lat, d.lng], Math.max(map.getZoom(), 9));
                    }
                })
                .catch(() => {});
        }
        setZoom(map.getZoom());
    }, []);

    // 地圖移動 [v2.3.10] 新增防抖處理 (Debounce) 避免頻繁移動造成 API 負載
    const moveTimeoutRef = useRef(null);
    const handleMapMove = useCallback(() => {
        if (mapInstanceRef.current) {
            setZoom(mapInstanceRef.current.getZoom());
        }

        if (moveTimeoutRef.current) clearTimeout(moveTimeoutRef.current);
        moveTimeoutRef.current = setTimeout(() => {
            logger.debug('UI', 'Map movement settled — pulling new BBox planes');
            fetchPlanes();
        }, 1500); // 1.5 秒內沒有新移動才抓取
    }, [fetchPlanes]);

    // 選中飛機
    const handleSelectPlane = useCallback(
        async (icao24, plane) => {
            logToServer(`Selected plane: ${plane?.callsign || 'N/A'} (ICAO: ${icao24})`, 'info', { callsign: plane?.callsign, icao24 });
            trailOwnerRef.current = icao24; // 標記新目標，防止舊 fetch/timer 污染
            sendWorkerMessage({ type: 'SELECT_PLANE', payload: { icao24 } });
            if (selectedIcao24 !== icao24) {
                setTrackPoints([]);
                setSelectedMetadata(null);
                setSelectedRoute(null);
            }
            setSelectedIcao24(icao24);
            setShowFullSidebar(false);
            if (!isMobile) setShowSidebar(true); // desktop: auto-open sidebar on plane select
            // Don't auto-enable tracking on click — tracking activates automatically
            // only when the plane drifts near the viewport edge (handled in MapView).

            // [v11.0] Activate High-Res Zero-Truncation Buffer
            trackStore.setSelected(icao24);

            // Fetch track immediately (blocks slightly but necessary for visual sync)
            try {
                const points = await fetchTrack(icao24, plane.lastContact);
                // 若 fetch 期間使用者已切換到其他飛機，丟棄結果
                if (trailOwnerRef.current === icao24) {
                    setTrackPoints(points || []);
                }
            } catch (e) {
                if (trailOwnerRef.current === icao24) setTrackPoints([]);
            }

            // [AERO-SYNC] Helper for Fetch with Timeout
            const fetchWithTimeout = (promise, ms = 5000) => {
                const timeout = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('TIMEOUT')), ms);
                });
                return Promise.race([promise, timeout]);
            };

            // Background Metadata + Route (Non-blocking with 5s Timeout)
            // Guard every setState with trailOwnerRef, same as the track fetch
            // above — without it, a slow response for plane A that resolves
            // AFTER the user has already selected plane B overwrites B's
            // metadata/route with A's stale data (the exact "上一次快取的資料"
            // flash the user reported).
            fetchWithTimeout(dataManager.getMetadata(icao24))
                .then(data => {
                    if (trailOwnerRef.current !== icao24) return;
                    if (data && !data.noData) setSelectedMetadata(data);
                    else setSelectedMetadata({ noData: true });
                })
                .catch(e => {
                    logger.warn('UI', `Metadata fetch failed for ${icao24}: ${e.message}`);
                    if (trailOwnerRef.current === icao24) setSelectedMetadata({ noData: true });
                });

            fetchWithTimeout(dataManager.getRoute(icao24, plane.callsign))
                .then(data => {
                    if (trailOwnerRef.current !== icao24) return;
                    if (data && !data.noData) setSelectedRoute(data);
                    else setSelectedRoute({ noData: true });
                })
                .catch(e => {
                    logger.warn('UI', `Route fetch failed for ${plane.callsign}: ${e.message}`);
                    if (trailOwnerRef.current === icao24) setSelectedRoute({ noData: true });
                });

            // Update URL with pushState so back button works
            const url = new URL(window.location);
            url.searchParams.delete('panel'); // icao view replaces any panel
            url.searchParams.set('icao', icao24);
            window.history.pushState({ icao: icao24 }, '', url);
        },
        [fetchTrack, isMobile, sendWorkerMessage]
    );

    // UI-only deselect — clears state without touching history (used by popstate handler)
    const clearPlaneState = useCallback(() => {
        trailOwnerRef.current = null;
        sendWorkerMessage({ type: 'SELECT_PLANE', payload: { icao24: null } });
        setSelectedIcao24(null);
        setTrackPoints([]);
        setSelectedMetadata(null);
        setSelectedRoute(null);
        setDepCoords(null);
        setTrackMode(false);
        setShowSidebar(false);
        trackStore.setSelected(null);
    }, [sendWorkerMessage]);

    // 取消選擇 — clears state AND pushes history entry
    const handleDeselectPlane = useCallback(() => {
        clearPlaneState();
        const url = new URL(window.location);
        url.searchParams.delete('icao');
        url.searchParams.delete('panel');
        window.history.pushState({ icao: null }, '', url);
    }, [clearPlaneState]);

    // Fetch departure airport coords when a plane is selected.
    // Result is also stored in flightDetailsCache so Sidebar can reuse it without a second request.
    useEffect(() => {
        if (!selectedIcao24) return;

        // Sidebar's own effect fetches the exact same endpoint off the same
        // selection change — check the shared cache first so a reselect of
        // a recently-viewed plane doesn't fire a second redundant request
        // (this previously always fetched, even when Sidebar's own
        // cache-hit path had just populated the same entry).
        const alreadyCached = flightDetailsCache.get(selectedIcao24);
        if (alreadyCached) {
            const coords = alreadyCached?.route?.depCoords;
            if (coords?.lat && coords?.lng) setDepCoords(coords);
            return;
        }

        const plane = planesDict[selectedIcao24];
        const callsign = plane?.callsign;
        if (!callsign) return;
        const callsignParam = (callsign.trim() && callsign !== selectedIcao24.toUpperCase())
            ? callsign.trim() : 'N/A';
        const controller = new AbortController();
        fetch(`/api/flight/complete-details/${selectedIcao24}/${callsignParam}`, { signal: controller.signal })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (!data) return;
                flightDetailsCache.set(selectedIcao24, data); // share with Sidebar — avoids N+1
                // Guard against a stale response landing after the user has
                // already moved on to a different plane (or deselected).
                if (controller.signal.aborted) return;
                const coords = data?.route?.depCoords;
                if (coords?.lat && coords?.lng) setDepCoords(coords);
            })
            .catch(() => {});
        return () => controller.abort();
    }, [selectedIcao24]);

    // Expose select/deselect for E2E tests (does not affect production behaviour)
    useEffect(() => {
        window._selectPlane = (icao24) => {
            const plane = planesDictRef.current[icao24];
            if (plane) handleSelectPlane(icao24, plane);
        };
        return () => { delete window._selectPlane; };
    }, [handleSelectPlane]);

    // 過濾器變更
    const handleFilterChange = useCallback((key, value) => {
        logToServer(`Filter toggled: ${key} = ${value}`, 'info');
        setFilters((prev) => ({ ...prev, [key]: value }));
    }, []);

    // 搜尋選中飛機
    const handleSearchSelect = useCallback(
        (icao24, plane) => {
            handleSelectPlane(icao24, plane);
        },
        [handleSelectPlane]
    );

    // 當前選中的飛機資料
    const selectedPlane = selectedIcao24 ? planesDict[selectedIcao24] : null;

    // Track points are now delivered via WebSocket push (broadcastTrackPoint backend →
    // flightWorker.js TRACK_POINT → trackPointListenerRef). The old 30s REST polling
    // interval is removed. The planesDictRef is still used by the auto-deselection guard.
    const planesDictRef = useRef(planesDict);
    useEffect(() => { planesDictRef.current = planesDict; }, [planesDict]);

    // Browser Back / Forward — wired here so planesDictRef is already declared
    useEffect(() => {
        const handlePopState = () => {
            const { icao } = parseUrlParams();

            if (icao) {
                const plane = planesDictRef.current?.[icao];
                if (plane) handleSelectPlane(icao, plane);
                else setSelectedIcao24(icao); // auto-select when plane loads into view
            } else {
                // No icao — clear plane UI without pushing another history entry
                clearPlaneState();
            }
        };

        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, [handleSelectPlane, clearPlaneState]);

    // [URL ?icao=] Wait for plane to enter planesDict (after map pans to it),
    // then auto-select it. handleMapReady initiates the pan.
    const urlAutoSelectDoneRef = useRef(false);
    useEffect(() => {
        if (urlAutoSelectDoneRef.current) return;
        const urlIcao = parseUrlParams().icao;
        if (!urlIcao) { urlAutoSelectDoneRef.current = true; return; }
        const plane = planesDict[urlIcao];
        if (!plane) return;
        urlAutoSelectDoneRef.current = true;
        handleSelectPlane(urlIcao, plane);
    }, [planesDict, handleSelectPlane]);

    // [v4.1.0] Auto-Deselection Guard: 如果選中的飛機消失在數據流中，自動取消選取
    // [Fix] When trackMode is active the selected plane may legitimately move outside
    // the current BBox (e.g., mid-pan) — do NOT clear the track in that case.
    // We only auto-deselect when the user has NOT pinned the plane (trackMode=false).
    useEffect(() => {
        if (selectedIcao24 && !planesDict[selectedIcao24] && !trackMode) {
            logger.info('UI', `Auto-deselect: ${selectedIcao24} left BBox (trackMode off)`);
            handleDeselectPlane();
        }
    }, [planesDict, selectedIcao24, trackMode, handleDeselectPlane]);

    // ── 飛行階段狀態機 (邏輯移至 useFlightPhase hook) ──────────────────────
    useFlightPhase({
        selectedIcao24,
        planesDict,
        trackPointsLength: trackPoints.length,
        onFlightComplete: useCallback(() => {
            setTrackPoints([]);
            trailOwnerRef.current = null;
        }, []),
    });

    return (
        <div className="app">
            <LoadingScreen visible={loading} />

            <MapView
                planesDict={planesDict}
                selectedIcao24={selectedIcao24}
                trackPoints={trackPoints}
                filters={filters}
                selectedRoute={selectedRoute}
                onSelectPlane={handleSelectPlane}
                onDeselectPlane={handleDeselectPlane}
                onOpenDetails={() => setShowSidebar(true)}
                onMapReady={handleMapReady}
                onMapMove={handleMapMove}
                onUsageUpdate={setUsageStats}
                colorScheme={colorScheme}
                mapLayer={mapLayer}
                trackMode={trackMode}
                syncViewport={syncViewport}
                t={t}
                translateMetar={translateMetar}
                depCoords={depCoords}
            />

            <TopBar
                planeCount={planeCount}
                airCount={airCount}
                groundCount={groundCount}
                apiStatus={apiStatus}
                apiStatusClass={apiStatusClass}
                sseStale={sseStale}
                planesDict={planesDict}
                onSearchSelect={handleSearchSelect}
                filters={filters}
                onFilterChange={handleFilterChange}
                mapLayer={mapLayer}
                onMapLayerChange={handleMapLayerChange}
                theme={theme}
                onToggleTheme={handleToggleTheme}
                onRecenter={handleRecenter}
                showBoard={showBoard}
                onToggleBoard={FLIGHT_BOARD_ENABLED ? () => setShowBoard(v => !v) : undefined}
            />

            {FLIGHT_BOARD_ENABLED && showBoard && <FlightBoard onClose={() => setShowBoard(false)} isMobile={isMobile} />}

            {/* Right Status Column */}
            <div className="right-hud">
                <Dashboard
                    apiStatus={apiStatus}
                    apiStatusClass={apiStatusClass}
                    apiErrorDetail={apiErrorDetail}
                />
                <PlaneList
                    planesDict={planesDict}
                    onSelectPlane={handleSelectPlane}
                    selectedIcao24={selectedIcao24}
                    filters={filters}
                    showStats={showStats}
                    onTabChange={handleSetShowStats}
                    statsContent={
                        <StatsPanel
                            planesDict={planesDict}
                            anomalyCount={anomalyAlerts.length}
                            usageStats={usageStats}
                            embedded
                        />
                    }
                />
            </div>

            {/* [v3.0] Anomaly Alert Panel */}
            {anomalyAlerts.length > 0 && (
                <div className="anomaly-panel">
                    <div className="anomaly-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                                <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                            </svg>
                            <span>ALERTS ({anomalyAlerts.length})</span>
                        </div>
                        <button onClick={() => setAnomalyAlerts([])} className="anomaly-close">✕</button>
                    </div>
                    {anomalyAlerts.map((alert, i) => (
                        <div
                            key={`${alert.icao24}-${alert.type}`}
                            className={`anomaly-item anomaly-${alert.severity}`}
                            onClick={() => { const p = planesDict[alert.icao24]; if (p) handleSelectPlane(alert.icao24, p); }}
                        >
                            <span className="anomaly-callsign">{alert.callsign || alert.icao24}</span>
                            <span className="anomaly-msg">{alert.message}</span>
                        </div>
                    ))}
                </div>
            )}

            {selectedPlane && isMobile && !showFullSidebar && (
                <MobileSheet
                    key={selectedIcao24}
                    plane={selectedPlane}
                    icao24={selectedIcao24}
                    metadata={selectedMetadata}
                    route={selectedRoute}
                    onClose={handleDeselectPlane}
                    onExpand={() => setShowFullSidebar(true)}
                />
            )}

            {selectedPlane && ((!isMobile && showSidebar) || (isMobile && showFullSidebar)) && (
                <>
                    {/* Mobile backdrop — tap outside to close bottom drawer */}
                    {isMobile && <div className="sidebar-backdrop" onClick={() => setShowFullSidebar(false)} />}
                    <ErrorBoundary>
                        <Sidebar
                            plane={selectedPlane}
                            icao24={selectedIcao24}
                            metadata={selectedMetadata}
                            route={selectedRoute}
                            trackPoints={trackPoints}
                            onClose={isMobile ? () => setShowFullSidebar(false) : handleDeselectPlane}
                            trackMode={trackMode}
                            onToggleTrack={handleToggleTrackMode}
                        />
                    </ErrorBoundary>
                </>
            )}


            {/* Dev Panel — Ctrl+D to toggle */}
            {showDevPanel && (
                <DevPanel
                    usageStats={usageStats}
                    apiStatus={apiStatus}
                    apiStats={apiStats}
                    latency={latency}
                    planeCount={planeCount}
                />
            )}
        </div>
    );
}
