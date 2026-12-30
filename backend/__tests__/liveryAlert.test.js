'use strict';
jest.mock('../services/discordNotifier', () => ({ notifyDiscord: jest.fn() }));
const { notifyDiscord } = require('../services/discordNotifier');
const { announceInbound, inboundMessage } = require('../services/liveryAlert');

const aircraft = {
    reg: 'X-TEST', type: 'B77W', airline: 'Test Air', livery: 'Test livery', region: 'HK',
    flight: { callsign: 'TST452', dep: { iata: 'HKG', city: '香港', name: 'Hong Kong' }, arr: { iata: 'ZZZ', name: 'Somewhere' } },
};

test('message: route, Taipei time, Flightradar24 link and photo credit', () => {
    const m = inboundMessage(aircraft, Date.UTC(2027, 0, 2, 16, 5), { src: 'https://img.example/a.jpg', by: 'Someone' });
    expect(m.title).toBe('外籍彩繪機飛往台灣：Test livery');
    expect(m.description).toContain('**TST452**　香港 HKG → Somewhere ZZZ');
    expect(m.description).toMatch(/預計 1\/3\s00:05 左右抵達/);
    expect(m.description).toContain('https://www.flightradar24.com/data/aircraft/x-test');
    expect(m.description).toContain('攝影 Someone');
    expect(m.image).toBe('https://img.example/a.jpg');
});

test('message: no time or photo is left out, and an old livery is flagged', () => {
    const m = inboundMessage({ ...aircraft, region: 'TW', ended: true, addedAt: 1 }, null, null);
    expect(m.title).toBe('彩繪機飛往台灣：Test livery');
    expect(m.description).toContain('塗裝可能已更換');
    expect(m.description).not.toMatch(/抵達|攝影|未經|undefined|null/);
    expect(m.image).toBeUndefined();
});

test('message: outside text cannot add links, break the layout or overflow; a bad image is dropped', () => {
    const evil = '[prize](https://evil.example)\n**x** ' + 'a'.repeat(6000);
    const m = inboundMessage({ ...aircraft, livery: evil, flight: { callsign: 'TST452', dep: { iata: 'HKG', city: evil }, arr: { iata: 'ZZZ', name: evil } } }, null, { src: 'https:x y', by: evil });
    expect(m.title + m.description).not.toMatch(/\[prize|:\/\/evil|\*\*x/);
    expect(m.title.length).toBeLessThan(200);
    expect(m.description.length).toBeLessThan(600);
    expect(m.image).toBeUndefined();
});

test('no photo service: the message still goes to the livery channel', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('down'));
    await announceInbound({ ...aircraft, icao24: 'abc123' }, null);
    fetchSpy.mockRestore();
    expect(notifyDiscord).toHaveBeenCalledWith(expect.objectContaining({ image: undefined }), 'DISCORD_LIVERY_WEBHOOK_URL');
});
