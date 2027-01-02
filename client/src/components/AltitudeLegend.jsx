import { getAltitudeColor } from '../utils/flightUtils';
import { useI18n } from '../hooks/useI18n';

// Key for the selected flight's path. Swatches come from the function that
// colors the path, so the two cannot drift apart.
const STEPS_FT = [0, 2000, 5000, 10000, 15000, 20000, 25000, 30000, 35000, 40000];

export default function AltitudeLegend() {
    const { t } = useI18n();
    return (
        <div className="altitude-legend" role="img" aria-label={t('legendLabel')}>
            <span>{t('legendAltitude')} ft</span>
            <ol>
                {STEPS_FT.map((ft) => (
                    <li key={ft}>
                        <i style={{ background: getAltitudeColor(ft * 0.3048, ft === 0) }} />
                        {ft % 10000 === 0 && <b>{ft === 0 ? t('legendGround') : `${ft / 1000}k`}</b>}
                    </li>
                ))}
            </ol>
        </div>
    );
}
