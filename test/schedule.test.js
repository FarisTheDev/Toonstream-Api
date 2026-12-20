import test from 'node:test';
import assert from 'node:assert/strict';
import homeHandler from '../api/home.js';
import scrapeHandler from '../api/scrape.js';
import extraHandler from '../api/extra.js';
import { extractScheduleObj } from '../lib/helper.js';

/* ── Fixture: current theme markup (widget shell + inline scheduleObj) ── */
const scheduleObjLiteral = `{"monday":[{"time":"7:30 pm","title":"PSYREN","note":"NEW EPISODE"},{"time":"10:00 pm","title":"Naruto: Shippuden","note":"NEW EPISODE"}],"tuesday":[{"time":"9:30 pm","title":"The Laid-Off Cheat-Granting Mage Enjoys a Second Lease on Life","note":"NEW EPISODE"}],"wednesday":[{"time":"8:30 pm","title":"The Detective Is Already Dead","note":"NEW EPISODE"}],"thursday":[{"time":"9:30 pm","title":"Dragon Ball Super: Beerus","note":"NEW EPISODE"},{"time":"10:00 pm","title":"The Exiled Heavy Knight Knows How to Game the System","note":"NEW EPISODE"}],"friday":[{"time":"3:00 pm","title":"JoJo’s Bizarre Adventure (STEEL BALL RUN)","note":"NEW EPISODE"},{"time":"8:00 pm","title":"The Apothecary Diaries","note":"NEW EPISODE"},{"time":"10:00 pm","title":"Firefly Wedding","note":"NEW EPISODE"}],"saturday":[{"time":"7:30 pm","title":"The Seven Knights of the Marronnier Kingdom","note":"NEW EPISODE"},{"time":"8:30 pm","title":"Love Unseen Beneath the Clear Night Sky","note":"NEW EPISODE"},{"time":"10:30 pm","title":"Ranma (2024)","note":"NEW EPISODE"}],"sunday":[{"time":"3:00 pm","title":"Blue Box","note":"NEW EPISODE"},{"time":"7:30 pm","title":"Even Though I'm a Super Timid Noble Girl, I Accepted the Bet From My Cunning Fiancé","note":"NEW EPISODE"},{"time":"9:30 pm","title":"Overgeared","note":"NEW EPISODE"},{"time":"24:00 pm","title":"As a Reincarnated Aristocrat, I’ll Use My Appraisal Skill to Rise in the World","note":"NEW EPISODE"}]}`;

const scriptScheduleHtml = `<html><body>
  <section>
    <div class="animex_schedule_header">
      <h2>SCHEDULE / TIMING<br><span>✦ Estimated Times Schedule ✦</span></h2>
    </div>
    <p class="animex_schedule_notice">Please note that the timings provided below are taken from internet. They do not necessarily indicate the exact time of indexing for each title.</p>
    <div class="animex_days_swiper swiper"><div id="uniqSwiperDaysWrapper"></div></div>
    <h3 id="currentDayTitleDynamic">MONDAY <span class="animex_highlight_blue">SCHEDULE</span></h3>
    <div id="dynamicScheduleList"></div>
    <div class="animex_schedule_footer">
      <h4>Stay Updated!</h4>
      <p>New episodes are added soon as they are index. Keep visiting for more!</p>
    </div>
  </section>
  <script>
    (function() {
      const daysArray = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
      const scheduleObj = ${scheduleObjLiteral};
      const todayKey = "sunday";
      renderSchedule(todayKey);
    })();
  </script>
</body></html>`;

async function withStubbedFetch(html, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/* ── helper: extractScheduleObj ─────────────────────────────────────── */

test('extractScheduleObj parses the inline scheduleObj JSON literal', () => {
  const parsed = extractScheduleObj(scriptScheduleHtml);
  assert.ok(parsed);
  assert.equal(parsed.sunday.length, 4);
  assert.equal(parsed.sunday[0].title, 'Blue Box');
  assert.equal(parsed.monday[1].title, 'Naruto: Shippuden');
  // Titles with apostrophes (straight + curly) and accents survive intact.
  assert.equal(parsed.friday[0].title, 'JoJo’s Bizarre Adventure (STEEL BALL RUN)');
  assert.equal(parsed.sunday[1].title, "Even Though I'm a Super Timid Noble Girl, I Accepted the Bet From My Cunning Fiancé");
  assert.equal(parsed.sunday[3].title, 'As a Reincarnated Aristocrat, I’ll Use My Appraisal Skill to Rise in the World');
});

test('extractScheduleObj returns null without the script or with malformed JSON', () => {
  assert.equal(extractScheduleObj('<html><body><p>no schedule here</p></body></html>'), null);
  assert.equal(extractScheduleObj('const scheduleObj = {broken'), null);
  assert.equal(extractScheduleObj('const scheduleObj = notAnObject;'), null);
});

test('extractScheduleObj tolerates braces and quotes inside string values', () => {
  const html = '<script>const scheduleObj = {"monday":[{"time":"9:00 pm","title":"Zatch Bell! {Tamashii} \\"R2\\""}]};</script>';
  const parsed = extractScheduleObj(html);
  assert.ok(parsed);
  assert.equal(parsed.monday[0].title, 'Zatch Bell! {Tamashii} "R2"');
});

/* ── GET /home ──────────────────────────────────────────────────────── */

test('home endpoint returns the schedule embedded in the inline script', async () => {
  const response = await withStubbedFetch(scriptScheduleHtml, () =>
    homeHandler(new Request('https://api.example/home')));
  const body = await response.json();
  assert.equal(body.success, true);

  const schedule = body.data.schedule;
  assert.deepEqual(Object.keys(schedule),
    ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

  assert.deepEqual(schedule.sunday, [
    { time: '3:00 pm', show: 'Blue Box', note: 'NEW EPISODE' },
    { time: '7:30 pm', show: "Even Though I'm a Super Timid Noble Girl, I Accepted the Bet From My Cunning Fiancé", note: 'NEW EPISODE' },
    { time: '9:30 pm', show: 'Overgeared', note: 'NEW EPISODE' },
    { time: '24:00 pm', show: 'As a Reincarnated Aristocrat, I’ll Use My Appraisal Skill to Rise in the World', note: 'NEW EPISODE' },
  ]);
  assert.equal(schedule.monday[0].show, 'PSYREN');

  assert.equal(body.stats.scheduleCount, 7);
  assert.equal(body.stats.scheduleItemsCount, 16);
});

test('home endpoint keeps the legacy tab-pane parser as a fallback', async () => {
  const legacyHtml = `<html><body>
    <div class="custom-tabs">
      <div class="custom-tab-pane" id="monday"><ul>
        <li><span class="schedule-time">7:30 pm</span><p class="schedule-description">PSYREN</p></li>
      </ul></div>
      <div class="custom-tab-pane" id="sunday"><ul>
        <li><span class="schedule-time">3:00 pm</span><p class="schedule-description">Blue Box</p></li>
      </ul></div>
    </div>
  </body></html>`;
  const response = await withStubbedFetch(legacyHtml, () =>
    homeHandler(new Request('https://api.example/home')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.deepEqual(body.data.schedule.monday, [{ time: '7:30 pm', show: 'PSYREN' }]);
  assert.deepEqual(body.data.schedule.sunday, [{ time: '3:00 pm', show: 'Blue Box' }]);
  assert.deepEqual(body.data.schedule.tuesday, []);
});

/* ── GET /api/scrape?section=schedule ───────────────────────────────── */

test('scrape section=schedule returns entries from the inline script', async () => {
  const response = await withStubbedFetch(scriptScheduleHtml, () =>
    scrapeHandler(new Request('https://api.example/api/scrape?section=schedule')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.section, 'schedule');

  assert.deepEqual(body.data.thursday, [
    { time: '9:30 pm', show: 'Dragon Ball Super: Beerus', note: 'NEW EPISODE' },
    { time: '10:00 pm', show: 'The Exiled Heavy Knight Knows How to Game the System', note: 'NEW EPISODE' },
  ]);
  assert.equal(body.data.friday[0].show, 'JoJo’s Bizarre Adventure (STEEL BALL RUN)');
  assert.equal(body.data.saturday.length, 3);
});

test('scrape schedule keeps the legacy heading parser as a fallback', async () => {
  const legacyHtml = `<html><body>
    <h3>Thursday Schedule</h3>
    <h4>9:30 pm</h4>
    <h4>Dragon Ball Super: Beerus</h4>
    <h2>Stay Updated!</h2>
  </body></html>`;
  const response = await withStubbedFetch(legacyHtml, () =>
    scrapeHandler(new Request('https://api.example/api/scrape?section=schedule')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.deepEqual(body.data.thursday, [{ time: '9:30 pm', show: 'Dragon Ball Super: Beerus' }]);
  assert.deepEqual(body.data.monday, []);
});

/* ── GET /api/extra?section=schedule ────────────────────────────────── */

test('extra section=schedule returns the documented per-day shape', async () => {
  const response = await withStubbedFetch(scriptScheduleHtml, () =>
    extraHandler(new Request('https://api.example/api/extra?section=schedule')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.section, 'schedule');

  const sunday = body.data.sunday;
  assert.equal(sunday.day, 'Sunday');
  assert.equal(sunday.count, 4);
  assert.deepEqual(sunday.items[0], { time: '3:00 pm', description: 'Blue Box', note: 'NEW EPISODE' });
  assert.equal(sunday.items[1].description, "Even Though I'm a Super Timid Noble Girl, I Accepted the Bet From My Cunning Fiancé");
  assert.equal(body.data.monday.count, 2);
  assert.equal(body.data.friday.count, 3);
});

test('extra full parse reports scheduleDays metadata from the inline script', async () => {
  const response = await withStubbedFetch(scriptScheduleHtml, () =>
    extraHandler(new Request('https://api.example/api/extra')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.data.metadata.scheduleDays, 7);
  assert.equal(body.data.schedule.tuesday.items[0].description,
    'The Laid-Off Cheat-Granting Mage Enjoys a Second Lease on Life');
});

test('extra schedule keeps the legacy custom-tab-pane parser as a fallback', async () => {
  const legacyHtml = `<html><body>
    <div class="outer-wrap"><div class="inner-wrap">
      <div class="custom-tab-pane" id="monday"><ul>
        <li class="custom-schedule-item"><span class="schedule-time">7:30 pm</span><p class="schedule-description">PSYREN</p></li>
      </ul></div>
    </div></div>
  </body></html>`;
  const response = await withStubbedFetch(legacyHtml, () =>
    extraHandler(new Request('https://api.example/api/extra?section=schedule')));
  const body = await response.json();
  assert.equal(body.success, true);
  assert.deepEqual(body.data.monday, {
    day: 'Monday',
    items: [{ time: '7:30 pm', description: 'PSYREN' }],
    count: 1,
  });
});
