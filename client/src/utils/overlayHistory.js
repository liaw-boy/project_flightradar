// A flight (?icao=) or a phone panel (?panel=) is one layer over the map.
// Opening adds one history entry, switching replaces it, closing goes back,
// so Back always closes the layer and then leaves the site.
const key = (o) => (o?.icao ? `icao:${o.icao}` : o?.panel ? `panel:${o.panel}` : null);

export function readOverlay(search) {
    const params = new URLSearchParams(search);
    const icao = params.get('icao')?.toLowerCase();
    const panel = params.get('panel');
    return { icao: /^~?[0-9a-f]{6}$/.test(icao) ? icao : null, panel: ['list', 'settings'].includes(panel) ? panel : null };
}

/** @returns {'none'|'push'|'replace'|'back'} */
export function overlayAction(current, next, openedHere) {
    const from = key(current);
    const to = key(next);
    if (from === to) return 'none';
    if (!from) return 'push';
    if (to) return 'replace';
    return openedHere ? 'back' : 'replace';
}

let goingBack = false;

export function navigateOverlay(next) {
    const action = overlayAction(readOverlay(window.location.search), next, window.history.state?.openedHere);
    if (action === 'none') return;
    if (action === 'back') {
        if (goingBack) return; // the address updates late; a second back would leave the page
        goingBack = true;
        window.addEventListener('popstate', () => { goingBack = false; }, { once: true });
        window.history.back();
        return;
    }
    const url = new URL(window.location);
    url.searchParams.delete('icao');
    url.searchParams.delete('panel');
    if (next?.icao) url.searchParams.set('icao', next.icao);
    else if (next?.panel) url.searchParams.set('panel', next.panel);
    if (action === 'push') window.history.pushState({ openedHere: true }, '', url);
    else window.history.replaceState(window.history.state, '', url);
}
