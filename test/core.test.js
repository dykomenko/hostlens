'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../hostlens.user.js');

const date = (y, m, d) => new Date(y, m - 1, d);
const TODAY = date(2026, 10, 5);

test('parseMoney understands the usual number formats', () => {
  assert.deepEqual(core.parseMoney('7.35 €'), { cents: 735, currency: '€' });
  assert.deepEqual(core.parseMoney(' 1.25 € '), { cents: 125, currency: '€' });
  assert.deepEqual(core.parseMoney('1 234,50 ₽'), { cents: 123450, currency: '₽' });
  assert.deepEqual(core.parseMoney('1,234.50 $'), { cents: 123450, currency: '$' });
  assert.deepEqual(core.parseMoney('1.234,50 EUR'), { cents: 123450, currency: '€' });
  assert.deepEqual(core.parseMoney('−3.10 €'), { cents: -310, currency: '€' });
  assert.equal(core.parseMoney('—'), null);
  assert.equal(core.parseMoney(''), null);
});

test('parsePeriod reads Russian billing periods', () => {
  assert.deepEqual(core.parsePeriod('Месяц'), { months: 1, days: 0 });
  assert.deepEqual(core.parsePeriod('3 месяца'), { months: 3, days: 0 });
  assert.deepEqual(core.parsePeriod('Год'), { months: 12, days: 0 });
  assert.deepEqual(core.parsePeriod('Квартал'), { months: 3, days: 0 });
  assert.deepEqual(core.parsePeriod('Неделя'), { months: 0, days: 7 });
  assert.deepEqual(core.parsePeriod('Сутки'), { months: 0, days: 1 });
  assert.equal(core.parsePeriod('что-то странное'), null);
  assert.equal(core.parsePeriod(''), null);
});

test('parseCost splits price and period', () => {
  const cost = core.parseCost('7.35 € / Месяц');
  assert.equal(cost.cents, 735);
  assert.equal(cost.currency, '€');
  assert.deepEqual(cost.period, { months: 1, days: 0 });
  assert.equal(cost.periodGuessed, false);

  assert.equal(core.parseCost('7.35 € / непонятно').periodGuessed, true);
  assert.equal(core.parseCost('7.35 €').periodGuessed, false);
  assert.equal(core.parseCost('нет цены'), null);
});

test('addMonths clamps to the last day of a shorter month', () => {
  assert.deepEqual(core.addMonths(date(2026, 1, 31), 1), date(2026, 2, 28));
  assert.deepEqual(core.addMonths(date(2028, 1, 31), 1), date(2028, 2, 29));
  assert.deepEqual(core.addMonths(date(2026, 10, 5), 1), date(2026, 11, 5));
  assert.deepEqual(core.addMonths(date(2026, 11, 30), 3), date(2027, 2, 28));
});

test('parseDate accepts ISO and dotted dates', () => {
  assert.deepEqual(core.parseDate('2026-10-20'), date(2026, 10, 20));
  assert.deepEqual(core.parseDate('20.10.2026'), date(2026, 10, 20));
  assert.equal(core.parseDate(''), null);
});

const row = (name, expire, cost, status = 'Активен') => ({ name, note: '', status, expire, cost });

test('analyze: only services expiring before the horizon need a payment', () => {
  const rows = [
    row('a', '2026-10-20', '4.00 € / Месяц'),
    row('b', '2026-10-22', '8.50 € / Месяц'),
    row('c', '2026-12-01', '10.00 € / Месяц'),
  ];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: { cents: 100, currency: '€' } });

  assert.deepEqual(result.monthly, { '€': 2250 });
  assert.deepEqual(result.due, { '€': 1250 });
  assert.deepEqual(result.topUp, { '€': 1150 });
  assert.equal(result.dueCount, 2);
  assert.deepEqual(result.nextExpiry, date(2026, 10, 20));
  assert.deepEqual(result.horizon, date(2026, 11, 5));
});

test('analyze: a longer horizon needs several renewals per service', () => {
  const rows = [
    row('a', '2026-10-20', '4.00 € / Месяц'),
    row('b', '2026-12-01', '10.00 € / Месяц'),
  ];
  // horizon = 2027-01-05: a renews Nov 20, Dec 20, Jan 20 (3x); b renews Jan 1, Feb 1 (2x)
  const result = core.analyze(rows, { today: TODAY, months: 3, balance: null });
  assert.deepEqual(result.items.map((i) => i.renewals), [3, 2]);
  assert.deepEqual(result.due, { '€': 1200 + 2000 });
});

test('analyze: an expired service restarts from today', () => {
  const rows = [row('a', '2026-09-01', '5.00 € / Месяц')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.equal(result.items[0].renewals, 1);
  assert.deepEqual(result.due, { '€': 500 });
});

test('analyze: balance that covers everything leaves nothing to top up', () => {
  const rows = [row('a', '2026-10-20', '4.00 € / Месяц')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: { cents: 1000, currency: '€' } });
  assert.deepEqual(result.topUp, { '€': -600 });
});

test('analyze: balance in another currency is not subtracted', () => {
  const rows = [row('a', '2026-10-20', '4.00 € / Месяц')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: { cents: 1000, currency: '₽' } });
  assert.deepEqual(result.topUp, { '€': 400 });
});

test('analyze: yearly prices are normalised to a month, renewal uses the full period', () => {
  const rows = [row('a', '2026-10-20', '120.00 € / Год')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.deepEqual(result.monthly, { '€': 1000 });
  assert.deepEqual(result.due, { '€': 12000 });
});

test('analyze: deleted services and unparsable prices are skipped and reported', () => {
  const rows = [
    row('a', '2026-10-20', '4.00 € / Месяц'),
    row('gone', '2026-10-20', '9.00 € / Месяц', 'Удалён'),
    row('free', '2026-10-20', 'бесплатно'),
  ];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.equal(result.items.length, 1);
  assert.equal(result.issues.noPrice, 1);
});

test('analyze: a service without an expiry date counts in the total but never needs a payment', () => {
  const rows = [row('a', '', '4.00 € / Месяц')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.deepEqual(result.monthly, { '€': 400 });
  assert.deepEqual(result.due, {});
});

test('formatting helpers', () => {
  assert.equal(core.formatMoney(8765, '€'), '87.65 €');
  assert.equal(core.formatMoney(123456789, '€'), '1 234 567.89 €');
  assert.equal(core.formatMoney(-125, '€'), '−1.25 €');
  assert.equal(core.formatMoneyMap({}, '€'), '0.00 €');
  assert.equal(core.formatDate(date(2026, 11, 5)), '05.11.2026');
  assert.equal(core.plural(1, 'услуга', 'услуги', 'услуг'), 'услуга');
  assert.equal(core.plural(7, 'услуга', 'услуги', 'услуг'), 'услуг');
  assert.equal(core.plural(22, 'услуга', 'услуги', 'услуг'), 'услуги');
  assert.equal(core.plural(11, 'услуга', 'услуги', 'услуг'), 'услуг');
  assert.equal(core.daysUntil(date(2026, 10, 20), TODAY), 'через 15 дн.');
  assert.equal(core.daysUntil(TODAY, TODAY), 'сегодня');
  assert.equal(core.daysUntil(date(2026, 10, 3), TODAY), 'просрочено на 2 дн.');
});

test('parsePeriod reads WHMCS cycles', () => {
  assert.deepEqual(core.parsePeriod('Monthly'), { months: 1, days: 0 });
  assert.deepEqual(core.parsePeriod('Quarterly'), { months: 3, days: 0 });
  assert.deepEqual(core.parsePeriod('Semi-Annually'), { months: 6, days: 0 });
  assert.deepEqual(core.parsePeriod('Annually'), { months: 12, days: 0 });
  assert.deepEqual(core.parsePeriod('Biennially'), { months: 24, days: 0 });
  assert.deepEqual(core.parsePeriod('One Time'), { months: 0, days: 0, once: true });
  assert.deepEqual(core.parsePeriod('Free Account'), { months: 0, days: 0, once: true });
});

test('WHMCS style prices: decimal comma and a currency code', () => {
  assert.deepEqual(core.parseMoney('6,25 EUR'), { cents: 625, currency: '€' });
  const cost = core.parseCost('12,00 EUR / Quarterly');
  assert.equal(cost.cents, 1200);
  assert.deepEqual(cost.period, { months: 3, days: 0 });
});

test('analyze: quarterly service is normalised to a month and renewed as a whole quarter', () => {
  const rows = [row('q', '2026-10-20', '12,00 EUR / Quarterly')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.deepEqual(result.monthly, { '€': 400 });
  assert.deepEqual(result.due, { '€': 1200 });
});

test('analyze: terminated and cancelled services are ignored, one-time ones cost nothing monthly', () => {
  const rows = [
    row('a', '2026-10-20', '4,00 EUR / Monthly', 'Active'),
    row('b', '2025-09-10', '6,25 EUR / Monthly', 'Terminated'),
    row('c', '2025-09-10', '6,25 EUR / Monthly', 'Cancelled'),
    row('d', '', '9,00 EUR / One Time', 'Active'),
  ];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: null });
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.monthly, { '€': 400 });
  assert.deepEqual(result.due, { '€': 400 });
});

test('extractIps finds IPv4 and IPv6 and ignores prices and versions', () => {
  assert.deepEqual(core.extractIps('Primary IP 203.0.113.7'), ['203.0.113.7']);
  assert.deepEqual(core.extractIps('203.0.113.7, 198.51.100.2/32; 2001:db8::1'), ['203.0.113.7', '198.51.100.2/32', '2001:db8::1']);
  assert.deepEqual(core.extractIps('v4.0.4 6,25 EUR 999.1.1.1'), []);
});

test('parseTrafficValue turns used / total into a percentage', () => {
  const t = core.parseTrafficValue('2048MB / 1048576MB');
  assert.equal(t.percentText, '0%');
  assert.equal(t.usedText, '2048 MB');
  assert.equal(t.totalText, '1048576 MB');
  assert.equal(core.parseTrafficValue('5 GB / 10 GB').percentText, '50%');
  assert.equal(core.parseTrafficValue('512 MB / 1 GB').percentText, '50%');
  assert.equal(core.parseTrafficValue('no data'), null);
});

test('subnetHosts: every address except network, broadcast and gateway', () => {
  const { hosts, prefix } = core.subnetHosts('203.0.113.8/29', '203.0.113.9');
  assert.equal(prefix, 29);
  assert.deepEqual(hosts, ['203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13', '203.0.113.14']);
});

test('subnetHosts: gateway is excluded wherever it is, and defaults to network + 1', () => {
  assert.deepEqual(core.subnetHosts('203.0.113.8/29', '203.0.113.14').hosts,
    ['203.0.113.9', '203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13']);
  assert.deepEqual(core.subnetHosts('203.0.113.8/29').hosts,
    ['203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13', '203.0.113.14']);
});

test('subnetHosts: other sizes, host bits in the address and bad input', () => {
  assert.equal(core.subnetHosts('203.0.113.0/28', '203.0.113.1').hosts.length, 13);
  assert.equal(core.subnetHosts('203.0.113.4/30', '203.0.113.5').hosts.length, 1);
  assert.deepEqual(core.subnetHosts('203.0.113.11/29', '203.0.113.9').hosts[0], '203.0.113.10'); // 11 is inside 8/29
  assert.deepEqual(core.subnetHosts('203.0.113.255/24', '203.0.113.1').hosts.length, 253);
  assert.equal(core.subnetHosts('2001:db8::/64'), null);
  assert.equal(core.subnetHosts('203.0.113.8'), null);
  assert.equal(core.subnetHosts('203.0.113.8/8'), null); // too big to list
  assert.equal(core.subnetHosts('999.0.113.8/29'), null);
});

test('formatNetplan indents list items with exactly eight spaces and has no trailing newline', () => {
  const text = core.formatNetplan(core.subnetHosts('203.0.113.8/29', '203.0.113.9'));
  assert.equal(text, [10, 11, 12, 13, 14].map((n) => `        - 203.0.113.${n}/29`).join('\n'));
  assert.ok(!text.endsWith('\n'));
});

test('formatNetplan: the quoted Ubuntu style uses six spaces and quotes every address', () => {
  const subnet = core.subnetHosts('203.0.113.8/29', '203.0.113.9');
  const lines = core.formatNetplan(subnet, { indent: 6, quote: true }).split('\n');
  assert.equal(lines[0], '      - "203.0.113.10/29"');
  assert.equal(lines.length, 5);
  assert.equal(core.formatNetplan(subnet).split('\n')[0], '        - 203.0.113.10/29');
});

const it = (name, expire, cost) => ({ name, expire: core.parseDate(expire), cost: core.parseCost(cost) });
const BAL = (cents) => ({ cents, currency: '€' });

test('runway: the first charge the balance cannot cover is the first outage', () => {
  const items = [it('a', '2026-10-20', '4.00 € / Месяц'), it('b', '2026-10-22', '8.50 € / Месяц')];
  const r = core.runway(items, { today: TODAY, balance: BAL(1000) });
  assert.deepEqual(r.outage, date(2026, 10, 22));
  assert.equal(r.short, 250);
  assert.deepEqual(r.names, ['b']);
});

test('runway: charges due on the same day are added up', () => {
  const items = [it('a', '2026-10-20', '4.00 € / Месяц'), it('b', '2026-10-20', '8.00 € / Месяц')];
  const r = core.runway(items, { today: TODAY, balance: BAL(1000) });
  assert.deepEqual(r.outage, date(2026, 10, 20));
  assert.deepEqual(r.names, ['b', 'a']);
});

test('runway: recurring charges eat the balance month after month', () => {
  const items = [it('a', '2026-10-20', '4.00 € / Месяц')];
  assert.deepEqual(core.runway(items, { today: TODAY, balance: BAL(1000) }).outage, date(2026, 12, 20));
  assert.deepEqual(core.runway(items, { today: TODAY, balance: BAL(0) }).outage, date(2026, 10, 20));
});

test('runway: a big balance covers the whole look-ahead window', () => {
  const items = [it('a', '2026-10-20', '4.00 € / Месяц')];
  assert.deepEqual(core.runway(items, { today: TODAY, balance: BAL(100000) }), { outage: null, short: 0, names: [] });
});

test('runway: an expired service is charged today; no balance or foreign currency gives nothing', () => {
  assert.deepEqual(core.runway([it('a', '2026-09-01', '4.00 € / Месяц')], { today: TODAY, balance: BAL(100) }).outage, TODAY);
  assert.equal(core.runway([it('a', '2026-10-20', '4.00 € / Месяц')], { today: TODAY, balance: null }), null);
  assert.equal(core.runway([it('a', '2026-10-20', '4.00 € / Месяц')], { today: TODAY, balance: { cents: 1000, currency: '₽' } }), null);
});

test('analyze exposes the runway', () => {
  const rows = [row('a', '2026-10-20', '4.00 € / Месяц')];
  const result = core.analyze(rows, { today: TODAY, months: 1, balance: BAL(500) });
  assert.deepEqual(result.runway.outage, date(2026, 11, 20));
});

test('formatIpList joins bare addresses with commas', () => {
  const { hosts } = core.subnetHosts('203.0.113.8/29', '203.0.113.9');
  assert.equal(core.formatIpList(hosts), '203.0.113.10,203.0.113.11,203.0.113.12,203.0.113.13,203.0.113.14');
  assert.equal(core.formatIpList(['203.0.113.7']), '203.0.113.7');
  assert.equal(core.formatIpList([]), '');
});

test('widenIpsUrl widens only the first-page floating IP list requests', () => {
  const base = 'https://portal.example.test/';
  const widen = (path) => core.widenIpsUrl(path, base, 100);
  assert.equal(new URL(widen('/v1/servers/1/ips?limit=10&offset=0')).searchParams.get('limit'), '100');
  const project = new URL(widen('/v1/projects/2/ips?type[]=floating-ip&limit=9&offset=0'));
  assert.equal(project.searchParams.get('limit'), '100');
  assert.deepEqual(project.searchParams.getAll('type[]'), ['floating-ip']);
  assert.equal(widen('/v1/projects/2/ips?type[]=subnet&limit=9&offset=0'), null);
  assert.equal(widen('/v1/projects/2/ips?type[]=floating-ip&limit=9&offset=9'), null);
  assert.equal(widen('/v1/projects/2/ips?type[]=floating-ip&limit=10&offset=0'), null);
  assert.equal(widen('/v1/servers/1/ips?limit=10&offset=10'), null);
  assert.equal(widen('/v1/other/1/ips?limit=10&offset=0'), null);
});

test('uniqueNames drops empty names and repeats', () => {
  assert.deepEqual(core.uniqueNames(['b', '', 'a', 'b', null, 'a']), ['b', 'a']);
});

test('widenTicketsUrl only touches the first page of the tickets request', () => {
  const base = 'https://portal.example.test/support';
  const url = 'https://api.example.test/api/v2/clients/abc/tickets?limit=10&offset=0&search=';
  const wide = core.widenTicketsUrl(url, base, 100);
  assert.equal(new URL(wide).searchParams.get('limit'), '100');
  assert.equal(new URL(wide).searchParams.get('offset'), '0');
  assert.equal(core.widenTicketsUrl('https://api.example.test/api/v2/clients/abc/tickets?limit=10&offset=10', base, 100), null);
  assert.equal(core.widenTicketsUrl('https://api.example.test/api/v2/clients/abc/tickets?limit=25&offset=0', base, 100), null);
  assert.equal(core.widenTicketsUrl('https://api.example.test/v1/servers/1/ips?limit=10&offset=0', base, 100), null);
  assert.equal(core.isTicketsUrl(url, base), true);
  assert.equal(core.isTicketsUrl('https://api.example.test/api/v2/clients/abc/other', base), false);
});

test('sortTicketsNewestFirst orders by last activity and does not touch the input', () => {
  const input = [
    { id: 'a', updated: '2026-10-13T17:22:00+00:00' },
    { id: 'b', updated: '2026-11-09T13:53:00+00:00' },
    { id: 'c', updated: '2026-10-27T21:16:00+00:00' },
    { id: 'd', updated: 'not a date' },
  ];
  assert.deepEqual(core.sortTicketsNewestFirst(input).map((t) => t.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(input.map((t) => t.id), ['a', 'b', 'c', 'd']);
});

test('serverFloatingRequest recognises only the first page of the server floating IP list', () => {
  const base = 'https://portal.example.test/';
  const q = (path) => core.serverFloatingRequest(path, base);
  assert.equal(q('https://api.example.test/v1/servers/42/ips?type[]=floating-ip&limit=10&offset=0'), '42');
  assert.equal(q('/v1/servers/42/ips?type[]=floating-ip&limit=10&offset=10'), null);
  assert.equal(q('/v1/servers/42/ips?type[]=subnet&limit=10&offset=0'), null);
  assert.equal(q('/v1/projects/7/ips?type[]=floating-ip&limit=9&offset=0'), null);
});

test('mergeServerFloating appends the project\'s floating IPs attached to the server that the server list lacks', () => {
  const href = (id) => `https://api.example.test/v1/servers/${id}`;
  const serverList = [{ id: 'a', type: 'floating-ip' }, { id: 'b', type: 'floating-ip' }];
  const project = [
    { id: 'a', type: 'floating-ip', targeted_to: { href: href(42) } },
    { id: 'c', type: 'floating-ip', targeted_to: { href: href(42) } },
    { id: 'd', type: 'floating-ip', targeted_to: { href: href(420) } },
    { id: 'e', type: 'floating-ip', targeted_to: { href: href(9) } },
    { id: 'f', type: 'floating-ip' },
    { id: 'g', type: 'subnet', targeted_to: { href: href(42) } },
  ];
  assert.deepEqual(core.mergeServerFloating(serverList, project, '42').map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(serverList.length, 2);
  assert.equal(core.mergeServerFloating(serverList, [], '42'), serverList);
  assert.equal(core.mergeServerFloating(serverList, null, '42'), serverList);
  assert.equal(core.mergeServerFloating({ not: 'a list' }, project, '42').not, 'a list');
});

test('cherryBilling: fixed-term servers by next_payment_at, hourly resources as a daily row, credit as balance', () => {
  const today = new Date(2026, 10, 17);
  const servers = [
    { hostname: 'alpha', plan: { title: 'Cloud VDS 2' }, pricing: { price_total: 49, currency: 'EUR', unit: '1 Month', next_payment_at: '2026-12-06T07:16:00+00:00', auto_renewal: false } },
    { hostname: 'beta', plan: { title: 'AMD Ryzen 9950X' }, pricing: { price_total: 259, currency: 'EUR', unit: 'Monthly', next_payment_at: '2026-11-24T02:12:00+00:00', auto_renewal: true } },
    { hostname: 'gone', pricing: { price_total: 13, currency: 'EUR', unit: 'Monthly', next_payment_at: '2026-12-01' }, termination_date: '2026-11-30' },
    { hostname: 'hourly-box', pricing: { price_total: 0.02, currency: 'EUR', unit: 'Hourly' } },
  ];
  const credit = {
    account: { remaining: 10.38, currency: 'EUR' },
    promo: { remaining: 2, currency: 'EUR' },
    resources: { pricing: { price: 0.588, currency: 'EUR', unit: 'Hourly' } },
  };
  const { rows, balance, notes } = core.cherryBilling({ servers, credit, today });
  assert.deepEqual(rows.map((r) => r.name), ['alpha', 'beta', 'Почасовые ресурсы']);
  assert.equal(rows[0].cost, '49 EUR / 1 Month');
  assert.equal(rows[1].note, 'AMD Ryzen 9950X · автопродление');
  assert.equal(rows[2].cost, '14.11 EUR / День');
  assert.equal(rows[2].expire, '2026-11-17');
  assert.equal(rows[2].continuous, true);
  assert.deepEqual(balance, { cents: 1238, currency: '€' });
  assert.equal(notes.length, 1);

  const model = core.analyze(rows, { today, months: 1, balance });
  assert.equal(model.items.length, 3);
  // Accumulate 720 hours at 0.588 EUR before rounding.
  assert.equal(model.monthly['€'], 4900 + 25900 + 42336);
  assert.equal(model.due['€'], model.monthly['€']);
  assert.equal(core.topUpStops(model.items, today, balance).at(-1), model.topUp['€']);
  assert.equal(core.coverAllCents(model.items, today, 1, '€'), model.due['€']);
  assert.equal(model.nextExpiry.getDate(), 24); // the hourly row is never "the nearest renewal"
  assert.equal(model.runway.outage.getTime(), today.getTime()); // 12.38 does not cover a day of hourly resources
});

test('cherryBilling copes with missing data', () => {
  const today = new Date(2026, 10, 17);
  const empty = core.cherryBilling({ servers: null, credit: null, today });
  assert.deepEqual(empty, { rows: [], balance: null, notes: [] });
});

test('top-up slider stops cover entire charge dates and end after one month', () => {
  const today = new Date(2026, 11, 15);
  const balance = { cents: 1000, currency: '€' };
  const rows = [
    { name: 'a', expire: '2026-12-24', cost: '15 EUR / Month' },
    { name: 'b', expire: '2026-12-24', cost: '20 EUR / Month' },
    { name: 'c', expire: '2027-02-15', cost: '50 EUR / Month' },
  ];
  const { items } = core.analyze(rows, { today, months: 2, balance });
  assert.deepEqual(core.topUpStops(items, today, balance), [0, 2500]);
  assert.deepEqual(core.coverage(items, balance, 2499, today).outage, new Date(2026, 11, 24));
  assert.deepEqual(core.coverage(items, balance, 2500, today).outage, new Date(2027, 0, 24));
});
test('coverage: more balance moves the first outage later', () => {
  const today = new Date(2026, 10, 17);
  const rows = [
    { name: 'a', status: '', expire: '2026-11-20', cost: '10 EUR / Month' },
    { name: 'b', status: '', expire: '2026-11-25', cost: '20 EUR / Month' },
  ];
  const balance = { cents: 500, currency: '€' };
  const { items } = core.analyze(rows, { today, months: 1, balance });
  const none = core.coverage(items, balance, 0, today);
  assert.equal(none.outage.getDate(), 20);
  assert.equal(none.short, 500);
  const some = core.coverage(items, balance, 500, today); // 10: pays a, then b is short by 20
  assert.equal(some.outage.getDate(), 25);
  assert.deepEqual(some.names, ['b']);
  assert.equal(some.short, 2000);
  const lots = core.coverage(items, balance, 10000, today);
  assert.ok(lots.outage > new Date(2027, 0, 1)); // 105 EUR pays 30 a month: lasts into February
  assert.equal(core.coverAllCents(items, today, 1, '€'), 3000);

  const text = core.coverageText(some, today, '€');
  assert.match(text.head, /^хватит до 25\.11\.2026 · 8 дней$/);
  assert.match(text.tail, /не хватит на: b; нужно ещё/);
  assert.equal(core.coverageText(null, today, '€'), null);
  assert.match(core.coverageText({ outage: null, short: 0, names: [] }, today, '€').head, /хватит на 3\+ года/);
});

test('parseIpList takes commas, spaces and lines, drops masks and repeats', () => {
  assert.deepEqual(core.parseIpList('88.216.63.50, 88.216.63.52, 88.216.63.59, 88.216.63.64'),
    ['88.216.63.50', '88.216.63.52', '88.216.63.59', '88.216.63.64']);
  assert.deepEqual(core.parseIpList('10.0.0.1/32\n10.0.0.2\r\n10.0.0.1'), ['10.0.0.1', '10.0.0.2']);
  assert.deepEqual(core.parseIpList('нет адресов 999.1.1.1'), []);
});

test('H2 forecast dates cross New Year and support both locales', () => {
  const today = new Date(2026, 11, 28);
  assert.equal(core.h2Date('не хватит, 7 янв', today), '07.01.2027');
  assert.equal(core.h2Date('Dec 31', today), '31.12.2026');
  assert.equal(core.h2Date('31 фев', today), null);
  assert.equal(core.h2Date('1 мая', today), '01.05.2027');
});

test('Cherry counts a payable period once even if next_payment_at already moved', () => {
  const today = new Date(2026, 3, 10);
  const credit = { account: { remaining: 5, currency: 'EUR' } };
  const doc = { id: 1, model: 'sale.order', state: 'sale', amount_total: 20, currency: 'EUR',
    date_due: '2026-04-15', document_lines: [{ package_id: 2, server_hostname: 'demo',
      date_from: '2026-04-15', date_to: '2026-05-15' }] };
  function calculate(next, documents) {
    const servers = [{ id: 2, hostname: 'demo', pricing: {
      next_payment_at: next, unit: 'Month', price_total: 20, currency: 'EUR' } }];
    const { rows, balance } = core.cherryBilling({ servers, credit, today, documents });
    return core.analyze(rows, { today, balance, months: 1 });
  }
  for (const next of ['2026-04-15', '2026-05-15']) {
    const model = calculate(next, [doc, doc]);
    assert.deepEqual(model.monthly, { '€': 2000 });
    assert.equal(model.topUp['€'], 1500);
    assert.deepEqual(model.runway.outage, new Date(2026, 3, 15));
    assert.deepEqual(core.topUpStops(model.items, today, { cents: 500, currency: '€' }), [0, 1500]);
    assert.equal(core.coverAllCents(model.items, today, 2, '€'), 4000);
  }
  const paid = { ...doc, model: 'account.invoice', state: 'paid' };
  assert.deepEqual(calculate('2026-05-15', [paid]).due, {});
  const partial = { ...paid, state: 'partial', payments: [{ status: 'paid', amount: 8 }] };
  assert.equal(calculate('2026-05-15', [partial]).topUp['€'], 700);
  assert.equal(core.payableDocument({ ...partial, invoice_type: 'out_refund' }), false);
});
