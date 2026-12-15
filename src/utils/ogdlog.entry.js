// Entry point bundled to src/utils/ogdlog.bundle.js by `npm run build:log` (esbuild).
//
// Balloon loads its scripts as plain <script> tags, so the ES module package
// opengamedata-log-js cannot be imported by the game directly. This entry
// bundles it to an IIFE and publishes the pieces the game uses onto window,
// replacing the hand-rolled src/utils/simplelog.js.
import { OGDLogger, OGDEvents } from "opengamedata-log-js";

window.OGDLogger = OGDLogger;
window.OGDEvents = OGDEvents;

// ---------------------------------------------------------------------------
// OGD 1.0 transport settings, set EXPLICITLY here rather than relying on the
// package defaults (David's rulings 2026-12-15, questions 4/6/11).
//
//   endpoint  https://logger.api.opengamedata.io/log.php
//             3.0.0-rc1 still ships the OLD host in src/LogConsts.js
//             (`OGDLogEndpoint = "https://ogdlogger.fielddaylab.wisc.edu/logger/log.php"`,
//             with a literal TODO beside it), which answers HTTP 500 to a
//             v1.0-shaped event.
//   schema    "1.0-alpha"
//             ogd-api-logger/src/log.php selects the 1.0 schema only on
//             `case "1.0-alpha":`; the package's OGDSchemaVersion.V1_0 is "1.0",
//             which falls through to the 0.1 schema.
//
// Both are applied through the package's real public API (setEndpoint /
// setSchemaVersion) by window.makeOGDLogger below -- no monkey-patching.
// BOTH CALLS CAN BE DROPPED once a package version ships with the corrected
// default endpoint and schema string.
// ---------------------------------------------------------------------------
window.OGD_ENDPOINT = "https://logger.api.opengamedata.io/log.php";
window.OGD_SCHEMA_VERSION = "1.0-alpha";

/**
 * Constructs the game's logger with the OGD 1.0 endpoint and schema applied.
 * @param {string} appId
 * @param {string} appVersion
 * @param {string} logVersion
 */
window.makeOGDLogger = function (appId, appVersion, logVersion) {
    var logger = new OGDLogger(appId, appVersion, logVersion);
    logger.setEndpoint(window.OGD_ENDPOINT);
    logger.setSchemaVersion(window.OGD_SCHEMA_VERSION);
    return logger;
};

// Event codes from the OpenGameData event standard that Balloon's seven
// existing events map onto. Names are unchanged from the simplelog era so the
// game's event semantics are identical; only the transport changed.
window.BalloonEvents = Object.freeze({
    // "BEGIN" - a level/mode starts
    BEGIN: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel,
        name: "BEGIN"
    },
    // "BURN_RELEASE" - the player lets go of the burner (spends fuel for lift)
    BURN_RELEASE: {
        id: OGDEvents.PlayerAction.ResourceManagement.UseResource,
        name: "BURN_RELEASE"
    },
    // "FLAP_RELEASE" - the player lets go of the flap (vents hot air to descend)
    FLAP_RELEASE: {
        id: OGDEvents.PlayerAction.PointAndClick.UseObject,
        name: "FLAP_RELEASE"
    },
    // "COMPLETE" - the level/run ends
    COMPLETE: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel,
        name: "COMPLETE"
    },
    // "MEDITATE_END" - the player leaves the open-ended meditate mode
    MEDITATE_END: {
        id: OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment,
        name: "MEDITATE_END"
    },
    // "FREE_END" - the player leaves the open-ended free-play mode
    FREE_END: {
        id: OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment,
        name: "FREE_END"
    },
    // "FUEL_COLLECT" - the balloon picks up a fuel canister
    FUEL_COLLECT: {
        id: OGDEvents.PlayerAction.ResourceManagement.Collect,
        name: "FUEL_COLLECT"
    }
});
