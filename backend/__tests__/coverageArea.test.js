'use strict';
const { inCoverage, QUERY_CIRCLES } = require('../services/coverageArea');

describe('coverageArea.inCoverage', () => {
    test.each([
        ['Taipei Taoyuan', 25.08, 121.23],
        ['Kaohsiung', 22.58, 120.35],
        ['Kinmen', 24.43, 118.36],
        ['Naha', 26.20, 127.65],
        ['Fukuoka', 33.59, 130.45],
        ['Osaka Kansai', 34.43, 135.24],
        ['Tokyo Haneda', 35.55, 139.78],
        ['Sapporo New Chitose', 42.78, 141.69],
    ])('keeps %s', (_name, lat, lon) => expect(inCoverage(lat, lon)).toBe(true));

    test.each([
        ['Seoul Incheon', 37.46, 126.44],
        ['Busan', 35.18, 128.94],
        ['Jeju', 33.51, 126.49],
        ['Shanghai Pudong', 31.14, 121.80],
        ['Hong Kong', 22.31, 113.91],
        ['Manila', 14.51, 121.02],
        ['Vladivostok', 43.40, 132.15],
        // Just outside the Korea Strait / Sea of Japan edge — catch boundary drift.
        ['Pohang', 36.03, 129.37],
        ['Ulsan', 35.54, 129.31],
        ['Gangneung', 37.75, 128.90],
        ['Qingdao', 36.27, 120.38],
        ['Beijing', 40.08, 116.58],
    ])('drops %s', (_name, lat, lon) => expect(inCoverage(lat, lon)).toBe(false));

    test('rejects non-numeric input', () => {
        expect(inCoverage(undefined, 121)).toBe(false);
        expect(inCoverage('25', 121)).toBe(false);
    });

    test('every query circle centre is inside the coverage area', () => {
        for (const c of QUERY_CIRCLES) expect(inCoverage(c.lat, c.lon)).toBe(true);
    });
});
