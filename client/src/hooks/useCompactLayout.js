import { useEffect, useState } from 'react';

// The one phone/desktop switch. Sideways phones are wider than 768px, so they
// are recognised by height. CSS reads the same answer from <html data-layout>.
const query = window.matchMedia('(max-width: 768px), (max-height: 500px) and (pointer: coarse)');
const publish = () => { document.documentElement.dataset.layout = query.matches ? 'compact' : 'wide'; };
publish();
query.addEventListener('change', publish);

export const isCompactLayout = () => query.matches;

function useMatches(media) {
    const [matches, setMatches] = useState(media.matches);
    useEffect(() => {
        const update = () => setMatches(media.matches);
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, [media]);
    return matches;
}

export const useCompactLayout = () => useMatches(query);

const sideways = window.matchMedia('(orientation: landscape) and (max-height: 500px)');
export const isSidewaysPhone = () => query.matches && sideways.matches;
export const useSidewaysPhone = () => useMatches(sideways);

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Screen edges covered while a flight is selected, in px.
export function getMapInsets() {
    // Flight details on the left, the list on the right unless App.css hides it
    const sidebar = Math.min(515, Math.max(375, window.innerWidth * 0.26)) + 20; // --sidebar-w in index.css
    if (!query.matches) return { top: 64, right: window.innerWidth > 1180 ? 340 : 0, bottom: 0, left: sidebar };
    if (sideways.matches) {
        const notch = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--m-safe-left')) || 0;
        return { top: 0, right: 0, bottom: 0, left: 360 + notch }; // .m-sheet in mobile.css
    }
    const peek = parseFloat(document.documentElement.style.getPropertyValue('--sheet-peek')) || 0;
    return { top: 72, right: 0, bottom: peek, left: 0 };
}
