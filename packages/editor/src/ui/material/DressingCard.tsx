/**
 * The Dressing card of a voxel material: which dressing the material names
 * (`voxel.dressing`: pick, create, clear; on an instance its own, else its
 * parent's) and that dressing's contents: the ordered species entries, each
 * with its model, class, density, spacing, the room it keeps other species
 * off by, scale, turn, lean, hang and float
 * (cover only: a large plant stands upright on its ground), seed, how its plants are drawn (sink and
 * bend for both classes, the reach for cover; for a large species its
 * shadow near the camera, a disc under it and its impostor size) and the
 * eleven conditions that say where it grows. A model file of several pieces offers its pieces (the
 * species places one, or the whole file); the model's levels are listed with
 * their triangles, where each takes over and the last against the advised
 * count (what the dressing check's Problems rows judge); area boxes are typed
 * in world metres.
 *
 * It holds no copy and draws no preview: every change is one command
 * (`setMaterial` for which dressing, `setDressing` for its contents: the
 * commands MCP sends, one undo each), and the Scene view grows the cover
 * again when the change arrives. A dressing is shared by every material
 * naming it, which the card says.
 *
 * Browser-only (React).
 */
import { createContext, useContext, useEffect, useState, type JSX } from 'react';
import { INTERACTOR_DEFAULTS, INTERACTOR_LIMITS, SCATTER_COVER_DISTANCE_DEFAULT, SCATTER_LIMITS } from '@thirdlight/runtime';
import type { FadeRange } from '@thirdlight/shared';
import type { DressingAreaBox, DressingDef, DressingSpecies, MaterialDef } from '@thirdlight/project-model';
import { DRESSING_CLASSES, DRESSING_LIMITS, HANG_AXES } from '@thirdlight/project-model/dressing';
import { DRESSING_ROLE_NAMES } from '@thirdlight/voxel';

import { areaWith, CONDITION_RANGE_ROWS, conditionCount, newAreaBox, withCastShadow, withPiece, dressingUsers, materialWithDressing, newDressing, noiseWith, NOISE_SCALE_START, rangeWith, scaleWith, setWith, withCondition, withName, withSpecies, withSpeciesAdded, withSpeciesMoved, withSpeciesRemoved, speciesLevelLines, type ConditionRangeRow, type SpeciesLevels } from '../../session/dressing-edits';
import { MODEL_KINDS, RefPicker, useEntryName } from '../catalog/RefPicker';
import { NumberField } from './NumberField';

/** What the card reads and sends: the project's dressings, the two dressing commands (resolving with a refusal's words, or null) and a free id for a new one. */
export interface DressingHost {
  readonly dressings: readonly DressingDef[];
  command(op: 'setDressing' | 'deleteDressing', args: Record<string, unknown>): Promise<string | null>;
  newId(name: string): Promise<string>;
  /** A model file's pieces by name (null: not loaded, or not a model). */
  pieces(assetId: string): Promise<readonly string[] | null>;
  /** A model's (or one piece's) render levels and where each takes over (null: not loaded, or not a model). */
  levels(assetId: string, piece: string | null): Promise<SpeciesLevels | null>;
}

/** Given where a material's Inspector is shown (absent: the card is not drawn). */
export const DressingHostContext = createContext<DressingHost | null>(null);

const DRESSING_KINDS: readonly string[] = ['dressing'];
const L = DRESSING_LIMITS;

/** One range condition: least, most and the fade past an end; empty fields are open ends. */
function RangeRow(p: { row: ConditionRangeRow; value: FadeRange | undefined; aria: string; onChange: (r: FadeRange | undefined) => void; children?: JSX.Element }): JSX.Element {
  const { row, value } = p;
  const span = row.max - row.min;
  return (
    <div className="tl-field" title={row.hint}>
      <span className="tl-field__label">
        {row.label}
        {row.unit !== '' ? ` ${row.unit}` : ''}
      </span>
      <span className="tl-dressing__range">
        <NumberField aria={`${p.aria} min`} value={value?.min} placeholder="min" min={row.min} max={row.max} step={row.step} onCommit={(min) => p.onChange(rangeWith(value, { min }))} />
        <NumberField aria={`${p.aria} max`} value={value?.max} placeholder="max" min={row.min} max={row.max} step={row.step} onCommit={(max) => p.onChange(rangeWith(value, { max }))} />
        <NumberField aria={`${p.aria} fade`} value={value?.fade} placeholder="fade" min={0} max={span} step={row.step} onCommit={(fade) => p.onChange(rangeWith(value, { fade }))} />
        {p.children}
      </span>
    </div>
  );
}

/** A set condition as ticks (none ticked: any). */
function TickSet<T extends string | number>(p: { label: string; aria: string; options: readonly { id: T; label: string }[]; value: readonly T[] | undefined; hint: string; onChange: (v: T[] | undefined) => void }): JSX.Element {
  return (
    <div className="tl-field" title={p.hint}>
      <span className="tl-field__label">{p.label}</span>
      <span className="tl-dressing__ticks" role="group" aria-label={p.aria}>
        {p.options.map((o) => (
          <label key={String(o.id)} className="tl-dressing__tick">
            <input type="checkbox" aria-label={`${p.aria} ${o.label}`} checked={p.value?.includes(o.id) === true} onChange={(e) => p.onChange(setWith(p.value, o.id, e.target.checked))} />
            {o.label}
          </label>
        ))}
        {p.value === undefined && <span className="tl-hint">any</span>}
      </span>
    </div>
  );
}

/** The piece of the species' model it places: shown when the file holds several pieces, or the species names one. */
function PiecePicker(p: { aria: string; species: DressingSpecies; onPick: (piece: string | undefined) => void }): JSX.Element | null {
  const host = useContext(DressingHostContext);
  const [pieces, setPieces] = useState<readonly string[] | null>(null);
  const model = p.species.model;
  useEffect(() => {
    let live = true;
    setPieces(null);
    void host?.pieces(model).then((list) => live && setPieces(list));
    return () => {
      live = false;
    };
  }, [host, model]);
  const chosen = p.species.piece;
  if ((pieces === null || pieces.length < 2) && chosen === undefined) return null;
  const options = [...(pieces ?? []), ...(chosen !== undefined && pieces?.includes(chosen) !== true ? [chosen] : [])];
  return (
    <label className="tl-field" title="One piece of the model's file (a kit of cards or rocks dresses the ground a piece at a time), or the whole file.">
      <span className="tl-field__label">piece</span>
      <select className="tl-input" aria-label={`${p.aria} piece`} value={chosen ?? ''} onChange={(e) => p.onPick(e.target.value === '' ? undefined : e.target.value)}>
        <option value="">the whole file</option>
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
            {pieces !== null && !pieces.includes(n) ? ' (not in the file)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The species' model's levels: triangles a level, where each takes over, and the last level against the advised count. */
function LevelRows(p: { aria: string; species: DressingSpecies }): JSX.Element | null {
  const host = useContext(DressingHostContext);
  const [levels, setLevels] = useState<SpeciesLevels | null | undefined>(undefined);
  const { model, piece } = p.species;
  useEffect(() => {
    let live = true;
    setLevels(undefined);
    void host?.levels(model, piece ?? null).then((l) => live && setLevels(l));
    return () => {
      live = false;
    };
  }, [host, model, piece]);
  if (levels === undefined) return null;
  const lines = levels === null ? null : speciesLevelLines(levels, p.species.class);
  return (
    <div className="tl-field" aria-label={`${p.aria} levels`} title="The model's render levels (_LOD<n> nodes): what each copy draws as it gets farther. Problems lists a model that is missing, has one level only, or ends on a heavy level.">
      <span className="tl-field__label">levels</span>
      {lines === null ? (
        <span className="tl-hint">{levels === null ? 'the model is missing or cannot be read: it grows nothing (Problems lists it)' : 'nothing drawn in it: it grows nothing (Problems lists it)'}</span>
      ) : (
        <span className="tl-hint">
          triangles {lines.triangles}
          {lines.switches !== null && (
            <>
              <br />
              {lines.switches} (at scale 1)
            </>
          )}
          <br />
          {lines.advice}
        </span>
      )}
    </div>
  );
}

/** The area condition: boxes in world metres, each kept out of or grown only in. */
function AreaRows(p: { aria: string; area: readonly DressingAreaBox[] | undefined; onChange: (area: DressingAreaBox[] | undefined) => void }): JSX.Element {
  const boxes = p.area ?? [];
  const corner = (b: DressingAreaBox, i: number, end: 'min' | 'max'): JSX.Element => (
    <span className="tl-dressing__range">
      {[0, 1, 2].map((a) => (
        <NumberField key={a} aria={`${p.aria} area ${i + 1} ${end} ${'xyz'[a]}`} value={b[end][a]} placeholder={`${end} ${'xyz'[a]}`} min={-1e6} max={1e6} step={1} onCommit={(v) => v !== undefined && p.onChange(areaWith(boxes, i, { ...b, [end]: b[end].map((x, k) => (k === a ? v : x)) as [number, number, number] }))} />
      ))}
    </span>
  );
  return (
    <div className="tl-field" title="Boxes in world metres: it grows only in its inside boxes (when it lists any) and never in an outside box.">
      <span className="tl-field__label">Area</span>
      <span>
        {boxes.map((b, i) => (
          <span key={i} className="tl-dressing__area" aria-label={`${p.aria} area ${i + 1}`}>
            <select className="tl-input" aria-label={`${p.aria} area ${i + 1} grow`} value={b.grow} onChange={(e) => p.onChange(areaWith(boxes, i, { ...b, grow: e.target.value as DressingAreaBox['grow'] }))}>
              <option value="outside">kept out of</option>
              <option value="inside">grows only in</option>
            </select>
            {corner(b, i, 'min')}
            {corner(b, i, 'max')}
            <button type="button" className="tl-btn tl-btn--small" aria-label={`${p.aria} area ${i + 1} remove`} onClick={() => p.onChange(areaWith(boxes, i, null))}>
              remove
            </button>
          </span>
        ))}
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${p.aria} area add`} title="Add a box (16 m square round the world's origin: type its corners)" onClick={() => p.onChange(areaWith(boxes, boxes.length, newAreaBox(0, 0, 0)))}>
          add box
        </button>
        {boxes.length === 0 && <span className="tl-hint">anywhere</span>}
      </span>
    </div>
  );
}

/** How a species' plants are drawn: each field empty is the path's default (what a dressing drew before the field). */
function DrawingRows(p: { aria: string; species: DressingSpecies; set: (patch: Partial<DressingSpecies>) => void; castShadow: (on: boolean) => void }): JSX.Element {
  const { aria, species: s, set } = p;
  const S = SCATTER_LIMITS;
  return (
    <>
      <div className="tl-subhead">How it is drawn</div>
      <label className="tl-field" title="Metres each plant is lowered into its ground (a large plant's foot is placed lowered, so its cells sink with it).">
        <span className="tl-field__label">sink m</span>
        <NumberField aria={`${aria} sink`} value={s.sink} placeholder="0" min={-S.sinkMax} max={S.sinkMax} step={0.05} onCommit={(v) => set({ sink: v })} />
      </label>
      <label className="tl-field" title="How readily the plants give way to a passing subject: a factor on its push (0: never). Only a foliage material bends.">
        <span className="tl-field__label">bend away</span>
        <NumberField aria={`${aria} bendAway`} value={s.bendAway} placeholder={String(INTERACTOR_DEFAULTS.ruleBend)} min={INTERACTOR_LIMITS.ruleBend.min} max={INTERACTOR_LIMITS.ruleBend.max} step={0.1} onCommit={(v) => set({ bendAway: v })} />
      </label>
      {s.class === 'cover' ? (
        <>
          <label className="tl-field" title="Metres from the camera the cover reaches, thinning out to nothing there. Ground cover never casts the key light's shadow.">
            <span className="tl-field__label">reach m</span>
            <NumberField aria={`${aria} coverDistance`} value={s.coverDistance} placeholder={String(SCATTER_COVER_DISTANCE_DEFAULT)} min={S.coverDistance.min} max={S.coverDistance.max} step={1} onCommit={(v) => set({ coverDistance: v })} />
          </label>
        </>
      ) : (
        <>
          <label className="tl-field" title="The plants cast the key light's shadow, near the camera only (off: none).">
            <span className="tl-field__label">casts shadow</span>
            <input type="checkbox" aria-label={`${aria} castShadow`} checked={s.castShadow === true} onChange={(e) => p.castShadow(e.target.checked)} />
          </label>
          {s.castShadow === true && (
            <label className="tl-field" title="Only plants within this many metres of the camera cast (empty: every drawn plant casts, into the cached shadow).">
              <span className="tl-field__label">shadow within m</span>
              <NumberField aria={`${aria} shadowDistance`} value={s.shadowDistance} placeholder="all" min={S.shadowDistance.min} max={S.shadowDistance.max} step={1} onCommit={(v) => set({ shadowDistance: v })} />
            </label>
          )}
          <label className="tl-field" title="A soft dark disc of this radius (metres at the plant's size) on the ground under each plant near the camera: a contact shadow without a shadow map (empty: none).">
            <span className="tl-field__label">blob shadow m</span>
            <NumberField aria={`${aria} blobShadow`} value={s.blobShadow} placeholder="none" min={S.blobShadow.min} max={S.blobShadow.max} step={0.05} onCommit={(v) => set({ blobShadow: v })} />
          </label>
          <label className="tl-field" title="A plant smaller on screen than this share of the view's height is drawn as an impostor, one quad baked from the model (empty: its meshes all the way).">
            <span className="tl-field__label">impostor size</span>
            <NumberField aria={`${aria} impostorSize`} value={s.impostorSize} placeholder="none" min={S.impostorSize.min} max={S.impostorSize.max} step={0.005} onCommit={(v) => set({ impostorSize: v })} />
          </label>
        </>
      )}
    </>
  );
}

function SpeciesEntry(p: { dressing: DressingDef; index: number; species: DressingSpecies; voxelMaterials: readonly { id: number; label: string }[]; send: (next: DressingDef | null) => void }): JSX.Element {
  const { dressing: d, index: i, species: s } = p;
  const name = useEntryName(s.model, MODEL_KINDS);
  const [open, setOpen] = useState(false);
  const aria = `species ${i + 1}`;
  const set = (patch: Partial<DressingSpecies>): void => p.send(withSpecies(d, i, patch));
  const c = s.conditions ?? {};
  const spacingMax = s.class === 'cover' ? L.coverSpacingMax : L.spacingMax;
  return (
    <div className="tl-dressing__species" aria-label={aria} data-species={i}>
      <div className="tl-assets__row">
        <button type="button" className="tl-sec__toggle" aria-expanded={open} aria-label={`${aria} fields`} onClick={() => setOpen((o) => !o)}>
          {open ? '▾' : '▸'} {i + 1}. {name === undefined ? '…' : (name?.name ?? `${s.model} (missing)`)} · {s.class} · {s.density} /m² · {conditionCount(s)} condition{conditionCount(s) === 1 ? '' : 's'}
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} up`} disabled={i === 0} title="Earlier in the list (its plants move: an entry's place picks their positions)" onClick={() => p.send(withSpeciesMoved(d, i, i - 1))}>
          ↑
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} down`} disabled={i === d.species.length - 1} title="Later in the list (its plants move: an entry's place picks their positions)" onClick={() => p.send(withSpeciesMoved(d, i, i + 1))}>
          ↓
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} remove`} title="Take the species out of the scatter (the entries after it move up, and their plants with them)" onClick={() => p.send(withSpeciesRemoved(d, i))}>
          remove
        </button>
      </div>
      {open && (
        <>
          <label className="tl-field">
            <span className="tl-field__label">model</span>
            <RefPicker aria={`${aria} model`} kinds={MODEL_KINDS} value={s.model} none={null} onPick={(id) => id !== '' && set({ model: id, piece: undefined })} />
          </label>
          <PiecePicker aria={aria} species={s} onPick={(piece) => p.send(withPiece(d, i, piece))} />
          <LevelRows aria={aria} species={s} />
          <label className="tl-field">
            <span className="tl-field__label">class</span>
            <select className="tl-input" aria-label={`${aria} class`} value={s.class} onChange={(e) => set({ class: e.target.value as DressingSpecies['class'] })}>
              {DRESSING_CLASSES.map((k) => (
                <option key={k} value={k}>
                  {k === 'cover' ? 'cover (grass, flowers, reeds, pebbles)' : 'large (trees, bushes, boulders)'}
                </option>
              ))}
            </select>
          </label>
          {s.class === 'large' && <p className="tl-hint">A large species (a tree, a bush, a boulder) is placed by the editor on the ground of the materials naming this scatter, each plant stamped into the world's cells (walkers go round it, light stops at it, it shows in the far field); no plant is a scene object. Its spacing may reach {L.spacingMax} m. The world editor's Plants rail moves, deletes and adds single plants, and its Grow and Clear brushes grow or clear them round a click.</p>}
          <label className="tl-field" title="Candidates per square metre; each is kept where its conditions hold fully, and a share of them where a condition fades.">
            <span className="tl-field__label">density /m²</span>
            <NumberField aria={`${aria} density`} value={s.density} placeholder="" min={L.density.min} max={L.density.max} step={0.1} onCommit={(v) => v !== undefined && set({ density: v })} />
          </label>
          <label className="tl-field" title="No two of this species' plants closer than this (0: none).">
            <span className="tl-field__label">spacing m</span>
            <NumberField aria={`${aria} spacing`} value={s.spacing} placeholder="0" min={0} max={spacingMax} step={0.05} onCommit={(v) => set({ spacing: v })} />
          </label>
          <label className="tl-field" title="Metres other species' plants keep from this species' plants: no grass inside a trunk, bushes apart from trees. Of two plants of different species, the one whose species keeps more stays (equal: the earlier in the list). A large plant keeps cover off from its trunk's cells.">
            <span className="tl-field__label">clear others m</span>
            <NumberField aria={`${aria} clearOthers`} value={s.clearOthers} placeholder="0" min={0} max={s.class === 'cover' ? L.coverClearOthersMax : L.spacingMax} step={0.1} onCommit={(v) => set({ clearOthers: v })} />
          </label>
          <div className="tl-field" title="Each plant's size: a random uniform scale between these.">
            <span className="tl-field__label">scale</span>
            <span className="tl-dressing__range">
              <NumberField aria={`${aria} scale min`} value={s.scale?.[0]} placeholder="1" min={L.scale.min} max={L.scale.max} step={0.05} onCommit={(v) => set({ scale: scaleWith(s.scale, 0, v) })} />
              <NumberField aria={`${aria} scale max`} value={s.scale?.[1]} placeholder="1" min={L.scale.min} max={L.scale.max} step={0.05} onCommit={(v) => set({ scale: scaleWith(s.scale, 1, v) })} />
            </span>
          </div>
          {s.hang === undefined ? (
            <label className="tl-field" title="Each plant is turned about up by a random angle from 0 to this many degrees.">
              <span className="tl-field__label">turn °</span>
              <NumberField aria={`${aria} yaw`} value={s.yaw} placeholder="360" min={0} max={360} step={15} onCommit={(v) => set({ yaw: v })} />
            </label>
          ) : (
            <label className="tl-field" title="Each hanging plant is turned off the fall line by a random angle, up to half of this either way (empty: none, every plant straight down).">
              <span className="tl-field__label">spread °</span>
              <NumberField aria={`${aria} yaw`} value={s.yaw} placeholder="0" min={0} max={360} step={5} onCommit={(v) => set({ yaw: v })} />
            </label>
          )}
          {s.class === 'cover' ? (
            <>
              <label className="tl-field" title="How far a plant leans to the ground's slope: 0 stands upright, 1 stands square on the ground.">
                <span className="tl-field__label">lean 0–1</span>
                <NumberField aria={`${aria} align`} value={s.align} placeholder="0" min={0} max={1} step={0.1} onCommit={(v) => set({ align: v })} />
              </label>
              <label className="tl-field" title="Hang it down the slope: the model axis picked here points down the fall line of the ground under each plant (vines, moss curtains, icicles down a cliff: lean 1 lays the axis along the face). Level ground has no fall line: plants there turn at random.">
                <span className="tl-field__label">hang by</span>
                <select className="tl-input" aria-label={`${aria} hang`} value={s.hang ?? ''} onChange={(e) => set({ hang: e.target.value === '' ? undefined : (e.target.value as DressingSpecies['hang']) })}>
                  <option value="">— turned at random —</option>
                  {HANG_AXES.map((a) => (
                    <option key={a} value={a}>
                      model {a} down the slope
                    </option>
                  ))}
                </select>
              </label>
              <label className="tl-field" title="Each plant stands on the surface of the water over its ground, level (lily pads, duckweed, floating leaves): the water-depth condition picks how deep. Off: on the ground, under the water.">
                <span className="tl-field__label">floats</span>
                <input type="checkbox" aria-label={`${aria} float`} checked={s.float === true} onChange={(e) => set({ float: e.target.checked ? true : undefined })} />
              </label>
            </>
          ) : (
            <p className="tl-hint">A large plant stands upright on its ground (no lean).</p>
          )}
          <label className="tl-field" title="Another whole number gives the same species other positions, sizes and turns.">
            <span className="tl-field__label">seed</span>
            <NumberField aria={`${aria} seed`} value={s.seed} placeholder="0" min={0} max={2 ** 31 - 1} step={1} onCommit={(v) => set({ seed: v === undefined ? undefined : Math.round(v) })} />
          </label>
          <DrawingRows aria={aria} species={s} set={set} castShadow={(on) => p.send(withCastShadow(d, i, on))} />
          <div className="tl-subhead">Where it grows</div>
          <p className="tl-hint">It grows on the materials that name this scatter, where every condition below holds. Empty fields are open: no condition.</p>
          <TickSet label="Material" aria={`${aria} material`} options={p.voxelMaterials} value={c.material} hint="Only on these voxel materials (none ticked: on every material that names the scatter)." onChange={(v) => p.send(withCondition(d, i, 'material', v))} />
          <TickSet label="Role" aria={`${aria} role`} options={DRESSING_ROLE_NAMES.map((r) => ({ id: r, label: r }))} value={c.role} hint="Only on surfaces of these kinds (none ticked: any): terrain is ground, the rest are built." onChange={(v) => p.send(withCondition(d, i, 'role', v))} />
          <label className="tl-field" title="Open sky: nothing closed over the surface. Under cover: a cave's floor, a room, under a roof.">
            <span className="tl-field__label">Sky</span>
            <select className="tl-input" aria-label={`${aria} sky`} value={c.sky === undefined ? '' : c.sky ? 'open' : 'cover'} onChange={(e) => p.send(withCondition(d, i, 'sky', e.target.value === '' ? undefined : e.target.value === 'open'))}>
              <option value="">any</option>
              <option value="open">under open sky only</option>
              <option value="cover">under cover only</option>
            </select>
          </label>
          {CONDITION_RANGE_ROWS.map((row) =>
            row.name === 'noise' ? (
              <RangeRow key={row.name} row={row} aria={`${aria} noise`} value={c.noise} onChange={(r) => p.send(withCondition(d, i, 'noise', r === undefined ? undefined : noiseWith(c.noise, { min: r.min, max: r.max, fade: r.fade })))}>
                <>
                  <NumberField aria={`${aria} noise scale`} value={c.noise?.scale} placeholder={`scale ${NOISE_SCALE_START} m`} min={L.noiseScaleMin} max={L.noiseScaleMax} step={1} onCommit={(scale) => c.noise !== undefined && scale !== undefined && p.send(withCondition(d, i, 'noise', noiseWith(c.noise, { scale })))} />
                  <NumberField aria={`${aria} noise seed`} value={c.noise?.seed} placeholder="seed" min={0} max={2 ** 31 - 1} step={1} onCommit={(seed) => c.noise !== undefined && p.send(withCondition(d, i, 'noise', noiseWith(c.noise, { seed: seed === undefined ? undefined : Math.round(seed) })))} />
                </>
              </RangeRow>
            ) : (
              <RangeRow key={row.name} row={row} aria={`${aria} ${row.name}`} value={c[row.name]} onChange={(r) => p.send(withCondition(d, i, row.name, r))} />
            ),
          )}
          <AreaRows aria={aria} area={c.area} onChange={(area) => p.send(withCondition(d, i, 'area', area))} />
        </>
      )}
    </div>
  );
}

/**
 * The card. `material`: the record shown (its own `voxel.dressing` is what
 * pick and clear set); `inherited`: the dressing an instance's parent chain
 * names (grown while the instance names none).
 */
export function DressingCard(p: { material: MaterialDef; inherited: string | undefined; materials: readonly MaterialDef[]; onSave: (m: MaterialDef) => void }): JSX.Element | null {
  const host = useContext(DressingHostContext);
  const [problem, setProblem] = useState<string | null>(null);
  if (host === null || p.material.voxel === undefined) return null;
  const own = p.material.voxel.dressing;
  const shown = own ?? p.inherited;
  const dressing = shown === undefined ? null : (host.dressings.find((d) => d.dressingId === shown) ?? null);
  const instance = p.material.instanceOf !== undefined;
  const send = (next: DressingDef | null): void => {
    if (next === null) return;
    void host.command('setDressing', { dressing: next }).then(setProblem);
  };
  const create = async (): Promise<void> => {
    const name = `${p.material.name} scatter`;
    const d = newDressing(await host.newId(name), name);
    const refused = await host.command('setDressing', { dressing: d });
    setProblem(refused);
    if (refused === null) p.onSave(materialWithDressing(p.material, d.dressingId));
  };
  const users = dressing === null ? [] : dressingUsers(p.materials, dressing.dressingId);
  const voxelMaterials = p.materials.flatMap((m) => (m.voxel !== undefined ? [{ id: m.voxel.id, label: `${m.name} · ${m.voxel.id}` }] : [])).sort((a, b) => a.id - b.id);
  return (
    <div className="tl-dressing" aria-label="dressing card" data-dressing={shown ?? ''}>
      <div className="tl-subhead">Scatter: what grows on it</div>
      <div className="tl-field">
        <span className="tl-field__label">scatter</span>
        <RefPicker aria="voxel dressing" kinds={DRESSING_KINDS} value={own ?? ''} none={instance && p.inherited !== undefined ? `— the parent's (${p.inherited}) —` : '— nothing grows —'} onPick={(id) => p.onSave(materialWithDressing(p.material, id === '' ? undefined : id))} />
        <button type="button" className="tl-btn tl-btn--small" aria-label="new dressing" title="Make an empty scatter and name it here" onClick={() => void create()}>
          new
        </button>
      </div>
      {instance && <p className="tl-hint">A variant grows what its parent grows until it names a scatter of its own (a sparser or denser one: density by variants). It cannot name "nothing": use a scatter with no species.</p>}
      {shown !== undefined && dressing === null && <p className="tl-hint">Reading {shown}…</p>}
      {dressing !== null && (
        <>
          <label className="tl-field">
            <span className="tl-field__label">name</span>
            <input key={`${dressing.dressingId}:${dressing.name}`} className="tl-input" aria-label="dressing name" defaultValue={dressing.name} maxLength={128} onBlur={(e) => e.target.value.trim() !== '' && e.target.value.trim() !== dressing.name && send(withName(dressing, e.target.value.trim()))} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
          </label>
          <p className="tl-hint" aria-label="dressing users">
            Shared: a change here changes every material that names this scatter ({users.length === 0 ? 'none yet' : users.map((u) => `${u.name}${u.inherited ? ' (from its parent)' : ''}`).join(', ')}). The Scene view grows it again at once; cover shows within about 40 m of the camera.
          </p>
          {dressing.species.map((s, i) => (
            <SpeciesEntry key={i} dressing={dressing} index={i} species={s} voxelMaterials={voxelMaterials} send={send} />
          ))}
          {dressing.species.length === 0 && <p className="tl-hint">No species yet: nothing grows. Add a model below.</p>}
          <div className="tl-field">
            <span className="tl-field__label">add species</span>
            <RefPicker aria="add species model" kinds={MODEL_KINDS} value="" none="— pick a model —" onPick={(id) => id !== '' && send(withSpeciesAdded(dressing, id))} />
          </div>
        </>
      )}
      {problem !== null && (
        <div className="tl-assets__error" role="alert" data-testid="dressing-error">
          {problem}
        </div>
      )}
    </div>
  );
}
