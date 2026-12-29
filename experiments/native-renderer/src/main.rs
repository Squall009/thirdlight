//! Draws a frame that was captured from the engine's page with no browser and no JavaScript, and measures it.
//! native-renderer-trial CAPTURE_FOLDER [--api vulkan|dx12] [--png FILE] [--own] [--own-png FILE] [--bench 1:1,4:1,=1:1 (cores:times the draws, = as captured)] [--seconds N] [--passes: the card's time of each pass] [--unchecked] [--plain]
mod frame; mod load; mod own;
use std::{path::PathBuf, time::Instant};
use wgpu::*;
fn main() {
    let a: Vec<String> = std::env::args().collect(); let dir = PathBuf::from(&a[1]); let arg = |k: &str, d: &str| a.iter().position(|x| x == k).and_then(|i| a.get(i + 1)).cloned().unwrap_or(d.into());
    let t0 = Instant::now(); let cap: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("capture.json")).unwrap()).unwrap();
    let mut id = InstanceDescriptor::new_without_display_handle(); id.backends = match arg("--api", "vulkan").as_str() { "dx12" => Backends::DX12, _ => Backends::VULKAN }; id.flags = InstanceFlags::empty();
    let inst = Instance::new(id); let ad = pollster::block_on(inst.request_adapter(&RequestAdapterOptions { power_preference: PowerPreference::HighPerformance, ..Default::default() })).expect("no graphics card");
    println!("card: {:?}, {:?}, options {:?}", ad.get_info().name, ad.get_info().backend, &a[2..]);
    let feats = ad.features() & (Features::all_webgpu_mask() | Features::TIMESTAMP_QUERY_INSIDE_ENCODERS | Features::SUBGROUP | Features::SUBGROUP_BARRIER | Features::TEXTURE_FORMAT_16BIT_NORM | Features::TEXTURE_ADAPTER_SPECIFIC_FORMAT_FEATURES | Features::VERTEX_WRITABLE_STORAGE);
    let (dev, q) = pollster::block_on(ad.request_device(&DeviceDescriptor { label: None, required_features: feats, required_limits: ad.limits(), ..Default::default() })).unwrap();
    static BAD: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    dev.on_uncaptured_error(std::sync::Arc::new(|e: Error| { let n = BAD.fetch_add(1, std::sync::atomic::Ordering::Relaxed); if n < 8 { println!("ERROR {}", format!("{e}").chars().take(900).collect::<String>()) } }));
    println!("needs: {}", cap["needs"]["features"]);
    let t = load::make(&dev, &q, &dir, &cap, a.iter().any(|x| x == "--unchecked"), a.iter().any(|x| x == "--plain")); for r in &t.report { println!("{r}") }
    let f = frame::compile(&cap, std::fs::read(dir.join("blob")).unwrap(), &t); println!("ready in {:.1} s; not replayed: {:?}", t0.elapsed().as_secs_f64(), f.notes);
    let cut: usize = arg("--cut", "150").parse().unwrap(); let pool = |n: usize| rayon::ThreadPoolBuilder::new().num_threads(n.max(1)).build().unwrap();
    let tm = frame::replay(&dev, &q, &t, &f, 1, cut, 1, None, &pool(1)); println!("first frame {tm:?}"); save(&dev, &q, t.textures.at(t.canvas), &arg("--png", "native.png"));
    let mut own = own::Own::new(&cap, &f, &t); println!("{}", own.describe());
    if a.iter().any(|x| x == "--again") { load::fill(&dev, &q, &dir, &cap, &t); frame::replay(&dev, &q, &t, &f, 1, cut, 1, None, &pool(1)); save(&dev, &q, t.textures.at(t.canvas), "/tmp/again.png") }
    if a.iter().any(|x| x == "--own") { load::fill(&dev, &q, &dir, &cap, &t); let tm = own.frame(&dev, &q, &t, &f, 4, 1, None, &pool(4)); println!("own frame {tm:?}"); save(&dev, &q, t.textures.at(t.canvas), &arg("--own-png", "native-own-loop.png")) }
    if a.iter().any(|x| x == "--passes") { load::fill(&dev, &q, &dir, &cap, &t); let page = std::fs::read(dir.join("passes.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(serde_json::Value::Null); frame::passes(&dev, &q, &t, &f, arg("--frames", "240").parse().unwrap(), &page) }
    if let Some(list) = a.iter().position(|x| x == "--bench").map(|i| a[i + 1].clone()) { bench(&dev, &q, &t, &f, &mut own, cut, &list, arg("--seconds", "6").parse().unwrap(), &pool) }
    println!("errors {}", BAD.load(std::sync::atomic::Ordering::Relaxed));
}
fn save(dev: &Device, q: &Queue, x: &Texture, path: &str) {
    let (w, h) = (x.width(), x.height()); let bpr = (w * 4 + 255) & !255; let b = dev.create_buffer(&BufferDescriptor { label: None, size: (bpr * h) as u64, usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST, mapped_at_creation: false });
    let mut e = dev.create_command_encoder(&Default::default()); e.copy_texture_to_buffer(x.as_image_copy(), TexelCopyBufferInfo { buffer: &b, layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(bpr), rows_per_image: None } }, x.size()); q.submit([e.finish()]);
    b.slice(..).map_async(MapMode::Read, |_| {}); dev.poll(PollType::wait_indefinitely()).unwrap(); let d = b.slice(..).get_mapped_range().unwrap(); let bgra = matches!(x.format(), TextureFormat::Bgra8Unorm | TextureFormat::Bgra8UnormSrgb);
    let mut o = image::RgbImage::new(w, h); for (px, py, p) in o.enumerate_pixels_mut() { let k = (py * bpr + px * 4) as usize; *p = image::Rgb(if bgra { [d[k + 2], d[k + 1], d[k]] } else { [d[k], d[k + 1], d[k + 2]] }) } o.save(path).unwrap(); println!("saved {path} {w}x{h}");
}

/// Runs `cores:times` pairs in turn: milliseconds a frame of this program's own thread, of the whole frame, and of the card.
fn bench(dev: &Device, q: &Queue, t: &load::Things, f: &frame::Frame, own: &mut own::Own, cut: usize, list: &str, seconds: f64, pool: &dyn Fn(usize) -> rayon::ThreadPool) {
    let set = dev.create_query_set(&QuerySetDescriptor { label: None, ty: QueryType::Timestamp, count: 2 }); let res = dev.create_buffer(&BufferDescriptor { label: None, size: 16, usage: BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC, mapped_at_creation: false });
    println!("| loop | cores | draws x | draws | in view and order ms | recording ms | writes ms | submit ms | frame ms, median | 95th | 99th | card ms |\n|---|---|---|---|---|---|---|---|---|---|---|---|");
    for item in list.split(',') { let same = item.starts_with('='); let (c, x) = item.trim_start_matches('=').split_once(':').unwrap_or((item, "1")); let (c, x): (usize, usize) = (c.parse().unwrap(), x.parse().unwrap()); let p = pool(c);
        let mut all = vec![]; let mut nd = 0; let mut parts: [Vec<f64>; 4] = Default::default(); let mut card = vec![]; let mut subs = std::collections::VecDeque::new(); let t0 = Instant::now(); let mut last = Instant::now(); let mut n = 0;
        while t0.elapsed().as_secs_f64() < seconds || n < 5 {
            let want = n % 20 == 10; let st = want.then_some((&set, &res)); let tm = if same { let r = frame::replay(dev, q, t, f, c, cut, x, st, &p); nd = frame::draws(f) * x; own::OwnTimes { record: r.encode, write: r.write, submit: r.submit, ..Default::default() } } else { let r = own.frame(dev, q, t, f, c, x, st, &p); nd = r.drawn; r }; subs.push_back(q.submit([]));
            if want { let r = dev.create_buffer(&BufferDescriptor { label: None, size: 16, usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST, mapped_at_creation: false }); let mut e = dev.create_command_encoder(&Default::default()); e.copy_buffer_to_buffer(&res, 0, &r, 0, 16); q.submit([e.finish()]); r.slice(..).map_async(MapMode::Read, |_| {}); dev.poll(PollType::wait_indefinitely()).unwrap(); subs.clear(); let d = r.slice(..).get_mapped_range().unwrap(); let v: &[u64] = bytemuck::cast_slice(&d); card.push((v[1].wrapping_sub(v[0])) as f64 * q.get_timestamp_period() as f64 / 1e6); }
            while subs.len() > 2 { let s = subs.pop_front().unwrap(); dev.poll(PollType::Wait { submission_index: s, timeout: None }).unwrap(); }
            let now = Instant::now(); if n > 4 && !want { all.push((now - last).as_secs_f64() * 1e3); parts[0].push(tm.record); parts[3].push(tm.see); parts[1].push(tm.write); parts[2].push(tm.submit) } last = now; n += 1;
        }
        let at = |v: &mut Vec<f64>, p: f64| { v.sort_by(f64::total_cmp); if v.is_empty() { 0.0 } else { v[((v.len() - 1) as f64 * p) as usize] } };
        let see = at(&mut parts[3], 0.5); println!("| {} | {c} | {x} | {nd} | {see:.3} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} |", if same { "as captured" } else { "own" }, at(&mut parts[0], 0.5), at(&mut parts[1], 0.5), at(&mut parts[2], 0.5), at(&mut all, 0.5), at(&mut all, 0.95), at(&mut all, 0.99), at(&mut card, 0.5));
        dev.poll(PollType::wait_indefinitely()).unwrap();
    }
}
