/** Reads a map position from the address or storage. Null unless Leaflet can show it. */
export function parseMapView(lat, lng, zoom) {
    if (!lat || !lng) return null;
    const view = { lat: Number(lat), lng: Number(lng), zoom: Number(zoom) || 10 };
    if (!(Math.abs(view.lat) <= 85) || !(Math.abs(view.lng) <= 360)) return null;
    view.zoom = Math.min(18, Math.max(2, view.zoom));
    return view;
}
