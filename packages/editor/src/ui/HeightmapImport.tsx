/**
 * **Import heightmap…** in a voxel world object's Inspector section: an image
 * of the game folder (its path, or picked from the folder), its metres per
 * pixel, its heights (black and white in metres, or metres a unit with an
 * offset), where it lies, a no-data value and the terrain material; a new
 * world made from it (the object pointed at it) or the object's world written
 * over. The preview is the backend's read of the image: its size, the extent
 * it covers and its heights (session/heightmap-import.ts). An optional biome
 * map (a colour image placed as the heightmap is, a colour table naming a
 * project biome a colour, a tolerance) makes it one import of a whole world;
 * its colour report is shown after the import.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import type { BiomeDef } from '@thirdlight/project-model';
import { addColourRow, biomeReportLines, heightmapCommand, heightmapForm, isRawImage, previewArgs, previewLines, sendHeightmap, type BiomeColourRow, type HeightmapForm, type HeightmapHost } from '../session/heightmap-import';
import type { ProjectFileListing } from '../session/client';
import { ProjectFilePicker } from './ProjectFilePicker';

export interface HeightmapImportProps {
  readonly entityId: string;
  /** The object's `voxelWorld` value (its settings are kept; only `world` changes for a new world). */
  readonly component: Readonly<Record<string, unknown>>;
  readonly world: string;
  /** The project's voxel materials whose use is terrain. */
  readonly terrain: readonly { readonly id: number; readonly name: string }[];
  /** The project's biomes (a biome map's colour table names them). */
  readonly biomes: readonly BiomeDef[];
  readonly host: HeightmapHost;
  /** The game folder's listing (the picker); absent: the path is typed. */
  readonly files?: (dir: string) => Promise<{ ok: true; listing: ProjectFileListing } | { ok: false; error: { code: string; message: string } }>;
}

const num = (v: string): number => (v.trim() === '' ? NaN : Number(v));

export function HeightmapImport({ entityId, component, world, terrain, biomes, host, files }: HeightmapImportProps): JSX.Element {
  const [form, setForm] = useState<HeightmapForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<'heightmap' | 'biomes' | null>(null);
  const [report, setReport] = useState<string[] | null>(null);
  const biomeName = (id: string): string => biomes.find((b) => b.biomeId === id)?.name ?? id;
  const [preview, setPreview] = useState<string[] | null>(null);
  const readKey = form === null ? null : JSON.stringify(previewArgs(form));
  useEffect(() => {
    if (readKey === null || readKey === 'null') {
      setPreview(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void host.read(JSON.parse(readKey) as Record<string, unknown>).then((r) => {
        if (live) setPreview(r.ok ? previewLines(r.read) : [r.message]);
      });
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [readKey, host]);
  if (form === null) {
    return (
      <>
        <div className="tl-inspector__modes">
          <button
            className="tl-btn tl-btn--small"
            title="Make a world from a heightmap image (and a biome map), or write one over this world"
            onClick={() => {
              setReport(null);
              setForm(heightmapForm(terrain, [world]));
            }}
          >
            Import heightmap…
          </button>
        </div>
        {report !== null && (
          <div className="tl-inspector__hint" aria-label="biome map report">
            <p>Biome map:</p>
            {report.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        )}
      </>
    );
  }
  const edit = (patch: Partial<HeightmapForm>): void => {
    setProblem(null);
    setForm({ ...form, ...patch });
  };
  const ready = heightmapCommand(form, world);
  const send = (): void => {
    setBusy(true);
    void sendHeightmap(host, entityId, component, world, form, (r) => setReport(biomeReportLines(r, biomeName))).then((why) => {
      setBusy(false);
      setProblem(why);
      if (why === null) setForm(null);
    });
  };
  const field = (label: string, title: string, aria: string, value: number, set: (v: number) => void, step = 1): JSX.Element => (
    <label className="tl-field" title={title}>
      <span className="tl-field__label">{label}</span>
      <input className="tl-input" aria-label={aria} type="number" step={step} value={Number.isFinite(value) ? value : ''} onChange={(e) => set(num(e.target.value))} />
    </label>
  );
  return (
    <div className="tl-water" aria-label="import heightmap">
      <label className="tl-field" title="A new world made from the image, or the image written over this world's ground (one undo step either way).">
        <span className="tl-field__label">Into</span>
        <select className="tl-input" aria-label="heightmap target" value={form.target} onChange={(e) => edit({ target: e.target.value === 'this' ? 'this' : 'new' })}>
          <option value="new">A new world</option>
          <option value="this">This world ({world})</option>
        </select>
      </label>
      {form.target === 'new' && (
        <label className="tl-field" title="The new world's folder name under voxels/ (lower case, digits, - and _).">
          <span className="tl-field__label">Name</span>
          <input className="tl-input" aria-label="heightmap world name" value={form.name} onChange={(e) => edit({ name: e.target.value })} />
        </label>
      )}
      <label className="tl-field" title="The image's path in the game folder: PNG 8/16-bit, TIFF or GeoTIFF, JPEG, WebP, BMP, PGM, PFM, EXR, or raw 16-bit .r16/.raw.">
        <span className="tl-field__label">Image</span>
        <input className="tl-input" aria-label="heightmap image" placeholder="maps/terrain.tif" value={form.image} onChange={(e) => edit({ image: e.target.value })} />
      </label>
      {files !== undefined && (
        <div className="tl-inspector__modes">
          <button className="tl-btn tl-btn--small" onClick={() => setPicking('heightmap')} title="Pick a PNG, JPEG or WebP of the game folder (type the path of any other format)">
            Pick…
          </button>
        </div>
      )}
      {isRawImage(form.image) && (
        <>
          {field('Width (px)', "The raw image's width in pixels.", 'heightmap raw width', form.rawWidth, (v) => edit({ rawWidth: v }))}
          {field('Height (px)', "The raw image's height in pixels.", 'heightmap raw height', form.rawHeight, (v) => edit({ rawHeight: v }))}
        </>
      )}
      {field('Metres / pixel', 'Metres one pixel covers on x and on z.', 'heightmap metres per pixel', form.metresPerPixel, (v) => edit({ metresPerPixel: v }), 0.5)}
      <label className="tl-field" title="Black and white in metres (the format's range), or metres per unit of a sample with an offset (a survey's own units).">
        <span className="tl-field__label">Heights</span>
        <select className="tl-input" aria-label="heightmap mapping" value={form.mapping} onChange={(e) => edit({ mapping: e.target.value === 'units' ? 'units' : 'range' })}>
          <option value="range">Black and white (m)</option>
          <option value="units">Metres per unit</option>
        </select>
      </label>
      {form.mapping === 'range' ? (
        <>
          {field('Black (m)', 'The height of a sample of 0.', 'heightmap black', form.black, (v) => edit({ black: v }))}
          {field('White (m)', "The height of the format's largest sample (1.0 of a float image).", 'heightmap white', form.white, (v) => edit({ white: v }))}
        </>
      ) : (
        <>
          {field('Metres / unit', 'Metres one unit of a sample rises.', 'heightmap metres per unit', form.metresPerUnit, (v) => edit({ metresPerUnit: v }), 0.01)}
          {field('Offset (m)', 'The height of a sample of 0.', 'heightmap offset', form.offset, (v) => edit({ offset: v }))}
        </>
      )}
      {field('Origin x (m)', "Where the image's first pixel's outer corner lies on x (its columns run +x).", 'heightmap origin x', form.originX, (v) => edit({ originX: v }))}
      {field('Origin z (m)', "Where it lies on z (its rows, top first, run +z).", 'heightmap origin z', form.originZ, (v) => edit({ originZ: v }))}
      <label className="tl-field" title="A sample value whose columns are left as they are; empty: the file's own (a GeoTIFF's), none: no such value.">
        <span className="tl-field__label">No data</span>
        <input className="tl-input" aria-label="heightmap no data" placeholder="the file's own" value={form.noData} onChange={(e) => edit({ noData: e.target.value })} />
      </label>
      <label className="tl-field" title="The ground's voxel material (the project's materials whose voxel use is terrain).">
        <span className="tl-field__label">Material</span>
        <select className="tl-input" aria-label="heightmap material" value={form.material ?? ''} onChange={(e) => edit({ material: e.target.value === '' ? null : Number(e.target.value) })}>
          {form.material === null && <option value="">(no terrain material)</option>}
          {terrain.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.id}
            </option>
          ))}
        </select>
      </label>
      <BiomeMapFields form={form} edit={edit} biomes={biomes} pick={files !== undefined ? () => setPicking('biomes') : null} />
      {preview !== null && (
        <div className="tl-inspector__hint" aria-label="heightmap preview">
          {preview.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" disabled={busy || !ready.ok} title={ready.ok ? (form.target === 'new' ? 'Make the world from the image (one undo step) and point this object at it' : "Write the image over this world's ground (one undo step)") : ready.why} onClick={send}>
          {form.target === 'new' ? 'Create' : 'Import'}
        </button>
        <button className="tl-btn tl-btn--small" disabled={busy} onClick={() => setForm(null)}>
          Cancel
        </button>
      </div>
      {(problem ?? (ready.ok ? null : ready.why)) !== null && (
        <p className="tl-prop__error" role="alert" aria-label="heightmap refused">
          {problem ?? (ready.ok ? null : ready.why)}
        </p>
      )}
      {picking !== null && files !== undefined && (
        <ProjectFilePicker
          title={picking === 'heightmap' ? 'Heightmap image' : 'Biome map image'}
          startDir=""
          load={files}
          onPick={(e) => {
            setPicking(null);
            edit(picking === 'heightmap' ? { image: e.path } : { biomeImage: e.path });
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}

/** The biome map's rows: its image, the colour table (a colour and the biome it is), the tolerance. */
function BiomeMapFields({ form, edit, biomes, pick }: { form: HeightmapForm; edit: (patch: Partial<HeightmapForm>) => void; biomes: readonly BiomeDef[]; pick: (() => void) | null }): JSX.Element {
  const rows = form.biomeColours;
  const setRow = (i: number, patch: Partial<BiomeColourRow>): void => edit({ biomeColours: rows.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const more = addColourRow(rows, biomes);
  return (
    <div aria-label="biome map">
      <label className="tl-field" title="A colour image of the game folder (PNG, JPEG, WebP, 24/32-bit BMP) placed as the heightmap is: each colour names a biome, whose rules give the ground its materials. Leave it empty for heights only.">
        <span className="tl-field__label">Biome map</span>
        <input className="tl-input" aria-label="biome map image" placeholder="optional: maps/biomes.png" value={form.biomeImage} onChange={(e) => edit({ biomeImage: e.target.value })} />
      </label>
      {pick !== null && (
        <div className="tl-inspector__modes">
          <button className="tl-btn tl-btn--small" onClick={pick} title="Pick the biome map from the game folder">
            Pick biome map…
          </button>
        </div>
      )}
      {form.biomeImage.trim() !== '' && (
        <>
          {biomes.length === 0 && <p className="tl-hint">The project has no biome yet: make one first (Create → Biome).</p>}
          {rows.map((r, i) => (
            <div className="tl-field" key={i} aria-label="biome map colour">
              <input type="color" aria-label="biome map colour value" value={r.colour} onChange={(e) => setRow(i, { colour: e.target.value })} />
              <select className="tl-input" aria-label="biome map colour biome" value={r.biome} onChange={(e) => setRow(i, { biome: e.target.value })}>
                {biomes.map((b) => (
                  <option key={b.biomeId} value={b.biomeId}>
                    {b.name}
                  </option>
                ))}
              </select>
              <button className="tl-btn tl-btn--small" aria-label="remove biome map colour" title="Take this colour out of the table" onClick={() => edit({ biomeColours: rows.filter((_, k) => k !== i) })}>
                ×
              </button>
            </div>
          ))}
          <div className="tl-inspector__modes">
            <button className="tl-btn tl-btn--small" disabled={more === null} title="Add a row: the next biome in its key colour" onClick={() => more !== null && edit({ biomeColours: more })}>
              Add colour
            </button>
          </div>
          <label className="tl-field" title="How far (a colour distance: red, green and blue 0–255 each) a pixel may lie from a row's colour and still take its biome; farther colours get no biome and are listed after the import.">
            <span className="tl-field__label">Tolerance</span>
            <input className="tl-input" aria-label="biome map tolerance" type="number" step={1} min={0} value={Number.isFinite(form.tolerance) ? form.tolerance : ''} onChange={(e) => edit({ tolerance: e.target.value.trim() === '' ? NaN : Number(e.target.value) })} />
          </label>
        </>
      )}
    </div>
  );
}
