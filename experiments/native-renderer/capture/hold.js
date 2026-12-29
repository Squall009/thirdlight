// Draws and dispatches that never reach the GPU while window.__nodraw is true: the page's own work alone is left.
(() => {
  for (const [C, ms] of [[self.GPURenderPassEncoder, ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']], [self.GPUComputePassEncoder, ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect']]]) {
    if (!C) continue;
    for (const m of ms) { const o = C.prototype[m]; C.prototype[m] = function (...a) { return window.__nodraw ? undefined : o.apply(this, a); }; }
  }
})();
