'use strict';
// [2026-10-19] The site covers Taiwan + Japan airspace only (no more global
// baseline). Two pieces:
//   QUERY_CIRCLES — what we ask upstream for. adsb.fi's /v3/lat/lon/dist caps
//     the radius at 250 NM, so six overlapping circles cover Taiwan (incl.
//     Kinmen/Matsu), the Ryukyus and Japan from Kyushu to Hokkaido.
//   inCoverage() — what we keep. The circles spill into Korea, China and
//     Russia; this rough polygon trims those off. It is an approximation of
//     the Taipei/Fukuoka FIRs' landward edges, not the legal boundary.

const QUERY_RADIUS_NM = 250;
const QUERY_CIRCLES = [
    { name: 'taiwan',   lat: 23.8, lon: 120.8 },
    { name: 'ryukyu',   lat: 26.8, lon: 127.5 },
    { name: 'kyushu',   lat: 32.5, lon: 130.5 },
    { name: 'kansai',   lat: 35.0, lon: 136.0 },
    { name: 'kanto',    lat: 37.0, lon: 140.5 },
    { name: 'hokkaido', lat: 43.0, lon: 142.5 },
];

// [lat, lon] vertices, clockwise from the SW corner west of Taiwan.
const COVERAGE_POLYGON = [
    [21.0, 117.8], [26.8, 117.8], [28.0, 121.5], [29.0, 124.0],  // Taiwan Strait / East China Sea
    [30.5, 125.5], [32.0, 127.5], [33.6, 128.8], [34.2, 129.0],  // west of Jeju → Korea Strait
    [34.8, 129.6], [36.0, 131.0], [38.0, 132.5], [40.0, 134.0],  // Sea of Japan, off the Korean coast
    [44.0, 138.5], [45.8, 141.0], [45.6, 142.5], [44.0, 145.5],  // off Primorye, south of Sakhalin, Kurils
    [43.2, 146.0], [42.0, 149.0], [24.0, 149.0], [21.0, 123.5],  // Pacific side back to SE of Taiwan
];

function inCoverage(lat, lon) {
    if (typeof lat !== 'number' || typeof lon !== 'number') return false;
    let inside = false;
    for (let i = 0, j = COVERAGE_POLYGON.length - 1; i < COVERAGE_POLYGON.length; j = i++) {
        const [yi, xi] = COVERAGE_POLYGON[i];
        const [yj, xj] = COVERAGE_POLYGON[j];
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

module.exports = { QUERY_CIRCLES, QUERY_RADIUS_NM, COVERAGE_POLYGON, inCoverage };
