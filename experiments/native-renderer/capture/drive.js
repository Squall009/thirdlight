// Presses the buttons it was told, waits until the voxel world is in, captures one settled frame. Tells the server how it goes.
// window.__trial: { buttons, last, world, pieces, settle, dir, pause }: `last` starts the level, `pause` is pressed in the pause menu, which `resume` closes.
(() => {
  const say = (o) => fetch('/__say', { method: 'POST', body: typeof o === 'string' ? o : JSON.stringify(o) }).catch(() => undefined);
  const { buttons, last: start, world, pieces = 0, settle: frames = 240, times = 300, dir = 'cap', pause = null, resume = 'Resume' } = window.__trial;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const button = (t) => [...document.querySelectorAll('button')].find((e) => e.innerText.trim() === t);
  // Keys and clicks come from the window, as a player's do: a page may not take the mouse on its own.
  const input = (o) => fetch('/__input', { method: 'POST', body: JSON.stringify(o) });
  const key = (c) => input({ key: c });
  const click = (e) => { const r = e.getBoundingClientRect(); return input({ click: [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] }); };
  const big = () => [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  addEventListener('error', (e) => say('page error: ' + e.message));
  window.__nodraw = true; // only a machine without a card (hold.js) heeds it: nothing is drawn until the world is in
  (async () => {
    const pressed = new Set(); let t = performance.now();
    while (!pressed.has(start)) { if (performance.now() - t > 240000) return say('FAILED: no start button'); for (const n of [...buttons, start]) if (!pressed.has(n) && button(n)) { pressed.add(n); await sleep(400); button(n)?.click(); break; } await sleep(200); }
    say('level asked for'); t = performance.now(); let at = 0, last = -1, same = 0, told = 0;
    for (;;) { if (performance.now() - t > 300000) return say('FAILED: the world did not come in, pieces ' + last); const c = window.__tlVoxelPlay?.stats?.().worlds?.[world]?.chunks ?? 0; const text = document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!at && document.querySelectorAll('button').length === 0 && c > 0 && !/%|Reading|Putting|Making|Loading/i.test(text)) { at = performance.now(); if (pause) { await key('Escape'); await sleep(1500); const b = button(pause); if (b) await click(b); say('pause button pressed: ' + !!b); await sleep(500); for (let i = 0; i < 10 && document.querySelectorAll('button').length > 0; i++) { const back = button(resume); if (back) await click(back); else if (i % 3 === 2) await key('Escape'); await sleep(1500); } say('menu closed: ' + (document.querySelectorAll('button').length === 0)); same = 0; } }
      if (performance.now() - told > 15000) { told = performance.now(); say({ pieces: c, buttons: document.querySelectorAll('button').length, text, hidden: document.hidden }); } same = c === last ? same + 1 : 0; last = c; if (at && same >= 8 && (c >= pieces || same >= 20)) break; await sleep(1000); }
    if (document.querySelectorAll('button').length > 0) return say('FAILED: a menu is open'); window.__nodraw = false; const keep = document.createElement('canvas'), x = keep.getContext('2d'); let n = 0; const go = () => { n++; if (n > frames - 2) { const c = big(); keep.width = c.width; keep.height = c.height; x.drawImage(c, 0, 0); } requestAnimationFrame(go); }; const from = performance.now(); requestAnimationFrame(go);
    while (n < frames) await sleep(50);
    say({ pieces: last, buttons: document.querySelectorAll('button').length, canvas: [big().width, big().height], framesASecond: +(n / (performance.now() - from) * 1000).toFixed(1) });
    try { say({ cardTimes: await window.__rec.passes(times, dir) }); } catch (e) { say('no card times: ' + (e?.stack ?? e)); }
    try { const r = await window.__rec.capture(dir); const b = await new Promise((ok) => keep.toBlob(ok)); await fetch('/__cap/' + dir + '/reference.png', { method: 'POST', body: b }); await say(r); await say('DONE'); } catch (e) { await say('FAILED: ' + (e?.stack ?? e)); }
  })();
})();
