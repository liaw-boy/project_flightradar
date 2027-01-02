import React, { useState, useRef, useCallback, useEffect } from 'react';
import { Search, X } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { getIataFlightNumber } from '../utils/flightUtils';
import './SearchBar.css';

export default function SearchBar({ planesDict, onSelectPlane }) {
    const [query, setQuery] = useState('');
    const [results, setResults] = useState([]);
    const [activeIdx, setActiveIdx] = useState(-1);
    const [noMatch, setNoMatch] = useState(false);
    const { t } = useI18n();
    const inputRef = useRef(null);
    const typedRef = useRef(false); // typed, nothing chosen yet

    const doSearch = useCallback((value) => {
        const q = value.toUpperCase().trim();
        setNoMatch(false);
        if (q.length < 2) { setResults([]); return; }

        const matches = [];
        for (const id in planesDict) {
            const plane = planesDict[id];
            if (
                (plane.callsign && plane.callsign.includes(q)) ||
                getIataFlightNumber(plane.callsign)?.includes(q) ||
                id.toUpperCase().includes(q) ||
                (plane.registration && plane.registration.toUpperCase().includes(q)) ||
                (plane.aircraftType && plane.aircraftType.toUpperCase().includes(q))
            ) {
                matches.push({ id, plane });
                if (matches.length >= 8) break;
            }
        }
        setResults(matches);
        setNoMatch(matches.length === 0 && Object.keys(planesDict).length > 0);
        setActiveIdx(-1);
    }, [planesDict]);

    // At first only the aircraft in view are known, the rest follow within 15 s: fill in late matches
    useEffect(() => {
        if (typedRef.current && results.length === 0 && document.hasFocus() && document.activeElement === inputRef.current) doSearch(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [planesDict]);

    const handleChange = (e) => {
        const value = e.target.value;
        typedRef.current = value.trim().length >= 2;
        setQuery(value);
        doSearch(value);
    };

    const handleSelect = (id, plane) => {
        typedRef.current = false;
        onSelectPlane(id, plane);
        setQuery(plane.callsign || id);
        setResults([]);
        inputRef.current?.blur(); // puts the phone keyboard away
    };

    const handleKeyDown = (e) => {
        if (e.key === 'ArrowDown') {
            setActiveIdx(i => Math.min(i + 1, results.length - 1));
        } else if (e.key === 'ArrowUp') {
            setActiveIdx(i => Math.max(i - 1, 0));
        } else if (e.key === 'Enter') {
            if (activeIdx >= 0 && results[activeIdx]) {
                handleSelect(results[activeIdx].id, results[activeIdx].plane);
            } else if (results.length > 0) {
                handleSelect(results[0].id, results[0].plane);
            }
        } else if (e.key === 'Escape') {
            e.stopPropagation(); // leaves the open flight alone
            setResults([]);
            inputRef.current?.blur();
        }
    };

    const handleBlur = () => {
        // Delay to allow click on dropdown to fire first
        setTimeout(() => { setResults([]); setNoMatch(false); }, 150);
    };

    const handleClear = () => {
        typedRef.current = false;
        setNoMatch(false);
        setQuery('');
        setResults([]);
        inputRef.current?.focus();
    };

    return (
        <div className="search-container" style={{ position: 'relative' }}>
            <Search
                size={16}
                style={{
                    position: 'absolute',
                    left: '16px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--color-text-dim)',
                    pointerEvents: 'none',
                    zIndex: 2
                }}
            />
            <input
                ref={inputRef}
                type="text"
                aria-label={t('searchPlaceholder')}
                className="search-box"
                placeholder={t('searchPlaceholder')}
                value={query}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onFocus={() => { if (typedRef.current) doSearch(query); }}
                onBlur={handleBlur}
                autoComplete="off"
                style={{ paddingLeft: '40px', paddingRight: query ? '36px' : '18px' }}
            />
            {query && (
                <button
                    className="search-clear-btn"
                    onMouseDown={(e) => { e.preventDefault(); handleClear(); }}
                    tabIndex={-1}
                    aria-label={t('clearSearch')}
                >
                    <X size={13} />
                </button>
            )}
            {noMatch && <p className="search-dropdown search-none" role="status">{t('searchNone')}</p>}
            {results.length > 0 && (
                <div className="search-dropdown">
                    {results.map(({ id, plane }, idx) => (
                        <div
                            key={id}
                            className={`search-result-item ${idx === activeIdx ? 'active' : ''}`}
                            onMouseDown={(e) => { e.preventDefault(); handleSelect(id, plane); }}
                        >
                            <span className="sr-callsign">{plane.callsign || id.toUpperCase()}</span>
                            <span className="sr-meta">
                                {plane.aircraftType && plane.aircraftType !== 'Unknown' && <span className="sr-type">{plane.aircraftType}</span>}
                                {plane.registration && plane.registration !== 'N/A' && plane.registration !== 'Unknown' && <span className="sr-reg">{plane.registration}</span>}
                                {plane.onGround
                                    ? <span className="sr-ground">{t('mOnGround')}</span>
                                    // altitude is already feet (alt_baro) — same unit-label bug
                                    // pattern fixed earlier in HoverCard/MapView/PlaneList.
                                    : <span className="sr-alt">{plane.altitude ? `${(Math.round(plane.altitude / 100) * 100).toLocaleString()} ft` : ''}</span>
                                }
                            </span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
