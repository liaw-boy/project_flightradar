import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';

/**
 * METAR 專用氣象術語字典 (解碼對照表)
 */
const metarDictionary = {
    cn: {
        'FEW': '疏雲',
        'SCT': '散雲',
        'BKN': '裂雲',
        'OVC': '密雲',
        'CAVOK': '晴空萬里',
        'NSC': '無顯著雲層',
        'SKC': '晴朗',
        'CLR': '晴朗',
        'Variable': '風向不定',
        'Elev': '標高',
        // 天氣現象
        'RA': '降雨',
        'SN': '降雪',
        'TS': '雷暴',
        'FG': '霧',
        'BR': '薄霧',
        'HZ': '霾',
        'DZ': '毛毛雨',
        'VC': '附近有',
        // 風向方位
        'N': '北風', 'NNE': '北北東風', 'NE': '東北風', 'ENE': '東北東風',
        'E': '東風', 'ESE': '東南東風', 'SE': '東南風', 'SSE': '南南東風',
        'S': '南風', 'SSW': '南南西風', 'SW': '西南風', 'WSW': '西南西風',
        'W': '西風', 'WNW': '西北西風', 'NW': '西北風', 'NNW': '北北西風'
    },
    en: {
        'Variable': 'Variable',
        'Elev': 'Elev',
        'N': 'North', 'NE': 'Northeast', 'E': 'East', 'SE': 'Southeast',
        'S': 'South', 'SW': 'Southwest', 'W': 'West', 'NW': 'Northwest'
    }
};

/**
 * 多語言翻譯資料庫 (EN / 中文)
 */
const translations = {
    en: {
        navLiveries: 'Liveries',
        alerts: 'Alerts',
        planeMissing: 'This aircraft is outside the area the map covers right now.',
        clearSearch: 'Clear search',
        searchNone: 'No match yet. Aircraft update every 15 seconds.',
        mMenu: 'Main menu',
        mMap: 'Map',
        mPlanes: 'Aircraft',
        mSettings: 'Settings',
        mPlanesInView: 'Aircraft in view',
        mNoPlanes: 'No aircraft here. Move or zoom out the map.',
        mListLimited: 'Showing the first 100. Zoom in to narrow the list.',
        mOnGround: 'On ground',
        mFlight: 'Flight',
        mExpand: 'Show flight details',
        mCollapse: 'Show less',
        mClose: 'Close',
        mShare: 'Share',
        mCopyLink: 'Copy this link',
        mEmergency: 'Emergency',
        mOutOfView: 'No live data right now. Showing the last data received.',
        mRouteLoading: 'Looking up the route',
        mRouteUnknown: 'Route unknown',
        mAltitude: 'Altitude',
        mSpeed: 'Speed',
        mRemaining: 'To go',
        mClimbing: 'climbing',
        mDescending: 'descending',
        mAllLiveries: 'All special liveries',
        mPhotoBy: 'Photo:',
        mDeparts: 'Departure',
        mArrives: 'Arrival',
        mAircraft: 'Aircraft',
        mOperator: 'Registered operator',
        mFlightData: 'Flight data',
        mUpdated: 'Last signal',
        mBasemap: 'Map style',
        mLayer_light: 'Light',
        mLayer_dark: 'Dark',
        mLayer_satellite: 'Satellite',
        mLayer_street: 'Street',
        mLayer_terrain: 'Terrain',
        mOnMap: 'Show on map',
        mShowAirports: 'Airports',
        mShowGround: 'Aircraft on the ground',
        mDisplay: 'Display',
        mTheme: 'Theme',
        mLanguage: 'Language',
        mLiveLost: 'Live updates lost, reconnecting',
        mDataStale: 'Aircraft database is out of date',
        legendAltitude: 'Altitude',
        legendGround: 'Ground',
        legendLabel: 'Path colour shows altitude, 0 to 40,000 feet from left to right',
        // Dashboard
        radarSystem: 'AEROSTRAT',
        sysTime: 'SYS.TIME',
        aircraft: 'AIRCRAFT',
        scanning: 'SCANNING',
        airGround: 'AIR / GND',
        air: 'AIR',
        gnd: 'GND',
        apiStatus: 'API STATUS',
        latency: 'LATENCY',
        lastUpdate: 'LAST UPDATE',
        nextRefresh: 'NEXT REFRESH',
        zoomLevel: 'ZOOM LEVEL',
        resourceUsage: 'RESOURCE USAGE',
        displayRatio: 'DISPLAY RATIO',
        renderLimit: 'RENDER LIMIT',
        throttling: 'THROTTLING',
        renderStatus: 'STATUS',
        statusNormal: 'NORMAL',
        statusThrottled: 'AUTOTHROTTLE',
        apiCalls: 'API CALLS',
        rateLimits: 'RATE LIMITS',
        dbCache: 'DB CACHE',
        quota: 'QUOTA:',
        unlocks: 'UNLOCKS:',
        resets: 'RESETS:',
        limitsHit: 'LIMITS HIT:',
        restricted: 'RESTRICTED',
        active: 'ACTIVE',
        reserved: 'RESERVED',
        inferred: 'INFERRED',
        spiActive: '⚠️ ACTIVE',
        spiNormal: 'Normal',
        // Settings / Filters
        filters: 'SETTINGS',
        settings: 'SETTINGS',
        showGround: 'Show Ground',
        showEmergency: 'Show Emergency',
        showLow: 'Show Low Alt (<1500m)',
        showAirports: 'Show Airports',
        // Sidebar
        flightIdentity: 'FLIGHT IDENTITY',
        icao24: 'ICAO24',
        registration: 'Registration',
        country: 'Country',
        airline: 'Airline',
        category: 'Category',
        type: 'Type',
        spatialData: 'SPATIAL DATA',
        altitude: 'Alt',
        gpsAlt: 'GPS Alt',
        speed: 'Spd',
        heading: 'Heading',
        vertRate: 'Vert. Rate',
        position: 'Position',
        source: 'Source',
        status: 'STATUS',
        squawk: 'Squawk',
        spiLabel: 'SPI',
        delayed: 'Delayed',
        lastContact: 'Last Contact',
        dataAge: 'Data Age',
        dataAgeSuffix: ' ago',
        nearestAirport: 'NEAREST AIRPORT',
        airport: 'Airport',
        distance: 'Distance',
        trackOnFR24: 'Track on Flightradar24 ↗',
        // Search
        searchPlaceholder: 'Search flight (eg: CX123)',
        // Notification
        radarStarted: '🚀 Radar system started',
        // Weather
        weatherData: 'No weather data available',
        weatherFailed: 'Failed to load weather',
        metarTemp: 'Temp',
        metarDew: 'Dewpt',
        metarWind: 'Wind',
        metarVis: 'Visib',
        metarClouds: 'Clouds',
        metarBaro: 'Baro',
        // Themes
        themeLabel: 'COLOR SCHEME',
        themeTactical: 'Tactical',
        themeClassic: 'Classic',
        themeVivid: 'Vivid',
        themeMono: 'Mono (Contrast)',
        themeHeatmap: 'Heatmap',
        themeMidnight: 'Midnight',
        // StatsPanel
        liveStats: 'LIVE STATS',
        planeList: 'AIRCRAFT LIST',
        statsOverview: 'Overview',
        statsAirlines: 'Airlines',
        statsAircraft: 'Aircraft',
        statsEngine: 'Engine',
        statsTotal: 'Total',
        statsAirborne: 'Airborne',
        statsGround: 'Ground',
        statsEmergency: 'Emergency',
        statsAvgAlt: 'Avg Altitude',
        statsFastest: 'Fastest',
        statsUniqueAirlines: 'Unique Airlines',
        statsTypes: 'Aircraft Types',
        statsRendered: 'Rendered',
        statsInView: 'In View',
        statsThrottle: 'Dynamic Throttle',
        statsNoAirline: 'No airline data',
        statsNoType: 'No type data',
        // Sidebar track-lock toggle
        trackOn: 'Keep map centered on this aircraft',
        trackOff: 'Stop tracking on map',
        // PlaneList column header
        callsign: 'CALLSIGN',
    },
    cn: {
        navLiveries: '彩繪機',
        alerts: '警示',
        planeMissing: '這架飛機目前不在地圖的收訊範圍內。',
        clearSearch: '清除搜尋',
        searchNone: '目前還找不到符合的飛機，資料約每 15 秒更新。',
        mMenu: '主選單',
        mMap: '地圖',
        mPlanes: '飛機',
        mSettings: '設定',
        mPlanesInView: '畫面中的飛機',
        mNoPlanes: '這裡沒有飛機，移動或縮小地圖看看。',
        mListLimited: '只列出前 100 架，放大地圖可縮小範圍。',
        mOnGround: '在地面',
        mFlight: '航班',
        mExpand: '展開航班詳情',
        mCollapse: '收合',
        mClose: '關閉',
        mShare: '分享',
        mCopyLink: '複製此連結',
        mEmergency: '緊急狀況',
        mOutOfView: '目前收不到即時資料，顯示最後一次的紀錄。',
        mRouteLoading: '正在查詢航線',
        mRouteUnknown: '航線未知',
        mAltitude: '高度',
        mSpeed: '速度',
        mRemaining: '剩餘',
        mClimbing: '爬升中',
        mDescending: '下降中',
        mAllLiveries: '看全部彩繪機',
        mPhotoBy: '攝影',
        mDeparts: '起飛',
        mArrives: '抵達',
        mAircraft: '飛機',
        mOperator: '登記營運者',
        mFlightData: '飛行資料',
        mUpdated: '最後收訊',
        mBasemap: '底圖',
        mLayer_light: '淺色',
        mLayer_dark: '深色',
        mLayer_satellite: '衛星',
        mLayer_street: '街道',
        mLayer_terrain: '地形',
        mOnMap: '地圖上顯示',
        mShowAirports: '機場',
        mShowGround: '地面上的飛機',
        mDisplay: '外觀',
        mTheme: '主題',
        mLanguage: '語言',
        mLiveLost: '即時更新中斷，正在重新連線',
        mDataStale: '飛機資料庫已過期',
        legendAltitude: '高度',
        legendGround: '地面',
        legendLabel: '航跡顏色代表高度，由左到右為 0 到 40,000 英尺',
        // Dashboard
        radarSystem: 'AEROSTRAT',
        sysTime: '系統時間',
        aircraft: '航機數量',
        scanning: '掃描中',
        airGround: '空中 / 地面',
        air: '空中',
        gnd: '地面',
        apiStatus: 'API 狀態',
        latency: '延遲',
        lastUpdate: '最後更新',
        nextRefresh: '下次刷新',
        zoomLevel: '地圖縮放',
        resourceUsage: '資源使用量',
        displayRatio: '顯示比例',
        renderLimit: '渲染上限',
        throttling: '節流係數',
        renderStatus: '運行狀態',
        statusNormal: '運作正常',
        statusThrottled: '自動節流',
        apiCalls: 'API 呼叫',
        rateLimits: '限流次數',
        dbCache: '快取數量',
        quota: '剩餘配額:',
        unlocks: '解鎖時間:',
        resets: '重置時間:',
        limitsHit: '限流累計:',
        restricted: '存取受限',
        active: '正常運作',
        reserved: '保留配額',
        inferred: '推測結果',
        spiActive: '⚠️ 發送中 (SPI)',
        spiNormal: '正常',
        // Settings / Filters
        filters: '設定',
        settings: '設定',
        showGround: '顯示地面',
        showEmergency: '顯示緊急',
        showLow: '顯示低空 (<1500m)',
        showAirports: '顯示機場',
        // Sidebar
        flightIdentity: '航班身份',
        icao24: 'ICAO24',
        registration: '航機註冊號',
        country: '國家',
        airline: '航空公司',
        category: '類別',
        type: '機型',
        spatialData: '空間資料',
        altitude: '高度',
        gpsAlt: 'GPS 高度',
        speed: '速度',
        heading: '航向',
        vertRate: '垂直速率',
        position: '座標',
        source: '位置來源',
        status: '狀態',
        squawk: '應答機代碼',
        spiLabel: '辨識脈衝 (SPI)',
        delayed: '延誤',
        lastContact: '最後收訊',
        dataAge: '數據延遲',
        dataAgeSuffix: ' 前',
        nearestAirport: '最近機場',
        airport: '機場',
        distance: '距離',
        trackOnFR24: '在 Flightradar24 追蹤 ↗',
        // Search
        searchPlaceholder: '搜尋航班號 (例: CX123)',
        // Notification
        radarStarted: '🚀 雷達系統已啟動',
        // Weather
        weatherData: '無氣象觀測資料',
        weatherFailed: '氣象資料載入失敗',
        metarTemp: '溫度',
        metarDew: '露點',
        metarWind: '風向',
        metarVis: '能見度',
        metarClouds: '雲層',
        metarBaro: '氣壓',
        // Themes
        themeLabel: '視覺配色主題',
        themeTactical: '戰術 (預設)',
        themeClassic: '經典復古',
        themeVivid: '明亮鮮艷',
        themeMono: '高對比',
        themeHeatmap: '熱感應',
        themeMidnight: '午夜之光',
        // StatsPanel
        liveStats: '即時統計',
        planeList: '航班列表',
        statsOverview: '總覽',
        statsAirlines: '航空公司',
        statsAircraft: '機型',
        statsEngine: '系統',
        statsTotal: '總計',
        statsAirborne: '空中',
        statsGround: '地面',
        statsEmergency: '緊急',
        statsAvgAlt: '平均高度',
        statsFastest: '最快',
        statsUniqueAirlines: '航空公司數',
        statsTypes: '機型種類',
        statsRendered: '渲染數',
        statsInView: '視野內',
        statsThrottle: '動態降頻',
        statsNoAirline: '無航空公司資料',
        statsNoType: '無機型資料',
        trackOn: '在地圖上持續追蹤這架飛機',
        trackOff: '停止追蹤',
        callsign: '呼號',
    },
};

/**
 * 機場名稱在地化辭典 (常用國際機場)
 */
const airportNames = {
    cn: {
        'RCTP': '桃園國際機場', 'RCSS': '台北松山機場', 'RCKH': '高雄國際機場', 'RCMQ': '台中機場',
        'RCNN': '台南機場', 'RCFN': '花蓮機場', 'RCQC': '澎湖馬公機場',
        'RJTT': '東京羽田機場', 'RJAA': '東京成田機場', 'RJBB': '大阪關西機場', 'RJFF': '福岡機場',
        'RJCC': '新千歲機場', 'ROAH': '那霸機場', 'RKSI': '首爾仁川機場', 'RKSS': '首爾金浦機場',
        'ZBAA': '北京首都機場', 'ZSPD': '上海浦東機場', 'ZSSS': '上海虹橋機場', 'ZGGG': '廣州白雲機場',
        'ZGSZ': '深圳寶安機場', 'VHHH': '香港國際機場', 'WSSS': '新加坡樟宜機場', 'VTBS': '曼谷蘇凡納布機場',
        'WMKK': '吉隆坡國際機場', 'RPLL': '馬尼拉機場', 'WIII': '雅加達機場', 'VVNB': '河內機場',
        'VVTS': '胡志明市機場', 'VIDP': '新德里機場', 'OMDB': '杜拜國際機場', 'OTHH': '多哈機場',
        'EGLL': '倫敦希斯洛機場', 'LFPG': '巴黎戴高樂機場', 'EDDF': '法蘭克福機場', 'EHAM': '阿姆斯特丹史基浦機場',
        'LTFM': '伊斯坦堡機場', 'KJFK': '紐約甘迺迪機場', 'KLAX': '洛杉磯國際機場', 'KORD': '芝加哥歐海爾機場',
        'KATL': '亞特蘭大機場', 'YSSY': '雪梨機場', 'NZAA': '奧克蘭機場'
    }
};

const I18nContext = createContext();

export function I18nProvider({ children }) {
    const [lang, setLang] = useState(() => localStorage.getItem('radar_lang')
        || (navigator.language?.toLowerCase().startsWith('zh') ? 'cn' : 'en'));
    useEffect(() => { document.documentElement.lang = lang === 'cn' ? 'zh-TW' : 'en'; }, [lang]);

    const toggleLang = useCallback(() => {
        const next = lang === 'en' ? 'cn' : 'en';
        localStorage.setItem('radar_lang', next);
        setLang(next);
    }, [lang]);

    const t = useCallback(
        (key, data) => {
            // 特別處理機場名稱翻譯
            if (key === 'airportName' && data) {
                return airportNames[lang]?.[data] || null;
            }
            return translations[lang]?.[key] || translations.en[key] || key;
        },
        [lang]
    );

    /**
     * 人性化氣象譯碼器 (METAR Decoder)
     */
    const translateMetar = useCallback((str, type) => {
        if (!str) return '';
        const isCn = lang === 'cn';
        const dict = metarDictionary[lang] || {};

        const getDirName = (deg) => {
            if (deg === 'VRB') return dict['Variable'] || 'Variable';
            const d = parseFloat(deg);
            const sectors = isCn
                ? ['北', '北北東', '東北', '東北東', '東', '東南東', '東南', '南南東', '南', '南南西', '西南', '西南西', '西', '西北西', '西北', '北北西']
                : ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
            return (sectors[Math.round(d / 22.5) % 16] || '') + (isCn ? '風' : '');
        };

        switch (type) {
            case 'WIND': // Input: "280° 6kt"
                const wParts = str.split(' ');
                const deg = wParts[0]?.replace('°', '');
                const spd = wParts[1]?.replace('kt', '');
                const dirName = getDirName(deg);
                return isCn ? `${dirName} ${spd}節` : `${dirName} ${spd}kts`;

            case 'VISIB': // Input: "6+ SM"
                const vMatch = str.match(/(\d+)\+?\s*SM/);
                if (vMatch) {
                    const sm = parseInt(vMatch[1]);
                    const km = Math.round(sm * 1.609);
                    if (str.includes('+')) {
                        return isCn ? `大於 ${km}公里` : `Greater than ${km}km`;
                    }
                    return isCn ? `${km}公里` : `${km}km`;
                }
                return str;

            case 'CLOUDS': // Input: "FEW 2000ft, SCT 4500ft"
                return str.split(', ').map(c => {
                    const cParts = c.split(' ');
                    const cover = dict[cParts[0]] || cParts[0];
                    const base = cParts[1]?.replace('ft', '') || '';
                    return isCn ? `${base}呎 ${cover}` : `${cover} at ${base}ft`;
                }).join(', ');

            case 'ALTIM': // Input: "1009 hPa"
                const hpa = str.replace(' hPa', '');
                return isCn ? `${hpa} 百帕` : `${hpa} hPa`;

            default:
                // Fallback direct dictionary replacement (Only if CN)
                if (!isCn) return str;
                let translated = str;
                const cnDict = metarDictionary.cn;
                for (const [key, val] of Object.entries(cnDict)) {
                    translated = translated.replace(new RegExp(`\\b${key}\\b`, 'g'), val);
                }
                return translated;
        }
    }, [lang]);

    return (
        <I18nContext.Provider value={{ lang, toggleLang, t, translateMetar }}>
            {children}
        </I18nContext.Provider>
    );
}

export function useI18n() {
    return useContext(I18nContext);
}
