//! The captured frame as compact commands, and the ways to hand them to the card.
use crate::load::*;
use rayon::prelude::*;
use serde_json::Value as J;
use std::time::Instant;
use wgpu::*;

#[derive(Clone, Debug)]
pub enum C {
    Pipe(u32), Group(u8, i64, Vec<u32>), Vert(u8, u32, u64, u64), Index(u32, IndexFormat, u64, u64),
    Draw { v: u32, n: u32, fv: u32, fi: u32, o: i32, cam: i32 }, DrawIx { v: u32, n: u32, fx: u32, bv: i32, fi: u32, o: i32, cam: i32 }, Ind { b: u32, at: u64, ix: bool, o: i32, cam: i32 },
    View([f32; 6]), Sciss([u32; 4]), Blend([f64; 4]), Sten(u32), Go(u32, u32, u32), GoInd(u32, u64),
}
pub struct Att { pub view: i64, pub resolve: i64, pub clear: Option<Color>, pub store: bool, pub slice: Option<u32> }
pub struct Dep { pub view: i64, pub depth: Option<(Option<f32>, bool)>, pub stencil: Option<(Option<u32>, bool)> }
pub enum Step {
    Render { label: String, color: Vec<Option<Att>>, depth: Option<Dep>, cmds: Vec<C> },
    Compute { label: String, cmds: Vec<C> },
    BB { s: u32, so: u64, d: u32, o: u64, n: u64 }, TT { s: Tx, d: Tx, e: Extent3d }, TB { s: Tx, b: Bx, e: Extent3d }, BT { b: Bx, d: Tx, e: Extent3d }, CB { b: u32, o: u64, n: Option<u64> },
}
pub struct Tx { pub t: i64, pub mip: u32, pub o: Origin3d, pub a: TextureAspect }
pub struct Bx { pub b: u32, pub l: TexelCopyBufferLayout }
pub enum Op { WB { b: u32, o: u64, d: std::ops::Range<usize> }, WT { t: Tx, d: std::ops::Range<usize>, l: TexelCopyBufferLayout, e: Extent3d }, Submit(Vec<Step>) }
pub struct Frame { pub ops: Vec<Op>, pub blob: Vec<u8>, pub notes: Vec<String> }

fn ext(v: &J) -> Extent3d { Extent3d { width: u(&v[0]), height: u(&v[1]), depth_or_array_layers: u(&v[2]) } }
fn tx(v: &J) -> Tx { let o = &v["o"]; let g = |k: usize, n: &str| if o.is_null() { 0 } else if o.is_array() { o[k].as_u64().unwrap_or(0) as u32 } else { o[n].as_u64().unwrap_or(0) as u32 }; Tx { t: i(&v["t"]), mip: u(&v["mip"]), o: Origin3d { x: g(0, "x"), y: g(1, "y"), z: g(2, "z") }, a: match v["aspect"].as_str() { Some("depth-only") => TextureAspect::DepthOnly, Some("stencil-only") => TextureAspect::StencilOnly, _ => TextureAspect::All } } }
fn bl(v: &J, off: u64) -> TexelCopyBufferLayout { TexelCopyBufferLayout { offset: off, bytes_per_row: v["bpr"].as_u64().map(|v| v as u32), rows_per_image: v["rpi"].as_u64().map(|v| v as u32) } }

fn cmds(l: &J, defs: &J, t: &Things, out: &mut Vec<C>) {
    let len = |b: i64, o: u64, n: &J| n.as_u64().unwrap_or_else(|| t.buffers.at(b).size() - o);
    for c in l.as_array().unwrap() {
        let k = c[0].as_str().unwrap();
        out.push(match k {
            "P" => C::Pipe(u(&c[1])), "G" => C::Group(u(&c[1]) as u8, if c[2].is_null() { -1 } else { i(&c[2]) }, c[3].as_array().unwrap().iter().map(u).collect()),
            "V" => { if c[2].is_null() { continue } let b = i(&c[2]); let o = i(&c[3]) as u64; C::Vert(u(&c[1]) as u8, b as u32, o, len(b, o, &c[4])) }
            "I" => { let b = i(&c[1]); let o = i(&c[3]) as u64; C::Index(b as u32, de(&c[2]), o, len(b, o, &c[4])) }
            "d" => C::Draw { v: u(&c[1]), n: u(&c[2]), fv: u(&c[3]), fi: u(&c[4]), o: i(&c[5]) as i32, cam: i(&c[6]) as i32 }, "D" => C::DrawIx { v: u(&c[1]), n: u(&c[2]), fx: u(&c[3]), bv: i(&c[4]) as i32, fi: u(&c[5]), o: i(&c[6]) as i32, cam: i(&c[7]) as i32 },
            "di" | "Di" => C::Ind { b: u(&c[1]), at: i(&c[2]) as u64, ix: k == "Di", o: i(&c[3]) as i32, cam: i(&c[4]) as i32 },
            "vp" => C::View(std::array::from_fn(|k| c[k + 1].as_f64().unwrap() as f32)), "sc" => C::Sciss(std::array::from_fn(|k| u(&c[k + 1]))), "bc" => C::Blend(std::array::from_fn(|k| c[1][k].as_f64().unwrap())), "sr" => C::Sten(u(&c[1])),
            "X" => C::Go(u(&c[1]), u(&c[2]), u(&c[3])), "Xi" => C::GoInd(u(&c[1]), i(&c[2]) as u64),
            "B" => { for b in c[1].as_array().unwrap() { cmds(&defs[i(b).to_string()]["cmds"], defs, t, out) } continue }
            _ => panic!("command {c}"),
        });
    }
}
pub fn compile(cap: &J, blob: Vec<u8>, t: &Things) -> Frame {
    let defs = &cap["defs"]; let mut ops = vec![]; let mut notes = vec![];
    for p in cap["frame"].as_array().unwrap() {
        let r = || { let a = i(&p["d"][0]) as usize; a..a + i(&p["d"][1]) as usize };
        match p["op"].as_str().unwrap() {
            "wb" => { let mut d = r(); d.end = d.start + ((d.end - d.start + 3) & !3); if t.buffers.get(i(&p["b"])).is_some() { ops.push(Op::WB { b: u(&p["b"]), o: i(&p["o"]) as u64, d }) } }
            "wt" => ops.push(Op::WT { t: tx(&p["t"]), d: r(), l: bl(p, i(&p["offset"]) as u64), e: ext(&p["e"]) }),
            "submit" => {
                let mut steps = vec![];
                for c in p["enc"].as_array().unwrap().iter().flat_map(|e| e.as_array().unwrap()) {
                    let kind = c["c"].as_str().unwrap(); let label = c["label"].as_str().unwrap_or("").to_string();
                    steps.push(match kind {
                        "render" => { let mut l = vec![]; cmds(&c["cmds"], defs, t, &mut l); let dp = &c["depth"];
                            Step::Render { label, cmds: l, color: c["color"].as_array().unwrap().iter().map(|a| if a.is_null() { None } else { let k = &a["clear"]; Some(Att { view: i(&a["view"]), resolve: if a["resolve"].is_null() { -1 } else { i(&a["resolve"]) }, clear: (a["load"] == "clear").then(|| if k.is_null() { Color::TRANSPARENT } else { Color { r: k[0].as_f64().unwrap_or(0.0), g: k[1].as_f64().unwrap_or(0.0), b: k[2].as_f64().unwrap_or(0.0), a: k[3].as_f64().unwrap_or(0.0) } }), store: a["store"] == "store", slice: a["slice"].as_u64().map(|v| v as u32) }) }).collect(),
                                depth: if dp.is_null() { None } else { Some(Dep { view: i(&dp["view"]), depth: if dp["depthReadOnly"] == true || dp["depthLoadOp"].is_null() { None } else { Some(((dp["depthLoadOp"] == "clear").then(|| dp["depthClearValue"].as_f64().unwrap_or(0.0) as f32), dp["depthStoreOp"] == "store")) }, stencil: if dp["stencilReadOnly"] == true || dp["stencilLoadOp"].is_null() { None } else { Some(((dp["stencilLoadOp"] == "clear").then(|| dp["stencilClearValue"].as_u64().unwrap_or(0) as u32), dp["stencilStoreOp"] == "store")) } }) } } }
                        "compute" => { let mut l = vec![]; cmds(&c["cmds"], defs, t, &mut l); Step::Compute { label, cmds: l } }
                        "bb" => { let s = i(&c["s"]); let so = i(&c["so"]) as u64; Step::BB { s: s as u32, so, d: u(&c["d"]), o: i(&c["o"]) as u64, n: c["n"].as_u64().unwrap_or_else(|| t.buffers.at(s).size() - so) } }
                        "tt" => Step::TT { s: tx(&c["s"]), d: tx(&c["d"]), e: ext(&c["e"]) },
                        "tb" => Step::TB { s: tx(&c["s"]), b: Bx { b: u(&c["d"]["b"]), l: bl(&c["d"], i(&c["d"]["offset"]) as u64) }, e: ext(&c["e"]) },
                        "bt" => Step::BT { b: Bx { b: u(&c["s"]["b"]), l: bl(&c["s"], i(&c["s"]["offset"]) as u64) }, d: tx(&c["d"]), e: ext(&c["e"]) },
                        "cb" => Step::CB { b: u(&c["b"]), o: i(&c["o"]) as u64, n: c["n"].as_u64() }, "rq" => continue, _ => panic!("{kind}"),
                    });
                }
                ops.push(Op::Submit(steps));
            }
            x => notes.push(x.to_string()),
        }
    }
    let mut blob = blob; blob.resize((blob.len() + 7) & !3, 0);
    Frame { ops, blob, notes }
}

pub trait Pass { fn go(&mut self, t: &Things, c: &C); }
macro_rules! pass { ($P:ty) => { impl Pass for $P { #[inline] fn go(&mut self, t: &Things, c: &C) { match c {
    C::Pipe(p) => self.set_pipeline(t.rps.at(*p as i64)), C::Group(k, g, o) => self.set_bind_group(*k as u32, t.groups.get(*g), o),
    C::Vert(k, b, o, n) => self.set_vertex_buffer(*k as u32, t.buffers.at(*b as i64).slice(*o..*o + *n)), C::Index(b, f, o, n) => self.set_index_buffer(t.buffers.at(*b as i64).slice(*o..*o + *n), *f),
    C::Draw { v, n, fv, fi, .. } => self.draw(*fv..*fv + *v, *fi..*fi + *n), C::DrawIx { v, n, fx, bv, fi, .. } => self.draw_indexed(*fx..*fx + *v, *bv, *fi..*fi + *n),
    C::Ind { b, at, ix, .. } => { let b = t.buffers.at(*b as i64); if *ix { self.draw_indexed_indirect(b, *at) } else { self.draw_indirect(b, *at) } }
    c => self.other(c), } } } } }
trait Other { fn other(&mut self, c: &C); }
impl Other for RenderPass<'_> { fn other(&mut self, c: &C) { match c { C::View(v) => self.set_viewport(v[0], v[1], v[2], v[3], v[4], v[5]), C::Sciss(s) => self.set_scissor_rect(s[0], s[1], s[2], s[3]), C::Blend(b) => self.set_blend_constant(Color { r: b[0], g: b[1], b: b[2], a: b[3] }), C::Sten(r) => self.set_stencil_reference(*r), _ => {} } } }
pass!(RenderPass<'_>);

pub fn begin<'a>(e: &'a mut CommandEncoder, t: &Things, label: &str, color: &[Option<Att>], depth: &Option<Dep>, first: bool, last: bool, times: Option<RenderPassTimestampWrites>) -> RenderPass<'a> {
    let ca: Vec<_> = color.iter().map(|a| a.as_ref().map(|a| RenderPassColorAttachment { view: t.views.at(a.view), depth_slice: a.slice, resolve_target: if last { t.views.get(a.resolve) } else { None }, ops: Operations { load: match a.clear { Some(c) if first => LoadOp::Clear(c), _ => LoadOp::Load }, store: if a.store || !last { StoreOp::Store } else { StoreOp::Discard } } })).collect();
    e.begin_render_pass(&RenderPassDescriptor { label: Some(label), color_attachments: &ca, depth_stencil_attachment: depth.as_ref().map(|d| RenderPassDepthStencilAttachment { view: t.views.at(d.view), depth_ops: d.depth.map(|(c, s)| Operations { load: match c { Some(c) if first => LoadOp::Clear(c), _ => LoadOp::Load }, store: if s || !last { StoreOp::Store } else { StoreOp::Discard } }), stencil_ops: d.stencil.map(|(c, s)| Operations { load: match c { Some(c) if first => LoadOp::Clear(c), _ => LoadOp::Load }, store: if s || !last { StoreOp::Store } else { StoreOp::Discard } }) }), timestamp_writes: times, occlusion_query_set: None, multiview_mask: None })
}
pub fn is_draw(c: &C) -> bool { matches!(c, C::Draw { .. } | C::DrawIx { .. } | C::Ind { .. }) }
pub fn draws(f: &Frame) -> usize { f.ops.iter().map(|o| if let Op::Submit(s) = o { s.iter().map(|s| if let Step::Render { cmds, .. } = s { cmds.iter().filter(|c| is_draw(c)).count() } else { 0 }).sum() } else { 0 }).sum() }
pub fn step(e: &mut CommandEncoder, t: &Things, s: &Step, times: usize) { stepped(e, t, s, times, None) }
/// One step, with the card's clock written at a pass's two ends when `at` names a place for them.
pub fn stepped(e: &mut CommandEncoder, t: &Things, s: &Step, times: usize, at: Option<(&QuerySet, u32)>) {
    let ti = |x: &Tx| TexelCopyTextureInfo { texture: t.textures.at(x.t).clone_ref(), mip_level: x.mip, origin: x.o, aspect: x.a };
    match s {
        Step::Render { label, color, depth, cmds } => { let mut p = begin(e, t, label, color, depth, true, true, at.map(|(q, i)| RenderPassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(i), end_of_pass_write_index: Some(i + 1) })); for _ in 0..times { for c in cmds { p.go(t, c) } } }
        Step::Compute { label, cmds } => { let mut p = e.begin_compute_pass(&ComputePassDescriptor { label: Some(label), timestamp_writes: at.map(|(q, i)| ComputePassTimestampWrites { query_set: q, beginning_of_pass_write_index: Some(i), end_of_pass_write_index: Some(i + 1) }) }); for c in cmds { match c { C::Pipe(x) => p.set_pipeline(t.cps.at(*x as i64)), C::Group(k, g, o) => p.set_bind_group(*k as u32, t.groups.get(*g), o), C::Go(x, y, z) => p.dispatch_workgroups(*x, *y, *z), C::GoInd(b, o) => p.dispatch_workgroups_indirect(t.buffers.at(*b as i64), *o), _ => {} } } }
        Step::BB { s, so, d, o, n } => e.copy_buffer_to_buffer(t.buffers.at(*s as i64), *so, t.buffers.at(*d as i64), *o, *n),
        Step::TT { s, d, e: x } => e.copy_texture_to_texture(ti(s), ti(d), *x),
        Step::TB { s, b, e: x } => e.copy_texture_to_buffer(ti(s), TexelCopyBufferInfo { buffer: t.buffers.at(b.b as i64), layout: b.l }, *x),
        Step::BT { b, d, e: x } => e.copy_buffer_to_texture(TexelCopyBufferInfo { buffer: t.buffers.at(b.b as i64), layout: b.l }, ti(d), *x),
        Step::CB { b, o, n } => e.clear_buffer(t.buffers.at(*b as i64), *o, *n),
    }
}
trait CloneRef { fn clone_ref(&self) -> &Self; } impl CloneRef for Texture { fn clone_ref(&self) -> &Self { self } }

/// The card's time of every pass, the median of `frames` frames, beside the page's own (passes.json next to the capture).
pub fn passes(dev: &Device, q: &Queue, t: &Things, f: &Frame, frames: usize, page: &J) {
    let all: Vec<&Step> = f.ops.iter().filter_map(|o| if let Op::Submit(s) = o { Some(s) } else { None }).flatten().filter(|s| matches!(s, Step::Render { .. } | Step::Compute { .. })).collect(); let n = all.len() as u32;
    let set = dev.create_query_set(&QuerySetDescriptor { label: None, ty: QueryType::Timestamp, count: n * 2 }); let size = n as u64 * 16; let res = dev.create_buffer(&BufferDescriptor { label: None, size, usage: BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC, mapped_at_creation: false });
    let mut each: Vec<Vec<f64>> = vec![vec![]; n as usize]; let mut span = vec![]; let per = q.get_timestamp_period() as f64 / 1e6; let mut reads = std::collections::VecDeque::new();
    let mut take = |r: Buffer| { let d = r.slice(..).get_mapped_range().unwrap(); let v: &[u64] = bytemuck::cast_slice(&d); for k in 0..n as usize { each[k].push(v[k * 2 + 1].wrapping_sub(v[k * 2]) as i64 as f64 * per) } let a = v.iter().min().unwrap(); let b = v.iter().max().unwrap(); span.push((b - a) as f64 * per) };
    for _ in 0..frames {
        let mut at = 0;
        for op in &f.ops { match op {
            Op::WB { b, o, d } => q.write_buffer(t.buffers.at(*b as i64), *o, &f.blob[d.clone()]),
            Op::WT { t: x, d, l, e } => q.write_texture(TexelCopyTextureInfo { texture: t.textures.at(x.t), mip_level: x.mip, origin: x.o, aspect: x.a }, &f.blob[d.clone()], *l, *e),
            Op::Submit(steps) => { let mut e = dev.create_command_encoder(&Default::default()); for s in steps { if matches!(s, Step::Render { .. } | Step::Compute { .. }) { stepped(&mut e, t, s, 1, Some((&set, at))); at += 2 } else { step(&mut e, t, s, 1) } } q.submit([e.finish()]); }
        } }
        let r = dev.create_buffer(&BufferDescriptor { label: None, size, usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST, mapped_at_creation: false }); let mut e = dev.create_command_encoder(&Default::default()); e.resolve_query_set(&set, 0..n * 2, &res, 0); e.copy_buffer_to_buffer(&res, 0, &r, 0, size); let i = q.submit([e.finish()]); r.slice(..).map_async(MapMode::Read, |_| {}); reads.push_back((i, r));
        while reads.len() > 2 { let (i, r) = reads.pop_front().unwrap(); dev.poll(PollType::Wait { submission_index: i, timeout: None }).unwrap(); take(r) }
    }
    dev.poll(PollType::wait_indefinitely()).unwrap(); for (_, r) in reads { take(r) }
    let mid = |v: &mut Vec<f64>| { v.sort_by(f64::total_cmp); v[v.len() / 2] }; let theirs = page["passes"].as_array().filter(|p| p.len() == n as usize);
    println!("| pass | kind | size | draws or dispatches | native ms | page ms |\n|---|---|---|---|---|---|"); let mut sums = [0.0f64; 4];
    for (k, s) in all.iter().enumerate() { let ms = mid(&mut each[k]); let (kind, name, size, count) = match s { Step::Render { label, color, depth, cmds } => { let v = color.iter().flatten().next().map(|a| a.view).or(depth.as_ref().map(|d| d.view)).unwrap_or(-1); let x = t.views.get(v).map(|v| v.texture().size()); ("draw", label, x.map_or(String::new(), |x| format!("{}x{}", x.width, x.height)), cmds.iter().filter(|c| is_draw(c)).count()) } Step::Compute { label, cmds } => ("compute", label, String::new(), cmds.iter().filter(|c| matches!(c, C::Go(..) | C::GoInd(..))).count()), _ => unreachable!() };
        let p = theirs.and_then(|p| p[k]["ms"].as_f64()); let j = (kind == "compute") as usize; sums[j] += ms; sums[2 + j] += p.unwrap_or(0.0); if ms >= 0.02 || p.unwrap_or(0.0) >= 0.02 { println!("| {k} {name} | {kind} | {size} | {count} | {ms:.3} | {} |", p.map_or("".into(), |p| format!("{p:.3}"))) } }
    println!("native: draw passes {:.2} ms, compute passes {:.2} ms, first start to last end {:.2} ms", sums[0], sums[1], mid(&mut span));
    if page.is_object() { println!("page: draw passes {:.2} ms, compute passes {:.2} ms, first start to last end {:.2} ms, {:.1} frames a second, passes {} (native {n}){}", page["render"].as_f64().unwrap_or(0.0), page["compute"].as_f64().unwrap_or(0.0), page["span"].as_f64().unwrap_or(0.0), page["fps"].as_f64().unwrap_or(0.0), page["passes"].as_array().map_or(0, |p| p.len()), if theirs.is_none() { ", not the same number, so not side by side" } else { "" }) }
}

#[derive(Default, Clone, Copy, Debug)]
pub struct Times { pub encode: f64, pub write: f64, pub submit: f64, pub all: f64 }

/// A piece of work one core records: whole steps, or a run of one large pass's draws.
enum Task<'a> { Steps(&'a [Step]), Part { s: &'a Step, before: Vec<&'a C>, run: &'a [C], first: bool, last: bool } }

/// Hands the frame to the card with the commands recorded on `par` cores (1: here), large passes cut every `cut` draws.
pub fn replay(dev: &Device, q: &Queue, t: &Things, f: &Frame, par: usize, cut: usize, times: usize, stamps: Option<(&QuerySet, &Buffer)>, pool: &rayon::ThreadPool) -> Times {
    let t0 = Instant::now(); let mut tm = Times::default();
    let mut tasks: Vec<Task> = vec![]; let mut of = vec![];
    for (k, op) in f.ops.iter().enumerate() { if let Op::Submit(steps) = op {
        let a = tasks.len();
        if par <= 1 { tasks.push(Task::Steps(steps)) } else { let mut from = 0; for (n, s) in steps.iter().enumerate() { if let Step::Render { cmds, .. } = s { let draws = cmds.iter().filter(|c| is_draw(c)).count(); if draws > cut { if n > from { tasks.push(Task::Steps(&steps[from..n])) } from = n + 1; split(s, cmds, cut, &mut tasks) } } } if from < steps.len() { tasks.push(Task::Steps(&steps[from..])) } }
        of.push((k, a..tasks.len()));
    } }
    let rec = |x: &Task| { let mut e = dev.create_command_encoder(&Default::default()); match x { Task::Steps(s) => for s in *s { step(&mut e, t, s, times) }, Task::Part { s, before, run, first, last } => if let Step::Render { label, color, depth, .. } = s { let mut p = begin(&mut e, t, label, color, depth, *first, *last, None); for _ in 0..times { for c in before { p.go(t, c) } for c in *run { p.go(t, c) } } } } e.finish() };
    let mut made: Vec<Option<CommandBuffer>> = if par <= 1 { tasks.iter().map(|x| Some(rec(x))).collect() } else { pool.install(|| tasks.par_iter().with_max_len(1).map(|x| Some(rec(x))).collect()) };
    tm.encode = t0.elapsed().as_secs_f64() * 1e3;
    let mark = |at: u32| if let Some((set, res)) = stamps { let mut e = dev.create_command_encoder(&Default::default()); e.write_timestamp(set, at); if at == 1 { e.resolve_query_set(set, 0..2, res, 0) } q.submit([e.finish()]); }; mark(0);
    let mut n = 0;
    for (k, op) in f.ops.iter().enumerate() { match op {
        Op::WB { b, o, d } => { let a = Instant::now(); q.write_buffer(t.buffers.at(*b as i64), *o, &f.blob[d.clone()]); tm.write += a.elapsed().as_secs_f64() * 1e3 }
        Op::WT { t: x, d, l, e } => q.write_texture(TexelCopyTextureInfo { texture: t.textures.at(x.t), mip_level: x.mip, origin: x.o, aspect: x.a }, &f.blob[d.clone()], *l, *e),
        Op::Submit(_) => { let a = Instant::now(); let r = of[n].1.clone(); debug_assert_eq!(of[n].0, k); n += 1; q.submit(made[r].iter_mut().map(|x| x.take().unwrap())); tm.submit += a.elapsed().as_secs_f64() * 1e3 }
    } }
    mark(1);
    tm.all = t0.elapsed().as_secs_f64() * 1e3; tm
}
fn split<'a>(s: &'a Step, cmds: &'a [C], cut: usize, out: &mut Vec<Task<'a>>) {
    let mut ends = vec![]; let mut n = 0; for (k, c) in cmds.iter().enumerate() { if is_draw(c) { n += 1; if n % cut == 0 { ends.push(k + 1) } } } if ends.last() != Some(&cmds.len()) { ends.push(cmds.len()) }
    let mut from = 0; let count = ends.len();
    for (k, to) in ends.into_iter().enumerate() { let mut b: Vec<&C> = vec![]; // the state a run begins with
        let slot = |c: &C| match c { C::Pipe(_) => 0, C::Index(..) => 1, C::View(_) => 2, C::Sciss(_) => 3, C::Blend(_) => 4, C::Sten(_) => 5, C::Group(k, ..) => 10 + *k as i32, C::Vert(k, ..) => 20 + *k as i32, _ => -1 };
        let mut last = std::collections::BTreeMap::new(); for c in &cmds[..from] { let s = slot(c); if s >= 0 { last.insert(s, c); } } b.extend(last.values());
        out.push(Task::Part { s, before: b, run: &cmds[from..to], first: k == 0, last: k + 1 == count }); from = to; }
}
