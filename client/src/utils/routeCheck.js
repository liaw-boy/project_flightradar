// Route databases sometimes return the flight's previous leg. A plane that is far
// outside the way between both airports is not flying that route.
/** All distances in km: flown from departure, left to arrival, airport to airport. */
export function isPlausiblyOnRoute(flown, left, total) {
    return flown + left <= total * 1.5 + 400;
}
