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

logger.setGameSegment({ level: 0, levelType: "STANDARD" });
logger.logEvent(BalloonEvents.BEGIN.id, BalloonEvents.BEGIN.name,
    { levelType: "STANDARD", tutorialCompletion: true });
logger.logEvent(BalloonEvents.BURN_RELEASE.id, BalloonEvents.BURN_RELEASE.name,
    { levelType: "STANDARD", heldTime: 1.4,
      startState: { altitude: 10, temperature: 50, distance: 0, fuelLevel: 40 },
      endState: { altitude: 24, temperature: 71, distance: 3, fuelLevel: 37 } });
logger.logEvent(BalloonEvents.FLAP_RELEASE.id, BalloonEvents.FLAP_RELEASE.name,
    { levelType: "STANDARD", heldTime: 0.6,
      startState: { altitude: 24, temperature: 71, distance: 3, fuelLevel: 37 },
      endState: { altitude: 18, temperature: 60, distance: 5, fuelLevel: 37 } });
logger.logEvent(BalloonEvents.FUEL_COLLECT.id, BalloonEvents.FUEL_COLLECT.name,
    { levelType: "STANDARD", distance: 120, beforeFuel: 37, afterFuel: 57, numFuelsCollected: 1 });
logger.logEvent(BalloonEvents.COMPLETE.id, BalloonEvents.COMPLETE.name,
    { gamemode: "STANDARD", levelType: "STANDARD", distance: 400, fuelLevel: 12,
      topScore: 512, numLevelsAttempted: 1, maximumAltitude: 88 });
logger.logEvent(BalloonEvents.MEDITATE_END.id, BalloonEvents.MEDITATE_END.name,
    { levelType: "MEDITATE", totalTimeInMeditate: 95.5 });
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
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment is present on every event");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// --- each event's ACTUAL code, paired by position AND name -----------------
// `typeof event_id === "number"` only catches an undefined OGDEvents path. Both
// this test and src/utils/ogdlog.entry.js read the SAME BalloonEvents map, so a
// wrong-but-valid mapping would satisfy a type check in both places and ship
// silently. Naming the expected enum path per event breaks that agreement: the
// test now states what each event MUST be rather than echoing whatever the map
// says. The name is asserted alongside the code so a reordering fails loudly
// instead of quietly checking the wrong row.
const EXPECTED_EVENTS = [
    ["BEGIN",        OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel],
    ["BURN_RELEASE", OGDEvents.PlayerAction.ResourceManagement.UseResource],
    ["FLAP_RELEASE", OGDEvents.PlayerAction.PointAndClick.UseObject],
    ["FUEL_COLLECT", OGDEvents.PlayerAction.ResourceManagement.Collect],
    ["COMPLETE",     OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel],
    ["MEDITATE_END", OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment],
    ["FREE_END",     OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment],
];
check(events.length === EXPECTED_EVENTS.length,
      "the batch holds exactly the " + EXPECTED_EVENTS.length + " events asserted below");
EXPECTED_EVENTS.forEach(([name, id], i) => {
    const e = events[i] || {};
    check(e.event_name === name && e.event_id === id,
          "events[" + i + "] is " + name + " carrying event_id " + id +
          " (got " + e.event_name + "/" + e.event_id + ")");
});

// MEDITATE_END and FREE_END deliberately SHARE EndGlobalSegment: both are "left
// an open-ended mode", and event_name is what separates them. Asserted rather
// than left implicit, so nobody "fixes" it into two distinct codes.
check(events[5].event_id === events[6].event_id &&
      events[5].event_name !== events[6].event_name,
      "MEDITATE_END and FREE_END share EndGlobalSegment but keep distinct names");

// --- literal pins: catch a silent upstream RENUMBERING ---------------------
// Every assertion above is expressed in enum paths, so it follows the package
// wherever it goes -- if opengamedata-log-js renumbered StartSegmentLevel, the
// game and this test would move together and nothing would fail, while every
// already-collected row in the database kept the old code. These literals are
// the only check that can see that happen. There is no documented code table in
// this repo's readme.md to assert against, so the literal lives here with the
// enum it must equal named beside it.
// Verified against opengamedata-log-js 3.0.0-rc1 (package.json dependency).
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100");
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101");
check(OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment === 3001,
      "package code pin: Segmentation.GlobalGameplaySegments.EndGlobalSegment === 3001");
check(OGDEvents.PlayerAction.ResourceManagement.UseResource === 4504,
      "package code pin: PlayerAction.ResourceManagement.UseResource === 4504");
check(OGDEvents.PlayerAction.ResourceManagement.Collect === 4503,
      "package code pin: PlayerAction.ResourceManagement.Collect === 4503");
check(OGDEvents.PlayerAction.PointAndClick.UseObject === 4205,
      "package code pin: PlayerAction.PointAndClick.UseObject === 4205");

// --- payload VALUES, not just presence -------------------------------------
// The package serialises event_data and game_segment to JSON strings on the
// wire, so parse them back before inspecting. These assert the exact values
// this test passed in above: presence alone would pass even if the adapter
// dropped or rewrote the payload.
const dataOf = (e) => typeof e.event_data === "string" ? JSON.parse(e.event_data) : (e.event_data || {});
const segOf = (e) => typeof e.game_segment === "string" ? JSON.parse(e.game_segment) : (e.game_segment || {});

check(events.every(e => segOf(e).level === 0 && segOf(e).levelType === "STANDARD"),
      "game_segment carries the {level: 0, levelType: \"STANDARD\"} set via setGameSegment()");

check(dataOf(events[0]).tutorialCompletion === true &&
      dataOf(events[0]).levelType === "STANDARD",
      "BEGIN event_data round-trips tutorialCompletion=true, levelType=STANDARD");

const burn = dataOf(events[1]);
check(burn.heldTime === 1.4 && burn.startState.altitude === 10 && burn.startState.fuelLevel === 40 &&
      burn.endState.altitude === 24 && burn.endState.temperature === 71,
      "BURN_RELEASE event_data round-trips heldTime and the nested start/end balloon state");

const flap = dataOf(events[2]);
check(flap.heldTime === 0.6 && flap.startState.altitude === 24 && flap.endState.altitude === 18,
      "FLAP_RELEASE event_data round-trips heldTime=0.6 and the descent from altitude 24 to 18");

const fuel = dataOf(events[3]);
check(fuel.distance === 120 && fuel.beforeFuel === 37 && fuel.afterFuel === 57 &&
      fuel.numFuelsCollected === 1,
      "FUEL_COLLECT event_data round-trips beforeFuel=37 -> afterFuel=57, numFuelsCollected=1");

const complete = dataOf(events[4]);
check(complete.distance === 400 && complete.fuelLevel === 12 && complete.topScore === 512 &&
      complete.maximumAltitude === 88 && complete.numLevelsAttempted === 1,
      "COMPLETE event_data round-trips distance=400, topScore=512, maximumAltitude=88");

check(dataOf(events[5]).totalTimeInMeditate === 95.5 && dataOf(events[5]).levelType === "MEDITATE",
      "MEDITATE_END event_data round-trips totalTimeInMeditate=95.5");
check(dataOf(events[6]).totalTimeInFree === 42.0 && dataOf(events[6]).levelType === "FREE",
      "FREE_END event_data round-trips totalTimeInFree=42.0");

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
