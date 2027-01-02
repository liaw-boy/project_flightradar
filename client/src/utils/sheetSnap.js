// Where a released sheet goes. Distances are px of travel from fully open (0).
const FLING_MS = 160; // how far ahead the release speed is projected

export function pickDetent({ y, velocity, height, peek }) {
    const landing = y + velocity * FLING_MS;
    const stops = [['full', 0], ['closed', height]];
    if (peek) stops.push(['peek', height - peek]);
    return stops.reduce((best, stop) => (Math.abs(stop[1] - landing) < Math.abs(best[1] - landing) ? stop : best))[0];
}
