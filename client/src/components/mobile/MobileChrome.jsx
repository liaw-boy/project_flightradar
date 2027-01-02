import React, { useEffect, useMemo, useState } from 'react';
import { Map as MapIcon, Plane, Brush, SlidersHorizontal, X } from 'lucide-react';
import { useI18n } from '../../hooks/useI18n';
import { getAirlineName, getIataFlightNumber } from '../../utils/flightUtils';
import { getLiveries } from '../../services/liveryList';
import { MAP_LAYERS } from '../FilterPanel';
import SearchBar from '../SearchBar';
import BottomSheet from './BottomSheet';

const LIST_LIMIT = 100;
// The same spot on every basemap, so the swatches can be compared.
const swatchUrl = (layer) => layer.url.replace('{s}', 'a').replace('{z}', '9').replace('{x}', '428').replace('{y}', '219');

function SheetTitle({ title, note, onClose }) {
    const { t } = useI18n();
    return (
        <div className="m-title">
            <h2>{title}</h2>
            {note && <span>{note}</span>}
            <button type="button" className="m-icon-btn" aria-label={t('mClose')} onClick={onClose}><X size={22} /></button>
        </div>
    );
}

function ListSheet({ planesDict, showGround, getBounds, onSelectPlane, onClose, openCount }) {
    const { t } = useI18n();
    const [liveries, setLiveries] = useState(null);
    useEffect(() => { getLiveries().then(setLiveries); }, []);

    // By flight number: an order that does not shuffle while planes climb and turn.
    const planes = useMemo(() => {
        const bounds = getBounds();
        return Object.values(planesDict)
            .filter((p) => p.lat != null && (showGround || !p.onGround) && (!bounds || bounds.contains([p.lat, p.lng])))
            .sort((a, b) => (a.callsign || a.icao24).localeCompare(b.callsign || b.icao24));
    }, [planesDict, showGround, getBounds]);

    return (
        <BottomSheet
            className="m-panel"
            label={t('mPlanes')}
            onClose={onClose}
            openCount={openCount}
            header={({ close }) => <SheetTitle title={t('mPlanesInView')} note={planes.length || null} onClose={close} />}
        >
            {planes.length === 0 && <p className="m-empty">{t('mNoPlanes')}</p>}
            <ul className="m-list">
                {planes.slice(0, LIST_LIMIT).map((p) => {
                    const callsign = (p.callsign || '').trim();
                    const type = p.typecode && p.typecode !== 'Unknown' ? p.typecode : null;
                    const livery = liveries?.get(p.icao24);
                    return (
                        <li key={p.icao24}>
                            <button type="button" onClick={() => onSelectPlane(p.icao24, p)}>
                                <span className="m-list-id">
                                    <strong>{getIataFlightNumber(callsign) || callsign || p.icao24.toUpperCase()}</strong>
                                    <small>{[getAirlineName(callsign), type].filter(Boolean).join('　')}</small>
                                </span>
                                {p.isEmergency && <em className="m-tag m-tag-alert">{t('mEmergency')}</em>}
                                {livery && <em className="m-tag">{livery}</em>}
                                <span className="m-list-alt">{p.onGround ? t('mOnGround') : p.altitude != null ? `${Math.round(p.altitude).toLocaleString()} ft` : ''}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {planes.length > LIST_LIMIT && <p className="m-empty">{t('mListLimited')}</p>}
        </BottomSheet>
    );
}

function Segmented({ label, value, options, onChange }) {
    return (
        <div className="m-setting">
            <span>{label}</span>
            <div className="m-segmented" role="group" aria-label={label}>
                {options.map(([id, text]) => (
                    <button key={id} type="button" aria-pressed={value === id} onClick={() => { if (value !== id) onChange(id); }}>{text}</button>
                ))}
            </div>
        </div>
    );
}

function SettingsSheet({ filters, onFilterChange, mapLayer, onMapLayerChange, theme, onToggleTheme, onClose, openCount }) {
    const { t, lang, toggleLang } = useI18n();
    return (
        <BottomSheet
            className="m-panel"
            label={t('mSettings')}
            onClose={onClose}
            openCount={openCount}
            header={({ close }) => <SheetTitle title={t('mSettings')} onClose={close} />}
        >
            <h3>{t('mBasemap')}</h3>
            <div className="m-layers">
                {MAP_LAYERS.map((layer) => (
                    <button key={layer.id} type="button" aria-pressed={mapLayer === layer.id} onClick={() => onMapLayerChange(layer.id)}>
                        <img src={swatchUrl(layer)} alt="" loading="lazy" />
                        {t(`mLayer_${layer.id}`)}
                    </button>
                ))}
            </div>
            <h3>{t('mOnMap')}</h3>
            {[['showAirports', 'mShowAirports'], ['showGround', 'mShowGround']].map(([key, text]) => (
                <label className="m-setting" key={key}>
                    <span>{t(text)}</span>
                    <input type="checkbox" role="switch" checked={filters[key]} onChange={(e) => onFilterChange(key, e.target.checked)} />
                </label>
            ))}
            <h3>{t('mDisplay')}</h3>
            <Segmented label={t('mTheme')} value={theme} options={[['light', t('mLayer_light')], ['dark', t('mLayer_dark')]]} onChange={onToggleTheme} />
            <Segmented label={t('mLanguage')} value={lang} options={[['cn', '中文'], ['en', 'English']]} onChange={toggleLang} />
        </BottomSheet>
    );
}

export default function MobileChrome({ panel, covered, onOpenPanel, planesDict, getBounds, onSelectPlane, sseStale, openCount, ...settings }) {
    const { t } = useI18n();
    const [dataStale, setDataStale] = useState(false);
    useEffect(() => {
        fetch('/api/data-freshness').then((r) => r.json()).then((d) => setDataStale(!!d.anyStale)).catch(() => {});
    }, []);

    const close = () => onOpenPanel(null);
    const tab = (id, Icon, text) => (
        <button type="button" aria-current={panel === id ? 'page' : undefined} onClick={() => onOpenPanel(id)}><Icon size={22} aria-hidden="true" />{text}</button>
    );

    return (
        <>
            <div className="m-search">
                <SearchBar planesDict={planesDict} onSelectPlane={onSelectPlane} />
                {(sseStale || dataStale) && <p className="m-status" role="status">{sseStale ? t('mLiveLost') : t('mDataStale')}</p>}
            </div>
            {panel === 'list' && <ListSheet planesDict={planesDict} showGround={settings.filters.showGround} getBounds={getBounds} onSelectPlane={onSelectPlane} onClose={close} openCount={openCount} />}
            {panel === 'settings' && <SettingsSheet {...settings} onClose={close} openCount={openCount} />}
            <nav className="m-tabs" inert={covered} aria-label={t('mMenu')}>
                {tab(null, MapIcon, t('mMap'))}
                {tab('list', Plane, t('mPlanes'))}
                <a href="/page-liveries.html"><Brush size={22} aria-hidden="true" />{t('navLiveries')}</a>
                {tab('settings', SlidersHorizontal, t('mSettings'))}
            </nav>
        </>
    );
}
