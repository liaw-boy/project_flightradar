import { useState, useEffect, useRef } from 'react';
import {
    getAirlineLogoUrl, getAirlineBannerUrl, getAirlineName,
    getNearestAirport, ICAO_TO_IATA, getSafeCallsignParam
} from '../utils/flightUtils';
import { logger } from '../utils/logger';
import { dataManager } from '../services/dataManager';
import { flightDetailsCache } from '../services/flightDetailsCache';

// Photo pages come from outside services
export const httpsUrl = (u) => (/^https:\/\//.test(u || '') ? u : null);

// Everything the flight detail panels show. Shared by the desktop Sidebar and
// the phone FlightSheet.
export function useFlightDetails({ plane, icao24, metadata, route }) {
    // [Phase 16] Ultimate Data Fusion Hook with Skeletons
    const [fusionData, setFusionData] = useState(null);
    const [isLoadingDetails, setIsLoadingDetails] = useState(true);

    useEffect(() => {
        // AbortController — not just a isMounted flag — so switching planes
        // actually cancels the in-flight request for the previously selected
        // one instead of leaving it to complete uselessly in the background
        // (wastes bandwidth/backend load and can still race the new fetch).
        const controller = new AbortController();
        setIsLoadingDetails(true);
        // Reset fusionData immediately so a fast reselect never shows the
        // PREVIOUS plane's route/aircraft details under the new plane's
        // header for even one frame; the icao24-match guard below (`aircraft`/
        // `rawRoute`) is the real fix for that, this is just belt-and-braces.
        setFusionData(null);

        const callsignParam = getSafeCallsignParam(plane);
        const cached = flightDetailsCache.get(icao24);
        if (!callsignParam) {
            if (cached) { setFusionData(cached); }
            setIsLoadingDetails(false);
            return () => controller.abort();
        }
        if (cached) {
            setFusionData(cached);
            setIsLoadingDetails(false);
            // Re-fetch in background to keep the cache fresh AND actually
            // update what's on screen — previously this only wrote back to
            // flightDetailsCache, so the user stayed looking at the stale
            // cached entry until they happened to reselect the plane a
            // THIRD time. Guard with the abort signal so a quick reselect
            // during this background refresh doesn't clobber the new plane.
            fetch(`/api/flight/complete-details/${icao24}/${callsignParam}`, { signal: controller.signal })
                .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }) // keep the cached entry on errors
                .then(data => {
                    flightDetailsCache.set(icao24, data);
                    if (!controller.signal.aborted) setFusionData(data);
                })
                .catch(() => {});
            return () => controller.abort();
        }

        fetch(`/api/flight/complete-details/${icao24}/${callsignParam}`, { signal: controller.signal })
            .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); }) // never cache an error body
            .then(data => {
                flightDetailsCache.set(icao24, data);
                if (!controller.signal.aborted) {
                    setFusionData(data);
                    setIsLoadingDetails(false);
                }
            })
            .catch(err => {
                if (err.name === 'AbortError') return; // expected — plane changed before this resolved
                logger.error('UI', `Fusion API error for ${icao24}: ${err.message}`);
                if (!controller.signal.aborted) setIsLoadingDetails(false);
            });
        return () => controller.abort();
    }, [icao24, plane.callsign]);

    // Guard against the one-render window where `icao24` (from the parent's
    // already-updated selection) has moved on to a new plane but `fusionData`
    // still holds the previous plane's response — e.g. between the parent
    // re-rendering with the new selection and this component's own effect
    // above resetting fusionData to null on the next tick. Without this,
    // the new plane's header/position briefly renders next to the OLD
    // plane's route/aircraft/photo. `hex` is always present on a successful
    // /api/flight/complete-details response.
    const fusionMatchesSelection = fusionData && fusionData.hex === (icao24 || '').toLowerCase();
    const safeFusionData = fusionMatchesSelection ? fusionData : null;

    const aircraft = safeFusionData?.aircraft || {};
    // Guard: if the API returned a route with status "Arrived" but the plane is currently
    // airborne, the data belongs to the PREVIOUS flight (callsign was reused).
    // Discard it and show no route info so we don't mislead the user.
    const rawRoute = safeFusionData?.route || {};
    const isStaleArrivedRoute =
        rawRoute.flightStatus === 'Arrived' && !plane.onGround;
    const routeInfo = isStaleArrivedRoute ? {} : rawRoute;

    const displayRegistration = aircraft.registration || metadata?.registration || plane.registration || '--';
    const typecode = aircraft.type || metadata?.typecode || plane.typecode || '--';

    // [v12.5] P0 Fix: Information Anemia - Priority resolve names
    const _isKnown = v => v && v !== 'Unknown' && v !== 'unknown' && v !== '--';
    // model: prefer Mictronics full model name (e.g. "Boeing 777-35E(ER)") over type code
    const aircraftModel = (_isKnown(aircraft.model) && aircraft.model) ||
                          (_isKnown(aircraft.description) && aircraft.description) ||
                          (_isKnown(plane.description) && plane.description) ||
                          [aircraft.manufacturer, aircraft.type].filter(_isKnown).join(' ') ||
                          (metadata ? [metadata.manufacturerName, metadata.model].filter(_isKnown).join(' ') : '') ||
                          '';
    // operator: prefer Mictronics operator (actual owner) over callsign-derived airline
    const operatorName = (_isKnown(aircraft.operator) && aircraft.operator) ||
                         (aircraft.airline && _isKnown(aircraft.airline) ? aircraft.airline : null) ||
                         null;

    // [2026-10-19] For airline-style callsigns (ICAO prefix + digits) the airline
    // comes from the callsign: registry "operators" are often the registered
    // owner instead (AAL127 showed "WILMINGTON TRUST CO TRUSTEE"). getAirlineName()
    // only knows ~30 airlines, so the backend airline table fills in the rest
    // (e.g. TVJ → Thai Vietjet Air). The registry operator keeps its own row.
    const lookupCallsign = (plane?.callsign || '').trim().toUpperCase();
    const isAirlineCallsign = /^[A-Z]{3}\d/.test(lookupCallsign);
    const [airlineLookup, setAirlineLookup] = useState(null); // { callsign, name|null }
    useEffect(() => {
        if (!isAirlineCallsign || getAirlineName(lookupCallsign)) return;
        const controller = new AbortController();
        fetch(`/api/airline/${encodeURIComponent(lookupCallsign)}`, { signal: controller.signal })
            .then(r => (r.ok ? r.json() : null))
            .then(d => setAirlineLookup({ callsign: lookupCallsign, name: d?.name && d.name !== 'Unknown' ? d.name : null }))
            .catch(() => {});
        return () => controller.abort();
    }, [lookupCallsign, isAirlineCallsign]);

    // ── Image Resolution: Planespotters (multiple) ──────
    const [photos, setPhotos] = useState([]);
    const [currentPhotoIdx, setCurrentPhotoIdx] = useState(0);
    const [isImageLoaded, setIsImageLoaded] = useState(false);
    const [isFetching, setIsFetching] = useState(false);
    const [prevPhotoUrl, setPrevPhotoUrl] = useState(''); // [v6.9] Backdrop mirror for zero-flicker

    // [v7.0] Fix double-fetch: use plane.registration immediately (available at open time),
    // NOT displayRegistration — that updates again when fusionData loads, causing a second
    // network round-trip and resetting isImageLoaded to false.
    const photoRegRef = useRef(null);
    useEffect(() => {
        // Only update the registration key when icao24 changes (new plane)
        photoRegRef.current = plane.registration && plane.registration !== 'N/A'
            ? plane.registration
            : null;
    }, [icao24]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        let active = true;
        setIsFetching(true);

        const reg = photoRegRef.current;
        dataManager.getPhotos(icao24, reg || undefined)
            .then(results => {
                if (!active) return;
                const formatted = (results || []).slice(0, 1).map(p => ({
                    url: p.thumbnail_large?.src || p.thumbnail?.src || p.link || null,
                    photographer: p.photographer || 'Planespotters.net',
                    link: httpsUrl(p.link),
                    lowRes: !!p.lowRes
                })).filter(h => h.url);
                setPhotos(formatted);
                setCurrentPhotoIdx(0);
                setIsImageLoaded(false);
                setIsFetching(false);
            })
            .catch(() => {
                if (active) setIsFetching(false);
            });
        return () => { active = false; };
    }, [icao24]); // [v7.0] Only re-fetch on new plane, not on displayRegistration change

    // [Photo Fix] The initial fetch above only ever has `hex` — the live tracking
    // feed's plane objects never carry a `registration` field (ADS-B state vectors
    // don't transmit it), so photoRegRef.current was always null in production and
    // the backend's registration-priority lookup (which has a meaningfully better
    // hit-rate for GA/re-registered aircraft) was never actually reachable.
    // Once the fusion API resolves a real registration, retry ONCE — but only if
    // the hex-only lookup came back empty, so already-successful photos never
    // re-fetch (no perf regression vs. the original v7.0 fix).
    const photoRetriedRef = useRef(null);
    useEffect(() => {
        if (isFetching) return;
        if (photos.length > 0) return;
        const reg = aircraft.registration;
        if (!reg || reg === 'Unknown' || reg === 'N/A') return;

        const retryKey = `${icao24}:${reg}`;
        if (photoRetriedRef.current === retryKey) return;
        photoRetriedRef.current = retryKey;

        let active = true;
        dataManager.getPhotos(icao24, reg)
            .then(results => {
                if (!active) return;
                const formatted = (results || []).slice(0, 1).map(p => ({
                    url: p.thumbnail_large?.src || p.thumbnail?.src || p.link || null,
                    photographer: p.photographer || 'Planespotters.net',
                    link: httpsUrl(p.link),
                    lowRes: !!p.lowRes
                })).filter(h => h.url);
                if (formatted.length > 0) {
                    setPhotos(formatted);
                    setCurrentPhotoIdx(0);
                    setIsImageLoaded(false);
                }
            })
            .catch(() => {});
        return () => { active = false; };
    }, [icao24, aircraft.registration, isFetching, photos.length]);

    const nextPhoto = (e) => {
        e.stopPropagation();
        setIsImageLoaded(false); // [v6.6] Reset for seamless transition
        setCurrentPhotoIdx(prev => (prev + 1) % photos.length);
    };
    const prevPhoto = (e) => {
        e.stopPropagation();
        setIsImageLoaded(false); // [v6.6] Reset for seamless transition
        setCurrentPhotoIdx(prev => (prev - 1 + photos.length) % photos.length);
    };


    // [Phase 20] Aggressive Airport Resolution (Bypassing literal "N/A" truthy trap)
    const validDepIata = (routeInfo.origin_iata && routeInfo.origin_iata !== 'N/A') ? routeInfo.origin_iata : null;
    const validArrIata = (routeInfo.destination_iata && routeInfo.destination_iata !== 'N/A') ? routeInfo.destination_iata : null;
    // When isStaleArrivedRoute, routeInfo={} but rawRoute still has valid airport codes — use as fallback
    const rawDepIata = (rawRoute.origin_iata && rawRoute.origin_iata !== 'N/A') ? rawRoute.origin_iata : null;
    const rawArrIata = (rawRoute.destination_iata && rawRoute.destination_iata !== 'N/A') ? rawRoute.destination_iata : null;
    const depCode = validDepIata || routeInfo.origin_icao || rawDepIata || rawRoute.origin_icao || plane.origin || route?.departureAirport;
    const arrCode = validArrIata || routeInfo.destination_icao || rawArrIata || rawRoute.destination_icao || plane.destination || route?.arrivalAirport;

    // Airport Resolution for UI distance/times
    const [depInfo, setDepInfo] = useState(null);
    const [arrInfo, setArrInfo] = useState(null);

    useEffect(() => {
        if (depCode && depCode !== 'N/A') dataManager.getAirport(depCode).then(setDepInfo);
        else setDepInfo(null);
    }, [depCode]);

    useEffect(() => {
        if (arrCode && arrCode !== 'N/A') dataManager.getAirport(arrCode).then(setArrInfo);
        else setArrInfo(null);
    }, [arrCode]);

    // [Phase 16] Prioritize OSINT Dictionary Names over fallback data
    const depName = routeInfo.origin_name || rawRoute.origin_name || rawRoute.origin_city || (depInfo ? (depInfo.city || depInfo.name) : (depCode || '---'));
    const arrName = routeInfo.destination_name || rawRoute.destination_name || rawRoute.destination_city || (arrInfo ? (arrInfo.city || arrInfo.name) : (arrCode || '---'));

    // Fallback display code if available
    const displayDepCode = depInfo?.iata || validDepIata || routeInfo.origin_iata || depCode || 'N/A';
    const displayArrCode = arrInfo?.iata || validArrIata || routeInfo.destination_iata || arrCode || 'N/A';

    const depCity = routeInfo.origin_city || (depInfo?.city || '');
    const arrCity = routeInfo.destination_city || (arrInfo?.city || '');

    // Derive IATA flight number locally from ICAO_TO_IATA map (deterministic, no flicker)
    const icaoCallsign = plane.callsign || plane.icao24?.toUpperCase() || '---';
    const icaoPrefix   = icaoCallsign.replace(/\d.*$/, '').toUpperCase();
    const iataPrefix   = ICAO_TO_IATA[icaoPrefix];
    const flightNum    = icaoCallsign.replace(/^[A-Z]+/, '');
    const iataFlight   = iataPrefix ? `${iataPrefix}${flightNum}` : null;

    const logoUrl = getAirlineLogoUrl(plane.callsign);
    const bannerUrl = getAirlineBannerUrl(plane.callsign);
    const nowUnix = Math.floor(Date.now() / 1000);
    const dataAge = Math.max(0, nowUnix - (plane.lastContact || nowUnix));
    const contactTime = new Date((plane.lastContact || nowUnix) * 1000).toLocaleTimeString();
    const fr24Url = `https://www.flightradar24.com/${plane.callsign}`;
    // operatorName (defined above) is the real, backend-enriched airline —
    // sourced from Mictronics/adsbdb operator data, populated for ~21% of
    // live traffic today (limited by upstream registry coverage, not a bug).
    // getAirlineName() is a client-side fallback: a ~30-entry hardcoded
    // callsign-prefix table. The "Airline" field was reading ONLY the weak
    // fallback and never checking operatorName at all, so it stayed blank
    // for every aircraft not in that 30-airline table even when the richer
    // operator data was sitting right there, already computed, unused.
    const lookupDone = airlineLookup?.callsign === lookupCallsign;
    const callsignAirline = isAirlineCallsign
        ? (getAirlineName(lookupCallsign) || (lookupDone ? airlineLookup.name : null))
        : null;
    // While the lookup is in flight, show nothing rather than flashing the registry owner.
    const airlineName = callsignAirline ||
        (isAirlineCallsign && !getAirlineName(lookupCallsign) && !lookupDone ? '' : (operatorName || getAirlineName(plane.callsign) || ''));
    const nearestAirport = (typeof plane.lat === 'number' && typeof plane.lng === 'number')
        ? getNearestAirport(plane.lat, plane.lng)
        : null;
    const posSourceMap = { 0: 'ADS-B', 1: 'ASTERIX', 2: 'MLAT', 3: 'FLARM' };

    return {
        safeFusionData, isLoadingDetails, isFetching, photos, currentPhotoIdx, setCurrentPhotoIdx,
        isImageLoaded, setIsImageLoaded, prevPhotoUrl, setPrevPhotoUrl, nextPhoto, prevPhoto,
        routeInfo, displayRegistration, typecode, aircraftModel, operatorName, airlineName,
        depInfo, arrInfo, depName, arrName, depCity, arrCity, depCode, arrCode, displayDepCode, displayArrCode,
        iataFlight, icaoCallsign, logoUrl, bannerUrl, dataAge, contactTime, fr24Url, nearestAirport, posSourceMap,
    };
}
