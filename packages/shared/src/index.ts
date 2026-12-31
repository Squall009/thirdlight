/**
 * The shared leaf package: generic helpers with one definition each.
 *
 * Every package may import it and it imports nothing (no workspace package,
 * no third-party package, no Node built-in), so moving a helper here never
 * creates a dependency cycle or pulls I/O into a browser bundle. Domain
 * constants and formats stay in project-model; only algorithms that know
 * nothing about a project live here. `tools/check-redefinitions.mjs` names the
 * helpers this package owns and fails the build when one is defined again
 * elsewhere.
 */
export { utf8Decode, utf8Encode, utf8Length, utf8LengthPairingAnyHigh, utf8LengthPairingHigh } from './utf8';
export { deepFreeze, deepFreezeAll, deepFreezeExceptViews, isPlainObject, isPlainObjectStrict, sameData } from './objects';
export { bytesToHex, hexToBytes, sha256Hex, sha256HexAsync, sha256HexOfText } from './sha256';
export { base64ToBytes, bytesToBase64 } from './base64';
export { BASIS_TRANSCODER_PATH } from './build-paths';
export { bytesJsonText, parseBytesJson } from './bytes-json';
export {
  canonicalJsonKey,
  canonicalJsonText,
  canonicalJsonTextStrict,
  canonicalJsonUtf16,
  canonicalJsonValue,
  compareCodePoints,
  indentedJsonText,
} from './canonical-json';
export { crc32, crc32U32LE, crc32Update } from './crc32';
export { isKtx2, isPng, KTX2_IDENTIFIER, PNG_SIGNATURE, startsWith } from './image-signatures';
export { pngBytes, pngChunk, type PngParts } from './png';
export { GLB_CHUNK_BIN, GLB_CHUNK_JSON, GLB_MAGIC, glbBytes, readGlb, type GlbParts } from './glb';
export { quatFromRotation, quatMultiply, type Quat } from './quat';
export { composeMat4, decomposeMat4, invertMat4, mat4, mulMat4, type Mat4, type Mat4Out } from './mat4';
export { mulberry32 } from './random';
export { smoothSamples } from './smooth-samples';
export { seedCellHash, fractalNoise01, latticeHash, latticeHash4, NOISE_HASH_LANES, NOISE_HASH_Y_LANE, terrainNoise, tileHash, valueNoise01 } from './noise';
export { fadeRangeAt, type FadeRange } from './fade-range';
export { distanceAttenuation, smoothstep, smoothstepSteps } from './falloff';
export { LruCache } from './lru';
export { copyNames } from './copy-names';
export { FairLine, mapLimited, orderedLimited, taskLimiter } from './limited';
export { parseToml, tomlText, type TomlEntry, type TomlProblem, type TomlValue } from './toml';
export { escapePointer, hasUtf8Bom, JSON_DEPTH_LIMIT, parseStrictJsonText, type StrictJsonFailure, type StrictJsonOptions, type StrictJsonResult } from './strict-json';
export { JOIN_QUERY, pageFlagOn } from './page-flags';
export { isNearHost, isOwnHost } from './near-host';
export { wallClock } from './clock';
export { packedFrames, PROFILE_FRAMES, PROFILE_SPANS_PER_FRAME, PROFILER_THREADS, SPAN_CATEGORIES, SpanRecorder, threadProfiler, type PackedProfile, type ProfileFrame, type ProfileSpan, type ProfilerThread, type SpanCategory, type SpanId } from './profiler';
export { nextTask } from './next-task';
export { FRAME_SHADOW_RESERVE_MS, FRAME_SLICE_DEFAULTS, FRAME_SLICE_IDS, FRAME_WORK_RESERVE_MS, FrameArbiter, FrameSpending, frameArbiter, frameSliceMs, type FrameSlice, type FrameSliceId, type FrameSliceReading } from './frame-arbiter';
export { FrameTurns, frameTurns, RESTLESS_FRAMES, SOON_LATE_MS, TURN_LATE_MS, turnsFromUrl, TURNS_URL_PARAM } from './frame-turns';
export { CPU_SCALAR_OPS, F32_SCALAR_OPS, type ScalarOps, wgslFloat, wgslScalarWriter, type WgslScalarWriter } from './scalar-ops';
export { lodLevelOf, lodLevelStep, lodSwitchMargin, type LodLevelAcc } from './lod-level';
export { emptied } from './emptied';
export { giveBack } from './given-back';
export { endBandGone } from './end-band';
export { grownArray, grownCapacity, type GrowableArray } from './grow';
export { MEMORY_BUDGET_IDS, ResidentBytes, residentBytes, type MemoryBudgetId, type ResidentReader, type ResidentReading } from './resident-bytes';
export { PathSearch, type SearchGraph, type SearchRequest, type SearchStatus } from './path-search';
export { hashText64, textDigest } from './text-hash';
export { WordHash } from './word-hash';
export { closestText, compareNames, hasEveryWord, NAME_RANKS, nameRank, searchText, type SearchText } from './text-match';
export { FocusQueue } from './focus-queue';
export { againInMs, noAnswer, reach, READ_AGAIN_WAITS_MS, readAgain, UNREACHABLE_WAIT_MS, UnreachableError } from './read-again';
export { bucketMemoryGiB, bucketSystemMemoryGiB, gpuMemorySizeGiB, MACHINE_MEMORY_MAX_GIB, MACHINE_MEMORY_URL_PARAMS, machineMemoryFromQuery, machineMemoryQuery, SYSTEM_MEMORY_MARGIN, type MachineMemoryFigures } from './machine-memory';
export { CPU_PROFILE_FILE_PATTERN, PROFILE_CAPTURE_FILE_PATTERN, PROFILE_CAPTURE_MIN_SECONDS, PROFILE_CAPTURE_QUERY, profileCaptureFileNameAt, profileCaptureSeconds, SHELL_PAGE_FLAGS, shellPageFlag, TRACE_FILE_PATTERN } from './profile-capture-file';
export { classifySystem, isSystemFamilies, SYSTEM_BROWSERS, SYSTEM_OSES, SYSTEM_UNKNOWN, type SystemBrowser, type SystemFamilies, type SystemOs } from './system-families';
export { DIRECT_GAMEPADS, DUALSENSE_EDGE, isDirectGamepad, sameGamepadModel, type GamepadModel } from './direct-gamepads';
export { canQuitFromOrigin, GAME_HOST, GAME_ORIGIN, GAME_SCHEME, GAME_URL } from './game-origin';
export { DESKTOP_WINDOW_PATH, desktopWindowQuery, readDesktopWindowQuery, type DesktopWindowState } from './desktop-window';
export { DESKTOP_ONLINE_PATH, desktopOnlineQuery, readDesktopOnlineQuery, type DesktopOnlineAsk, type DesktopOnlineGame, type DesktopOnlineState } from './desktop-online';
export { SHADER_LIST_FILE, TEXTURE_LEVELS_FILE } from './shader-list-file';
