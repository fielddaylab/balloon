# Balloon

A Yard game about hot-air balloon flight. Players manage burner and flap to
control altitude and fuel across three scored modes (STANDARD, REFUEL, FLAPPY)
and two open-ended ones (MEDITATE, FREE).

    make bundle   # build the OGD logger bundle (esbuild)
    make test     # logger smoke test: asserts the real wire format, no network
    make bytes    # byte budget: baseline vs enriched POST bodies
    make build    # produce dist/ for the Vault CDN
    make server   # play locally at http://localhost:8000

## Telemetry / data schema

Balloon logs to OpenGameData through the `opengamedata-log-js` package
(`src/utils/ogdlog.entry.js`, bundled to `src/utils/ogdlog.bundle.js`). The
endpoint and schema version are inherited from the package — the game sets
neither.

Schema: **OGD 1.0**. `game_id` is `BALLOON`, app version `1`, log version `1`.

### Elements sent on every event

| Element | Source | Value |
| --- | --- | --- |
| `game_id` | package | `BALLOON` |
| `session_id` | package | 17-digit session identifier |
| `timestamp` | package | local time with UTC offset |
| `session_sequence_index` | package | 0-based counter within the session |
| `game_time` | package | seconds since the logger was constructed |
| `source_version` / `game_version` | package | `1` |
| `schema_version` | package | `1.0` |
| `log_version` | package | `1` |
| `platform` | package | `{ user_agent }` |
| `event_id` | game | standard catalog code, see below |
| `event_name` | game | unchanged from the pre-1.0 era |
| `event_data` | game | per-event fields, see below |
| `game_segment` | game | `{ level, levelType }` — see below |
| `game_state` | game | `{ al, fu }` — see below |

Not sent, left at the schema default: `player_id`, `instance_id`, `condition`,
`game_configuration`, `player_history`, `authoritative_timestamp`,
`private_metadata`.

### `game_state`

The flight state **in the instant before the event**. Balloon is a flight sim: a
burn or a flap means nothing without knowing where the balloon was and how much
fuel was left. Two scalars, short keys, because this object is serialised into
every event:

| Key | Meaning |
| --- | --- |
| `al` | altitude (`balloon.wy`), 1 d.p. |
| `fu` | fuel remaining, 1 d.p. |

`BURN_RELEASE` and `FLAP_RELEASE` fire on *release*, so they pass their
`startState` — the state the player began the input from. The outcome is in that
event's `event_data.endState`.

Deliberately **not** here: distance, envelope temperature and the attempt count.
The burn/flap events already carry all three inside `startState`/`endState`, and
`COMPLETE` carries `numLevelsAttempted`; adding them would repeat `event_data` on
every event for a further +5.35% (measured).

### `game_segment`

`{ "level": 0, "levelType": <mode> }`. Balloon has no numbered levels — the mode
is the real segment — so `level` stays 0 and the mode travels alongside it.
`levelType` is one of `STANDARD`, `REFUEL`, `FLAPPY`, `MEDITATE`, `FREE`.

### Events

Event ids are reserved codes from the OpenGameData event catalog
(`opengamedata/ogd-standards`), read from the package's generated `OGDEvents.js`.

| `event_name` | `event_id` | Catalog type | Fires when |
| --- | --- | --- | --- |
| `BEGIN` | 3100 | Segmentation → Exclusive Topological Segments → StartSegmentLevel | a mode is entered |
| `BURN_RELEASE` | 4504 | Player Action → Resource Management → UseResource | the player releases the burner |
| `FLAP_RELEASE` | 4205 | Player Action → Point and Click → UseObject | the player releases the flap |
| `FUEL_COLLECT` | 4503 | Player Action → Resource Management → Collect | the balloon picks up a fuel canister |
| `COMPLETE` | 3101 | Segmentation → Exclusive Topological Segments → EndSegmentLevel | a scored run ends |
| `MEDITATE_END` | 3001 | Segmentation → Global Gameplay Segments → EndGlobalSegment | the player leaves MEDITATE mode |
| `FREE_END` | 3001 | Segmentation → Global Gameplay Segments → EndGlobalSegment | the player leaves FREE mode |

`MEDITATE_END` and `FREE_END` share a catalog code — both are "left an
open-ended segment" — and are distinguished by `event_name`, which is exactly
what the standard intends `event_name` for.

`event_data` fields, unchanged from the pre-1.0 era:

- `BEGIN` — `levelType`, `tutorialCompletion`
- `BURN_RELEASE` / `FLAP_RELEASE` — `levelType`, `heldTime`, `startState`, `endState`
  (each state: `{altitude, temperature, distance, fuelLevel}`)
- `FUEL_COLLECT` — `levelType`, `distance`, `beforeFuel`, `afterFuel`, `numFuelsCollected`
- `COMPLETE` — `gamemode`, `levelType`, `distance`, `fuelLevel`, `topScore`,
  `numLevelsAttempted`, `maximumAltitude`
- `MEDITATE_END` — `levelType`, `totalTimeInMeditate`
- `FREE_END` — `levelType`, `totalTimeInFree`

### Data volume

`make bytes` captures real POST bodies from the built bundle and compares the
enriched build against the pre-enrichment baseline. For a representative session
of 56 events (5 `BEGIN`, 26 `BURN_RELEASE`, 14 `FLAP_RELEASE`, 6 `FUEL_COLLECT`,
3 `COMPLETE`, 1 `MEDITATE_END`, 1 `FREE_END`):

| | total | mean bytes/event |
| --- | --- | --- |
| baseline (`event_id` + `game_segment` only) | 45,464 B | 811.9 |
| enriched (adds `game_state`) | 48,512 B | 866.3 |

**+3,048 B, +6.70%.** The budget is under 20%, so this is implemented. CI fails
the build if the figure reaches 20%.

Three further candidates (`distance`, `temperature`, attempt count) were measured
at +5.35% combined and **dropped** as duplicates of `event_data`. They are still
reported by `make bytes` as rejected candidates, so the cost stays reproducible.
