import React from 'react';
import { ALT_STOPS } from '../config/planeIconTheme';

// Shows the tar1090 HSL gradient with altitude labels, matching the track colors.
// Only visible in ALTITUDE scheme; hidden in TACTICAL and other solid-color modes.
//
// Label swatches are pulled directly from ALT_STOPS (the same ramp the map
// icons use via getAltitudeColor) so this legend can never drift out of sync
// with the actual icon colors — see planeIconTheme.js.
const _LABELED_STOP_ALTS = { GND: 0, '3km': 3353, '12km': 12192, '15km+': 15545 };
export default function AltitudeLegend({ colorScheme }) {
    if (colorScheme === 'TACTICAL' || colorScheme === 'MONO') return null;

    const stops = Object.entries(_LABELED_STOP_ALTS).map(([label, alt]) => ({
        label,
        ...ALT_STOPS.find(s => s.alt === alt),
    }));
    const gradientColors = [
        `hsl(20,88%,52%)`,
        `hsl(54,88%,49%)`,
        `hsl(140,88%,41%)`,
        `hsl(220,88%,52%)`,
        `hsl(300,88%,48%)`,
        `hsl(360,88%,52%)`,
    ].join(', ');

    return (
        <div style={{
            position: 'absolute',
            bottom: '28px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '3px',
            pointerEvents: 'none',
            background: 'rgba(10, 15, 30, 0.55)', // readable on both the dark and light basemaps
            padding: '4px 8px 3px',
            borderRadius: '8px',
        }}>
            <span style={{
                fontSize: '9px',
                fontFamily: 'JetBrains Mono, monospace',
                fontWeight: 700,
                color: 'rgba(255,255,255,0.75)',
                letterSpacing: '1.2px',
                textShadow: '0 1px 3px rgba(0,0,0,0.9)',
                alignSelf: 'flex-start',
                paddingLeft: '2px',
            }}>ALT</span>
            <div style={{
                width: '220px',
                height: '7px',
                borderRadius: '4px',
                background: `linear-gradient(to right, ${gradientColors})`,
                boxShadow: '0 1px 6px rgba(0,0,0,0.7)',
            }} />
            <div style={{
                width: '220px',
                display: 'flex',
                justifyContent: 'space-between',
                padding: '0 2px',
            }}>
                {stops.map(({ label, h, s, l }) => (
                    <span key={label} style={{
                        fontSize: '9px',
                        fontFamily: 'JetBrains Mono, monospace',
                        fontWeight: 700,
                        // Labels whose altitude has no exact ALT_STOPS entry used to get an invalid
                        // colour and inherit the theme text colour (near-black on the light theme).
                        color: h != null ? `hsl(${h},${s}%,${Math.min(l + 15, 80)}%)` : 'rgba(255,255,255,0.85)',
                        textShadow: '0 1px 3px rgba(0,0,0,0.9)',
                        letterSpacing: '0.4px',
                    }}>{label}</span>
                ))}
            </div>
        </div>
    );
}
