import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPlaneColor, isLightLayer, PLANE_COLOR, EMERGENCY_COLOR } from './planeIconTheme.js';

test('aircraft have one color whatever their altitude; only ground and emergency differ', () => {
    for (const [isLight, colors] of [[true, PLANE_COLOR.light], [false, PLANE_COLOR.dark]]) {
        const airborne = [0, 900, 12000, 41000, null].map((altitude) => getPlaneColor({ altitude }, isLight));
        assert.deepEqual([...new Set(airborne)], [colors.air]);
        assert.equal(getPlaneColor({ altitude: 0, onGround: true }, isLight), colors.ground);
        assert.equal(getPlaneColor({ altitude: 30000, isEmergency: true }, isLight), EMERGENCY_COLOR);
    }
});

const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

test('aircraft stand out (3:1) on the typical land tone of every map style', () => {
    const land = { light: '#f2f0eb', street: '#f2efe9', terrain: '#dfe5c8', dark: '#1b1f24', satellite: '#2f3a2c' };
    for (const [layer, background] of Object.entries(land)) {
        for (const plane of [{}, { onGround: true }]) {
            const color = getPlaneColor(plane, isLightLayer(layer));
            assert.ok(contrast(color, background) >= 3, `${layer} ${JSON.stringify(plane)}: ${contrast(color, background).toFixed(2)}`);
        }
    }
});
