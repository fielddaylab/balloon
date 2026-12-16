// OGD 1.0 enrichment measurement for Balloon.
//
//   node test/ogdlog.bytes.js            (run `make bundle` first)
//
// Measures MEAN BYTES PER EVENT ON THE WIRE, baseline vs enriched, by driving a
// representative Balloon session through the REAL built bundle
// (src/utils/ogdlog.bundle.js) with a fake XMLHttpRequest and summing the
// actual POST bodies the logger produces. Nothing here is estimated: every
// number printed is the byte length of request bodies log.php would receive.
//
// Percentage = (enriched - baseline) / baseline * 100.
//
// The per-field table is a DIFFERENTIAL CAPTURE: each field is measured by
// re-running the whole session with that field removed and diffing the totals.
// That is why it accounts for base64 expansion (4/3) and the urlencoding of the
// `data=` payload, which hand-counting the raw JSON would miss.
//
// Wire shape of opengamedata-log-js 3.0.0-rc1, verified by reading
// node_modules/opengamedata-log-js/src/{OGDLogger,LogUtils}.js:
//   * game_state and game_segment are serialised INTO EACH EVENT, then the
//     whole batch is JSON'd, base64'd and urlencoded into the `data=` field.
//   * log_version, game_version, source_version, session_id, platform,
//     player_history, game_configuration, condition, player_id and instance_id
//     are session form fields written ONCE PER POST.
//   * At human pace each logEvent() flushes on its own 0ms timer, so real play
//     is ~1 event per POST and the "once per POST" fields are paid on
//     effectively every event. This harness reproduces that pacing rather than
//     logging synchronously, which would batch everything and understate the
//     per-POST cost.
//
// BASELINE NOTE: the OGD1.0 migration (PR #3) already added event_id and a
// TWO-key game_segment ({level, levelType}), and the package always sends
// platform. All of that is in the baseline. This round measures only what is
// added on top.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

// ---------------------------------------------------------------------------
// Representative session (also recorded on the Planka card).
//
// Derived from Balloon's actual logging call sites, not guessed:
//   * Balloon has five modes, not numbered levels: STANDARD, REFUEL, FLAPPY,
//     MEDITATE, FREE (see self.endLevel, lines 266-270).
//   * log_level_begin fires once per mode entry, from src/game.js:80.
//   * log_burn_release fires on every burner release (line 1666) and
//     log_flap_release on every flap release (line 1683) - these are the
//     moment-to-moment flight inputs and dominate the session.
//   * log_fuel_collect fires per refuel pickup (lines 1374-1375), REFUEL mode only.
//   * log_level_end (COMPLETE) fires once per scored run; MEDITATE_END and
//     FREE_END once each when leaving those open-ended modes.
// A session that plays the three scored modes plus a look at both open modes:
const SESSION = [
    { evt: "BEGIN", n: 5 },
    { evt: "BURN_RELEASE", n: 26 },
    { evt: "FLAP_RELEASE", n: 14 },
    { evt: "FUEL_COLLECT", n: 6 },
    { evt: "COMPLETE", n: 3 },
    { evt: "MEDITATE_END", n: 1 },
    { evt: "FREE_END", n: 1 },
];
const TOTAL_EVENTS = SESSION.reduce((a, s) => a + s.n, 0); // 56

const MODES = ["STANDARD", "REFUEL", "FLAPPY", "MEDITATE", "FREE"];

// The flight-state objects the burn/flap call sites really pass (lines 163-164
// and 1655-1683): altitude, temperature, distance, fuelLevel.
const flightState = (i, d) => ({
    altitude: 120.5 + i * 17.25 + d,
    temperature: 0.42 + i * 0.03,
    distance: 340 + i * 95,
    fuelLevel: 38 - i * 0.7,
});

// Realistic payloads, field-for-field what the real call sites pass.
const PAYLOADS = {
    BEGIN: (i) => ({ levelType: MODES[i % MODES.length], tutorialCompletion: true }),
    BURN_RELEASE: (i) => ({
        levelType: MODES[i % 3], heldTime: 0.84 + (i % 5) * 0.2,
        startState: flightState(i, 0), endState: flightState(i, 23.5),
    }),
    FLAP_RELEASE: (i) => ({
        levelType: MODES[i % 3], heldTime: 0.42 + (i % 4) * 0.15,
        startState: flightState(i, 0), endState: flightState(i, -18.25),
    }),
    FUEL_COLLECT: (i) => ({
        levelType: "REFUEL", distance: 520 + i * 310,
        beforeFuel: 12.5 - i, afterFuel: 27.5 - i, numFuelsCollected: i + 1,
    }),
    COMPLETE: (i) => ({
        gamemode: MODES[i % 3], levelType: MODES[i % 3], distance: 1840 + i * 420,
        fuelLevel: 0.4, topScore: 2250 + i * 300, numLevelsAttempted: i + 1,
        maximumAltitude: 318.75 + i * 40,
    }),
    MEDITATE_END: () => ({ levelType: "MEDITATE", totalTimeInMeditate: 96.4 }),
    FREE_END: () => ({ levelType: "FREE", totalTimeInFree: 142.8 }),
};

// ---------------------------------------------------------------------------
// Enrichment fields, each independently switchable so each one's real cost can
// be captured by difference.
const FIELDS = {
    // --- game_state: where the balloon IS when the player acts. Balloon is a
    // flight sim: an input event means nothing without the flight state it was
    // made in. These are the variables the game already tracks.
    al: { scope: "state", why: "altitude (balloon.wy) - the core flight variable" },
    fu: { scope: "state", why: "fuel remaining - the resource the whole game is about" },
    // --- candidates measured and reported, see the card for the verdict
    ds: { scope: "state", why: "distance travelled (balloon.wx)" },
    tm: { scope: "state", why: "envelope temperature (balloon.t)" },
    nl: { scope: "state", why: "runs attempted so far this session (self.numLevels)" },
};

function runSession(enabled) {
    const on = (k) => enabled.has(k);
    const sent = [];

    class FakeXHR {
        constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
        send(body) {
            sent.push(body);
            // OGDLogger assigns onreadystatechange AFTER send(), so the response
            // must land on a later turn or the queue never drains.
            setTimeout(() => {
                this.readyState = 4; this.status = 200; this.responseText = "ok";
                if (this.onreadystatechange) this.onreadystatechange();
            }, 0);
        }
    }
    FakeXHR.DONE = 4;

    const sandbox = {
        console, setTimeout, clearTimeout,
        XMLHttpRequest: FakeXHR,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        performance: { now: () => 1234.5 },
        // a real desktop Chrome UA: platform.user_agent rides every POST
        navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
        Date, Math, JSON, encodeURIComponent,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    const bundle = path.join(__dirname, "..", "src", "utils", "ogdlog.bundle.js");
    if (!fs.existsSync(bundle)) {
        console.error("missing " + bundle + " -- run `make bundle` first");
        process.exit(1);
    }
    vm.runInContext(fs.readFileSync(bundle, "utf8"), sandbox);

    const { makeOGDLogger, BalloonEvents } = sandbox;
    const logger = makeOGDLogger("BALLOON", "1", "1");

    // Simulated game variables the enriched game_state reads from.
    let mode = MODES[0], altitude = 0, fuel = 40, distance = 0, temp = 0.2, runs = 0;
    const tick = () => new Promise((r) => setTimeout(r, 2));

    const logOne = (name, i) => {
        if (name === "BEGIN") { mode = MODES[i % MODES.length]; altitude = 0; fuel = 40; distance = 0; runs = i; }
        if (name === "BURN_RELEASE" || name === "FLAP_RELEASE") {
            altitude = 120.5 + i * 17.25; fuel = 38 - i * 0.7; distance = 340 + i * 95; temp = 0.42 + i * 0.03;
        }
        if (name === "FUEL_COLLECT") { fuel = 12.5 - i; distance = 520 + i * 310; }
        if (name === "COMPLETE") runs = i + 1;

        // The two-key segment is BASELINE - the migration PR already added it.
        logger.setGameSegment({ level: 0, levelType: mode });

        const gs = {};
        if (on("al")) gs.al = Number(altitude.toFixed(1));
        if (on("fu")) gs.fu = Number(fuel.toFixed(1));
        if (on("ds")) gs.ds = Math.round(distance);
        if (on("tm")) gs.tm = Number(temp.toFixed(2));
        if (on("nl")) gs.nl = runs;
        // an empty object is truthy and WOULD be serialised, so only set a real one
        if (Object.keys(gs).length > 0) logger.setGameState(gs);

        const e = BalloonEvents[name];
        logger.logEvent(e.id, e.name, PAYLOADS[name](i));
    };

    return (async () => {
        for (const step of SESSION) {
            for (let i = 0; i < step.n; i++) {
                logOne(step.evt, i);
                await tick(); // human pacing: one flush per event
            }
        }
        logger.flush();
        await tick(); await tick();
        return {
            posts: sent.length,
            bytes: sent.reduce((a, b) => a + Buffer.byteLength(b, "utf8"), 0),
            sample: sent[sent.length - 1],
        };
    })();
}

(async () => {
    const ALL = Object.keys(FIELDS);

    console.log("Balloon (BALLOON) - OGD 1.0 enrichment, bytes on the wire");
    console.log("CAPTURED from the real built bundle via a fake XMLHttpRequest.\n");
    console.log("representative session: " + SESSION.map(s => s.n + " " + s.evt).join(", ")
        + "   (" + TOTAL_EVENTS + " events)\n");

    const base = await runSession(new Set());
    const full = await runSession(new Set(ALL));

    // Differential capture: drop one field, re-run the whole session, diff.
    const costs = [];
    for (const k of ALL) {
        const without = await runSession(new Set(ALL.filter((x) => x !== k)));
        costs.push({ k, bytes: full.bytes - without.bytes, ...FIELDS[k] });
    }

    const report = (label, r) => {
        const d = r.bytes - base.bytes;
        const pct = (d / base.bytes) * 100;
        console.log("  " + label.padEnd(28)
            + String(r.bytes).padStart(6) + " B  "
            + (r.bytes / TOTAL_EVENTS).toFixed(1).padStart(7) + " B/event  "
            + (d === 0 ? "     -" : ("+" + d).padStart(6)) + "  "
            + (d === 0 ? "       -" : ((pct >= 0 ? "+" : "") + pct.toFixed(2) + " %").padStart(8)));
        return pct;
    };

    console.log("                                total   mean/event    delta        pct");
    report("baseline (OGD1.0 head)", base);
    const fullPct = report("enriched (all 5 candidates)", full);

    console.log("\nper-field contribution (differential capture - field removed, session re-run):");
    for (const c of costs.sort((a, b) => b.bytes - a.bytes)) {
        console.log("  " + (c.k + " (" + c.scope + ")").padEnd(18)
            + String(c.bytes).padStart(5) + " B  "
            + ((c.bytes / base.bytes) * 100).toFixed(2).padStart(5) + " %   " + c.why);
    }

    // Whichever game_state fields survive still pay for the shared wrapper (the
    // "game_state":"{...}" key, braces, and the escaping of JSON-inside-JSON),
    // so the marginal costs above do not sum to the total.
    const marginalSum = costs.reduce((a, c) => a + c.bytes, 0);
    const wrapper = (full.bytes - base.bytes) - marginalSum;
    console.log("  " + "game_state wrapper".padEnd(18)
        + String(wrapper).padStart(5) + " B  "
        + ((wrapper / base.bytes) * 100).toFixed(2).padStart(5)
        + " %   shared cost of the key+braces+JSON-in-JSON escaping, paid once per event");
    console.log("  " + "".padEnd(18) + String(marginalSum + wrapper).padStart(5) + " B  "
        + (((marginalSum + wrapper) / base.bytes) * 100).toFixed(2).padStart(5) + " %   = total delta");

    // The SHIPPED plan: altitude + fuel only. ds/tm/nl are already carried by
    // the events that need them (startState/endState/numLevelsAttempted), so
    // they would duplicate event_data - see the card.
    const SHIPPED = ["al", "fu"];
    const ship = await runSession(new Set(SHIPPED));
    console.log("");
    const shipPct = report("enriched (SHIPPED: al+fu)", ship);

    console.log("\n20% GATE  (threshold: <20%)");
    console.log("  rev 1  all 5 candidates          : +"
        + fullPct.toFixed(2) + " %  -> " + (fullPct < 20 ? "PASS" : "FAIL"));
    console.log("  rev 2  altitude + fuel [SHIPPED] : +"
        + shipPct.toFixed(2) + " %  -> " + (shipPct < 20 ? "PASS" : "FAIL"));

    console.log("\nlast enriched POST body (truncated):\n  " + ship.sample.slice(0, 200) + " ...");

    fs.writeFileSync(path.join(__dirname, "bytes.json"), JSON.stringify({
        game: "BALLOON",
        measured: "captured POST bodies from the real built bundle",
        session: SESSION, events: TOTAL_EVENTS,
        baseline: { bytes: base.bytes, posts: base.posts, bytes_per_event: +(base.bytes / TOTAL_EVENTS).toFixed(2) },
        enriched_rev1_all_candidates: { bytes: full.bytes, posts: full.posts, bytes_per_event: +(full.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +fullPct.toFixed(2), shipped: false },
        enriched_rev2_shipped: { bytes: ship.bytes, posts: ship.posts, bytes_per_event: +(ship.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +shipPct.toFixed(2), shipped: true, fields: SHIPPED },
        per_field: costs.map((c) => ({ field: c.k, scope: c.scope, bytes: c.bytes, pct: +((c.bytes / base.bytes) * 100).toFixed(2) })),
        passes_20pct_gate: shipPct < 20,
    }, null, 2) + "\n");
    console.log("\nwrote test/bytes.json");

    process.exit(shipPct < 20 ? 0 : 1);
})();
