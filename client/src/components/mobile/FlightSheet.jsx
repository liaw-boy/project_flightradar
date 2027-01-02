import React, { useEffect, useMemo, useState } from 'react';
import { X, Share2, Check, LocateFixed, ArrowUp, ArrowDown, Plane as PlaneIcon } from 'lucide-react';
import { useI18n } from '../../hooks/useI18n';
import { useFlightDetails } from '../../hooks/useFlightDetails';
import { haversineKm } from '../SidebarFlightInfo';
import { isPlausiblyOnRoute } from '../../utils/routeCheck';
import { getLiveries } from '../../services/liveryList';
import BottomSheet from './BottomSheet';

const known = (v) => (v && !['N/A', '--', '---', 'Unknown', 'unknown'].includes(v) ? v : null);
const clock = (v) => {
    const d = new Date(v);
    return v && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null;
};

function Row({ label, children }) {
    return children ? <div className="m-row"><dt>{label}</dt><dd>{children}</dd></div> : null;
}

export default function FlightSheet({ plane, icao24, metadata, route, outOfView, trackMode, onToggleTrack, onClose, openCount }) {
    const { t, lang } = useI18n();
    const d = useFlightDetails({ plane, icao24, metadata, route });
    const [liveries, setLiveries] = useState(null);
    const [copied, setCopied] = useState(false);

    useEffect(() => { getLiveries().then(setLiveries); }, []);
    useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 2000);
        return () => clearTimeout(timer);
    }, [copied]);

    const flightNumber = d.iataFlight || d.icaoCallsign;
    const livery = liveries?.get(icao24);
    const photo = d.photos[0];

    const place = (code, info, city) => (info?.icao && t('airportName', info.icao)) || city || info?.city || info?.name || '';
    const dep = { code: known(d.displayDepCode), name: place(d.depCode, d.depInfo, d.depCity) };
    const arr = { code: known(d.displayArrCode), name: place(d.arrCode, d.arrInfo, d.arrCity) };
    const trip = useMemo(() => {
        if (!d.depInfo?.lat || !d.arrInfo?.lat || !plane.lat) return null;
        const done = haversineKm(d.depInfo.lat, d.depInfo.lng, plane.lat, plane.lng);
        const left = haversineKm(plane.lat, plane.lng, d.arrInfo.lat, d.arrInfo.lng);
        const total = haversineKm(d.depInfo.lat, d.depInfo.lng, d.arrInfo.lat, d.arrInfo.lng);
        return { plausible: isPlausiblyOnRoute(done, left, total), percent: Math.round((100 * done) / (done + left || 1)), left: Math.round(left) };
    }, [d.depInfo, d.arrInfo, plane.lat, plane.lng]);

    const hasRoute = dep.code && arr.code && trip?.plausible !== false;

    const altitude = plane.onGround ? t('mOnGround') : plane.altitude != null ? `${Math.round(plane.altitude).toLocaleString()} ft` : '–';
    const speed = plane.velocity != null ? `${Math.round(plane.velocity * 3.6).toLocaleString()} km/h` : '–';
    const climb = plane.onGround || !plane.vRate || Math.abs(plane.vRate) < 1.5 ? 0 : plane.vRate;
    const airlineAndType = [d.airlineName, known(d.typecode)].filter(Boolean);

    const share = async () => {
        const url = `${window.location.origin}/?icao=${icao24}`;
        try {
            if (navigator.share) { await navigator.share({ title: flightNumber, url }); return; }
            await navigator.clipboard.writeText(url);
            setCopied(true);
        } catch (e) {
            if (e.name !== 'AbortError') window.prompt(t('mCopyLink'), url);
        }
    };

    return (
        <BottomSheet
            peekable
            className="m-flight"
            label={`${t('mFlight')} ${flightNumber}`}
            expandLabel={t('mExpand')}
            collapseLabel={t('mCollapse')}
            onClose={onClose}
            openCount={openCount}
            header={({ close, toggle }) => (
                <>
                    <div className="m-flight-head">
                        <div className="m-flight-id">
                            <h2>{flightNumber}</h2>
                            <p>{airlineAndType.map((text) => <span key={text}>{text}</span>)}</p>
                        </div>
                        <button type="button" className="m-icon-btn" aria-pressed={trackMode} aria-label={trackMode ? t('trackOff') : t('trackOn')} onClick={onToggleTrack}><LocateFixed size={21} /></button>
                        <button type="button" className="m-icon-btn" aria-label={t('mShare')} onClick={share}>{copied ? <Check size={21} /> : <Share2 size={21} />}</button>
                        <button type="button" className="m-icon-btn" aria-label={t('mClose')} onClick={close}><X size={22} /></button>
                    </div>
                    {plane.isEmergency && <p className="m-alert" role="alert">{t('mEmergency')} {plane.squawk || ''}</p>}
                    {outOfView && <p className="m-note">{t('mOutOfView')}</p>}
                    <div className="m-summary" onClick={toggle}>
                        <div className="m-route">
                            {hasRoute ? (
                                <>
                                    <div><strong>{dep.code}</strong><span>{dep.name}</span></div>
                                    <div className="m-progress" aria-hidden="true">
                                        <i style={{ width: `${trip?.percent ?? 0}%` }} />
                                        <PlaneIcon size={20} style={{ left: `${trip?.percent ?? 50}%` }} />
                                    </div>
                                    <div className="m-arr"><strong>{arr.code}</strong><span>{arr.name}</span></div>
                                </>
                            ) : <p className="m-route-empty">{d.isLoadingDetails ? t('mRouteLoading') : t('mRouteUnknown')}</p>}
                        </div>
                        <dl className="m-now">
                            <div><dt>{t('mAltitude')}</dt><dd>{altitude}{climb !== 0 && (climb > 0 ? <ArrowUp size={16} aria-label={t('mClimbing')} /> : <ArrowDown size={16} aria-label={t('mDescending')} />)}</dd></div>
                            <div><dt>{t('mSpeed')}</dt><dd>{speed}</dd></div>
                            {trip && hasRoute && <div><dt>{t('mRemaining')}</dt><dd>{trip.left.toLocaleString()} km</dd></div>}
                        </dl>
                    </div>
                </>
            )}
        >
            {livery && <p className="m-livery"><strong>{livery}</strong><a href="/page-liveries.html">{t('mAllLiveries')}</a></p>}

            {photo?.url && (
                <figure className="m-photo">
                    <img src={photo.url} alt={`${d.aircraftModel || d.typecode} ${known(d.displayRegistration) || ''}`} />
                    <figcaption>{photo.link
                        ? <a href={photo.link} target="_blank" rel="noopener noreferrer">{t('mPhotoBy')} {photo.photographer}</a>
                        : <>{t('mPhotoBy')} {photo.photographer}</>}</figcaption>
                </figure>
            )}

            {trip?.plausible !== false && (d.routeInfo.departure_scheduled || d.routeInfo.arrival_scheduled) && (
                <dl className="m-rows">
                    <Row label={t('mDeparts')}>{clock(d.routeInfo.departure_actual || d.routeInfo.departure_estimated || d.routeInfo.departure_scheduled)}</Row>
                    <Row label={t('mArrives')}>{clock(d.routeInfo.arrival_estimated || d.routeInfo.arrival_scheduled)}</Row>
                </dl>
            )}

            <h3>{t('mAircraft')}</h3>
            <dl className="m-rows">
                <Row label={t('type')}>{known(d.aircraftModel) || known(d.typecode)}</Row>
                <Row label={t('registration')}>{known(d.displayRegistration)}</Row>
                <Row label={t('mOperator')}>{d.operatorName !== d.airlineName ? known(d.operatorName) : null}</Row>
                <Row label={t('country')}>{known(plane.country)}</Row>
            </dl>

            <h3>{t('mFlightData')}</h3>
            <dl className="m-rows">
                <Row label={t('mAltitude')}>{!plane.onGround && plane.altitude != null ? `${altitude}${lang === 'cn' ? '，' : ', '}${Math.round(plane.altitude * 0.3048).toLocaleString()} m` : altitude}</Row>
                <Row label={t('vertRate')}>{climb ? `${climb > 0 ? '+' : '−'}${Math.abs(Math.round(climb * 196.85)).toLocaleString()} ft/min` : null}</Row>
                <Row label={t('heading')}>{plane.heading != null ? `${Math.round(plane.heading)}°` : null}</Row>
                <Row label={t('squawk')}>{known(plane.squawk)}</Row>
                <Row label={t('callsign')}>{d.iataFlight ? d.icaoCallsign : null}</Row>
                <Row label={t('mUpdated')}>{d.contactTime}</Row>
            </dl>

            <a className="m-link-btn" href={`https://www.flightradar24.com/${encodeURIComponent((plane.callsign || '').trim())}`} target="_blank" rel="noopener noreferrer">{t('trackOnFR24')}</a>
        </BottomSheet>
    );
}
