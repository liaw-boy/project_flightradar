'use strict';
const { upstreamUserAgent } = require('../utils/userAgent');

describe('upstreamUserAgent', () => {
    const saved = process.env.UPSTREAM_CONTACT_URL;
    afterEach(() => { process.env.UPSTREAM_CONTACT_URL = saved; if (saved === undefined) delete process.env.UPSTREAM_CONTACT_URL; });

    test('appends a valid contact URL', () => {
        process.env.UPSTREAM_CONTACT_URL = 'https://example.com/contact';
        expect(upstreamUserAgent('X/1.0')).toBe('X/1.0 (+https://example.com/contact)');
    });

    test('falls back to the bare product when unset or unsafe', () => {
        delete process.env.UPSTREAM_CONTACT_URL;
        expect(upstreamUserAgent('X/1.0')).toBe('X/1.0');
        process.env.UPSTREAM_CONTACT_URL = 'https://example.com/\r\nX-Injected: 1';
        expect(upstreamUserAgent('X/1.0')).toBe('X/1.0');
        process.env.UPSTREAM_CONTACT_URL = 'https://example.com/\u0000';
        expect(upstreamUserAgent('X/1.0')).toBe('X/1.0');
        process.env.UPSTREAM_CONTACT_URL = 'javascript:alert(1)';
        expect(upstreamUserAgent('X/1.0')).toBe('X/1.0');
    });
});
