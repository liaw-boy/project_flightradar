import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pickDetent } from '../../utils/sheetSnap';
import { isSidewaysPhone, prefersReducedMotion, useSidewaysPhone } from '../../hooks/useCompactLayout';

const SETTLE_MS = 280; // matches .m-sheet in mobile.css
const DRAG_START_PX = 6;

/**
 * A panel that slides up over the map. The finger can take it over at any
 * moment, including while it is still moving.
 * With `peekable`, it first rests showing only its header.
 * `openCount` rises with every request to open, so one made while closing brings it back.
 */
export default function BottomSheet({ label, expandLabel, collapseLabel, header, children, onClose, openCount, peekable = false, className = '' }) {
    const sheetRef = useRef(null);
    const headerRef = useRef(null);
    const bodyRef = useRef(null);
    const dragRef = useRef(null);
    const draggedRef = useRef(false);
    const closeTimerRef = useRef(null);
    const closingRef = useRef(false);
    const peekRef = useRef(0);
    const [detent, setDetent] = useState(peekable ? 'peek' : 'full');
    const detentRef = useRef(detent);
    const sideways = useSidewaysPhone();

    const offsetOf = useCallback((name) => {
        const height = sheetRef.current.offsetHeight;
        return name === 'full' ? 0 : name === 'peek' ? height - peekRef.current : height;
    }, []);

    const settle = useCallback((name) => {
        const sheet = sheetRef.current;
        sheet.style.transition = '';
        sheet.style.transform = `translateY(${offsetOf(name)}px)`;
        clearTimeout(closeTimerRef.current);
        closingRef.current = name === 'closed';
        if (name === 'closed') {
            closeTimerRef.current = setTimeout(onClose, prefersReducedMotion() || isSidewaysPhone() ? 0 : SETTLE_MS);
            return;
        }
        detentRef.current = name;
        setDetent(name);
        if (name === 'peek') bodyRef.current.scrollTop = 0;
    }, [offsetOf, onClose]);

    // Slide in from below on first show; stay put when the header changes height.
    useLayoutEffect(() => {
        const sheet = sheetRef.current;
        const measure = () => {
            if (!peekable) return;
            const inset = parseFloat(getComputedStyle(sheet).getPropertyValue('padding-bottom')) || 0;
            peekRef.current = headerRef.current.offsetHeight + inset;
            document.documentElement.style.setProperty('--sheet-peek', `${peekRef.current}px`);
        };
        measure();
        sheet.style.transition = 'none';
        sheet.style.transform = `translateY(${sheet.offsetHeight}px)`;
        sheet.getBoundingClientRect(); // commit the start position before animating
        settle(detentRef.current);

        const observer = new ResizeObserver(() => {
            measure();
            if (!dragRef.current && !closingRef.current) sheet.style.transform = `translateY(${offsetOf(detentRef.current)}px)`;
        });
        observer.observe(headerRef.current);
        observer.observe(sheet);
        return () => {
            observer.disconnect();
            if (peekable) document.documentElement.style.removeProperty('--sheet-peek');
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => clearTimeout(closeTimerRef.current), []);

    useEffect(() => {
        if (!closingRef.current) return;
        settle(detentRef.current);
        sheetRef.current.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openCount]);

    // Fully open, it covers the screen, so what lies behind must not take focus.
    // Declared before the focus effect: on closing, focus can only return to what is no longer inert.
    const coversAll = peekable && detent === 'full' && !sideways;
    useEffect(() => {
        if (!coversAll) return undefined;
        const behind = [...sheetRef.current.parentElement.children].filter((el) => el !== sheetRef.current && !el.inert);
        behind.forEach((el) => { el.inert = true; });
        return () => behind.forEach((el) => { el.inert = false; });
    }, [coversAll]);

    // Keyboard and screen readers: start in the sheet, go back to where they were.
    useEffect(() => {
        const sheet = sheetRef.current;
        const before = document.activeElement;
        sheet.focus({ preventScroll: true });
        return () => {
            if (document.activeElement !== document.body && !sheet.contains(document.activeElement)) return;
            const back = before?.isConnected && before !== document.body ? before : document.querySelector('.m-tabs [aria-current]');
            back?.focus({ preventScroll: true });
        };
    }, []);

    const onPointerDown = (e) => {
        if (isSidewaysPhone() || !e.isPrimary || e.button !== 0) return;
        const sheet = sheetRef.current;
        const y = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m42;
        clearTimeout(closeTimerRef.current);
        sheet.style.transition = 'none';
        sheet.style.transform = `translateY(${y}px)`;
        draggedRef.current = false;
        dragRef.current = { id: e.pointerId, startPointer: e.clientY, startY: y, y, velocity: 0, time: e.timeStamp };
    };

    const onPointerMove = (e) => {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.id) return;
        const travel = e.clientY - drag.startPointer;
        if (!draggedRef.current) {
            if (Math.abs(travel) < DRAG_START_PX) return;
            draggedRef.current = true;
            headerRef.current.setPointerCapture(e.pointerId);
        }
        const wanted = drag.startY + travel;
        const y = wanted < 0 ? wanted / 5 : wanted;
        const elapsed = e.timeStamp - drag.time;
        if (elapsed > 0) drag.velocity = (y - drag.y) / elapsed;
        drag.y = y;
        drag.time = e.timeStamp;
        sheetRef.current.style.transform = `translateY(${y}px)`;
    };

    const onPointerEnd = (e) => {
        const drag = dragRef.current;
        if (!drag || e.pointerId !== drag.id) return;
        dragRef.current = null;
        setTimeout(() => { draggedRef.current = false; }); // after the click this release may cause
        if (!draggedRef.current) { settle(detentRef.current); return; }
        const held = e.timeStamp - drag.time > 80; // finger stopped before letting go
        settle(pickDetent({
            y: drag.y,
            velocity: held ? 0 : drag.velocity,
            height: sheetRef.current.offsetHeight,
            peek: peekable ? peekRef.current : 0,
        }));
    };

    const toggle = () => { if (peekable && !sideways) settle(detentRef.current === 'peek' ? 'full' : 'peek'); };

    return (
        <section ref={sheetRef} className={`m-sheet ${className}`} aria-label={label} tabIndex={-1}>
            <div
                ref={headerRef}
                className="m-sheet-header"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onClickCapture={(e) => { if (draggedRef.current) { e.stopPropagation(); e.preventDefault(); draggedRef.current = false; } }}
            >
                {peekable
                    ? <button type="button" className="m-grabber" onClick={toggle} aria-expanded={detent === 'full' || sideways} aria-label={detent === 'full' ? collapseLabel : expandLabel} />
                    : <div className="m-grabber" aria-hidden="true" />}
                {header({ close: () => settle('closed'), toggle })}
            </div>
            <div ref={bodyRef} className="m-sheet-body" inert={detent === 'peek' && !sideways}>{children}</div>
        </section>
    );
}
