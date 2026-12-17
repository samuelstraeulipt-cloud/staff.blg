/* Every assertion here is a bug that was actually shipped, or nearly was. If one
   of these goes red, something in the 16 September code review has come back. */
import { seed, reset, setMember, resetCalls, calls, db,
  ACCOUNTS, OUTBOX, resetAccounts, setPolicy, setMembers,
  setFeed, FETCH_CALLS } from './wix-mocks.mjs';
import { loadBackend } from './load-backend.mjs';

globalThis.__SN_CACHE_MS = 0;   // every test sets its own feed
const T = await loadBackend();

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')); }
};
const threw = async (name, fn, code) => {
  try { await fn(); fail++; console.log('  FAIL ' + name + ' (did not throw)'); }
  catch (e) { ok(name + ' throws ' + code, e.message === code, e.message); }
};

/* A Tuesday well in the future so nothing is "past". */
const D1 = '2027-03-02', D2 = '2027-03-09', YM = '2027-03';
/* One SportsNow lesson, as the feed hands it over. */
const SN = (id, date, time, name, team) => ({ name, date, time_begin: time,
  time_end: time.slice(0, 2) + ':55', team, location_name: 'BLG',
  book_now_link: `https://www.sportsnow.ch/x/service_sessions/${id}/bookings/new` });

function world() {
  reset();
  const staff = seed('Staff', [
    { _id: 'anna', title: 'Anna Meier',  email: 'anna@blg.ch',  roles: 'coach,frontdesk', disciplines: 'group,more', colour: '#112233' },
    { _id: 'bea',  title: 'Bea Lang',    email: 'bea@blg.ch',   roles: 'coach,frontdesk', disciplines: 'group',      colour: 'red;background:url(x)' },
    { _id: 'cara', title: 'Cara Roth',   email: 'cara@blg.ch',  roles: 'admin,sportsnow',           disciplines: '',           colour: '#445566' },
    { _id: 'dan',  title: 'Dan Klein',   email: 'dan@blg.ch',   roles: 'coach',           disciplines: 'more',       colour: '#778899' }
  ]);
  seed('Classes', [
    { _id: 'c1', title: 'Group Strength', weekday: 2, start: '18:00', minutes: 55, discipline: 'group', coachEmail: 'anna@blg.ch' }
  ]);
  seed('Shifts', [
    { _id: 's1', title: 'FD-TUE', label: 'Tuesday eve', weekday: 2, start: '16:00', end: '20:00', hours: 4 }
  ]);
  seed('ShiftAssignments', [
    { title: 's1|' + D1, date: D1, shiftId: 's1', staffEmail: 'anna@blg.ch' },
    { title: 's1|' + D2, date: D2, shiftId: 's1', staffEmail: 'anna@blg.ch' }
  ]);
  seed('Sessions', []); seed('CoverRequests', []); seed('ShiftOverrides', []); seed('SportsNowTasks', []);
  seed('SnLessons', []); seed('SnChanges', []);
  /* My Month reads its dates from SportsNow now, not from the weekly pattern,
     so the little world needs a feed as much as it needs a Classes row. These
     two lessons are the c1 class actually running on D1 and D2. */
  /* Both weeks carry the same id, as SportsNow's do: the id is the series. */
  setFeed([SN(1, D1, '18:00', 'Group Strength', 'Anna Meier'),
           SN(1, D2, '18:00', 'Group Strength', 'Anna Meier')]);
  return staff;
}
const as = who => setMember({ _id: 'm-' + who, loginEmail: who + '@blg.ch', loginEmailVerified: true });

console.log('\n— identity —');
world(); as('anna');
ok('binds via the FULL fieldset', (await T.whoAmI()).ok === true);
ok('memberId written back', db.Staff.find(s => s._id === 'anna').memberId === 'm-anna');
setMember({ _id: 'm-x', loginEmail: 'nobody@blg.ch', loginEmailVerified: true });
ok('unknown email refused', (await T.whoAmI()).reason === 'NO_STAFF_RECORD');
setMember({ _id: 'm-y', loginEmail: 'anna@blg.ch', loginEmailVerified: false });
ok('unverified email refused', (await T.whoAmI()).reason === 'EMAIL_UNVERIFIED');
world(); db.Staff.push({ _id: 'anna2', title: 'Anna Twin', email: 'anna@blg.ch', roles: 'coach' });
as('anna');
ok('duplicate email is loud', (await T.whoAmI()).reason === 'DUPLICATE_STAFF_EMAIL');

console.log('\n— H2: a covered session stays on the owner\'s month —');
world(); as('anna');
const baseline = (await T.getMyMonth(YM)).totals.hours;   // 2 lessons + 2 shifts
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
let m = await T.getMyMonth(YM);
let row = m.items.find(i => i.date === D1 && i.kind === 'class');
ok('owner sees it as needsCover', row && row.state === 'needsCover', row && row.state);
const sess = db.Sessions[0];
as('bea'); await T.requestCover(sess._id, 'want');
as('cara'); const req = db.CoverRequests[0];
await T.assignCover(req._id);
as('anna'); m = await T.getMyMonth(YM);
row = m.items.find(i => i.date === D1 && i.kind === 'class');
ok('owner STILL sees it once covered', !!row, 'row vanished');
ok('...marked covered', row && row.state === 'covered', row && row.state);
ok('...naming who took it', row && row.note === 'Bea Lang', row && row.note);
ok('...and it stops counting toward her hours',
  m.totals.hours === baseline - 1, { baseline, now: m.totals.hours });
as('bea'); const bm = await T.getMyMonth(YM);
ok('coverer sees it as covering', (bm.items.find(i => i.date === D1 && i.kind === 'class') || {}).state === 'covering');

console.log('\n— H3: an admin fixing a front desk shift settles the handover —');
world(); as('anna');
await T.recordAbsences([{ kind: 'shift', refId: 's1', date: D1 }]);
as('cara');
let fd = await T.getFrontDesk(YM);
ok('before: needs cover', fd.rows.find(r => r.date === D1).status.text === 'Needs cover');
await T.setShiftStaff('s1', D1, 'bea');
fd = await T.getFrontDesk(YM);
ok('after: shows Bea covering', /Bea/.test(fd.rows.find(r => r.date === D1).status.text),
  fd.rows.find(r => r.date === D1).status.text);
ok('Bea is paid for it', (fd.totals.find(t => t.name === 'Bea Lang') || {}).hours === 4,
  fd.totals.map(t => t.name + ':' + t.hours));
as('bea'); ok('board no longer offers it', (await T.getOpenBoard()).mine.length === 0);
as('anna'); const am = await T.getMyMonth(YM);
ok('Anna no longer told to find cover',
  (am.items.find(i => i.date === D1 && i.kind === 'shift') || {}).state === 'covered',
  (am.items.find(i => i.date === D1 && i.kind === 'shift') || {}).state);
as('cara');
await T.setShiftStaff('s1', D1, 'anna');
ok('putting the owner back cancels the handover', db.Sessions.length === 0, db.Sessions.length);

console.log('\n— H4: payroll keeps people who left mid-month —');
world(); as('cara');
db.Staff.find(s => s._id === 'anna').active = false;
fd = await T.getFrontDesk(YM);
ok('an inactive person keeps their hours', (fd.totals.find(t => t.name === 'Anna Meier') || {}).hours === 8,
  fd.totals.map(t => t.name + ':' + t.hours));
ok('month total includes them', fd.monthHours === 8, fd.monthHours);

console.log('\n— H5: one batch, not four calls a pick —');
world(); as('anna'); resetCalls();
const picks = [];
for (let d = 2; d <= 30; d += 7) picks.push({ kind: 'shift', refId: 's1', date: '2027-03-' + String(d).padStart(2, '0') });
const res = await T.recordAbsences(picks.concat(picks));   // duplicated on purpose
ok('created once each', res.created === 2, res);            // only D1/D2 are on the rota
ok('a handful of queries, not dozens', calls() < 12, calls());

console.log('\n— M1/M2: the cover state machine —');
world(); as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
const s2 = db.Sessions[0];
as('bea'); await T.requestCover(s2._id, 'want');
as('cara'); const r2 = db.CoverRequests[0];
await T.assignCover(r2._id);
await threw('declining the person already covering', () => T.declineRequest(r2._id), 'IS_COVERING');
await T.unassignCover(s2._id);
await T.declineRequest(r2._id);
await threw('assigning a declined request', () => T.assignCover(r2._id), 'DECLINED');
as('dan');
await threw('a coach without the discipline', () => T.requestCover(s2._id, 'want'), 'NOT_CLEARED');

console.log('\n— G1: a coverer can give a covered session back —');
for (const kind of ['class', 'shift']) {
  const refId = kind === 'class' ? 'c1' : 's1';
  world(); as('anna');
  await T.recordAbsences([{ kind, refId, date: D1 }]);
  const gs = db.Sessions[0];
  as('bea'); await T.requestCover(gs._id, 'want');
  as('cara'); await T.assignCover(db.CoverRequests[0]._id);
  as('bea');
  let bm2 = await T.getMyMonth(YM);
  let cov = bm2.items.find(i => i.date === D1 && i.kind === kind);
  ok(kind + ': the covering row is tickable', cov && cov.state === 'covering' && cov.selectable === true,
    cov && [cov.state, cov.selectable]);
  const gr = await T.recordAbsences([{ kind, refId, date: D1 }]);
  ok(kind + ': reported as given back, not "already handed over"',
    gr.released === 1 && gr.created === 0 && gr.refused.already === 0, gr);
  const after = db.Sessions.find(x => x._id === gs._id);
  ok(kind + ': the session is open again, nobody on it',
    after && after.status === 'open' && after.coveredById === null, after);
  ok(kind + ': still the owner\'s handover', after && after.ownerId === 'anna', after && after.ownerId);
  ok(kind + ': the coverer\'s request is gone',
    !db.CoverRequests.some(r => r.sessionId === gs._id && r.staffId === 'bea'));
  bm2 = await T.getMyMonth(YM);
  ok(kind + ': it leaves the coverer\'s month',
    !bm2.items.some(i => i.date === D1 && i.kind === kind), bm2.items.map(i => i.date + i.kind + i.state));
  as('anna');
  const own = (await T.getMyMonth(YM)).items.find(i => i.date === D1 && i.kind === kind);
  ok(kind + ': the owner sees it needing cover again', own && own.state === 'needsCover', own && own.state);
  as('cara');
  const q = await T.getAdminQueue(YM);
  ok(kind + ': admin sees it uncovered', q.counts.uncovered === 1, q.counts);
  if (kind === 'class') {
    const t = db.SportsNowTasks.find(x => x.title === 'class:c1:' + D1);
    ok('class: giving it back leaves no SportsNow to-do', !t || t.status === 'done', t);
  }
}

/* Only the person covering can give it back, and a plain duplicate is still
   reported as one. */
world(); as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
as('bea'); await T.requestCover(db.Sessions[0]._id, 'want');
as('cara'); await T.assignCover(db.CoverRequests[0]._id);
as('dan');
let gr2 = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('someone else cannot give it back', !gr2.released && db.Sessions[0].status === 'covered', gr2);
as('anna');
gr2 = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('the owner re-ticking is "already handed over"', gr2.refused.already === 1 && !gr2.released, gr2);
ok('...and Bea is still on it', db.Sessions[0].coveredById === 'bea');

console.log('\n— A3: an admin can cancel a handover in one step —');
world(); as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
const cs = db.Sessions[0];
as('bea'); await T.requestCover(cs._id, 'want');
as('dan');
await threw('a non-admin cancelling', () => T.cancelHandover(cs._id), 'NOT_ADMIN');
as('cara');
let out = await T.cancelHandover(cs._id);
ok('it says nobody was covering', out.wasCovered === false, out);
ok('the session is gone', db.Sessions.length === 0, db.Sessions.length);
ok('and its requests with it', db.CoverRequests.length === 0, db.CoverRequests.length);
as('anna');
const back = (await T.getMyMonth(YM)).items.find(i => i.date === D1 && i.kind === 'class');
ok('back on the owner\'s month, tickable again', back && back.state === 'planned' && back.selectable,
  back && back.state);

/* The case the front desk dropdown could not reach in one step. */
world(); as('anna');
await T.recordAbsences([{ kind: 'shift', refId: 's1', date: D1 }]);
const ss = db.Sessions[0];
as('bea'); await T.requestCover(ss._id, 'want');
as('cara'); await T.assignCover(db.CoverRequests[0]._id);
out = await T.cancelHandover(ss._id);
ok('it reports that somebody was covering', out.wasCovered === true, out);
as('bea');
ok('it leaves the coverer\'s month', !(await T.getMyMonth(YM)).items
  .find(i => i.date === D1 && i.kind === 'shift' && i.state === 'covering'));
as('anna');
const shiftBack = (await T.getMyMonth(YM)).items.find(i => i.date === D1 && i.kind === 'shift');
ok('and is the owner\'s own shift again', shiftBack && shiftBack.state === 'planned',
  shiftBack && shiftBack.state);
as('cara');
ok('the front desk shows it planned, not needing cover',
  (await T.getFrontDesk(YM)).rows.find(r => r.date === D1).status.text === 'Planned');
await threw('cancelling something already gone', () => T.cancelHandover(ss._id), 'NOT_FOUND');

console.log('\n— getting in: only the staff list gets an account —');
const acct = e => ACCOUNTS.find(x => x.email === e);
const mailsTo = e => OUTBOX.filter(m => m.to === e).length;

world(); resetAccounts(); setMember(null);
const outsider = await T.requestAccess('stranger@example.com');
ok('an email not on the list creates nothing', ACCOUNTS.length === 0 && OUTBOX.length === 0);
ok('...and does not touch the Staff list', !db.Staff.some(p => p.accessEmailAt));
const insider = await T.requestAccess('anna@blg.ch');
ok('...and gets exactly the same answer as a listed one',
  JSON.stringify(outsider) === JSON.stringify(insider), { outsider, insider });
ok('a listed email gets an account', !!acct('anna@blg.ch'));
ok('...that the code approved itself', (acct('anna@blg.ch') || {}).status === 'ACTIVE',
  acct('anna@blg.ch'));
ok('...with a long random password nobody is told',
  String((acct('anna@blg.ch') || {}).password || '').length >= 40);
ok('...and one set-password email', mailsTo('anna@blg.ch') === 1, OUTBOX);
ok('the Staff row keeps every field after the cooldown is stamped',
  (db.Staff.find(p => p._id === 'anna') || {}).roles === 'coach,frontdesk'
  && !!db.Staff.find(p => p._id === 'anna').accessEmailAt);

await T.requestAccess('anna@blg.ch');
ok('asking again within ten minutes sends nothing more', mailsTo('anna@blg.ch') === 1);
db.Staff.find(p => p._id === 'anna').accessEmailAt = new Date(Date.now() - 11 * 60000).toISOString();
await T.requestAccess('anna@blg.ch');
ok('after ten minutes it sends again (a reset)', mailsTo('anna@blg.ch') === 2);
ok('...without creating a second account', ACCOUNTS.length === 1, ACCOUNTS.length);

world(); resetAccounts();
await T.requestAccess('  BEA@Blg.CH ');
ok('case and spaces do not matter', !!acct('bea@blg.ch') && mailsTo('bea@blg.ch') === 1);

world(); resetAccounts();
db.Staff.find(p => p._id === 'bea').active = false;
await T.requestAccess('bea@blg.ch');
ok('an inactive colleague gets nothing', ACCOUNTS.length === 0 && OUTBOX.length === 0);

world(); resetAccounts();
db.Staff.push({ _id: 'bea2', title: 'Bea Twin', email: 'bea@blg.ch', roles: 'coach' });
await T.requestAccess('bea@blg.ch');
ok('a duplicated email gets nothing', ACCOUNTS.length === 0 && OUTBOX.length === 0);

world(); resetAccounts();
const before = JSON.stringify(db.Staff);
await T.requestAccess('not an email');
await T.requestAccess('x'.repeat(300) + '@blg.ch');
ok('junk input writes nothing at all', JSON.stringify(db.Staff) === before && OUTBOX.length === 0);

/* The attack this is designed around: someone signs up through Wix's own form
   with a coach's address and their own password. Manual approval parks it. */
world(); resetAccounts();
ACCOUNTS.push({ email: 'cara@blg.ch', password: 'impostor-knows-this', status: 'PENDING' });
await T.requestAccess('cara@blg.ch');
ok('an account somebody else created is NOT approved',
  acct('cara@blg.ch').status === 'PENDING', acct('cara@blg.ch'));
ok('...and its password is untouched by us', acct('cara@blg.ch').password === 'impostor-knows-this');
ok('...but the real inbox still gets the set-password link', mailsTo('cara@blg.ch') === 1);

world(); resetAccounts();
ACCOUNTS.push({ email: 'dan@blg.ch', password: 'his own', status: 'ACTIVE' });
db.Staff.find(p => p._id === 'dan').memberId = 'm-dan';
resetCalls();
await T.requestAccess('dan@blg.ch');
ok('a bound colleague just gets a reset link', mailsTo('dan@blg.ch') === 1 && ACCOUNTS.length === 1);

/* Chris, 8 October 2026. His Staff email had been edited to an address no
   account has ever had, while his login email stayed what it always was. The
   form stamped the cooldown, swallowed the failed send, and told him to check
   an inbox nothing had been sent to — every time he tried, for three weeks. */
world(); resetAccounts();
ACCOUNTS.push({ email: 'dan.private@blg.ch', password: 'his own', status: 'ACTIVE' });
setMembers({ 'm-dan': 'dan.private@blg.ch' });
db.Staff.find(p => p._id === 'dan').memberId = 'm-dan';
await T.requestAccess('dan@blg.ch');
ok('a row edited away from its login email still reaches the member',
  mailsTo('dan.private@blg.ch') === 1 && mailsTo('dan@blg.ch') === 0, OUTBOX);
ok('...and does not leave them holding a second account', ACCOUNTS.length === 1, ACCOUNTS);
ok('...and stamps the cooldown, because something really was sent',
  !!db.Staff.find(p => p._id === 'dan').accessEmailAt);

/* If the site will not let us read the member, we are no worse off than the
   version that never asked. */
world(); resetAccounts();
ACCOUNTS.push({ email: 'dan@blg.ch', password: 'his own', status: 'ACTIVE' });
setMembers({ 'm-dan': 'dan.private@blg.ch' }, true);
db.Staff.find(p => p._id === 'dan').memberId = 'm-dan';
await T.requestAccess('dan@blg.ch');
ok('a refused member lookup falls back to the address on the row',
  mailsTo('dan@blg.ch') === 1, OUTBOX);

/* The other half of the same bug: a send that failed is not a send, and must
   not spend the ten minutes. */
world(); resetAccounts(); setMembers({});
db.Staff.find(p => p._id === 'dan').memberId = 'm-dan';   // bound, but no account anywhere
await T.requestAccess('dan@blg.ch');
ok('a send that failed sends nothing', OUTBOX.length === 0, OUTBOX);
ok('...and leaves the cooldown unstamped',
  !db.Staff.find(p => p._id === 'dan').accessEmailAt,
  db.Staff.find(p => p._id === 'dan').accessEmailAt);
ACCOUNTS.push({ email: 'dan@blg.ch', password: 'his own', status: 'ACTIVE' });
await T.requestAccess('dan@blg.ch');
ok('...so the very next try still gets through', mailsTo('dan@blg.ch') === 1, OUTBOX);
setMembers({});

world(); resetAccounts(); setPolicy('open');
await T.requestAccess('anna@blg.ch');
ok('works the same if the site does not require approval',
  (acct('anna@blg.ch') || {}).status === 'ACTIVE' && mailsTo('anna@blg.ch') === 1);
resetAccounts();

console.log('\n— a CSV-imported "FALSE" means inactive —');
world(); resetAccounts();
db.Staff.find(p => p._id === 'bea').active = 'FALSE';
db.Classes[0].active = 'false';
await T.requestAccess('bea@blg.ch');
ok('a text FALSE colleague gets no account', ACCOUNTS.length === 0);
as('bea');
await threw('...and cannot sign in', () => T.getMyMonth(YM), 'STAFF_INACTIVE');
as('anna');
ok('a text "false" class drops off the month',
  !(await T.getMyMonth(YM)).items.some(i => i.kind === 'class'));
db.Classes[0].active = 'TRUE';
ok('while text "TRUE" still counts as on',
  (await T.getMyMonth(YM)).items.some(i => i.kind === 'class'));
db.Classes[0].active = '';
ok('and a blank stays on, so an untouched row still shows',
  (await T.getMyMonth(YM)).items.some(i => i.kind === 'class'));

console.log('\n— M7: payroll is not public —');
world(); as('dan');
await threw('a plain coach reading front desk', () => T.getFrontDesk(YM), 'NOT_ALLOWED');
as('anna'); ok('front desk staff may', (await T.getFrontDesk(YM)).rows.length > 0);
await threw('a non-admin on the admin queue', () => T.getAdminQueue(YM), 'NOT_ADMIN');
await threw('a non-admin on team absences', () => T.getTeamAbsences(YM), 'NOT_ADMIN');
await threw('a non-admin setting a shift', () => T.setShiftStaff('s1', D1, 'bea'), 'NOT_ADMIN');

console.log('\n— L4: a colour cannot carry CSS —');
world(); as('cara');
const board = await T.getFrontDesk(YM);
ok('a bad colour falls back', (board.totals.find(t => t.name === 'Bea Lang') || {}).colour === '#B9B9C6',
  (board.totals.find(t => t.name === 'Bea Lang') || {}).colour);

console.log('\n— N1: a class reassigned after a handover —');
world(); as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
const ns = db.Sessions[0];
as('bea'); await T.requestCover(ns._id, 'want');
as('cara'); await T.assignCover(db.CoverRequests[0]._id);
db.Classes[0].coachEmail = 'dan@blg.ch';        // an admin hands the class to Dan
const rowFor = async who => { as(who); const m = await T.getMyMonth(YM);
  return m.items.find(i => i.date === D1 && i.kind === 'class'); };
ok('the new coach gets no phantom row', !(await rowFor('dan')), await rowFor('dan'));
ok('the original owner still sees it covered', ((await rowFor('anna')) || {}).state === 'covered');
ok('the coverer still sees it', ((await rowFor('bea')) || {}).state === 'covering');
world(); as('anna');
ok('a class with no handover still shows for its coach',
  !!(await T.getMyMonth(YM)).items.find(i => i.date === D1 && i.kind === 'class'));

console.log('\n— the hasSome batching —');
world(); as('anna');
/* More ids than any plausible hasSome limit, so a single-query implementation
   that quietly returns nothing would show up here. */
const many = [];
for (let i = 0; i < 40; i++) {
  db.Sessions.push({ _id: 'S' + i, title: 'class:c1:2027-03-02#' + i, kind: 'class',
    refId: 'c1', date: '2027-03-02', ownerId: 'anna', status: 'open', coveredById: null });
  db.CoverRequests.push({ _id: 'R' + i, title: 'S' + i + '|bea', sessionId: 'S' + i,
    staffId: 'bea', kind: 'want', status: 'pending' });
  many.push('S' + i);
}
as('cara');
const q = await T.getAdminQueue(YM);
ok('a long id list still finds its rows', q.queue.length === 40, q.queue.length);

console.log('\n— the mock replaces on update, as Wix does —');
world();
db.Sessions.push({ _id: 'Z1', title: 't', kind: 'class', refId: 'c1', date: D1,
  ownerId: 'anna', status: 'open', coveredById: null });
await (await import('./wix-mocks.mjs')).default.update('Sessions', { _id: 'Z1', status: 'covered' });
ok('a partial update loses the other fields (so the suite would catch one)',
  db.Sessions.find(r => r._id === 'Z1').ownerId === undefined);

console.log('\n— M5: truncation is an error, not a silent gap —');
world(); as('anna');
for (let i = 0; i < 700; i++) db.Sessions.push({ _id: 'x' + i, title: 't' + i, kind: 'class', refId: 'c1', date: YM + '-15', ownerId: 'anna', status: 'open' });
await threw('a month with more rows than the limit', () => T.getMyMonth(YM), 'TRUNCATED');
/* The guard must not depend on totalCount alone: if the live runtime omits it
   for some query shape, hasNext() still has to bite. */
world(); as('anna');
for (let i = 0; i < 700; i++) db.Sessions.push({ _id: 'y' + i, title: 'u' + i, kind: 'class', refId: 'c1', date: YM + '-15', ownerId: 'anna', status: 'open' });
const mocks = await import('./wix-mocks.mjs');
const realQuery = mocks.default.query;
mocks.default.query = name => { const q = realQuery(name); const f = q.find.bind(q);
  q.find = async () => { const r = await f(); delete r.totalCount; return r; }; return q; };
await threw('...even when totalCount is missing', () => T.getMyMonth(YM), 'TRUNCATED');
mocks.default.query = realQuery;

console.log('\n— the month is the schedule, not a weekly pattern —');
world(); as('anna');
db.Classes.push({ _id: 'c9', title: 'HYROX Intro', weekday: 2, start: '10:00', minutes: 55,
  discipline: 'group', coachEmail: 'anna@blg.ch', dates: D2 });
/* The feed runs the intro class once, and the weekly class on only one of its
   two Tuesdays — a week off, the thing a pattern can never know about. */
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Anna Meier'),
         SN(9, D2, '10:00', 'HYROX Intro', 'Anna Meier')]);
m = await T.getMyMonth(YM);
ok('a class the feed runs once is on the month once',
  m.items.filter(i => i.refId === 'c9').length === 1 &&
  m.items.some(i => i.refId === 'c9' && i.date === D2),
  m.items.filter(i => i.refId === 'c9').map(i => i.date));
ok('a week the class did not run is NOT on the month',
  !m.items.some(i => i.refId === 'c1' && i.date === D2),
  m.items.filter(i => i.refId === 'c1').map(i => i.date));
ok('...and the week it did run is', m.items.some(i => i.refId === 'c1' && i.date === D1));
ok('nothing is on the month that is not in the feed',
  m.items.filter(i => i.kind === 'class').length === 2,
  m.items.filter(i => i.kind === 'class').map(i => i.date + ' ' + i.name));

/* A class running in SportsNow that the plan has no row for yet still shows —
   it is really happening — but it carries no class id, so there is nothing to
   hand over until the Monday job gives it one. */
world(); as('anna');
setFeed([SN(7, D1, '06:30', 'Sunrise Yoga', 'Anna Meier')]);
m = await T.getMyMonth(YM);
const orphan = m.items.find(i => i.kind === 'class' && i.name === 'Sunrise Yoga');
ok('a lesson with no class row still reaches the coach\'s month', !!orphan, m.items);
ok('...and carries no id to hand over', orphan && orphan.refId === '', orphan);

/* Who teaches a given date comes from the feed, not from the plan's default. */
world(); as('bea');
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Bea Lang')]);
m = await T.getMyMonth(YM);
ok('a stand-in named by SportsNow gets the class on her month',
  m.items.some(i => i.refId === 'c1' && i.date === D1), m.items);
as('anna'); m = await T.getMyMonth(YM);
ok('...and it is off the usual coach\'s month that week',
  !m.items.some(i => i.refId === 'c1' && i.date === D1), m.items);

/* A class switched off in the CMS stays off even if SportsNow runs it. */
world(); as('anna');
db.Classes.find(c => c._id === 'c1').active = false;
m = await T.getMyMonth(YM);
ok('a retired class does not come back through the feed',
  !m.items.some(i => i.kind === 'class'), m.items.filter(i => i.kind === 'class'));

/* And if SportsNow will not answer, the month says so rather than guessing. */
world(); as('anna');
setFeed(new Error('down'));
await threw('a month with no feed', () => T.getMyMonth(YM), 'SPORTSNOW_UNREACHABLE');
/* The built schedule and recordAbsences still read the weekly pattern, so the
   dated row has to be back in the plan for these. */
world(); as('anna');
db.Classes.push({ _id: 'c9', title: 'HYROX Intro', weekday: 2, start: '10:00', minutes: 55,
  discipline: 'group', coachEmail: 'anna@blg.ch', dates: D2 });
let wk = await T.getWeek(D1);
ok('the schedule leaves it out of a week it does not run',
  !JSON.stringify(wk).includes('HYROX Intro'));
wk = await T.getWeek('2027-03-08');
ok('...and shows it in the week it does', JSON.stringify(wk).includes('HYROX Intro'));
await T.recordAbsences([{ kind: 'class', refId: 'c9', date: D1 }]);
ok('an absence on a date it does not run records nothing',
  !db.Sessions.some(x => x.refId === 'c9'), db.Sessions);

/* Handing a class over has to agree with the month about which dates exist,
   or a coach sees a class, taps "can't make it", and nothing happens. */
/* Alessia has no email. Indexing staff by email put her under the key '' —
   and then every unstaffed shift and every class with no coach resolved to
   her. Setting a shift to "kein Frontdesk" showed her standing at it. */
/* Nobody on the desk: decided in advance, or decided by the day going past. */
console.log('\n— kein Frontdesk —');
world(); as('cara');
await T.setShiftClosed('s1', D1, true);
let fdc = await T.getFrontDesk(YM);
let rowc = fdc.rows.find(x => x.date === D1 && x.shiftId === 's1');
ok('a shift closed in advance reads kein Frontdesk',
  rowc && rowc.status.text === 'kein Frontdesk' && rowc.closed === true, rowc && rowc.status);
ok('...in the settled colour, not the one that wants attention',
  rowc && rowc.status.tone === 'neutral', rowc && rowc.status);
ok('...and nobody is credited with its hours — only her other shift counts',
  (fdc.totals.find(t => t.id === 'anna') || {}).n === 1, fdc.totals);
as('anna');
const fdOb = await T.getOpenBoard();
ok('...and it is not offered to anybody to cover',
  !fdOb.mine.some(x => x.date === D1 && x.kind === 'shift'), fdOb.mine);
const fdMonth = await T.getMyMonth(YM);
ok('...while the person who was down for it sees it settled',
  (fdMonth.items.find(i => i.kind === 'shift' && i.date === D1) || {}).state === 'closed',
  fdMonth.items.filter(i => i.kind === 'shift'));

as('cara');
await T.setShiftStaff('s1', D1, 'bea');
fdc = await T.getFrontDesk(YM);
rowc = fdc.rows.find(x => x.date === D1 && x.shiftId === 's1');
ok('putting somebody on it afterwards undoes the decision',
  rowc && rowc.staffId === 'bea' && !rowc.closed, rowc && rowc.status);

await T.setShiftClosed('s1', D1, true);
await T.setShiftClosed('s1', D1, false);
fdc = await T.getFrontDesk(YM);
ok('and reopening it leaves no session behind',
  !db.Sessions.some(x => x.title === 'shift:s1:' + D1), db.Sessions);
as('anna');
await threw('a coach closing a shift', () => T.setShiftClosed('s1', D1, true), 'NOT_ADMIN');

/* The one Sam asked for: it runs out, and nobody had to close it. */
world(); as('anna');
/* Genuinely gone: a Tuesday before today, not merely before the month on
   screen — the rule is about the day having passed, not the view. */
const past = (() => { let d = new Date(); d.setUTCDate(d.getUTCDate() - 14);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10); })();
const pastYM = past.slice(0, 7);
db.ShiftAssignments.push({ title: 's1|' + past, date: past, shiftId: 's1',
  staffEmail: 'anna@blg.ch' });
db.Sessions.push({ title: 'shift:s1:' + past, kind: 'shift', refId: 's1', date: past,
  ownerId: 'anna', status: 'open', coveredById: null });
as('cara');
const fp = await T.getFrontDesk(pastYM);
const rp = fp.rows.find(x => x.date === past && x.shiftId === 's1');
ok('a handover nobody covered reads kein Frontdesk once the day has gone',
  rp && rp.status.text === 'kein Frontdesk', rp && rp.status);
const fdQ1 = await T.getAdminQueue(pastYM);
ok('...and it is off the admin\'s list of things to decide',
  !fdQ1.noAsk.some(x => x.date === past) && !fdQ1.queue.some(x => x.date === past),
  { noAsk: fdQ1.noAsk, queue: fdQ1.queue });
ok('...and out of the uncovered count', fdQ1.counts.uncovered === 0, fdQ1.counts);
ok('...but still listed, so an admin can see it happened',
  fdQ1.unstaffed.some(x => x.date === past), fdQ1.unstaffed);

/* A class nobody covered is still worth knowing about. */
world(); as('cara');
db.Sessions.push({ title: 'class:c1:' + past, kind: 'class', refId: 'c1', date: past,
  ownerId: 'anna', status: 'open', coveredById: null });
const fdQ2 = await T.getAdminQueue(pastYM);
ok('a class nobody covered is NOT quietly settled by the date passing',
  fdQ2.noAsk.some(x => x.date === past) && fdQ2.counts.uncovered === 1, fdQ2.counts);

console.log('\n— the admin list spans months —');
world(); as('cara');
{
  const iso = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const add = (id, date) => db.Sessions.push({ _id: id, title: 'class:c1:' + date, kind: 'class',
    refId: 'c1', date, ownerId: 'anna', status: 'open', coveredById: null });
  add('soon', iso(3)); add('later', iso(45)); add('recent', iso(-10)); add('old', iso(-45));
  const all = await T.getAdminQueue();
  const ids = all.noAsk.map(x => x.sessionId);
  ok('it lists absences in the coming months without paging', ids.includes('soon') && ids.includes('later'), ids);
  ok('...and the last 30 days', ids.includes('recent'), ids);
  ok('...but not older ones', !ids.includes('old'), ids);
  ok('...soonest first', ids.indexOf('recent') < ids.indexOf('soon') && ids.indexOf('soon') < ids.indexOf('later'), ids);
}

console.log('\n— a blank email is not a person —');
world(); as('cara');
db.Staff.push({ _id: 'blank', title: 'Alessia', email: '', roles: 'frontdesk,coach',
  disciplines: 'group', colour: '#BFE0EE' });
db.ShiftAssignments.find(a => a.date === D1).staffEmail = '';
let fdb = await T.getFrontDesk(YM);
let fdr = fdb.rows.find(x => x.date === D1 && x.shiftId === 's1');
ok('a shift set to nobody names nobody', fdr && !fdr.staffId && !fdr.staffName,
  fdr && { id: fdr.staffId, name: fdr.staffName });
ok('...and reads as unstaffed', fdr && /kein Frontdesk/.test(fdr.status.text),
  fdr && fdr.status);
ok('...and she is not credited with its hours',
  !(fdb.totals.find(t => t.id === 'blank') || { hours: 0 }).hours,
  fdb.totals.filter(t => t.id === 'blank'));

/* The same key, reached from the other side: a class nobody is down for. */
world();
db.Staff.push({ _id: 'blank', title: 'Alessia', email: '', roles: 'coach',
  disciplines: 'group', colour: '#BFE0EE', memberId: 'm-blank' });
db.Classes.find(c => c._id === 'c1').coachEmail = '';
setFeed([SN(1, D1, '18:00', 'Group Strength', '')]);     // the studio names nobody
setMember({ _id: 'm-blank', loginEmail: 'blank@blg.ch', loginEmailVerified: true });
const bm2 = await T.getMyMonth(YM);
ok('a class with no coach is on nobody\'s month either',
  !bm2.items.some(i => i.kind === 'class'), bm2.items.filter(i => i.kind === 'class'));

console.log('\n— a handover follows the schedule too —');
world(); as('anna');
setFeed([SN(1, D2, '18:00', 'Group Strength', 'Anna Meier')]);   // D1 off that week
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('a date the feed does not run cannot be handed over', db.Sessions.length === 0, db.Sessions);
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D2 }]);
ok('...and the date it does run can', db.Sessions.length === 1, db.Sessions);

world(); as('bea');
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Bea Lang')]);     // Bea is standing in
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('the coach SportsNow names may hand the class over, not just the plan\'s',
  db.Sessions.length === 1 && db.Sessions[0].ownerId === 'bea', db.Sessions);
as('anna');
world(); as('anna');
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Bea Lang')]);
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('...and the usual coach may not, on a week she is not teaching it',
  db.Sessions.length === 0, db.Sessions);

console.log('\n— SportsNow to-dos follow who actually teaches —');
world(); as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('a handover alone asks nothing of SportsNow', db.SportsNowTasks.length === 0, db.SportsNowTasks);
let snSess = db.Sessions[0];
as('bea'); await T.requestCover(snSess._id, 'want');
as('cara'); await T.assignCover(db.CoverRequests[0]._id);
let aq = await T.getAdminQueue(YM);
ok('assigning cover opens a to-do for the keeper', (aq.sportsnow || []).length === 1, aq.sportsnow);
ok('...naming both coaches', aq.sportsnow && aq.sportsnow[0].fromName === 'Anna Meier'
  && aq.sportsnow[0].toName === 'Bea Lang', aq.sportsnow);
await T.unassignCover(snSess._id);
aq = await T.getAdminQueue(YM);
ok('taking the cover back before SportsNow was touched closes it', (aq.sportsnow || []).length === 0, aq.sportsnow);
await T.assignCover(db.CoverRequests[0]._id);
aq = await T.getAdminQueue(YM);
await T.markSportsNowDone(aq.sportsnow[0].taskId);
aq = await T.getAdminQueue(YM);
ok('done clears it', aq.sportsnow.length === 0, aq.sportsnow);
await T.cancelHandover(snSess._id);
aq = await T.getAdminQueue(YM);
ok('cancelling after SportsNow was changed asks to change it back',
  aq.sportsnow.length === 1 && aq.sportsnow[0].toName === 'Anna Meier', aq.sportsnow);

/* Chris's 15 Dec case: Bea covers, SportsNow is changed to her, she gives it
   back, Dan takes it. The keeper sees Anna → Bea, then Bea → Dan — never the
   step in between that would put Anna (who is still away) back in. */
world(); as('anna');
db.Staff.find(p => p._id === 'dan').disciplines = 'group,more';
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
snSess = db.Sessions[0];
as('bea'); await T.requestCover(snSess._id, 'want');
as('dan'); await T.requestCover(snSess._id, 'want');
as('cara'); await T.assignCover(db.CoverRequests.find(r => r.staffId === 'bea')._id);
aq = await T.getAdminQueue(YM);
await T.markSportsNowDone(aq.sportsnow[0].taskId);
as('bea'); await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
as('cara'); aq = await T.getAdminQueue(YM);
ok('a coverer giving it back adds no SportsNow to-do', aq.sportsnow.length === 0, aq.sportsnow);
await T.assignCover(db.CoverRequests.find(r => r.staffId === 'dan')._id);
aq = await T.getAdminQueue(YM);
ok('...the next assignment goes straight from the old coverer to the new one',
  aq.sportsnow.length === 1 && aq.sportsnow[0].fromName === 'Bea Lang'
  && aq.sportsnow[0].toName === (db.Staff.find(p => p._id === 'dan').title), aq.sportsnow);
await T.markSportsNowDone(aq.sportsnow[0].taskId);
await T.unassignCover(snSess._id);
aq = await T.getAdminQueue(YM);
ok('an admin taking the cover off adds none either', aq.sportsnow.length === 0, aq.sportsnow);
await T.cancelHandover(snSess._id);
aq = await T.getAdminQueue(YM);
ok('...but cancelling the handover still asks for the owner back',
  aq.sportsnow.length === 1 && aq.sportsnow[0].toName === 'Anna Meier', aq.sportsnow);

db.Staff.find(p => p._id === 'cara').roles = 'admin';
aq = await T.getAdminQueue(YM);
ok('an admin without the sportsnow role does not get the list', aq.sportsnow === null, aq.sportsnow);
await threw('...and cannot tick one off', () => T.markSportsNowDone(db.SportsNowTasks[0]._id), 'NOT_ADMIN');

console.log('\n— the front desk team leader corrects anyone\'s hours —');
world(); as('bea');
await threw('a front desk member cannot change a colleague\'s hours',
  () => T.logHours('s1', D1, 5), 'NOT_YOURS');
ok('...and gets no hours box on it',
  (await T.getFrontDesk(YM)).rows.find(r => r.date === D1).canLogHours === false);
db.Staff.find(p => p._id === 'bea').roles = 'coach,frontdesk,fdlead';
const lead = await T.logHours('s1', D1, 5);
ok('the team leader can', lead.hours === 5 && lead.override === true, lead);
const fdLead = await T.getFrontDesk(YM);
ok('...gets the hours box on every shift', fdLead.rows.every(r => r.canLogHours), fdLead.rows.map(r => r.canLogHours));
ok('...the hours still count for whoever worked it',
  (fdLead.totals.find(t => t.id === 'anna') || {}).hours === 9, fdLead.totals);
ok('...and gets the who-works-it dropdown', fdLead.canEdit === true);
await T.setShiftStaff('s1', D1, 'bea');
ok('...can put a colleague\'s shift on someone else',
  db.ShiftAssignments.find(a => a.title === 's1|' + D1).staffEmail === 'bea@blg.ch');
await T.setShiftStaff('s1', D1, 'anna');
await T.setShiftClosed('s1', D2, true);
ok('...can set kein Frontdesk',
  (db.Sessions.find(x => x.title === 's1:' + D2 || x.title === 'shift:s1:' + D2) || {}).status === 'closed');
await T.setShiftClosed('s1', D2, false);
await threw('...nor imports the plan', () => T.importShiftPlan('2027-03-02\tFD-TUE\tBea Lang', false), 'NOT_ADMIN');
db.Staff.find(p => p._id === 'bea').roles = 'coach,frontdesk';
await threw('plain front desk cannot set who works a shift', () => T.setShiftStaff('s1', D1, 'bea'), 'NOT_ADMIN');
await threw('...nor kein Frontdesk', () => T.setShiftClosed('s1', D1, true), 'NOT_ADMIN');

console.log('\n— the front desk team leader gets the front desk half of Admin —');
world();
db.Staff.push({ _id: 'lynn', title: 'Lynn Frei', email: 'lynn@blg.ch', roles: 'frontdesk,fdlead',
  disciplines: '', colour: '#123456' });
as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 },
  { kind: 'shift', refId: 's1', date: D1 }, { kind: 'shift', refId: 's1', date: D2 }]);
const clsS = db.Sessions.find(x => x.kind === 'class' && x.date === D1);
const sh1 = db.Sessions.find(x => x.kind === 'shift' && x.date === D1);
const sh2 = db.Sessions.find(x => x.kind === 'shift' && x.date === D2);
as('bea');
await T.requestCover(clsS._id, 'want');
/* A request left over from before shifts became first come, first served
   (17 Dec): still pending, still settled from Admin. */
db.CoverRequests.push({ _id: 'legacy1', title: sh1._id + '|bea', sessionId: sh1._id,
  staffId: 'bea', kind: 'want', status: 'pending' });
const clsReq = db.CoverRequests.find(r => r.sessionId === clsS._id);
const shReq = db.CoverRequests.find(r => r.sessionId === sh1._id);
await threw('plain front desk has no Admin tab', () => T.getAdminQueue(YM), 'NOT_ADMIN');
await threw('...and cannot assign a shift', () => T.assignCover(shReq._id), 'NOT_ADMIN');
as('lynn');
let lq = await T.getAdminQueue(YM);
ok('the team leader opens Admin, scoped to the front desk', lq.scope === 'frontdesk', lq.scope);
ok('...sees the handed-over shifts and nothing else',
  lq.queue.length === 1 && lq.queue[0].kind === 'shift' &&
  lq.noAsk.length === 1 && lq.noAsk[0].kind === 'shift' &&
  lq.counts.handed === 2, [lq.queue, lq.noAsk, lq.counts]);
ok('...and no SportsNow list', lq.sportsnow === null, lq.sportsnow);
await threw('...cannot assign a class', () => T.assignCover(clsReq._id), 'NOT_ADMIN');
await threw('...nor decline one', () => T.declineRequest(clsReq._id), 'NOT_ADMIN');
await threw('...nor change its cover', () => T.unassignCover(clsS._id), 'NOT_ADMIN');
await threw('...nor cancel its handover', () => T.cancelHandover(clsS._id), 'NOT_ADMIN');
ok('...the class is untouched', db.Sessions.find(x => x._id === clsS._id).status === 'open'
  && db.CoverRequests.find(r => r._id === clsReq._id).status === 'pending');
await T.assignCover(shReq._id);
ok('...assigns cover on a shift', db.Sessions.find(x => x._id === sh1._id).status === 'covered'
  && db.Sessions.find(x => x._id === sh1._id).coveredById === 'bea');
lq = await T.getAdminQueue(YM);
ok('...which then shows as covered', lq.covered.length === 1 && lq.covered[0].sessionId === sh1._id, lq.covered);
await T.unassignCover(sh1._id);
ok('...can change a shift\'s cover', db.Sessions.find(x => x._id === sh1._id).status === 'open');
await T.declineRequest(shReq._id);
ok('...can decline a shift request', db.CoverRequests.find(r => r._id === shReq._id).status === 'declined');
await T.cancelHandover(sh2._id);
ok('...can cancel a shift handover', !db.Sessions.find(x => x._id === sh2._id));
await threw('...still no Team absences', () => T.getTeamAbsences(YM), 'NOT_ADMIN');
await threw('...nor the plan import', () => T.importShiftPlan('2027-03-02\tFD-TUE\tBea Lang', false), 'NOT_ADMIN');
as('cara');
const full = await T.getAdminQueue(YM);
ok('an admin still sees classes and shifts', full.scope === 'all' &&
  full.queue.some(x => x.kind === 'class'), full.queue);

console.log('\n— front desk shifts are first come, first served —');
world();
db.Staff.push({ _id: 'lynn', title: 'Lynn Frei', email: 'lynn@blg.ch', roles: 'frontdesk,fdlead',
  disciplines: '', colour: '#123456' });
as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }, { kind: 'shift', refId: 's1', date: D1 }]);
const fcS = db.Sessions.find(x => x.kind === 'shift' && x.date === D1);
const fcC = db.Sessions.find(x => x.kind === 'class' && x.date === D1);
as('lynn');
const lb = await T.getOpenBoard(YM);
ok('the open shift is on offer', lb.mine.some(x => x.sessionId === fcS._id), lb.mine);
as('bea');
const took = await T.requestCover(fcS._id, 'want');
ok('taking a shift says it was taken', took.taken === true, took);
const fcNow = db.Sessions.find(x => x._id === fcS._id);
ok('...the shift is covered by whoever took it, no admin in between',
  fcNow.status === 'covered' && fcNow.coveredById === 'bea', fcNow);
ok('...and the request reads approved', db.CoverRequests.some(r => r.sessionId === fcS._id &&
  r.staffId === 'bea' && r.status === 'approved'), db.CoverRequests);
as('lynn');
await threw('the second person is too late', () => T.requestCover(fcS._id, 'want'), 'ALREADY_COVERED');
const lb2 = await T.getOpenBoard(YM);
ok('...and no longer sees it as open', !lb2.mine.some(x => x.sessionId === fcS._id), lb2.mine);
as('bea');
const asked = await T.requestCover(fcC._id, 'want');
ok('a class is still only a request', !asked.taken &&
  db.Sessions.find(x => x._id === fcC._id).status === 'open', asked);
as('cara');
const fq = await T.getAdminQueue(YM);
ok('Admin shows the taken shift as covered, nothing waiting for it',
  fq.covered.some(x => x.sessionId === fcS._id) && !fq.queue.some(x => x.sessionId === fcS._id), fq);

console.log('\n— front desk plan import —');
world(); as('anna');
await threw('a non-admin importing', () => T.importShiftPlan('2027-03-02\tFD-TUE\tBea Lang', false), 'NOT_ADMIN');
as('cara');
const D3 = '2027-03-16';
const excel = [
  'Datum\tWochentag\tSchicht\tStart\tEnde\tMitarbeiter 1\tStunden-Override 1',
  '02.03.2027\tDi\tFD-TUE\t16:00:00\t20:00:00\tBea\t',          // change Anna -> Bea (first name)
  '09.03.2027\tDi\tFD-TUE\t16:00:00\t20:00:00\tAnna Meier\t',   // unchanged
  '16.03.2027\tDi\tFD-TUE\t16:00:00\t20:00:00\tanna meier\t2',  // new
  '23.03.2027\tDi\tFD-TUE\t16:00:00\t20:00:00\t\t',             // blank: skipped
  '06.01.2026\tDi\tFD-TUE\t16:00:00\t20:00:00\tBea\t'           // past: skipped
].join('\n');
const planBefore = JSON.stringify(db.ShiftAssignments);
let rep = await T.importShiftPlan(excel, false);
ok('check reads the Excel rows', rep.rowsRead === 5, rep);
ok('check lists only real changes', rep.changes.length === 2 &&
  rep.changes[0].to === 'Bea Lang' && rep.changes[0].from === 'Anna Meier' &&
  rep.changes[1].date === D3 && rep.changes[1].from === '', rep.changes);
ok('check counts unchanged, blank and past', rep.same === 1 && rep.blank === 1 && rep.past === 1, rep);
ok('check writes nothing', JSON.stringify(db.ShiftAssignments) === planBefore);
rep = await T.importShiftPlan(excel, true);
ok('import applies', rep.applied === true);
ok('Bea now on the 2nd', db.ShiftAssignments.find(a => a.title === 's1|' + D1).staffEmail === 'bea@blg.ch');
ok('the 16th added once', db.ShiftAssignments.filter(a => a.title === 's1|' + D3).length === 1);
rep = await T.importShiftPlan(excel, true);
ok('re-import changes nothing and duplicates nothing',
  rep.changes.length === 0 && db.ShiftAssignments.length === 3, [rep.changes, db.ShiftAssignments.length]);
rep = await T.importShiftPlan('09.03.2027\tDi\tFD-TUE\tkein Frontdesk', true);
ok('"kein Frontdesk" empties the shift', db.ShiftAssignments.find(a => a.title === 's1|' + D2).staffEmail === '');
rep = await T.importShiftPlan('02.03.2027\tDi\tFD-TUE\tZoe\n03.03.2027\tMi\tFD-TUE\tBea\n04.03.2027\tDo\tXX\tBea', false);
ok('unknown name, wrong weekday and unknown code are reported', rep.errorCount === 3, rep.errors);
await threw('importing with errors', () => T.importShiftPlan('02.03.2027\tDi\tFD-TUE\tZoe', true), 'IMPORT_HAS_ERRORS');

world(); as('anna');
await T.recordAbsences([{ kind: 'shift', refId: 's1', date: D1 }]);
as('cara');
await T.importShiftPlan('2027-03-02;FD-TUE;Bea Lang', true);
const hs = db.Sessions.find(x => x.date === D1);
ok('an import onto a handed-over shift settles the handover',
  hs && hs.status === 'covered' && hs.coveredById === 'bea', hs);

console.log('\n— SportsNow week (the schedule, read from SportsNow) —');
world();
const SN_ROW = (name, time, team) => ({ name, date: D1, time_begin: time, time_end: '19:00',
  team, location_name: 'BLG', level: 'x',
  book_now_link: 'https://www.sportsnow.ch/de/providers/blg-sports-club/service_sessions/9911/bookings/new' });
setFeed([
  SN_ROW('Group Strength', '18:00', 'Anna  Meier'),   // double space, known coach
  SN_ROW('Pilates', '19:00', 'Bea Lang'),
  SN_ROW('Open Gym', '20:00', 'BLG Sports Club'),     // nobody on it
  SN_ROW('Yoga Flow', '21:00', 'Zoe Unknown')         // not on the staff list
]);
as('anna');
ok('a coach may read the schedule — it is the schedule everyone reads now',
  (await T.getSportsNowWeek(D1)).days.length === 7);
as('cara');
FETCH_CALLS.length = 0;
let sn = await T.getSportsNowWeek(D1);
ok('asks SportsNow for that week by query string, POST, empty body',
  FETCH_CALLS.length === 1 && FETCH_CALLS[0].method === 'post' && FETCH_CALLS[0].body === '{}' &&
  /live_calendar\?date=2027-03-01$/.test(FETCH_CALLS[0].url), FETCH_CALLS);
ok('the week is Monday to Sunday whatever day was asked for',
  sn.days.length === 7 && sn.days[0].date === '2027-03-01' && sn.days[6].date === '2027-03-07',
  [sn.days[0].date, sn.days[6].date]);
let tue = sn.days.find(d => d.date === D1);
ok('every lesson of the day is there, earliest first',
  tue.items.map(i => i.time).join(',') === '18:00,19:00,20:00,21:00' && sn.classes === 4,
  tue.items.map(i => i.time));
ok('a known coach gets their own colour and the staff spelling',
  (tue.items[0] || {}).who === 'Anna Meier' && tue.items[0].colour === '#112233', tue.items[0]);
ok('the studio name means nobody is on it',
  tue.items[2].who === '' && tue.items[2].colour === null, tue.items[2]);
ok('a coach the staff list does not have has no colour',
  tue.items[3].who === 'Zoe Unknown' && tue.items[3].colour === null, tue.items[3]);
ok('the lesson id comes from the booking link', tue.items[0].snId === '9911', tue.items[0]);
ok('the week\'s coaches come back for the legend, in their colours — and a ' +
  'colour that is really a style attribute is neutralised, not passed on',
  sn.coaches.map(c => c.name + ':' + c.colour).join(',') ===
  'Anna Meier:#112233,Bea Lang:#B9B9C6,Zoe Unknown:null', sn.coaches);
ok('only the unknown name is flagged, once',
  sn.unknownCoaches.join(',') === 'Zoe Unknown', sn.unknownCoaches);
ok('nothing is written anywhere', db.Sessions.length === 0 && db.Classes.length === 1);

setFeed(new Error('network down'));
await threw('a feed that will not answer', () => T.getSportsNowWeek(D1), 'SPORTSNOW_UNREACHABLE');
setFeed(500);
await threw('a feed answering with an error', () => T.getSportsNowWeek(D1), 'SPORTSNOW_UNREACHABLE');
setFeed([]);
sn = await T.getSportsNowWeek(D1);
ok('an empty week still comes back with seven days', sn.days.length === 7 && sn.classes === 0);

console.log('\n— the weekly SportsNow check —');
world(); as('cara');
const TODAY = new Date();
const iso = d => d.toISOString().slice(0, 10);
const soon = n => { const d = new Date(TODAY); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const L = (id, date, time, name, team) => ({ name, date, time_begin: time, time_end: '19:00',
  team, book_now_link: `https://www.sportsnow.ch/de/providers/blg-sports-club/service_sessions/${id}/bookings/new` });
/* The job asks for sixteen weeks; the mock answers the same rows every time,
   so each lesson is seen once per week it falls in — only dates inside the
   window count, and these two are in this week.

   The check now does two jobs at once: it compares the feed against last
   week's picture (these assertions) and it compares the feed against the
   Classes plan (the section after this one). Keep them apart here, or every
   lesson the little test world has no class row for turns up as noise. */
const LESSON = /^(added|cancelled|coach|moved|renamed)$/;
const lessonChanges = r => r.changes.filter(c => LESSON.test(c.kind));
const lessonRows = () => db.SnChanges.filter(c => LESSON.test(c.kind));
setFeed([L(1, soon(1), '18:00', 'Group Strength', 'Anna Meier'),
         L(2, soon(2), '19:00', 'Pilates', 'Bea Lang')]);
let run = await T.checkSportsNowNow();
ok('the first run asks SportsNow for sixteen weeks at once', FETCH_CALLS.length === 16, FETCH_CALLS.length);
ok('the first run only takes the picture, it does not cry "new"',
  run.baseline === true && lessonChanges(run).length === 0, run);
ok('the plan is written down', db.SnLessons.length === 2, db.SnLessons);
ok('and nothing is reported yet', lessonRows().length === 0, db.SnChanges);

run = await T.checkSportsNowNow();
ok('a second run with nothing changed says nothing',
  run.added === 0 && run.cancelled === 0 && run.changes.length === 0, run);
ok('and writes nothing', lessonRows().length === 0, lessonRows().length);

setFeed([L(1, soon(1), '18:00', 'Group Strength', 'Anna Meier'),
         L(2, soon(2), '19:00', 'Pilates', 'Bea Lang'),
         L(3, soon(2), '20:00', 'Yoga', 'Anna Meier')]);
run = await T.checkSportsNowNow();
ok('a lesson added later is reported', run.added === 1 && lessonRows().length === 1 &&
  /New: Yoga/.test(lessonRows()[0].text), db.SnChanges.map(c => c.text));
ok('running it twice in a day does not double the list',
  (await T.checkSportsNowNow(), lessonRows().length) === 1, lessonRows().length);

setFeed([L(1, soon(1), '18:00', 'Group Strength', 'Bea Lang')]);   // coach swap + two gone
run = await T.checkSportsNowNow();
ok('a coach swap is noticed', run.coach === 1 &&
  /Anna Meier → Bea Lang/.test((run.changes.find(c => c.kind === 'coach') || {}).text || ''), run.changes);
ok('a lesson that vanished counts as cancelled', run.cancelled === 2 &&
  /Cancelled: Pilates/.test((run.changes.find(c => c.kind === 'cancelled') || {}).text || ''), run.changes);
ok('the written-down plan follows', db.SnLessons.length === 1 &&
  db.SnLessons[0].coach === 'Bea Lang', db.SnLessons);

setFeed([L(1, soon(3), '07:00', 'Group Strength', 'Bea Lang')]);
run = await T.checkSportsNowNow();
ok('a moved lesson is noticed once, as moved', run.other === 1 &&
  /Moved: Group Strength/.test((run.changes[0] || {}).text || ''), run.changes);

const beforePast = db.SnLessons.length;
setFeed([L(9, '2020-01-06', '18:00', 'Old Class', 'Anna Meier'),
         L(1, soon(3), '07:00', 'Group Strength', 'Bea Lang')]);
run = await T.checkSportsNowNow();
ok('the past is left alone', run.added === 0 && db.SnLessons.length === beforePast, run);

delete db.SnChanges; delete db.SnLessons;
setFeed([L(1, soon(1), '18:00', 'Group Strength', 'Anna Meier')]);
ok('the schedule still opens with no store behind it',
  (await T.getSportsNowWeek(soon(1))).days.length === 7);
await threw('but the check says what is missing', () => T.checkSportsNowNow(), 'SPORTSNOW_NO_STORE');
seed('SnLessons', []); seed('SnChanges', []);
await T.checkSportsNowNow();          // baseline
setFeed([L(1, soon(1), '18:00', 'Group Strength', 'Bea Lang')]);   // one real change
await T.checkSportsNowNow();

as('anna');
await threw('a non-admin running the check', () => T.checkSportsNowNow(), 'NOT_ADMIN');
as('cara');
const week = await T.getSportsNowWeek(soon(1));
ok('the change log stays in the collections and off the screen',
  week.changes === undefined && db.SnChanges.length > 0, db.SnChanges.length);

/* Tanja taught a Saturday Sculpt for three weeks that TeamHub had never heard
   of: SportsNow gained the class after the plan was imported, and nothing
   carried it across. My Month, handovers and cover all hang off a Classes
   row, so for her the class simply did not exist. */
console.log('\n— the plan catches up with SportsNow —');
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
const planRows = () => db.SnChanges.filter(c => /^class-/.test(c.kind));
const cls = (wd, start) => db.Classes.filter(c => Number(c.weekday) === wd && c.start === start);
/* A lesson repeating every seven days from `first`, `n` times. */
/* Ids have to be numbers: the lesson id is parsed out of the booking link
   with \d+, and a lesson without one is dropped before the comparison. */
const series = (base, first, n, time, name, team) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(L(base + i, soon(first + i * 7), time, name, team));
  return out;
};
const wdOf = ds => { const w = new Date(ds + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };
const WD_WEEKLY = wdOf(soon(3)), WD_ONCE = wdOf(soon(5)), WD_MONTHLY = wdOf(soon(4));

setFeed([].concat(
  series(7000, 3, 14, '11:10', 'Sculpt', 'Dan Klein'),             // weekly, new
  [L(7100, soon(5), '09:00', 'Run for Cookies', 'Anna Meier')],    // a one-off
  [0, 1, 2].map(i => L(7200 + i, soon(4 + i * 28), '12:30', 'Full Simulation', 'Anna Meier'))
));
let p = await T.checkSportsNowNow();

ok('a class SportsNow runs weekly joins the plan as a weekly class',
  cls(WD_WEEKLY, '11:10').length === 1 && cls(WD_WEEKLY, '11:10')[0].dates === '', cls(WD_WEEKLY, '11:10'));
ok('...with the coach SportsNow names most often',
  cls(WD_WEEKLY, '11:10')[0].coachEmail === 'dan@blg.ch', cls(WD_WEEKLY, '11:10')[0]);
ok('...and its length taken from the lesson, not guessed',
  cls(WD_WEEKLY, '11:10')[0].minutes === 470, cls(WD_WEEKLY, '11:10')[0].minutes);
ok('a one-off does NOT become a weekly class',
  cls(WD_ONCE, '09:00').length === 1 && cls(WD_ONCE, '09:00')[0].dates === soon(5),
  cls(WD_ONCE, '09:00'));
ok('a monthly fixture does not either — three in sixteen weeks is not weekly',
  cls(WD_MONTHLY, '12:30').length === 1 &&
  cls(WD_MONTHLY, '12:30')[0].dates.split(',').length === 3, cls(WD_MONTHLY, '12:30'));
ok('every addition is written down', planRows().length === 3, planRows().map(r => r.text));
ok('a class already in the plan is left alone',
  db.Classes.filter(c => c._id === 'c1').length === 1 &&
  db.Classes.find(c => c._id === 'c1').coachEmail === 'anna@blg.ch');

const countBefore = db.Classes.length;
await T.checkSportsNowNow();
ok('running it again adds nothing a second time', db.Classes.length === countBefore,
  db.Classes.length + ' vs ' + countBefore);

/* The occasional class gains a date: that is the whole point of keeping it as
   a list rather than a weekly row. */
setFeed([L(7299, soon(4 + 3 * 28), '12:30', 'Full Simulation', 'Anna Meier')]);
await T.checkSportsNowNow();
ok('a new date on an occasional class is added to its list',
  cls(WD_MONTHLY, '12:30')[0].dates.indexOf(soon(4 + 3 * 28)) >= 0,
  cls(WD_MONTHLY, '12:30')[0].dates);

/* The plan's title drifts from the feed's — "Kettlebell Functional" against
   "Kettlebell Functional Fitness". Same weekday, same time, same class. */
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
db.Classes[0].title = 'Group Strength';
setFeed(series(7300, 0, 14, '18:00', 'Group Strength Circuit', 'Anna Meier')
  .filter(r => wdOf(r.date) === 2));
await T.checkSportsNowNow();
ok('a renamed class is not added a second time under its new name',
  db.Classes.filter(c => Number(c.weekday) === 2 && c.start === '18:00').length === 1,
  db.Classes.filter(c => Number(c.weekday) === 2));

/* Two classes share the Sunday 10:00 slot, and the feed calls the run "BLG
   Free Community Run" while the plan calls it "BLG Community Run". Matching
   on the title alone would add a second Sunday run every week. */
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
seed('Classes', [
  { _id: 'r1', title: 'Fullbody Strength', weekday: 7, start: '10:00', minutes: 55,
    discipline: 'group', coachEmail: 'anna@blg.ch' },
  { _id: 'r2', title: 'BLG Community Run', weekday: 7, start: '10:00', minutes: 60,
    discipline: '', coachEmail: 'bea@blg.ch' }
]);
const sun = n => { let d = soon(n); while (wdOf(d) !== 7) d = soon(++n); return n; };
const S0 = sun(1);
setFeed([].concat(
  series(7500, S0, 12, '10:00', 'BLG Free Community Run', 'Bea Lang'),
  series(7600, S0, 12, '10:00', 'Fullbody Strength', 'Anna Meier')
));
await T.checkSportsNowNow();
ok('a longer name in the feed matches the plan\'s shorter one in the same slot',
  db.Classes.filter(c => Number(c.weekday) === 7 && c.start === '10:00').length === 2,
  db.Classes.filter(c => Number(c.weekday) === 7).map(c => c.title));

/* Two classes in one slot, and the feed's name for one of them is a longer
   wording rather than a longer version of the same words. Half the shorter
   name repeated is enough to call it the same class. */
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
seed('Classes', [
  { _id: 'a1', title: 'Advanced HYROX Comp', weekday: 6, start: '12:00', minutes: 90,
    discipline: 'group', coachEmail: 'anna@blg.ch' },
  { _id: 'a2', title: 'Booty & Core', weekday: 6, start: '12:00', minutes: 55,
    discipline: 'group', coachEmail: 'bea@blg.ch' }
]);
const sat = n => { let m = n; while (wdOf(soon(m)) !== 6) m++; return m; };
const T0 = sat(1);
setFeed([].concat(
  series(7700, T0, 12, '12:00', 'Advanced Hyrox Competition Class - Only for Competitors', 'Anna Meier'),
  series(7800, T0, 12, '12:00', 'Booty & Core', 'Bea Lang')
));
await T.checkSportsNowNow();
ok('a differently worded name in a shared slot is still the same class',
  db.Classes.filter(c => Number(c.weekday) === 6 && c.start === '12:00').length === 2,
  db.Classes.filter(c => Number(c.weekday) === 6).map(c => c.title));

/* ...but two genuinely different classes at one time stay two. */
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
seed('Classes', [
  { _id: 'b1', title: 'Pilates', weekday: 6, start: '10:00', minutes: 55,
    discipline: 'more', coachEmail: 'dan@blg.ch' }
]);
setFeed([].concat(
  series(7900, T0, 12, '10:00', 'Pilates', 'Dan Klein'),
  series(8000, T0, 12, '10:00', 'Team Up', 'Anna Meier')
));
await T.checkSportsNowNow();
ok('two classes sharing a slot with nothing in common stay two',
  db.Classes.filter(c => Number(c.weekday) === 6 && c.start === '10:00').length === 2 &&
  db.Classes.some(c => c.title === 'Team Up'),
  db.Classes.filter(c => Number(c.weekday) === 6).map(c => c.title));

/* A coach the staff list does not have must not be guessed at. */
world(); as('cara'); seed('SnLessons', []); seed('SnChanges', []);
setFeed(series(7400, 3, 14, '06:30', 'Sunrise Yoga', 'Somebody Else'));
const planRun = await T.checkSportsNowNow();
ok('a class whose coach is nobody on the staff list is added without one',
  cls(WD_WEEKLY, '06:30').length === 1 && cls(WD_WEEKLY, '06:30')[0].coachEmail === '',
  cls(WD_WEEKLY, '06:30'));
ok('...and says so rather than quietly assigning it',
  planRun.planUnresolved === 1 && /NO COACH/.test(planRows().map(x => x.text).join(' ')),
  planRows().map(x => x.text));
ok('...which leaves it on nobody\'s month until an admin says whose it is',
  (as('anna'), (await T.getMyMonth((new Date()).toISOString().slice(0, 7)))
    .items.filter(i => /Sunrise Yoga/.test(i.name)).length) === 0);


console.log('\n— a weekly class is one series, not one lesson (13 Oct) —');
world(); as('anna');
setFeed([SN(1, '2027-03-02', '18:00', 'Group Strength', 'Anna Meier'),
         SN(1, '2027-03-09', '18:00', 'Group Strength', 'Anna Meier'),
         SN(1, '2027-03-16', '18:00', 'Group Strength', 'Anna Meier'),
         SN(1, '2027-03-23', '18:00', 'Group Strength', 'Anna Meier'),
         SN(1, '2027-03-30', '18:00', 'Group Strength', 'Anna Meier')]);
const tuesdays = (await T.getMyMonth(YM)).items.filter(i => i.kind === "class");
ok('every Tuesday of the series is on the month, not just the first', tuesdays.length === 5,
  tuesdays.map(i => i.date));

console.log('\n— an empty SportsNow answer is not a quiet week (12 Oct) —');
world(); as('anna');
/* The snapshot says the week of D1 had a lesson; SportsNow now says nothing. */
db.SnLessons.push({ _id: 'snap1', snId: '1', name: 'Group Strength', date: D1, time: '18:00' });
setFeed([]);
const em = await T.getMyMonth(YM);
ok('a month whose week comes back empty still opens, and names that week',
  (em.doubtfulWeeks || []).join() === '2027-03-01' &&
  em.items.filter(i => i.kind === 'class').length === 0, em.doubtfulWeeks);
ok('...after asking SportsNow a second time', FETCH_CALLS.filter(c => /2027-03-01/.test(c.url)).length === 2,
  FETCH_CALLS.map(c => c.url));
await threw('a handover checked against an empty week',
  () => T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]), 'SPORTSNOW_EMPTY');
ok('...saves nothing', db.Sessions.length === 0, db.Sessions);
db.SnLessons.length = 0;
const quiet = await T.getMyMonth(YM);
ok('a week the snapshot has nothing for is believed', quiet.items.filter(i => i.kind === 'class').length === 0);

console.log('\n— a handover says what it did not save —');
world(); as('anna');
let ra = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }, { kind: 'class', refId: 'c1', date: D1.slice(0, 8) + '03' }]);
ok('one saved, one not running that day', ra.created === 1 && ra.asked === 2 && ra.refused.notRunning === 1, ra);
ra = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('again: already handed over', ra.created === 0 && ra.refused.already === 1, ra);
as('bea');
ra = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D2 }]);
ok('somebody else\'s class: not yours', ra.created === 0 && ra.refused.notYours === 1, ra);

console.log('\n— the test account lives in its own world —');
world();
db.Staff.push({ _id: 'tst', title: 'Test', email: 'test@blg.ch', roles: 'coach,test',
  disciplines: 'group,more', colour: '#000000', mirrors: 'Anna Meier' });
db.Staff.find(p => p._id === 'cara').roles = 'admin,sportsnow,tester';
db.Staff.push({ _id: 'eve', title: 'Eve Admin', email: 'eve@blg.ch', roles: 'admin', disciplines: '' });
const tm = (as('test'), await T.getMyMonth(YM));
ok('test sees the mirrored coach\'s classes', tm.items.filter(i => i.kind === 'class').length === 2,
  tm.items.map(i => i.kind + i.date));
ok('...but not her front desk shifts', tm.items.filter(i => i.kind === 'shift').length === 0);
ok('...and knows it is a test account', tm.me.test === true && tm.me.mirrors === 'Anna Meier', tm.me);
ra = await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
ok('test can hand one over', ra.created === 1, ra);
const ts = db.Sessions[0];
ok('...as a test session', /^test\|/.test(ts.title) && ts.ownerId === 'tst', ts);
as('anna');
const am2 = await T.getMyMonth(YM);
const annaRow = am2.items.find(i => i.kind === 'class' && i.date === D1);
ok('the real coach\'s month is untouched', annaRow && annaRow.state === 'planned', annaRow);
ok('she can still hand over the same class herself',
  (await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }])).created === 1);
const realS = db.Sessions.find(x => !/^test\|/.test(x.title));
/* The board looks 90 days ahead and the little world lives in 2027, so the
   two sessions are moved to the next Tuesday for the board checks only. */
const nearTue = (() => { const d = new Date(); do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 2);
  return d.toISOString().slice(0, 10); })();
const moveNear = on => [ts, realS].forEach(x => { x.date = on ? nearTue : D1; });
moveNear(true);
as('bea');
let ob = await T.getOpenBoard();
ok('real staff see the real handover only', ob.mine.length === 1 && ob.mine[0].sessionId === realS._id,
  ob.mine);
await threw('...and cannot ask for the test one', () => T.requestCover(ts._id, 'want'), 'NOT_FOUND');
moveNear(false);
as('eve');
let aq2 = await T.getAdminQueue(YM);
ok('an admin who is not a tester never sees it',
  aq2.noAsk.concat(aq2.queue).every(x => x.sessionId !== ts._id) && aq2.counts.handed === 1, aq2.counts);
ok('...nor in team absences', (await T.getTeamAbsences(YM)).people.every(p => p.name !== 'Test'));
/* The tester asks for it and assigns it: one test account is enough. */
db.Staff.find(p => p._id === 'cara').roles = 'admin,coach,sportsnow,tester';
db.Staff.find(p => p._id === 'cara').disciplines = 'group';
moveNear(true);
as('cara');
ob = await T.getOpenBoard();
ok('the tester sees the test handover on the board, marked', ob.mine.some(x => x.sessionId === ts._id && x.test === true), ob.mine);
await T.requestCover(ts._id, 'want');
moveNear(false);
aq2 = await T.getAdminQueue(YM);
const tq = aq2.queue.find(x => x.sessionId === ts._id);
ok('the tester sees it in the queue, marked TEST', tq && tq.test === true, aq2.queue);
const tasksBefore = db.SportsNowTasks.length;
await T.assignCover(tq.requests[0].requestId);
ok('assigning it creates no SportsNow to-do', db.SportsNowTasks.length === tasksBefore, db.SportsNowTasks);
as('test');
const tAfter = await T.getMyMonth(YM);
ok('the test account sees it covered, by the tester', (tAfter.items.find(i => i.date === D1 && i.kind === 'class') || {}).state === 'covered', tAfter.items);
as('cara');
ok('the tester\'s own month stays real', (await T.getMyMonth(YM)).items.every(i => i.state !== 'covering'));
const tabs = await T.getTeamAbsences(YM);
ok('a tester sees the test account in team absences',
  tabs.people.some(p => p.name === 'Test') && tabs.total === 2, { total: tabs.total, people: tabs.people.map(p => p.name) });

/* ---------------------------------------------------------------------------
   14 October review. A clock the test can move: the weekly check reads
   `new Date()`, and the bugs below only show once a Monday has gone by. */
{   // own scope: nothing here clashes with the sections above
const RealDate = Date;
const clockAt = iso => {
  const t = RealDate.parse(iso);
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(t); }
    static now() { return t; }
  };
};
const clockBack = () => { globalThis.Date = RealDate; };
const plus = (ds, n) => new RealDate(RealDate.parse(ds + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/* Every Tuesday from `first`, `n` of them, one series — as SportsNow has it. */
/* Plus a Thursday class nobody touches, so cancelling one Tuesday does not
   empty its whole week (a real week has about 37 lessons). */
const tuesdaysFrom = (first, n, skip = []) => Array.from({ length: n }, (_, i) => plus(first, 7 * i))
  .filter(d => !skip.includes(d)).map(d => SN(500, d, '18:00', 'Group Strength', 'Anna Meier'))
  .concat(Array.from({ length: n }, (_, i) => SN(600, plus(first, 7 * i + 2), '09:00', 'Pilates', 'Bea Lang')));

console.log('\n— the Monday window moves on a week —');
world(); as('cara');
clockAt('2026-10-12T02:00:00Z');                       // a Monday
setFeed(tuesdaysFrom('2026-10-13', 30), { byWeek: true });
await T.checkSportsNowNow();                           // baseline
clockAt('2026-10-19T02:00:00Z');                       // next Monday, nothing changed
let wk = await T.checkSportsNowNow();
ok('the week the window gains is not reported as new classes', wk.added === 0,
  wk.changes.map(c => c.text));
clockAt('2026-10-26T02:00:00Z');
setFeed(tuesdaysFrom('2026-10-13', 30, ['2026-11-10']), { byWeek: true });   // the studio cancels one
wk = await T.checkSportsNowNow();
ok('a cancelled lesson is reported as cancelled, not as "moved" to the far end',
  wk.cancelled === 1 && wk.other === 0, wk.changes.map(c => c.kind + ': ' + c.text));
clockBack();

console.log('\n— a closed week does not break December for good —');
world(); as('cara');
clockAt('2026-12-07T02:00:00Z');
setFeed(tuesdaysFrom('2026-10-13', 30), { byWeek: true });
await T.checkSportsNowNow();                           // the snapshot sees Christmas classes
const shut = ['2026-12-22', '2026-12-29', '2026-12-24', '2026-12-31'];
setFeed(tuesdaysFrom('2026-10-13', 30, shut).filter(l => !shut.includes(l.date)), { byWeek: true });   // then the studio closes
let job = 'ok'; try { await T.checkSportsNowNow(); } catch (e) { job = e.message; }
ok('the Monday check still runs', job === 'ok', job);
ok('...and records the closed lessons as cancelled', db.SnChanges.filter(c => c.kind === 'cancelled').length === 4,
  db.SnChanges.map(c => c.text));
as('anna');
let dec = null; try { dec = await T.getMyMonth('2026-12'); } catch (e) { dec = e.message; }
ok('December opens for the coach', dec && Array.isArray(dec.items) &&
  dec.items.filter(i => i.kind === 'class').length === 3, dec && dec.items ? dec.items.map(i => i.date) : dec);
clockAt('2027-02-01T09:00:00Z');                       // long after, the snapshot rows are still there
dec = null; try { dec = await T.getMyMonth('2026-12'); } catch (e) { dec = e.message; }
ok('...and still opens in February, for payroll', dec && Array.isArray(dec.items), dec);
clockBack();

console.log('\n— an empty feed is not mistaken for a closure —');
world(); as('cara');
clockAt('2026-12-07T02:00:00Z');
setFeed(tuesdaysFrom('2026-10-13', 30), { byWeek: true });
await T.checkSportsNowNow();
const snapBefore = db.SnLessons.length, chBefore = db.SnChanges.length;
setFeed([], { byWeek: true });                         // SportsNow answers every week empty
let blank = 'ok'; try { await T.checkSportsNowNow(); } catch (e) { blank = e.message; }
ok('a run where every week is empty is refused', blank === 'SPORTSNOW_EMPTY', blank);
ok('...and leaves the snapshot and the change log alone',
  db.SnLessons.length === snapBefore && db.SnChanges.length === chBefore,
  { snap: [snapBefore, db.SnLessons.length], changes: [chBefore, db.SnChanges.length] });
clockBack();

console.log('\n— the test world stays out of payroll —');
world();
db.Staff.push({ _id: 'tst', title: 'Test', email: 'test@blg.ch', roles: 'coach,test',
  disciplines: 'group', mirrors: 'Anna Meier' });
as('test');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }]);
const ts2 = await T.recordAbsences([{ kind: 'shift', refId: 's1', date: D1 }]);
ok('a test account cannot hand over the mirrored coach\'s front desk shift', ts2.created === 0, ts2);
db.Sessions.push({ _id: 'tshift', title: 'test|shift:s1:' + D1, kind: 'shift', refId: 's1', date: D1,
  ownerId: 'tst', status: 'open', coveredById: null });   // as if it had got through
as('cara');
const fd2 = await T.getFrontDesk(YM);
ok('front desk hours (payroll) ignore test sessions',
  (fd2.totals.find(t => t.id === 'anna') || {}).hours === 8, fd2.totals);
as('bea');
const wk2 = await T.getWeek('2027-03-01');
ok('the built schedule ignores test sessions',
  wk2.days[1].classes.concat(wk2.days[1].shifts).every(c => c.tone !== 'open'), wk2.days[1]);

console.log('\n— a test account named after the coach it mirrors —');
world();
db.Staff.push({ _id: 'tst', title: 'Anna Meier Test', email: 'test@blg.ch', roles: 'coach,test',
  disciplines: 'group', mirrors: 'Anna Meier' });
db.Classes[0].coachEmail = '';                         // SportsNow alone says whose class it is
as('anna');
ok('does not empty her month', (await T.getMyMonth(YM)).items.filter(i => i.kind === 'class').length === 2);
as('test');
ok('...and still mirrors her', (await T.getMyMonth(YM)).items.filter(i => i.kind === 'class').length === 2);

console.log('\n— two classes, same name, same hour —');
world();
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Anna Meier'),
         SN(2, D1, '18:00', 'Group Strength', 'Bea Lang')]);
as('bea');
ok('the second coach keeps hers', (await T.getMyMonth(YM)).items.filter(i => i.kind === 'class').length === 1);

console.log('\n— an occasional class SportsNow added mid-week —');
world();
db.Classes[0].dates = D1;                             // the plan knows one date
setFeed([SN(1, D1, '18:00', 'Group Strength', 'Anna Meier'),
         SN(1, D2, '18:00', 'Group Strength', 'Anna Meier')]);   // SportsNow already runs a second
as('anna');
ok('the coach can hand over the new date', (await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D2 }])).created === 1);
as('bea');
let rc = 'ok'; try { await T.requestCover(db.Sessions[0]._id, 'want'); } catch (e) { rc = e.message; }
ok('...and a colleague can ask to cover it before Monday\'s check', rc === 'ok', rc);

console.log('\n— Open classes is split by trade —');
world();
db.Staff.push({ _id: 'fia', title: 'Fia Graf', email: 'fia@blg.ch', roles: 'frontdesk', disciplines: '', colour: '#123456' });
as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: D1 }, { kind: 'shift', refId: 's1', date: D1 }]);
{ const d = new Date(); do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 2);
  const near = d.toISOString().slice(0, 10); db.Sessions.forEach(x => { x.date = near; }); }  // inside the 90-day board
const kinds = b => b.mine.map(x => x.kind).sort().join(',');
as('fia');  let tb = await T.getOpenBoard();
ok('front desk only sees the shift, not the class', kinds(tb) === 'shift', tb.mine);
as('dan');  tb = await T.getOpenBoard();
ok('a coach (not cleared for group) sees neither', kinds(tb) === '', tb.mine);
as('bea');  tb = await T.getOpenBoard();
ok('coach + front desk sees both', kinds(tb) === 'class,shift', tb.mine);
ok('...and can take both', tb.mine.every(x => x.canTake === true), tb.mine);
as('cara'); tb = await T.getOpenBoard();
ok('an admin sees both', kinds(tb) === 'class,shift', tb.mine);
ok('...read-only where she is not cleared', tb.mine.every(x => x.canTake === false), tb.mine);
let ar = 'ok'; try { await T.requestCover(tb.mine[0].sessionId, 'want'); } catch (e) { ar = e.message; }
ok('...and still cannot request them', ar !== 'ok', ar);
db.Sessions.forEach(x => { x.status = 'covered'; x.coveredById = 'bea'; });
as('fia');  tb = await T.getOpenBoard();
ok('already covered: front desk sees only the shift', tb.covered.length === 1 && /Front desk/.test(tb.covered[0].name), tb.covered);
as('dan');  tb = await T.getOpenBoard();
ok('already covered: a coach sees only the class', tb.covered.length === 1 && !/Front desk/.test(tb.covered[0].name), tb.covered);
as('cara'); tb = await T.getOpenBoard();
ok('already covered: an admin sees both', tb.covered.length === 2, tb.covered);

console.log('\n— a shift can have a first day (Shifts.validFrom) —');
world();
db.Shifts[0].validFrom = D2;                          // the Tuesday shift only starts on D2
as('cara');
const vf = await T.getFrontDesk(YM);
ok('no row before its first day', !vf.rows.some(r => r.shiftId === 's1' && r.date === D1), vf.rows);
ok('...a row from its first day on', vf.rows.some(r => r.shiftId === 's1' && r.date === D2), vf.rows);
await threw('cannot be staffed before it starts', () => T.setShiftStaff('s1', D1, 'bea'), 'BAD_INPUT');
await threw('...nor closed', () => T.setShiftClosed('s1', D1, true), 'BAD_INPUT');
const vfi = await T.importShiftPlan('02.03.2027\tDi\tFD-TUE\t16:00:00\t20:00:00\tBea\t', false);
ok('import says it only starts on its first day',
  vfi.errors.some(e => /only starts on 2027-03-09/.test(e)), vfi.errors);
as('anna');
const vfm = await T.getMyMonth(YM);
ok('not on My month before it starts', !vfm.items.some(i => i.kind === 'shift' && i.date === D1), vfm.items);
db.Shifts[0].validFrom = '';
as('cara');
ok('empty validFrom = always', (await T.getFrontDesk(YM)).rows.some(r => r.shiftId === 's1' && r.date === D1));

console.log('\n— the calendar feed (Add to calendar) —');
world();
{ const d = new Date(); do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 2);
  globalThis.__nearTue = d.toISOString().slice(0, 10); }
const NT = globalThis.__nearTue, NYM = NT.slice(0, 7);
setFeed([SN(1, NT, '18:00', 'Group Strength', 'Anna Meier')]);
db.ShiftAssignments.push({ title: 's1|' + NT, date: NT, shiftId: 's1', staffEmail: 'anna@blg.ch' });
as('anna');
const cm = await T.getMyMonth(NYM);
const tok = (db.Staff.find(x => x._id === 'anna') || {}).calToken;
ok('My month carries a calendar link', /^https:\/\/www\.blgsports\.ch\/_functions\/teamhubCal\/[A-Za-z0-9]{32}\.ics$/.test(cm.calUrl || ''), cm.calUrl);
ok('...with the token stored on the Staff row', tok && cm.calUrl.includes(tok), tok);
ok('...and the same link next time', (await T.getMyMonth(NYM)).calUrl === cm.calUrl);
let ics = await T.calendarFeed(tok);
const nd = NT.replace(/-/g, '');
ok('the feed is a calendar', /^BEGIN:VCALENDAR\r\n/.test(ics) && /END:VCALENDAR\r\n$/.test(ics) && /X-WR-CALNAME:BLG TeamHub/.test(ics));
ok('...with her class, at its own times, in Zurich time',
  ics.includes('SUMMARY:Group Strength') && ics.includes(`DTSTART;TZID=Europe/Zurich:${nd}T180000`) &&
  ics.includes(`DTEND;TZID=Europe/Zurich:${nd}T185500`), ics);
ok('...and her front desk shift', ics.includes('SUMMARY:Front desk') &&
  ics.includes(`DTSTART;TZID=Europe/Zurich:${nd}T160000`) && ics.includes(`DTEND;TZID=Europe/Zurich:${nd}T200000`), ics);
ok('...lines end CRLF and none is longer than 75 octets',
  ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75) && !/[^\r]\n/.test(ics));
as('bea');
ok('Bea\'s feed does not carry Anna\'s class', !(await T.calendarFeed(
  (await T.getMyMonth(NYM)).calUrl.split('/').pop().replace('.ics', ''))).includes('Group Strength'));
as('anna');
await T.recordAbsences([{ kind: 'class', refId: 'c1', date: NT }]);
ics = await T.calendarFeed(tok);
ok('a handed-over class leaves her calendar', !ics.includes('SUMMARY:Group Strength') && ics.includes('SUMMARY:Front desk'), ics);
const hs = db.Sessions.find(x => x.kind === 'class' && x.date === NT);
hs.status = 'covered'; hs.coveredById = 'bea';
as('bea');
const btok = (db.Staff.find(x => x._id === 'bea') || {}).calToken;
ics = await T.calendarFeed(btok);
ok('...and lands in the coverer\'s, saying for whom', ics.includes('SUMMARY:Group Strength (for Anna)'), ics);
ok('an unknown token gets an empty calendar, not an error',
  !(await T.calendarFeed('x'.repeat(32))).includes('BEGIN:VEVENT') && !(await T.calendarFeed('../etc')).includes('BEGIN:VEVENT'));
await T.stopCalendar();
ok('stopping clears the token', !(db.Staff.find(x => x._id === 'bea') || {}).calToken);
ok('...so the old link answers empty', !(await T.calendarFeed(btok)).includes('BEGIN:VEVENT'));
const fresh = (await T.getMyMonth(NYM)).calUrl;
ok('...and My month makes a new link', fresh && !fresh.includes(btok), fresh);
{ /* A shift and a class eight months out are both in the calendar. */
  const far = new Date(NT + 'T12:00:00Z'); far.setUTCDate(far.getUTCDate() + 7 * 35);
  const FT = far.toISOString().slice(0, 10);
  setFeed([SN(1, NT, '18:00', 'Group Strength', 'Anna Meier'), SN(2, FT, '18:00', 'Group Strength', 'Anna Meier')]);
  db.ShiftAssignments.push({ title: 's1|' + FT, date: FT, shiftId: 's1', staffEmail: 'anna@blg.ch' });
  const fics = await T.calendarFeed(tok);
  const fd = FT.replace(/-/g, '');
  ok('the calendar reaches eight months ahead: class and shift',
    fics.includes(`DTSTART;TZID=Europe/Zurich:${fd}T180000`) && fics.includes(`DTSTART;TZID=Europe/Zurich:${fd}T160000`), FT);
}
db.Staff.find(x => x._id === 'anna').active = false;
ok('someone made inactive gets an empty calendar', !(await T.calendarFeed(tok)).includes('BEGIN:VEVENT'));
}

console.log('\n' + (fail ? 'FAILED ' + fail : 'all green') + '  (' + pass + ' passed)');
process.exit(fail ? 1 : 0);
