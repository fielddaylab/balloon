// Runtime smoke test for the OGD 1.0 logger port.
//
//   node test/ogdlog.smoke.js        (run `make bundle` first)
//
// Loads the real built bundle (src/utils/ogdlog.bundle.js) with a minimal
// browser stub, logs Balloon's 7 real events exactly as
// src/scenes/gameplayScene.js does, and asserts the request the logger would
// send. No network call is made: XMLHttpRequest.send is intercepted, so this
// does not depend on the logging server being reachable.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

// The game sets NO transport overrides (David's ruling 2026-12-15: games
// inherit the module default, the package is updated later), so the expected
// endpoint and schema are read out of the INSTALLED package rather than
// hard-coded here. This keeps the test correct across package versions: when
// opengamedata-log-js repoints its default, this test follows it.
const PKG_LOGCONSTS = path.join(__dirname, "..", "node_modules",
    "opengamedata-log-js", "src", "LogConsts.js");
function moduleDefaults() {
    const src = fs.readFileSync(PKG_LOGCONSTS, "utf8");
    const endpoint = /OGDLogEndpoint\s*=\s*"([^"]+)"/.exec(src);
    const schemaKey = /SchemaVersion:\s*OGDSchemaVersion\.(\w+)/.exec(src);
    const schemaVal = schemaKey &&
        new RegExp(schemaKey[1] + ':\\s*"([^"]+)"').exec(src);
    if (!endpoint || !schemaVal) {
        console.error("could not read the module defaults out of " + PKG_LOGCONSTS);
        process.exit(1);
    }
    return { endpoint: endpoint[1], schema: schemaVal[1] };
}
const DEFAULTS = moduleDefaults();
const EXPECTED_ENDPOINT = DEFAULTS.endpoint;
const EXPECTED_SCHEMA = DEFAULTS.schema;

const sent = [];

class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
    send(body) { sent.push({ method: this.method, url: this.url, headers: this.headers, body }); }
}
FakeXHR.DONE = 4;

const sandbox = {
    console, setTimeout, clearTimeout,
    XMLHttpRequest: FakeXHR,
    TextEncoder,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 1234.5 },
    navigator: { userAgent: "node-smoke-test" },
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

const { OGDLogger, OGDEvents, BalloonEvents, makeOGDLogger } = sandbox;

let failures = 0;
function check(cond, label) {
    if (cond) { console.log("  ok   " + label); }
    else { console.log("  FAIL " + label); failures++; }
}

check(!!OGDLogger, "bundle exposes window.OGDLogger");
check(!!OGDEvents, "bundle exposes window.OGDEvents");
check(!!BalloonEvents, "bundle exposes window.BalloonEvents");
check(typeof makeOGDLogger === "function", "bundle exposes window.makeOGDLogger");
check(Object.values(BalloonEvents).every(e => typeof e.id === "number"),
    "every mapped event has a real numeric OGDEvents code (no undefined paths)");

// exactly how src/scenes/gameplayScene.js constructs it
const logger = makeOGDLogger("BALLOON", "1", "1");

// --- transport settings: inherited, never set by the game ------------------
check(logger.getSchemaVersion() === EXPECTED_SCHEMA,
    "schema version is the module default \"" + EXPECTED_SCHEMA +
    "\" (the game calls no setSchemaVersion())");

// OGD 1.0 enrichment: syncLevelSegment() in gameplayScene.js sets the segment
// and a 2-scalar flight game_state before every event. Mirrored here. For
// burn/flap the game passes startState, i.e. the state BEFORE the input.
const sync = (levelType, al, fu) => {
    logger.setGameSegment({ level: 0, levelType: levelType });
    logger.setGameState({ al: al, fu: fu });
};

sync("STANDARD", 0, 40);
logger.logEvent(BalloonEvents.BEGIN.id, BalloonEvents.BEGIN.name,
    { levelType: "STANDARD", tutorialCompletion: true });
sync("STANDARD", 10, 40);  // = startState of the burn below
logger.logEvent(BalloonEvents.BURN_RELEASE.id, BalloonEvents.BURN_RELEASE.name,
    { levelType: "STANDARD", heldTime: 1.4,
      startState: { altitude: 10, temperature: 50, distance: 0, fuelLevel: 40 },
      endState: { altitude: 24, temperature: 71, distance: 3, fuelLevel: 37 } });
sync("STANDARD", 24, 37);  // = startState of the flap below
logger.logEvent(BalloonEvents.FLAP_RELEASE.id, BalloonEvents.FLAP_RELEASE.name,
    { levelType: "STANDARD", heldTime: 0.6,
      startState: { altitude: 24, temperature: 71, distance: 3, fuelLevel: 37 },
      endState: { altitude: 18, temperature: 60, distance: 5, fuelLevel: 37 } });
sync("STANDARD", 18, 37);
logger.logEvent(BalloonEvents.FUEL_COLLECT.id, BalloonEvents.FUEL_COLLECT.name,
    { levelType: "STANDARD", distance: 120, beforeFuel: 37, afterFuel: 57, numFuelsCollected: 1 });
sync("STANDARD", 88, 12);
logger.logEvent(BalloonEvents.COMPLETE.id, BalloonEvents.COMPLETE.name,
    { gamemode: "STANDARD", levelType: "STANDARD", distance: 400, fuelLevel: 12,
      topScore: 512, numLevelsAttempted: 1, maximumAltitude: 88 });
sync("MEDITATE", 140, 40);
logger.logEvent(BalloonEvents.MEDITATE_END.id, BalloonEvents.MEDITATE_END.name,
    { levelType: "MEDITATE", totalTimeInMeditate: 95.5 });
sync("FREE", 60, 40);
logger.logEvent(BalloonEvents.FREE_END.id, BalloonEvents.FREE_END.name,
    { levelType: "FREE", totalTimeInFree: 42.0 });
logger.flush();

check(sent.length === 1, "logger produced exactly one batched request");
const req = sent[0];
const params = new URLSearchParams(req.body);
const events = JSON.parse(Buffer.from(params.get("data"), "base64").toString("utf8"));
const url = new URL(req.url);

check(req.method === "POST", "POSTs");
check(url.origin + url.pathname === EXPECTED_ENDPOINT,
    "endpoint is the module default " + EXPECTED_ENDPOINT +
    " (the game calls no setEndpoint())");
check(url.searchParams.get("game_id") === "BALLOON", "game_id=BALLOON");
check(params.get("log_version") === "1", "log_version sent as a session form field");
check(params.get("game_version") === "1", "game_version preserves the slog app version (1)");
check(params.get("session_id") && params.get("session_id").length === 17, "17-digit session_id");
check(events.length === 7, "all 7 events in the batch");
check(JSON.stringify(events.map(e => e.event_name)) ===
      JSON.stringify(["BEGIN", "BURN_RELEASE", "FLAP_RELEASE", "FUEL_COLLECT", "COMPLETE", "MEDITATE_END", "FREE_END"]),
      "event names unchanged from the simplelog era");
// Pin the actual catalog codes. A mistyped OGDEvents path yields undefined
// silently, and a plausible-but-wrong code is worse than a crash: it
// mis-aligns this game against every other game in cross-game analyses.
check(JSON.stringify(events.map(e => e.event_id)) ===
      JSON.stringify([3100, 4504, 4205, 4503, 3101, 3001, 3001]),
      "event_ids are the reserved catalog codes 3100/4504/4205/4503/3101/3001/3001");
check(events.every(e => typeof e.event_id === "number"), "every event carries a numeric event_id");
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment carries the level");

// --- OGD 1.0 enrichment -------------------------------------------------
check(events.every(e => "game_state" in e), "every event carries game_state");
const states = events.map(e => JSON.parse(e.game_state));
check(states.every(s => Object.keys(s).join(",") === "al,fu"),
      "game_state has the same two keys on every event (al,fu), as the schema requires");
check(states.every(s => typeof s.al === "number" && typeof s.fu === "number"),
      "game_state values are all plain scalars - no arrays, no nesting");
// A burn fires on RELEASE: game_state must be the flight state the player
// began the input from (startState), not the outcome (endState).
const burn = events.find(e => e.event_name === "BURN_RELEASE");
const burnState = JSON.parse(burn.game_state);
const burnData = JSON.parse(burn.event_data);
check(burnState.al === burnData.startState.altitude && burnState.fu === burnData.startState.fuelLevel,
      "BURN_RELEASE game_state is the pre-burn flight state, not the post-burn one");
check(burnState.al !== burnData.endState.altitude,
      "BURN_RELEASE game_state is distinguishable from endState (not duplicating the outcome)");
// The mode stays in game_segment, which the migration PR already established.
check(events.every(e => Object.keys(JSON.parse(e.game_segment)).join(",") === "level,levelType"),
      "game_segment stays {level, levelType} - the mode is not duplicated into game_state");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// The wire schema_version must equal the module default too, since the game
// configures nothing. (Historical note: LogUtils.BuildOGDUrl() writes the
// constant OGDSchemaVersion.V1_0 rather than the configured value; with the
// game setting no override, configured and wire values agree either way.)
const onWire = url.searchParams.get("schema_version");
check(onWire === EXPECTED_SCHEMA,
    "schema_version=" + EXPECTED_SCHEMA + " on the query string (module default)");

console.log("\nendpoint in use (module default, not overridden): " + url.origin + url.pathname);
console.log("schema configured: " + logger.getSchemaVersion() + " / on the wire: " + onWire);

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
