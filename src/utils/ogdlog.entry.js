// Entry point bundled to src/utils/ogdlog.bundle.js by `npm run build:log` (esbuild).
//
// Balloon loads its scripts as plain <script> tags, so the ES module package
// opengamedata-log-js cannot be imported by the game directly. This entry
// bundles it to an IIFE and publishes the pieces the game uses onto window,
// replacing the hand-rolled src/utils/simplelog.js.
// The endpoint and schema version are the module's shipped defaults -- do not
// call setEndpoint() or setSchemaVersion() here. Per David's ruling of
// 2026-12-15 the game inherits whatever opengamedata-log-js publishes; the
// package itself will be updated later.
import { OGDLogger, OGDEvents } from "opengamedata-log-js";

window.OGDLogger = OGDLogger;
window.OGDEvents = OGDEvents;

/**
 * Constructs the game's logger. Transport settings are left at the module's
 * shipped defaults on purpose (see the note at the top of this file).
 * @param {string} appId
 * @param {string} appVersion
 * @param {string} logVersion
 */
window.makeOGDLogger = function (appId, appVersion, logVersion) {
    return new OGDLogger(appId, appVersion, logVersion);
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
