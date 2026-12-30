'use strict';
// Discord message for a special-livery aircraft on its way to Taiwan.
// services/liveries.js decides when; this only words it.
const { notifyDiscord } = require('./discordNotifier');

const SITE_URL = process.env.APP_URL || 'https://flyradar.spkuan.cc';
const TAIPEI_TIME = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
// Names come from outside: no Markdown, links or line breaks, and never past Discord's length limits.
const plain = s => String(s ?? '').replace(/[\p{C}[\]<>*_~`|\\]/gu, '').replaceAll('://', ' ').trim().slice(0, 80);
const isImage = s => typeof s === 'string' && s.startsWith('https://') && s.length <= 2048 && URL.canParse(s);
const place = p => `${plain(p.city || p.name)} ${p.iata || p.icao}`;

function inboundMessage(a, eta, photo) {
    const visiting = a.region !== 'TW'; // about 2 a day, against 23 aircraft coming home
    return {
        icon: 'livery', color: visiting ? 'orange' : 'green',
        title: `${visiting ? '外籍彩繪機' : '彩繪機'}飛往台灣：${plain(a.livery)}`,
        url: `${SITE_URL}/page-liveries.html`,
        description: [
            `${a.airline}　${a.reg}　${a.type}`,
            `**${a.flight.callsign}**　${place(a.flight.dep)} → ${place(a.flight.arr)}`,
            eta && `預計 ${TAIPEI_TIME.format(eta)} 左右抵達（依距離推估）`,
            a.ended && '塗裝可能已更換',
            !a.ended && a.addedAt && '自動加入，塗裝未經人工確認',
            `[在 Flightradar24 查看](https://www.flightradar24.com/data/aircraft/${a.reg.toLowerCase()})`,
            photo?.by && `攝影 ${plain(photo.by)}`,
        ].filter(Boolean).join('\n'),
        image: isImage(photo?.src) ? photo.src : undefined,
    };
}

async function fetchPhoto(a) {
    try {
        const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/photos/${a.icao24}?reg=${encodeURIComponent(a.reg)}`,
            { signal: AbortSignal.timeout(8000) });
        const [p] = await res.json();
        return p?.thumbnail_large?.src ? { src: p.thumbnail_large.src, by: p.photographer } : null;
    } catch {
        return null; // send without a photo rather than not at all
    }
}

async function announceInbound(a, eta) {
    await notifyDiscord(inboundMessage(a, eta, await fetchPhoto(a)), 'DISCORD_LIVERY_WEBHOOK_URL');
}

module.exports = { announceInbound, inboundMessage };
