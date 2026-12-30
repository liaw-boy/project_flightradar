'use strict';
const { applyProposal, emptyChanges, mergeList } = require('../services/liveryList');

const DAY = 24 * 60 * 60_000, T0 = 1_800_000_000_000;
const seed = [{ reg: 'B-10001', icao24: 'aaaaa1', type: 'A333', airline: '中華航空', livery: '測試甲', region: 'TW' }];
const planes = { 'B-10002': { icao24: 'aaaaa2', type: 'B77W', operator: 'EVA' }, 'B-10003': { icao24: 'aaaaa1', type: 'B77W', operator: 'EVA' }, 'B-10004': { icao24: 'aaaaa4', type: 'B77W', operator: 'ZZZ' } };
const none = { added: [], ended: [] };
const add = (reg, livery = '測試乙') => ({ TW: { added: [{ reg, livery, source: 'https://example.com/a' }], ended: [] }, HK: none, JP: none });
const run = (proposal, { changes = emptyChanges(), now = T0 } = {}) =>
    applyProposal({ seed, changes, proposal, now, lookup: async r => planes[r] || null });

test('a new aircraft waits, and only a report days later confirms it', async () => {
    const first = await run(add('B-10002'));
    expect(first.changes.added).toHaveLength(0);
    const rerun = await run(add('B-10002'), { changes: first.changes, now: T0 + 60_000 });
    expect(rerun.changes.added).toHaveLength(0);
    const week = await run(add('B-10002'), { changes: rerun.changes, now: T0 + 7 * DAY });
    expect(mergeList(seed, week.changes)[1]).toMatchObject({ reg: 'B-10002', icao24: 'aaaaa2', type: 'B77W', airline: '長榮航空', region: 'TW' });
    expect(week.changes.waiting).toEqual({});
    const late = await run(add('B-10002'), { changes: first.changes, now: T0 + 40 * DAY }); // too old to count
    expect(late.changes.added).toHaveLength(0);
});

test.each([['B-10001', 'listed'], ['B-10003', 'duplicate code'], ['B-10004', 'unknown operator'], ['B-10009', 'no code'], ['JA0001', 'wrong region'], ['<b>', 'malformed']])(
    'never adds %s (%s), however often it is reported', async reg => {
        const first = await run(add(reg));
        expect((await run(add(reg), { changes: first.changes, now: T0 + 7 * DAY })).changes.added).toHaveLength(0);
    });

test('"ended" always needs two reports, and marks instead of removing', async () => {
    const p = { TW: { added: [], ended: [{ reg: 'B-10001', source: 'https://example.com/a' }] }, HK: none, JP: none };
    const first = await run(p);
    expect(mergeList(seed, first.changes)[0].ended).toBeUndefined();
    const week = await run(p, { changes: first.changes, now: T0 + 7 * DAY });
    expect(mergeList(seed, week.changes)).toEqual([{ ...seed[0], ended: true }]);
});

test('a broken or oversized answer is refused whole', async () => {
    await expect(run({ TW: none, HK: none })).rejects.toThrow('JP');
    await expect(run(null)).rejects.toThrow();
    const many = add('B-10002');
    many.TW.added = Array(11).fill(many.TW.added[0]);
    await expect(run(many)).rejects.toThrow('too many');
});

test('text from the model is cleaned and cut', async () => {
    const { changes } = await run(add('B-10002', `<img>\u202e${'長'.repeat(99)}`));
    expect(changes.waiting['+B-10002'].livery).toMatch(/^img長{27}$/);
});

test('two reports naming different liveries do not confirm each other', async () => {
    const first = await run(add('B-10002', '海洋熊貓'));
    const other = await run(add('B-10002', '復古塗裝'), { changes: first.changes, now: T0 + 3 * DAY });
    expect(other.changes.added).toHaveLength(0);
    expect((await run(add('B-10002', '復古紀念機'), { changes: other.changes, now: T0 + 6 * DAY })).changes.added).toHaveLength(1);
});

test('an aircraft marked as repainted can get its new livery, in one row', async () => {
    planes['B-10001'] = { icao24: 'aaaaa1', type: 'A333', operator: 'CAL' };
    const marked = { ...emptyChanges(), ended: { 'B-10001': { at: T0 } } };
    const first = await run(add('B-10001', '新塗裝'), { changes: marked });
    const { changes } = await run(add('B-10001', '新塗裝'), { changes: first.changes, now: T0 + 3 * DAY });
    expect(mergeList(seed, changes)).toEqual([expect.objectContaining({ reg: 'B-10001', livery: '新塗裝' })]);
    expect(mergeList(seed, changes)[0].ended).toBeUndefined();
    delete planes['B-10001'];
});

test('words every livery name shares do not make two liveries the same', async () => {
    const first = await run(add('B-10002', '海洋彩繪機'));
    expect((await run(add('B-10002', '復古彩繪機'), { changes: first.changes, now: T0 + 3 * DAY })).changes.added).toHaveLength(0);
    expect((await run(add('B-10002', '海洋噴射機'), { changes: first.changes, now: T0 + 3 * DAY })).changes.added).toHaveLength(1);
});

test('a source that is not an https address is not kept', async () => {
    const p = add('B-10002');
    p.TW.added[0].source = 'some private text';
    expect((await run(p)).changes.waiting['+B-10002'].source).toBe('');
});

test.each([
    ['中華航空 皮卡丘', '中華航空 藍鯨'], ['天合聯盟', '星空聯盟'], ['A350 海洋', 'A350 復古'], ['2025 海洋', '2026 復古'],
])('%s does not confirm %s', async (a, b) => {
    const first = await run(add('B-10002', a));
    expect((await run(add('B-10002', b), { changes: first.changes, now: T0 + 3 * DAY })).changes.added).toHaveLength(0);
    expect((await run(add('B-10002', a), { changes: first.changes, now: T0 + 3 * DAY })).changes.added).toHaveLength(1);
});
