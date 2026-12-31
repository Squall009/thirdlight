/**
 * The list of a game's GPU programs (three-adapter's program-list.ts), as a file: gzip-compressed JSON, the list with
 * `engine`, the digest of the page script it was recorded with. In an export it lies beside index.html; in a project,
 * at the top of its folder, from where the next export takes it.
 */
export const SHADER_LIST_FILE = 'shaders.bin';

/**
 * How sharp a game's streamed textures are needed, as a file beside it: `{ "v": 1, "levels": { <texture id>: <largest
 * mip level asked for> } }`, recorded by playing (`tools/shader-list.mjs --play`). The page reads those ahead of the need.
 */
export const TEXTURE_LEVELS_FILE = 'textures.json';
