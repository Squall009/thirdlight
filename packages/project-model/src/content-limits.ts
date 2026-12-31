/**
 * The content catalog's limits: the sizes of one file, one record and one
 * model. A leaf module (no imports), so every model module can use them
 * without an import cycle; `content.ts` re-exports them.
 *
 * Nothing here bounds how many assets or resources a project holds: a game
 * has as many as it needs, each stored as its own file, so only a file's size
 * and the runtime's memory are bounded (a guard test fails if a count of
 * assets or resources comes back as a `MAX_*` here).
 */

export const MAX_ASSET_VERSIONS = 32;
/**
 * The largest content file, in canonical bytes: one resource record (a
 * material, dialogue, UI document, …, each its own file) or the project-wide
 * settings `content.json` holds. It bounds what one parse and one change
 * carry; the number of files is not bounded.
 */
export const MAX_CONTENT_FILE_BYTES = 1_048_576;
/**
 * The largest imported audio file (bytes, of any length). Textures
 * ({@link MAX_TEXTURE_SOURCE_BYTES}) and models ({@link MAX_MODEL_BYTES},
 * {@link MAX_CONVERTED_SOURCE_BYTES}) have their own bounds; the upload stage
 * takes the largest ({@link MAX_IMPORT_BYTES}). The number of files is not
 * bounded.
 */
export const MAX_SOURCE_BYTES = 33_554_432;
/**
 * One prefab: its entities (a building or a vehicle of many parts) and its
 * depth. A prefab is one content file, so its bytes
 * have the content file cap.
 */
export const MAX_PREFAB_ENTITIES = 1024;
export const MAX_PREFAB_DEPTH = 16;
export const MAX_PREFAB_BYTES = MAX_CONTENT_FILE_BYTES;
/**
 * The largest command request, in canonical bytes (the whole envelope). It
 * bounds what one parse and one undo step carry. A stream of batches (a
 * scatter or decal stroke as it is drawn) is split by these bytes. Defined
 * here, not in commands, because the editor reads model limits but not
 * commands.
 */
export const MAX_REQUEST_BYTES = 65_536;
/**
 * The largest request of a command that names a selection: items of the
 * project window (delete, move, label), or objects of a scene (`entityIds`:
 * edit, move, delete), one command and one undo step however many are
 * chosen. An item takes at most about a hundred bytes, an object with its
 * own transform about three hundred, and a selection may be a whole project
 * or scene, so this leaves room for more than fifty thousand.
 */
export const MAX_SELECTION_REQUEST_BYTES = 16_777_216;
/** The most overrides one prefab instantiation request carries (commands and the editor's planner check it). */
export const MAX_PREFAB_OVERRIDES = 64;
export const MAX_ENUM_VALUES = 32;
/**
 * A behavior declaration's canonical bytes (2-space JSON and a newline). This
 * alone bounds how many properties a behavior declares: a count cap would
 * only be a guess at what one game needs.
 */
export const MAX_DECLARATION_BYTES = 32_768;
/** A declared `string` property's length (code points) when it sets no `maxLength`, and the largest `maxLength` it may set. */
export const DECLARATION_STRING_LENGTH_DEFAULT = 256;
export const MAX_DECLARATION_STRING_LENGTH = 1024;
/** Versions of one audio record (its file's size is bounded by `MAX_SOURCE_BYTES`, as every imported file's). */
export const MAX_AUDIO_VERSIONS = 8;
/** Versions of one texture asset record (PNG/JPEG/WebP/KTX2). */
export const MAX_TEXTURE_VERSIONS = 8;
/** The largest texture edge (pixels): every GPU the engine targets samples it; texture streaming revisits it. */
export const MAX_TEXTURE_EDGE = 4096;
/** A PNG of the largest texture (8-bit RGBA) stored uncompressed: a filter byte and `MAX_TEXTURE_EDGE` texels a row. */
const LARGEST_RAW_PNG_BYTES = MAX_TEXTURE_EDGE * (1 + MAX_TEXTURE_EDGE * 4);
/**
 * The largest imported texture file (bytes): derived from the largest
 * texture, so any image the engine can draw at full size imports, however
 * busy (noise and normal maps barely compress: a 4096² normal map is ~60 MB
 * as a PNG). The worst PNG of `MAX_TEXTURE_EDGE`² 8-bit RGBA stores its rows
 * uncompressed; 1/256 more covers zlib's stored-block headers and IDAT chunks
 * of at least 4 KiB, and 1 MiB its other chunks (colour profile, text).
 * 16-bit images of that size may not fit.
 */
export const MAX_TEXTURE_SOURCE_BYTES = LARGEST_RAW_PNG_BYTES + Math.ceil(LARGEST_RAW_PNG_BYTES / 256) + 1_048_576;
/** Versions of one font asset record (TTF, OTF, WOFF2, WOFF). */
export const MAX_FONT_VERSIONS = 8;
/** The longest family name a font version records (characters). */
export const MAX_FONT_FAMILY_NAME = 64;
export const MAX_BEHAVIOR_SOURCE_BYTES = 262_144;
export const MAX_BEHAVIOR_FILES = 16;
/** The one entry file of a script's source container. */
export const BEHAVIOR_ENTRY_PATH = 'src/index.ts' as const;
/** The largest file in a script's source container (bytes). */
export const MAX_BEHAVIOR_FILE_BYTES = 65_536;
/** The most entities a script may own the transforms of (`ownedTransforms`). */
export const MAX_OWNED_TRANSFORMS = 16;
/** The most compile diagnostics a failed compile reports (the compiler, the workspace and the editor all cut there). */
export const MAX_BEHAVIOR_DIAGNOSTICS = 32;
export const MAX_BEHAVIOR_OUTPUT_BYTES = 131_072;

/**
 * The decoded-resource caps of one model. Animations: a character's whole
 * clip set in one file (256); the channel cap keeps 64 channels per clip on
 * average over them. Images stay at 64: a model's textures are best shared
 * as texture assets.
 */
export const ASSET_METRIC_CAPS = {
  nodes: 4096,
  meshes: 1024,
  primitives: 8192,
  materials: 512,
  images: 64,
  textures: 512,
  vertices: 2_000_000,
  triangles: 4_000_000,
  animations: 256,
  animationChannels: 16_384,
  clipDurationMs: 600_000,
  decodedGeometryBytes: 268_435_456,
  decodedImageBytes: 268_435_456,
} as const;

/** The total decoded bytes of one model (`decodedGeometryBytes + decodedImageBytes`). */
export const MAX_TOTAL_DECODED_BYTES = 536_870_912;

/**
 * The largest model a game loads (bytes): one that holds all it may decode
 * to, stored as it is. What a model costs is bounded by what it decodes to, so
 * its file has no smaller bound of its own.
 */
export const MAX_MODEL_BYTES = MAX_TOTAL_DECODED_BYTES;

/** The largest pictures a model file may bring at the least: four texture sets of four maps (colour, normal, ORM, one more), each of the largest texture. */
const MODEL_SOURCE_LARGEST_IMAGES = 16;
/**
 * The largest model file accepted for conversion (bytes): a GLB whose images
 * are taken out into texture assets, or an FBX. Such a file is read once, at
 * its import, and the game loads what is made of it, so it may be as large as
 * a character of several texture sets stored losslessly: the geometry a model
 * may have, and {@link MODEL_SOURCE_LARGEST_IMAGES} pictures, however busy.
 */
export const MAX_CONVERTED_SOURCE_BYTES = ASSET_METRIC_CAPS.decodedGeometryBytes + MODEL_SOURCE_LARGEST_IMAGES * MAX_TEXTURE_SOURCE_BYTES;

/** The largest file an asset version stores (bytes), of any kind: a record's `sourceByteLength`, and what reads back whole. */
export const MAX_ASSET_BYTES = Math.max(MAX_SOURCE_BYTES, MAX_TEXTURE_SOURCE_BYTES, MAX_MODEL_BYTES);
/**
 * The largest imported file of any kind (bytes), as it arrives: the upload
 * stage's bound. Each kind's own inspector keeps its own bound under it.
 */
export const MAX_IMPORT_BYTES = Math.max(MAX_ASSET_BYTES, MAX_CONVERTED_SOURCE_BYTES);

/** The longest accepted `sourcePath` (UTF-16 code units). */
export const MAX_SOURCE_PATH_LENGTH = 512;

/** The layers of a texture array (WebGL 2 and WebGPU both guarantee 256). */
export const MAX_TEXTURE_LAYERS = 256;

/** The engine cap on concurrent sound voices (the `audio_voices` setting's maximum): mixing cost per voice, as common engines' real-voice defaults. */
export const AUDIO_VOICE_CAP = 32;
/** The `audio_voices` default: enough for overlapping effects in any scene. */
export const AUDIO_VOICES_DEFAULT = 8;
/**
 * How late a sound played before its file is ready may still start (ms)
 * when its caller does not say: half a second after its moment a hit or a
 * bark still reads as that moment's; later it is dropped.
 */
export const AUDIO_MAX_LATE_MS_DEFAULT = 500;
/** The largest lateness bound a caller may set (ms): a minute, longer than any wait for one file. */
export const AUDIO_MAX_LATE_MS_LIMIT = 60_000;

/** The largest JSON chunk of an imported GLB (bytes). */
export const MODEL_JSON_CHUNK_BYTES_MAX = 8_388_608;

/**
 * The glTF extensions an imported model may use: the importer accepts, the
 * model's recipes record and the loader honors exactly these.
 */
export const M2_GLTF_EXTENSION_ALLOWLIST: readonly string[] = Object.freeze([
  'EXT_meshopt_compression',
  'EXT_texture_webp',
  'KHR_draco_mesh_compression',
  'KHR_materials_clearcoat',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  'KHR_materials_sheen',
  'KHR_materials_specular',
  'KHR_materials_transmission',
  'KHR_materials_unlit',
  'KHR_materials_volume',
  'KHR_mesh_quantization',
  'KHR_texture_basisu',
  'KHR_texture_transform',
]);

/** A page of the asset catalog (the asset queries' largest and default page). */
export const ASSET_QUERY_PAGE_MAX = 128;
export const ASSET_QUERY_PAGE_DEFAULT = 50;

/** A page of the project index (`queryIndex`): its largest (also the most ids one page asks for) and its default size. */
export const INDEX_PAGE_MAX = 1024;
export const INDEX_PAGE_DEFAULT = 256;

/** The deepest folder of the game folder the editor reads resources and asset files from. */
export const MAX_FOLDER_DEPTH = 32;

/** An asset tile's thumbnail edge (px): what the editor draws and the backend makes from an image. */
export const ASSET_THUMBNAIL_EDGE = 128;

/** Open import stages per project, and their staged bytes together (four of the largest files at once). */
export const MAX_OPEN_STAGES = 8;
export const MAX_STAGED_BYTES_PER_PROJECT = 4 * MAX_IMPORT_BYTES;

/**
 * An asset label (the name a script may load a group of assets by): a letter
 * or digit, then letters, digits, `_`, `-`, `.` or `/`, at most this many
 * characters. No spaces, so a search can say `l:voice`.
 */
export const ASSET_LABEL_MAX_LENGTH = 64;
export const ASSET_LABEL_RE = new RegExp(`^[\\p{L}\\p{N}][\\p{L}\\p{N}_.\\-/]{0,${ASSET_LABEL_MAX_LENGTH - 1}}$`, 'u');

/**
 * An address (the one name a script loads an asset or resource by): the
 * label characters, longer, so a path-like name (`voice/intro/line-01`) fits.
 * Unique across the project's assets and resources.
 */
export const ADDRESS_MAX_LENGTH = 128;
export const ADDRESS_RE = new RegExp(`^[\\p{L}\\p{N}][\\p{L}\\p{N}_.\\-/]{0,${ADDRESS_MAX_LENGTH - 1}}$`, 'u');

/** The folder of the game folder uploads land in when the user names none. */
export const DEFAULT_ASSET_FOLDER = 'assets';

/**
 * The commands that create a scene or a project resource. Each takes an
 * optional `folder` (a folder of the game folder) the backend writes what it
 * creates into; a record the command only changes stays where its file is.
 * The backend consumes the arg before the command runs, as it does an
 * upload's folder; the editor adds its current folder to these.
 */
export const RESOURCE_CREATING_OPS: readonly string[] = [
  'createScene',
  'createPrefab',
  'publishBehavior',
  'setMaterial',
  'setAnimator',
  'setGraph',
  'setEffect',
  'setKit',
  'setVoxelKit',
  'setDressing',
  'setSpriteSheet',
  'setBiome',
  'setScriptLibrary',
  'setUiDocument',
  'setUiTheme',
  'setTimeline',
  'setDialogue',
  'setEnvironment',
];

/**
 * The KTX2 encodings (color: ETC1S sRGB; normal: UASTC normal map; data:
 * UASTC linear). Here, in this import-free module, so the runtime's texture
 * slot code reads them without pulling in the asset validators.
 */
export const KTX2_ENCODINGS = ['color', 'normal', 'data'] as const;
export type Ktx2Encoding = (typeof KTX2_ENCODINGS)[number];
