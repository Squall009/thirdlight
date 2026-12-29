//! The native render loop: every frame it places all objects, finds what each view sees, orders it and records the draws on
//! several cores. What the card computes for itself (its own visibility lists, light, post effects) stays the captured work.
use crate::{frame::*, load::*};
use rayon::prelude::*;
use serde_json::Value as J;
use std::time::Instant;
use wgpu::*;

struct Object { m: [f32; 16], s: Option<[f32; 4]>, always: bool }
/// A view's side planes and the one behind the eye, in world space.
struct View { planes: [[f32; 4]; 5] }
pub struct Item { pipe: u32, groups: Vec<(u8, i64, Vec<u32>)>, verts: Vec<(u8, u32, u64, u64)>, index: Option<(u32, IndexFormat, u64, u64)>, draw: C, obj: i32, cam: i32, key: u64, zone: u32 }
struct Big { op: usize, step: usize, zones: Vec<Vec<C>>, items: Vec<Item> }
pub struct Own { objects: Vec<Object>, views: Vec<View>, big: Vec<Big>, tail: Vec<bool> }
#[derive(Default, Clone, Copy, Debug)]
pub struct OwnTimes { pub see: f64, pub record: f64, pub write: f64, pub submit: f64, pub all: f64, pub drawn: usize, pub hidden: usize }

fn who(c: &C) -> (i32, i32) { match c { C::Draw { o, cam, .. } | C::DrawIx { o, cam, .. } | C::Ind { o, cam, .. } => (*o, *cam), _ => (-1, -1) } }
fn mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] { std::array::from_fn(|k| { let (c, r) = (k / 4, k % 4); (0..4).map(|i| a[i * 4 + r] * b[c * 4 + i]).sum() }) }
fn mat(v: &J) -> [f32; 16] { std::array::from_fn(|k| v[k].as_f64().unwrap_or(0.0) as f32) }

impl Own {
    pub fn new(cap: &J, f: &Frame, t: &Things) -> Own {
        let blended: std::collections::HashSet<u32> = cap["defs"].as_object().unwrap().iter().filter(|(_, d)| d["k"] == "rp" && d["fragment"]["targets"].as_array().is_some_and(|x| x.iter().any(|c| c.get("blend").is_some_and(|b| !b.is_null())))).map(|(k, _)| k.parse().unwrap()).collect();
        let objects = cap["objects"].as_array().unwrap().iter().map(|o| Object { m: mat(&o["m"]), s: (!o["s"].is_null()).then(|| std::array::from_fn(|k| o["s"][k].as_f64().unwrap_or(f64::INFINITY) as f32)), always: o["cull"] != true }).collect();
        let views = cap["cams"].as_array().map(|c| c.iter().map(|c| { let m = mul(&mat(&c["p"]), &mat(&c["v"])); let row = |r: usize| [m[r], m[4 + r], m[8 + r], m[12 + r]]; let w = row(3); let pl = |r: usize, s: f32| { let a = row(r); let p: [f32; 4] = std::array::from_fn(|k| w[k] + s * a[k]); let n = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt().max(1e-12); p.map(|v| v / n) }; let n = (w[0] * w[0] + w[1] * w[1] + w[2] * w[2]).sqrt(); View { planes: [pl(0, 1.0), pl(0, -1.0), pl(1, 1.0), pl(1, -1.0), if n > 1e-6 { w.map(|v| v / n) } else { [0.0, 0.0, 0.0, 1.0] }] } }).collect()).unwrap_or_default();
        let mut big = vec![];
        for (op, o) in f.ops.iter().enumerate() { if let Op::Submit(steps) = o { for (step, s) in steps.iter().enumerate() { if let Step::Render { cmds, .. } = s { if cmds.iter().filter(|c| is_draw(c)).count() >= 8 {
            let mut b = Big { op, step, zones: vec![vec![]], items: vec![] }; let mut fresh = false; let (mut pipe, mut groups, mut verts, mut index) = (0, std::collections::BTreeMap::new(), std::collections::BTreeMap::new(), None);
            for c in cmds { match c { C::Pipe(p) => pipe = *p, C::Group(k, g, o) => { groups.insert(*k, (*k, *g, o.clone())); } C::Vert(k, b, o, n) => { verts.insert(*k, (*k, *b, *o, *n)); } C::Index(b, f, o, n) => index = Some((*b, *f, *o, *n)),
                c if is_draw(c) => { fresh = false; let zone = b.zones.len() as u32 - 1; let (obj, cam) = who(c); let order = b.items.len() as u64; 
                    // The engine's own order: surfaces that lie in one plane show the later one, so it is part of the look.
                    let _ = &blended; let key = (zone as u64) << 32 | order;
                    b.items.push(Item { pipe, groups: groups.values().cloned().collect(), verts: verts.values().cloned().collect(), index, draw: c.clone(), obj, cam, key, zone }) }
                c => { if !fresh && !b.items.is_empty() { let z = b.zones.last().unwrap().clone(); b.zones.push(z); } fresh = true; b.zones.last_mut().unwrap().push(c.clone()) } } }
            big.push(b); } } } } }
        let _ = t; Own { objects, views, big, tail: vec![] }
    }
    pub fn describe(&self) -> String { format!("own loop: {} objects, {} views, {} passes with {} draws", self.objects.len(), self.views.len(), self.big.len(), self.big.iter().map(|b| b.items.len()).sum::<usize>()) }

    pub fn frame(&mut self, dev: &Device, q: &Queue, t: &Things, f: &Frame, par: usize, times: usize, stamps: Option<(&QuerySet, &Buffer)>, pool: &rayon::ThreadPool) -> OwnTimes {
        let t0 = Instant::now(); let mut tm = OwnTimes::default(); let _ = &self.tail;
        // 1. Every object's place this frame, and which views see it.
        let views = &self.views; let one = |o: &Object| -> u64 { let Some(s) = o.s.filter(|_| !o.always) else { return !0 }; let m = &o.m;
            let c: [f32; 3] = std::array::from_fn(|k| m[k] * s[0] + m[4 + k] * s[1] + m[8 + k] * s[2] + m[12 + k]); let l = |k: usize| m[k] * m[k] + m[k + 1] * m[k + 1] + m[k + 2] * m[k + 2]; let r = s[3] * l(0).max(l(4)).max(l(8)).sqrt();
            let mut seen = 0; for (k, v) in views.iter().enumerate().take(63) { if v.planes.iter().all(|p| p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] >= -r) { seen |= 1 << k } } seen };
        let seen: Vec<u64> = if par > 1 { pool.install(|| self.objects.par_iter().with_min_len(512).map(one).collect()) } else { self.objects.iter().map(one).collect() };
        // 2. Each pass's draws in view, in order.
        let list = |b: &Big| -> Vec<u32> { let mut l: Vec<u32> = (0..b.items.len() as u32).filter(|i| { let d = &b.items[*i as usize]; d.obj < 0 || d.cam < 0 || seen[d.obj as usize] >> d.cam.min(62) & 1 == 1 }).collect(); l.sort_unstable_by_key(|i| b.items[*i as usize].key); l };
        let lists: Vec<Vec<u32>> = if par > 1 { pool.install(|| self.big.par_iter().map(list).collect()) } else { self.big.iter().map(list).collect() };
        tm.drawn = lists.iter().map(|l| l.len()).sum::<usize>() * times; tm.hidden = self.big.iter().map(|b| b.items.len()).sum::<usize>() * times - tm.drawn;
        tm.see = t0.elapsed().as_secs_f64() * 1e3; let t1 = Instant::now();
        // 3. The commands: large passes in runs of draws, everything else as captured, each piece on whichever core is free.
        enum W<'a> { Rest(&'a [Step]), Run { s: &'a Step, b: &'a Big, l: &'a [u32], first: bool, last: bool } }
        let total: usize = lists.iter().map(|l| l.len()).sum(); let cut = if par > 1 { (total / (par * 2)).max(24) } else { usize::MAX };
        let mut work = vec![]; let mut of = vec![]; let mut at = 0;
        for (k, op) in f.ops.iter().enumerate() { if let Op::Submit(steps) = op { let a = work.len(); let mut from = 0;
            while at < self.big.len() && self.big[at].op == k { let b = &self.big[at]; if b.step > from { work.push(W::Rest(&steps[from..b.step])) } from = b.step + 1; let l = &lists[at]; let n = l.len().div_ceil(cut).max(1); for i in 0..n { work.push(W::Run { s: &steps[b.step], b, l: if n == 1 { l } else { &l[i * cut..((i + 1) * cut).min(l.len())] }, first: i == 0, last: i + 1 == n }) } at += 1; }
            if from < steps.len() || steps.is_empty() { work.push(W::Rest(&steps[from..])) } of.push(a..work.len()); } }
        let rec = |w: &W| { let mut e = dev.create_command_encoder(&Default::default()); match w { W::Rest(s) => for s in *s { step(&mut e, t, s, 1) }, W::Run { s, b, l, first, last } => if let Step::Render { label, color, depth, .. } = s {
            let mut p = begin(&mut e, t, label, color, depth, *first, *last, None);
            for _ in 0..times { let mut zone = u32::MAX; let (mut pipe, mut groups, mut verts, mut index) = (u32::MAX, [i64::MIN; 8], [(u32::MAX, 0u64); 16], (u32::MAX, 0u64));
                for i in *l { let d = &b.items[*i as usize]; if d.zone != zone { zone = d.zone; for c in &b.zones[zone as usize] { p.go(t, c) } }
                    if d.pipe != pipe { pipe = d.pipe; p.set_pipeline(t.rps.at(pipe as i64)) }
                    for (k, g, o) in &d.groups { if groups[*k as usize] != *g || !o.is_empty() { groups[*k as usize] = *g; p.set_bind_group(*k as u32, t.groups.get(*g), o) } }
                    for (k, b, o, n) in &d.verts { if verts[*k as usize] != (*b, *o) { verts[*k as usize] = (*b, *o); p.set_vertex_buffer(*k as u32, t.buffers.at(*b as i64).slice(*o..*o + *n)) } }
                    if let Some((b, f, o, n)) = &d.index { if index != (*b, *o) { index = (*b, *o); p.set_index_buffer(t.buffers.at(*b as i64).slice(*o..*o + *n), *f) } }
                    p.go(t, &d.draw) } } } } e.finish() };
        let mut made: Vec<Option<CommandBuffer>> = if par > 1 { pool.install(|| work.par_iter().with_max_len(1).map(|w| Some(rec(w))).collect()) } else { work.iter().map(|w| Some(rec(w))).collect() };
        tm.record = t1.elapsed().as_secs_f64() * 1e3;
        // 4. The changed bytes and the commands, in the frame's order; runs of commands with no write between them go together.
        let mark = |at: u32| if let Some((set, res)) = stamps { let mut e = dev.create_command_encoder(&Default::default()); e.write_timestamp(set, at); if at == 1 { e.resolve_query_set(set, 0..2, res, 0) } q.submit([e.finish()]); }; mark(0);
        let mut n = 0; let mut held: Vec<CommandBuffer> = vec![];
        for op in &f.ops { match op {
            Op::Submit(_) => { held.extend(made[of[n].clone()].iter_mut().map(|x| x.take().unwrap())); n += 1 }
            Op::WB { b, o, d } => { if !held.is_empty() { let a = Instant::now(); q.submit(held.drain(..)); tm.submit += a.elapsed().as_secs_f64() * 1e3 } let a = Instant::now(); q.write_buffer(t.buffers.at(*b as i64), *o, &f.blob[d.clone()]); tm.write += a.elapsed().as_secs_f64() * 1e3 }
            Op::WT { t: x, d, l, e } => { if !held.is_empty() { q.submit(held.drain(..)); } q.write_texture(TexelCopyTextureInfo { texture: t.textures.at(x.t), mip_level: x.mip, origin: x.o, aspect: x.a }, &f.blob[d.clone()], *l, *e) }
        } }
        let a = Instant::now(); if !held.is_empty() { q.submit(held); } tm.submit += a.elapsed().as_secs_f64() * 1e3;
        mark(1); tm.all = t0.elapsed().as_secs_f64() * 1e3; tm
    }
}
