/**
 * The page flag of a recording of a game's shaders (`?everyShader=on`, tools/shader-list.mjs): what picks one of a few
 * programs by what happens to be in view, or needs another one only for a moment, has all of them made.
 */
import { pageSearch } from './renderer-factory';

export const EVERY_SHADER_URL_PARAM = 'everyShader';

export const everyShaderWanted = (search = pageSearch()): boolean => new URLSearchParams(search).get(EVERY_SHADER_URL_PARAM) === 'on';
