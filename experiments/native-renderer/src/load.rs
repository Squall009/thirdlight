//! Reads a captured frame (capture.json, the resources' bytes) and makes every object of it on the native device.
use rayon::prelude::*;
use serde_json::Value as J;
use std::{collections::HashMap, path::Path};
use wgpu::*;

pub fn i(v: &J) -> i64 { v.as_i64().unwrap_or_else(|| v.as_f64().unwrap_or(-1.0) as i64) }
pub fn u(v: &J) -> u32 { i(v) as u32 }
pub fn de<T: serde::de::DeserializeOwned>(v: &J) -> T { serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{e}: {v}")) }
pub fn opt<T: serde::de::DeserializeOwned>(v: &J) -> Option<T> { if v.is_null() { None } else { Some(de(v)) } }

#[derive(Default)]
pub struct Table<T>(pub Vec<Option<T>>);
impl<T> Table<T> {
    fn new(n: usize) -> Self { let mut v = Vec::new(); v.resize_with(n, || None); Table(v) }
    pub fn at(&self, i: i64) -> &T { self.0[i as usize].as_ref().unwrap_or_else(|| panic!("object {i} missing")) }
    pub fn get(&self, i: i64) -> Option<&T> { if i < 0 { None } else { self.0.get(i as usize)?.as_ref() } }
}
pub struct Things {
    pub buffers: Table<Buffer>, pub textures: Table<Texture>, pub views: Table<TextureView>, pub samplers: Table<Sampler>,
    pub bgls: Table<BindGroupLayout>, pub pls: Table<PipelineLayout>, pub groups: Table<BindGroup>, pub modules: Table<ShaderModule>,
    pub rps: Table<RenderPipeline>, pub cps: Table<ComputePipeline>, pub canvas: i64,
    pub report: Vec<String>,
}

fn usage_t(n: u32) -> TextureUsages { let mut t = TextureUsages::empty(); for (b, f) in [(1, TextureUsages::COPY_SRC), (2, TextureUsages::COPY_DST), (4, TextureUsages::TEXTURE_BINDING), (8, TextureUsages::STORAGE_BINDING), (16, TextureUsages::RENDER_ATTACHMENT)] { if n & b != 0 { t |= f } } t }
fn usage_b(n: u32) -> BufferUsages { let mut t = BufferUsages::empty(); for (b, f) in [(4, BufferUsages::COPY_SRC), (8, BufferUsages::COPY_DST), (16, BufferUsages::INDEX), (32, BufferUsages::VERTEX), (64, BufferUsages::UNIFORM), (128, BufferUsages::STORAGE), (256, BufferUsages::INDIRECT)] { if n & b != 0 { t |= f } } t }
fn stages(n: u32) -> ShaderStages { let mut s = ShaderStages::empty(); if n & 1 != 0 { s |= ShaderStages::VERTEX } if n & 2 != 0 { s |= ShaderStages::FRAGMENT } if n & 4 != 0 { s |= ShaderStages::COMPUTE } s }
fn s<'a>(v: &'a J, k: &str, d: &'a str) -> &'a str { v[k].as_str().unwrap_or(d) }

fn layout_entry(e: &J) -> BindGroupLayoutEntry {
    let ty = if let Some(b) = e.get("buffer").filter(|v| !v.is_null()) {
        let ty = match s(b, "type", "uniform") { "uniform" => BufferBindingType::Uniform, "storage" => BufferBindingType::Storage { read_only: false }, _ => BufferBindingType::Storage { read_only: true } };
        BindingType::Buffer { ty, has_dynamic_offset: b["hasDynamicOffset"].as_bool().unwrap_or(false), min_binding_size: b["minBindingSize"].as_u64().and_then(BufferSize::new) }
    } else if let Some(b) = e.get("sampler").filter(|v| !v.is_null()) {
        BindingType::Sampler(match s(b, "type", "filtering") { "filtering" => SamplerBindingType::Filtering, "non-filtering" => SamplerBindingType::NonFiltering, _ => SamplerBindingType::Comparison })
    } else if let Some(b) = e.get("texture").filter(|v| !v.is_null()) {
        let st = match s(b, "sampleType", "float") { "float" => TextureSampleType::Float { filterable: true }, "unfilterable-float" => TextureSampleType::Float { filterable: false }, "depth" => TextureSampleType::Depth, "sint" => TextureSampleType::Sint, _ => TextureSampleType::Uint };
        BindingType::Texture { sample_type: st, view_dimension: opt(&b["viewDimension"]).unwrap_or(TextureViewDimension::D2), multisampled: b["multisampled"].as_bool().unwrap_or(false) }
    } else if let Some(b) = e.get("storageTexture").filter(|v| !v.is_null()) {
        let access = match s(b, "access", "write-only") { "write-only" => StorageTextureAccess::WriteOnly, "read-only" => StorageTextureAccess::ReadOnly, _ => StorageTextureAccess::ReadWrite };
        BindingType::StorageTexture { access, format: de(&b["format"]), view_dimension: opt(&b["viewDimension"]).unwrap_or(TextureViewDimension::D2) }
    } else { panic!("binding {e}") };
    BindGroupLayoutEntry { binding: u(&e["binding"]), visibility: stages(u(&e["visibility"])), ty, count: None }
}
fn view_desc(d: &J) -> TextureViewDescriptor<'static> {
    TextureViewDescriptor { label: None, format: opt(&d["format"]), dimension: opt(&d["dimension"]), usage: None, aspect: match s(d, "aspect", "all") { "all" => TextureAspect::All, "depth-only" => TextureAspect::DepthOnly, _ => TextureAspect::StencilOnly }, base_mip_level: u(&d["baseMipLevel"]).min(99) * (!d["baseMipLevel"].is_null()) as u32, mip_level_count: d["mipLevelCount"].as_u64().map(|v| v as u32), base_array_layer: d["baseArrayLayer"].as_u64().unwrap_or(0) as u32, array_layer_count: d["arrayLayerCount"].as_u64().map(|v| v as u32), ..Default::default() }
}
fn consts(v: &J) -> Vec<(String, f64)> { v.as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_f64().unwrap_or(v.as_bool().map_or(0.0, |b| b as u8 as f64)))).collect()).unwrap_or_default() }

/// What a refusal is about, without its place.
fn key(e: &str) -> String { e.lines().find(|l| l.contains("error") || l.contains("rror:")).unwrap_or(e).chars().take(140).collect() }
/// `trusted`: the programs without the library's added checks. `plain`: resources with the page's own usages and no others but what filling them takes.
pub fn make(dev: &Device, queue: &Queue, dir: &Path, cap: &J, trusted: bool, plain: bool) -> Things {
    let defs: Vec<(i64, &J)> = { let mut v: Vec<_> = cap["defs"].as_object().unwrap().iter().map(|(k, v)| (k.parse().unwrap(), v)).collect(); v.sort_by_key(|x| x.0); v };
    let n = defs.last().unwrap().0 as usize + 1;
    let mut t = Things { buffers: Table::new(n), textures: Table::new(n), views: Table::new(n), samplers: Table::new(n), bgls: Table::new(n), pls: Table::new(n), groups: Table::new(n), modules: Table::new(n), rps: Table::new(n), cps: Table::new(n), canvas: -1, report: vec![] };
    let kind = |k: &'static str| defs.iter().filter(move |d| d.1["k"] == k).map(|d| (d.0, d.1));
    for (id, d) in kind("buffer") {
        let us = if d["map"] == true { BufferUsages::COPY_DST | BufferUsages::COPY_SRC } else if plain { usage_b(u(&d["usage"])) | BufferUsages::COPY_DST } else { usage_b(u(&d["usage"])) | BufferUsages::COPY_DST | BufferUsages::COPY_SRC };
        t.buffers.0[id as usize] = Some(dev.create_buffer(&BufferDescriptor { label: d["label"].as_str(), size: (i(&d["size"]) as u64 + 3) & !3, usage: us, mapped_at_creation: false }));
    }
    for (id, d) in kind("texture") {
        let format: TextureFormat = de(&d["format"]); let samples = u(&d["samples"]);
        let mut us = usage_t(u(&d["usage"])); if samples == 1 && u(&d["usage"]) & 32 == 0 { if !plain { us |= TextureUsages::COPY_SRC | TextureUsages::COPY_DST } else if d["canvas"] == true { us |= TextureUsages::COPY_SRC } else if cap["files"].get(id.to_string()).is_some() && !format.is_depth_stencil_format() { us |= TextureUsages::COPY_DST } }
        if d["canvas"] == true { t.canvas = t.canvas.max(id); us |= TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT }
        let vf: Vec<TextureFormat> = d["viewFormats"].as_array().unwrap().iter().map(de).collect();
        t.textures.0[id as usize] = Some(dev.create_texture(&TextureDescriptor { label: d["label"].as_str(), size: Extent3d { width: u(&d["size"][0]), height: u(&d["size"][1]), depth_or_array_layers: u(&d["size"][2]) }, mip_level_count: u(&d["mips"]), sample_count: samples, dimension: match d["dim"].as_str().unwrap() { "1d" => TextureDimension::D1, "3d" => TextureDimension::D3, _ => TextureDimension::D2 }, format, usage: us, view_formats: &vf, texture_binding_view_dimension: None }));
    }
    for (id, d) in kind("view") { if let Some(x) = t.textures.get(i(&d["of"])) { t.views.0[id as usize] = Some(x.create_view(&view_desc(&d["d"]))) } }
    for (id, d) in kind("sampler") {
        let d = &d["d"]; let am = |k| opt::<AddressMode>(&d[k]).unwrap_or(AddressMode::ClampToEdge); let fm = |k| opt::<FilterMode>(&d[k]).unwrap_or(FilterMode::Nearest);
        t.samplers.0[id as usize] = Some(dev.create_sampler(&SamplerDescriptor { label: None, address_mode_u: am("addressModeU"), address_mode_v: am("addressModeV"), address_mode_w: am("addressModeW"), mag_filter: fm("magFilter"), min_filter: fm("minFilter"), mipmap_filter: opt(&d["mipmapFilter"]).unwrap_or(MipmapFilterMode::Nearest), lod_min_clamp: d["lodMinClamp"].as_f64().unwrap_or(0.0) as f32, lod_max_clamp: d["lodMaxClamp"].as_f64().unwrap_or(32.0) as f32, compare: opt(&d["compare"]), anisotropy_clamp: d["maxAnisotropy"].as_u64().unwrap_or(1) as u16, border_color: None }));
    }
    for (id, d) in kind("bgl") { let e: Vec<_> = d["entries"].as_array().unwrap().iter().map(layout_entry).collect(); t.bgls.0[id as usize] = Some(dev.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &e })) }
    for (id, d) in kind("pl") { let g: Vec<_> = d["groups"].as_array().unwrap().iter().map(|g| t.bgls.get(i(g))).collect(); t.pls.0[id as usize] = Some(dev.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &g, immediate_size: 0 })) }
    // Programs: the captured WGSL as it is, on every core.
    let mods: Vec<_> = kind("module").collect();
    let made: Vec<(i64, ShaderModule, Option<String>)> = mods.par_iter().map(|(id, d)| { let sc = dev.push_error_scope(ErrorFilter::Validation); let desc = ShaderModuleDescriptor { label: d["label"].as_str(), source: ShaderSource::Wgsl(d["code"].as_str().unwrap().replace("enable subgroups;", "").into()) }; let m = if trusted { unsafe { dev.create_shader_module_trusted(desc, ShaderRuntimeChecks::unchecked()) } } else { dev.create_shader_module(desc) }; let e = pollster::block_on(sc.pop()); let why = e.map(|e| { let i = pollster::block_on(m.get_compilation_info()); let text = i.messages.iter().map(|x| format!("{} @{:?}", x.message, x.location.map(|l| d["code"].as_str().unwrap()[l.offset as usize..].chars().take(120).collect::<String>()))).collect::<Vec<_>>().join("; "); if text.is_empty() { format!("{e}") } else { text } }); (*id, m, why) }).collect();
    let mut bad = HashMap::<String, usize>::new(); let mut badmods = std::collections::HashSet::new();
    for (id, m, e) in made { if let Some(e) = e { badmods.insert(id); let full = e; if !bad.contains_key(&key(&full)) { t.report.push(format!("module {id}: {}", full.chars().take(900).collect::<String>())) } *bad.entry(key(&full)).or_default() += 1 } t.modules.0[id as usize] = Some(m) }
    t.report.push(format!("programs: {} of {} taken as they are; refused by reason: {bad:?}", mods.len() - badmods.len(), mods.len()));
    let rps: Vec<_> = kind("rp").collect();
    let made: Vec<_> = rps.par_iter().map(|(id, d)| {
        let v = &d["vertex"]; let cv = consts(&v["constants"]); let cvr: Vec<_> = cv.iter().map(|(a, b)| (a.as_str(), *b)).collect();
        let attrs: Vec<Vec<VertexAttribute>> = v["buffers"].as_array().unwrap().iter().map(|b| if b.is_null() { vec![] } else { b["attributes"].as_array().unwrap().iter().map(|a| VertexAttribute { format: de(&a["format"]), offset: i(&a["offset"]) as u64, shader_location: u(&a["shaderLocation"]) }).collect() }).collect();
        let bufs: Vec<_> = v["buffers"].as_array().unwrap().iter().zip(&attrs).map(|(b, a)| if b.is_null() { None } else { Some(VertexBufferLayout { array_stride: i(&b["arrayStride"]) as u64, step_mode: if b["stepMode"] == "instance" { VertexStepMode::Instance } else { VertexStepMode::Vertex }, attributes: a }) }).collect();
        let f = &d["fragment"]; let cf = consts(&f["constants"]); let cfr: Vec<_> = cf.iter().map(|(a, b)| (a.as_str(), *b)).collect();
        let targets: Vec<Option<ColorTargetState>> = f["targets"].as_array().map(|x| x.iter().map(|c| if c.is_null() { None } else { let comp = |b: &J| BlendComponent { src_factor: opt(&b["srcFactor"]).unwrap_or(BlendFactor::One), dst_factor: opt(&b["dstFactor"]).unwrap_or(BlendFactor::Zero), operation: opt(&b["operation"]).unwrap_or(BlendOperation::Add) }; Some(ColorTargetState { format: de(&c["format"]), blend: c.get("blend").filter(|b| !b.is_null()).map(|b| BlendState { color: comp(&b["color"]), alpha: comp(&b["alpha"]) }), write_mask: ColorWrites::from_bits_truncate(c["writeMask"].as_u64().unwrap_or(15) as u32) }) }).collect()).unwrap_or_default();
        let p = &d["primitive"]; let ds = &d["depth"];
        let face = |b: &J| StencilFaceState { compare: opt(&b["compare"]).unwrap_or(CompareFunction::Always), fail_op: opt(&b["failOp"]).unwrap_or(StencilOperation::Keep), depth_fail_op: opt(&b["depthFailOp"]).unwrap_or(StencilOperation::Keep), pass_op: opt(&b["passOp"]).unwrap_or(StencilOperation::Keep) };
        let sc = dev.push_error_scope(ErrorFilter::Validation);
        let r = dev.create_render_pipeline(&RenderPipelineDescriptor { label: d["label"].as_str(), layout: if d["layout"] == "auto" { None } else { Some(t.pls.at(i(&d["layout"]))) },
            vertex: VertexState { module: t.modules.at(i(&v["module"])), entry_point: v["entry"].as_str(), compilation_options: PipelineCompilationOptions { constants: &cvr, ..Default::default() }, buffers: &bufs },
            primitive: PrimitiveState { topology: opt(&p["topology"]).unwrap_or_default(), strip_index_format: opt(&p["stripIndexFormat"]), front_face: opt(&p["frontFace"]).unwrap_or_default(), cull_mode: p["cullMode"].as_str().filter(|c| *c != "none").map(|c| if c == "front" { Face::Front } else { Face::Back }), unclipped_depth: p["unclippedDepth"].as_bool().unwrap_or(false), ..Default::default() },
            depth_stencil: if ds.is_null() { None } else { Some(DepthStencilState { format: de(&ds["format"]), depth_write_enabled: ds["depthWriteEnabled"].as_bool(), depth_compare: opt(&ds["depthCompare"]), stencil: StencilState { front: face(&ds["stencilFront"]), back: face(&ds["stencilBack"]), read_mask: ds["stencilReadMask"].as_u64().unwrap_or(0xffffffff) as u32, write_mask: ds["stencilWriteMask"].as_u64().unwrap_or(0xffffffff) as u32 }, bias: DepthBiasState { constant: ds["depthBias"].as_i64().unwrap_or(0) as i32, slope_scale: ds["depthBiasSlopeScale"].as_f64().unwrap_or(0.0) as f32, clamp: ds["depthBiasClamp"].as_f64().unwrap_or(0.0) as f32 } }) },
            multisample: MultisampleState { count: d["multisample"]["count"].as_u64().unwrap_or(1) as u32, mask: d["multisample"]["mask"].as_u64().unwrap_or(0xffffffff), alpha_to_coverage_enabled: d["multisample"]["alphaToCoverageEnabled"].as_bool().unwrap_or(false) },
            fragment: if f.is_null() { None } else { Some(FragmentState { module: t.modules.at(i(&f["module"])), entry_point: f["entry"].as_str(), compilation_options: PipelineCompilationOptions { constants: &cfr, ..Default::default() }, targets: &targets }) }, multiview_mask: None, cache: None });
        (*id, r, pollster::block_on(sc.pop()))
    }).collect();
    let mut nbad = 0; for (id, r, e) in made { if let Some(e) = e { nbad += 1; if nbad < 6 { t.report.push(format!("draw pipeline {id}: {}", format!("{e}").chars().take(700).collect::<String>())) } } t.rps.0[id as usize] = Some(r) }
    let cps: Vec<_> = kind("cp").collect();
    let made: Vec<_> = cps.par_iter().map(|(id, d)| { let c = &d["compute"]; let cc = consts(&c["constants"]); let ccr: Vec<_> = cc.iter().map(|(a, b)| (a.as_str(), *b)).collect(); let sc = dev.push_error_scope(ErrorFilter::Validation); let r = dev.create_compute_pipeline(&ComputePipelineDescriptor { label: d["label"].as_str(), layout: if d["layout"] == "auto" { None } else { Some(t.pls.at(i(&d["layout"]))) }, module: t.modules.at(i(&c["module"])), entry_point: c["entry"].as_str(), compilation_options: PipelineCompilationOptions { constants: &ccr, ..Default::default() }, cache: None }); (*id, r, pollster::block_on(sc.pop())) }).collect();
    let mut cbad = 0; for (id, r, e) in made { if let Some(e) = e { cbad += 1; if cbad < 6 { t.report.push(format!("compute pipeline {id}: {}", format!("{e}").chars().take(700).collect::<String>())) } } t.cps.0[id as usize] = Some(r) }
    t.report.push(format!("pipelines: draw {} ({nbad} refused), compute {} ({cbad} refused)", rps.len(), cps.len()));
    for (id, d) in kind("bglOf") { let of = i(&d["of"]); let g = u(&d["n"]); let l = if let Some(p) = t.rps.get(of) { p.get_bind_group_layout(g) } else { t.cps.at(of).get_bind_group_layout(g) }; t.bgls.0[id as usize] = Some(l) }
    let mut gbad = 0;
    for (id, d) in kind("bg") {
        let ents: Vec<BindGroupEntry> = d["entries"].as_array().unwrap().iter().filter_map(|e| Some(BindGroupEntry { binding: u(&e["b"]), resource: if let Some(b) = e.get("buffer") { BindingResource::Buffer(BufferBinding { buffer: t.buffers.get(i(b))?, offset: e["offset"].as_u64().unwrap_or(0), size: e["size"].as_u64().and_then(BufferSize::new) }) } else if let Some(x) = e.get("sampler") { BindingResource::Sampler(t.samplers.get(i(x))?) } else { BindingResource::TextureView(t.views.get(i(&e["view"]))?) } })).collect();
        let Some(l) = t.bgls.get(i(&d["layout"])) else { t.report.push(format!("group {id}: no layout")); continue };
        let sc = dev.push_error_scope(ErrorFilter::Validation);
        let g = dev.create_bind_group(&BindGroupDescriptor { label: None, layout: l, entries: &ents });
        if let Some(e) = pollster::block_on(sc.pop()) { gbad += 1; if gbad < 6 { t.report.push(format!("group {id}: {}", format!("{e}").chars().take(500).collect::<String>())) } }
        t.groups.0[id as usize] = Some(g);
    }
    t.report.push(format!("bind groups: {} ({gbad} refused)", kind("bg").count()));
    fill(dev, queue, dir, cap, &t);
    t
}

/// The resources' bytes as they were when the frame began.
pub fn fill(dev: &Device, queue: &Queue, dir: &Path, cap: &J, t: &Things) {
    let depth = DepthFill::new(dev); let mut since = 0usize; let mut held = (String::new(), Vec::<u8>::new());
    for (id, parts) in cap["files"].as_object().unwrap() {
        let id: i64 = id.parse().unwrap();
        for p in parts.as_array().unwrap() {
            let f = p["f"].as_str().unwrap(); if held.0 != f { held = (f.to_string(), std::fs::read(dir.join(f)).unwrap()) }
            let off = i(&p["off"]) as usize; let data = &held.1[off..off + i(&p["len"]) as usize];
            if let Some(b) = t.buffers.get(id) { queue.write_buffer(b, i(&p["at"]) as u64, data) }
            else if let Some(x) = t.textures.get(id) {
                let (w, h, z, n, mip) = (u(&p["w"]), u(&p["h"]), u(&p["z"]), u(&p["n"]), u(&p["mip"]));
                if matches!(x.format(), TextureFormat::Depth32Float | TextureFormat::Depth32FloatStencil8) { depth.fill(dev, queue, x, mip, z, n, w, h, u(&p["bpr"]), data) }
                else { queue.write_texture(TexelCopyTextureInfo { texture: x, mip_level: mip, origin: Origin3d { x: 0, y: u(&p["y"]), z }, aspect: TextureAspect::All }, data, TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(u(&p["bpr"])), rows_per_image: Some(u(&p["rows"])) }, Extent3d { width: w, height: h, depth_or_array_layers: n }) }
            }
            since += data.len(); if since > 200 << 20 { since = 0; queue.submit([]); dev.poll(PollType::wait_indefinitely()).unwrap(); }
        }
    }
    queue.submit([]); dev.poll(PollType::wait_indefinitely()).unwrap();
}

/// Depth textures take no copied bytes: each layer is drawn from a buffer.
struct DepthFill { modul: ShaderModule }
impl DepthFill {
    fn new(dev: &Device) -> Self { DepthFill { modul: dev.create_shader_module(ShaderModuleDescriptor { label: None, source: ShaderSource::Wgsl("@group(0) @binding(0) var<storage, read> d: array<f32>; @group(0) @binding(1) var<uniform> r: vec4u; @vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); } @fragment fn f(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 { return d[r.y + u32(p.y) * r.x + u32(p.x)]; }".into()) }) } }
    fn fill(&self, dev: &Device, q: &Queue, x: &Texture, mip: u32, z: u32, n: u32, _w: u32, h: u32, bpr: u32, data: &[u8]) {
        use wgpu::util::DeviceExt;
        let p = dev.create_render_pipeline(&RenderPipelineDescriptor { label: None, layout: None, vertex: VertexState { module: &self.modul, entry_point: None, compilation_options: Default::default(), buffers: &[] }, primitive: Default::default(), depth_stencil: Some(DepthStencilState { format: x.format(), depth_write_enabled: Some(true), depth_compare: Some(CompareFunction::Always), stencil: Default::default(), bias: Default::default() }), multisample: Default::default(), fragment: Some(FragmentState { module: &self.modul, entry_point: None, compilation_options: Default::default(), targets: &[] }), multiview_mask: None, cache: None });
        let b = dev.create_buffer_init(&util::BufferInitDescriptor { label: None, contents: data, usage: BufferUsages::STORAGE });
        for k in 0..n {
            let r = dev.create_buffer_init(&util::BufferInitDescriptor { label: None, contents: bytemuck::cast_slice(&[bpr / 4, k * h * bpr / 4, 0, 0]), usage: BufferUsages::UNIFORM });
            let g = dev.create_bind_group(&BindGroupDescriptor { label: None, layout: &p.get_bind_group_layout(0), entries: &[BindGroupEntry { binding: 0, resource: b.as_entire_binding() }, BindGroupEntry { binding: 1, resource: r.as_entire_binding() }] });
            let v = x.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2), base_mip_level: mip, mip_level_count: Some(1), base_array_layer: z + k, array_layer_count: Some(1), ..Default::default() });
            let mut e = dev.create_command_encoder(&Default::default());
            { let st = x.format() == TextureFormat::Depth32FloatStencil8; let mut rp = e.begin_render_pass(&RenderPassDescriptor { label: None, color_attachments: &[], depth_stencil_attachment: Some(RenderPassDepthStencilAttachment { view: &v, depth_ops: Some(Operations { load: LoadOp::Clear(0.0), store: StoreOp::Store }), stencil_ops: st.then_some(Operations { load: LoadOp::Clear(0), store: StoreOp::Store }) }), ..Default::default() }); rp.set_pipeline(&p); rp.set_bind_group(0, &g, &[]); rp.draw(0..3, 0..1); }
            q.submit([e.finish()]);
        }
    }
}
