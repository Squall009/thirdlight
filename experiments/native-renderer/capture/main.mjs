// A window with the exported game in it and nothing else: serves it on this machine, lets drive.js capture a frame, ends.
// Started with TRIAL_CONFIG=path of a JSON file: { export, out, query, width, height, minutes, ...what drive.js takes }.
import { readFileSync } from 'node:fs';
import { app, BrowserWindow } from 'electron';
import { serve } from './serve.mjs';
const trial = JSON.parse(readFileSync(process.env.TRIAL_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
app.setPath('userData', trial.out + '/browser');
if (process.platform === 'linux') { app.commandLine.appendSwitch('enable-unsafe-webgpu'); app.commandLine.appendSwitch('ignore-gpu-blocklist'); app.commandLine.appendSwitch('enable-features', 'Vulkan'); if (trial.software) app.commandLine.appendSwitch('use-vulkan', 'swiftshader'); }
app.commandLine.appendSwitch('enable-webgpu-developer-features'); // the card's clock in full, not rounded to a tenth of a millisecond
app.on('window-all-closed', () => app.exit(1));
setTimeout(() => { console.log('FAILED: out of time'); app.exit(1); }, (trial.minutes ?? 12) * 60000);
app.whenReady().then(async () => {
let w = null;
const input = ({ key, click }) => { const send = (e) => w.webContents.sendInputEvent(e); w.focus(); if (key) { send({ type: 'keyDown', keyCode: key }); send({ type: 'keyUp', keyCode: key }); } else { const [x, y] = click; send({ type: 'mouseMove', x, y }); send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); } };
const url = await serve(trial, (ok) => app.exit(ok ? 0 : 1), input);
w = new BrowserWindow({ x: 0, y: 0, width: trial.width ?? 5120, height: trial.height ?? 1440, useContentSize: true, frame: false, fullscreen: !trial.width, backgroundColor: '#000000', webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } });
w.webContents.on('render-process-gone', (_e, d) => { console.log('FAILED: the page ended, ' + d.reason); app.exit(1); });
console.log('open ' + url); void w.loadURL(url);
});
