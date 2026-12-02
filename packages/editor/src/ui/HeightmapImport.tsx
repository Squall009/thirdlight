/**
 * **Import heightmap…** in a voxel world object's Inspector section: an image
 * of the project folder (its path, or picked from the folder), its metres per
 * pixel, its heights (black and white in metres, or metres a unit with an
 * offset), where it lies, a no-data value and the terrain material; a new
 * world made from it (the object pointed at it) or the object's world written
 * over. The preview is the backend's read of the image: its size, the extent
 * it covers and its heights (session/heightmap-import.ts).
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import { heightmapCommand, heightmapForm, isRawImage, previewArgs, previewLines, sendHeightmap, type HeightmapForm, type HeightmapHost } from '../session/heightmap-import';
import type { ProjectFileListing } from '../session/client';
import { ProjectFilePicker } from './ProjectFilePicker';

export interface HeightmapImportProps {
  readonly entityId: string;
  /** The object's `voxelWorld` value (its settings are kept; only `world` changes for a new world). */
  readonly component: Readonly<Record<string, unknown>>;
  readonly world: string;
  /** The project's voxel materials whose use is terrain. */
  readonly terrain: readonly { readonly id: number; readonly name: string }[];
  readonly host: HeightmapHost;
  /** The game folder's listing (the picker); absent: the path is typed. */
  readonly files?: (dir: string) => Promise<{ ok: true; listing: ProjectFileListing } | { ok: false; error: { code: string; message: string } }>;
}

const num = (v: string): number => (v.trim() === '' ? NaN : Number(v));

export function HeightmapImport({ entityId, component, world, terrain, host, files }: HeightmapImportProps): JSX.Element {
  const [form, setForm] = useState<HeightmapForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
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
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" title="Make a world from a heightmap image, or write one over this world" onClick={() => setForm(heightmapForm(terrain, [world]))}>
          Import heightmap…
        </button>
      </div>
    );
  }
  const edit = (patch: Partial<HeightmapForm>): void => {
    setProblem(null);
    setForm({ ...form, ...patch });
  };
  const ready = heightmapCommand(form, world);
  const send = (): void => {
    setBusy(true);
    void sendHeightmap(host, entityId, component, world, form).then((why) => {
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
      <label className="tl-field" title="The image's path in the project folder: PNG 8/16-bit, TIFF or GeoTIFF, JPEG, WebP, BMP, PGM, PFM, EXR, or raw 16-bit .r16/.raw.">
        <span className="tl-field__label">Image</span>
        <input className="tl-input" aria-label="heightmap image" placeholder="maps/terrain.tif" value={form.image} onChange={(e) => edit({ image: e.target.value })} />
      </label>
      {files !== undefined && (
        <div className="tl-inspector__modes">
          <button className="tl-btn tl-btn--small" onClick={() => setPicking(true)} title="Pick a PNG, JPEG or WebP of the project folder (type the path of any other format)">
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
      {picking && files !== undefined && (
        <ProjectFilePicker
          title="Heightmap image"
          startDir=""
          load={files}
          onPick={(e) => {
            setPicking(false);
            edit({ image: e.path });
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
