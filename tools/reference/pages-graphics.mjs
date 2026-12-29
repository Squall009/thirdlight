/**
 * The graphics settings page: every setting a player may change, by group, from the one table that the engine's
 * graphics menu, the settings fields and Project Settings → Quality read (project-model's `GRAPHICS_SETTINGS`).
 */
import { code, page, section, slug, table } from './markdown.mjs';

/** When the engine's menu has a setting, by what it needs of the game (`GraphicsNeed`). */
const OFFERED = {
  window: 'the browser lets the page take the whole screen, or in a desktop build',
  webgpu: 'the picture is drawn with WebGPU',
  dense: 'the display has more than one pixel a CSS pixel',
  smooth: 'pixels are not drawn sharp',
  sharp: 'the project draws its pixels sharp',
  look: "a scene's look has screen effects",
  bloom: "a scene's look has bloom",
  ssao: "a scene's look has ambient occlusion",
  dof: "a scene's look has depth of field",
  vignette: "a scene's look has a vignette",
  fog: 'the game has drifting fog or gas',
  water: 'the game has water',
  voxels: 'a scene has a voxel world',
  cover: 'a ground material grows cover',
};

function offered(setting) {
  const parts = setting.needs.map((n) => {
    if (OFFERED[n] === undefined) throw new Error(`gen-reference: graphics setting "${setting.key}" needs "${n}", which this page has no words for`);
    return OFFERED[n];
  });
  return parts.length === 0 ? 'always' : parts.join('; ');
}

export function graphicsPages(pm) {
  const base = pm.graphicsBaseOf(null);
  const values = (s) => {
    const named = s.choices.map((c) => {
      const name = pm.graphicsValueName(s.key, c.value);
      return name.toLowerCase() === c.label.toLowerCase() || `${Math.round(Number(name) * 100)}%` === c.label ? code(name) : `${code(name)} (${c.label})`;
    });
    return `${named.join(', ')}${s.range === undefined ? '' : `; any number from ${s.range.min} to ${s.range.max}`}`;
  };
  const sections = pm.GRAPHICS_GROUPS.map((g) => {
    const settings = pm.GRAPHICS_SETTINGS.filter((s) => s.group === g.id);
    const rows = settings.map((s) => [
      `<a id="graphics-${slug(s.key)}"></a>${s.label}`,
      code(s.key),
      values(s),
      ...pm.DEFAULT_QUALITY_LEVELS.map((l) => (s.inLevel ? pm.graphicsText(s.key, pm.graphicsValue(s.key, l, base)) : '—')),
      offered(s),
      s.help,
    ]);
    return section(`graphics-settings-${g.id}`, g.label, table(['Setting', 'Key', 'Values', ...pm.DEFAULT_QUALITY_LEVELS.map((l) => l.name ?? l.id), 'In the menu when', 'What it does'], rows), { topics: settings.map((s) => `graphics.${s.key}`) });
  });
  const beside = pm.GRAPHICS_SETTINGS.filter((s) => !s.withPreset).map((s) => s.label);
  return [
    page(
      'graphics-settings.md',
      'Graphics settings',
      "Every visual setting a player may change by itself, over the quality level (the preset) they picked. A setting's key is what a settings field's `engine`, the `setSetting` action, `$flow.graphics.settings` and `environment.graphicsMenu.hidden` name, and its values are what they take. " +
        `The three middle columns are what the engine's own levels give it (—: no level sets it; a project's own settings and levels change them). Picking another preset puts a setting back to that preset's value, except ${beside.slice(0, -1).join(', ')} and ${beside.at(-1)}, which stay as the player set them. ` +
        'How the menu works and how a game uses it: [Graphics settings for players](../features/graphics-settings.md).',
      sections,
      ['graphics'],
    ),
  ];
}
