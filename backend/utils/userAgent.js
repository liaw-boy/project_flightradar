'use strict';
// [2026-10-19] Some upstreams reject server User-Agents without a way to reach
// the operator (planespotters answers 403: "must include a contact URL or
// email"). Set UPSTREAM_CONTACT_URL in .env; it is appended as "(+<contact>)".
// Only http(s)/mailto values made of printable ASCII are used, so a bad value
// can't inject header lines or make fetch() throw on every request.
const SAFE_CONTACT = /^(https?:\/\/|mailto:)[\x21-\x27\x2a-\x7e]+$/; // printable ASCII, no spaces or parens

function upstreamUserAgent(product = 'AEROSTRAT/12.0') {
    const contact = (process.env.UPSTREAM_CONTACT_URL || '').trim();
    return SAFE_CONTACT.test(contact) ? `${product} (+${contact})` : product;
}

module.exports = { upstreamUserAgent };
