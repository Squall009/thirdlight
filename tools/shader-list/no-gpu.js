/**
 * A WebGPU that draws nothing, put into a page before its own scripts run: everything the page asks for is made at
 * once and empty. What a game asks the graphics card to compile is the same as with a real one, and that is all a
 * recording of its shaders needs (tools/shader-list.mjs), so it runs on any machine and as fast as its processor allows.
 *
 * What it says of itself is a current desktop card's, as far as the engine's shaders depend on it: a card with fewer
 * features has some shaders of its own, which its player's page keeps for its next start.
 */
(() => {
  const FEATURES = ['core-features-and-limits', 'depth-clip-control', 'depth32float-stencil8', 'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'timestamp-query', 'indirect-first-instance', 'shader-f16', 'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'float32-filterable', 'float32-blendable', 'clip-distances', 'dual-source-blending', 'subgroups'];
  const LIMITS = {
    maxTextureDimension1D: 16384, maxTextureDimension2D: 16384, maxTextureDimension3D: 2048, maxTextureArrayLayers: 2048, maxBindGroups: 4, maxBindGroupsPlusVertexBuffers: 24, maxBindingsPerBindGroup: 1000,
    maxDynamicUniformBuffersPerPipelineLayout: 10, maxDynamicStorageBuffersPerPipelineLayout: 8, maxSampledTexturesPerShaderStage: 48, maxSamplersPerShaderStage: 16, maxStorageBuffersPerShaderStage: 16,
    maxStorageBuffersInVertexStage: 16, maxStorageBuffersInFragmentStage: 16, maxStorageTexturesPerShaderStage: 8, maxStorageTexturesInVertexStage: 8, maxStorageTexturesInFragmentStage: 8, maxUniformBuffersPerShaderStage: 12,
    maxUniformBufferBindingSize: 65536, maxStorageBufferBindingSize: 2147483644, minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256, maxVertexBuffers: 8, maxBufferSize: 4294967296, maxVertexAttributes: 30,
    maxVertexBufferArrayStride: 2048, maxInterStageShaderVariables: 28, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 128, maxComputeWorkgroupStorageSize: 32768, maxComputeInvocationsPerWorkgroup: 1024,
    maxComputeWorkgroupSizeX: 1024, maxComputeWorkgroupSizeY: 1024, maxComputeWorkgroupSizeZ: 1024, maxComputeWorkgroupsPerDimension: 65535,
  };
  const INFO = { vendor: 'none', architecture: '', device: '', description: 'draws nothing', subgroupMinSize: 32, subgroupMaxSize: 32, isFallbackAdapter: false };
  const nothing = () => undefined;
  const later = (value, ms = 1) => new Promise((done) => setTimeout(() => done(value), ms));
  /** An object that has each of these calls, and does nothing in any. */
  const mute = (label, ...calls) => Object.assign({ label: label ?? '' }, Object.fromEntries(calls.map((name) => [name, nothing])));
  const sizeOf = (s) => (Symbol.iterator in s ? { width: s[0], height: s[1] ?? 1, depthOrArrayLayers: s[2] ?? 1 } : { width: s.width, height: s.height ?? 1, depthOrArrayLayers: s.depthOrArrayLayers ?? 1 });
  const buffer = ({ label = '', size, usage, mappedAtCreation }) => {
    const b = {
      label, size, usage, mapState: mappedAtCreation ? 'mapped' : 'unmapped', bytes: null,
      getMappedRange: (from = 0, n = size - from) => (from === 0 && n === size ? (b.bytes ??= new ArrayBuffer(size)) : new ArrayBuffer(n)),
      mapAsync: () => ((b.mapState = 'pending'), later(undefined, 4).then(() => void (b.mapState = 'mapped'))),
      unmap: () => ((b.mapState = 'unmapped'), void (b.bytes = null)),
      destroy: nothing,
    };
    return b;
  };
  const texture = ({ label = '', size, format, usage, mipLevelCount = 1, sampleCount = 1, dimension = '2d' }) => ({ label, ...sizeOf(size), format, usage, mipLevelCount, sampleCount, dimension, createView: (d) => ({ label: d?.label ?? '' }), destroy: nothing });
  const DEBUG = ['pushDebugGroup', 'popDebugGroup', 'insertDebugMarker'];
  const DRAWS = ['setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', ...DEBUG];
  const renderPass = (d) => mute(d?.label, ...DRAWS, 'setViewport', 'setScissorRect', 'setBlendConstant', 'setStencilReference', 'beginOcclusionQuery', 'endOcclusionQuery', 'executeBundles', 'end');
  const computePass = (d) => mute(d?.label, 'setPipeline', 'setBindGroup', 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect', 'end', ...DEBUG);
  const encoder = (d) => ({ ...mute(d?.label, 'copyBufferToBuffer', 'copyBufferToTexture', 'copyTextureToBuffer', 'copyTextureToTexture', 'clearBuffer', 'resolveQuerySet', ...DEBUG), beginRenderPass: renderPass, beginComputePass: computePass, finish: () => mute('') });
  const pipeline = (d) => ({ label: d.label ?? '', getBindGroupLayout: () => ({}) });
  const events = new EventTarget();
  const device = {
    label: '', features: new Set(FEATURES), limits: LIMITS, adapterInfo: INFO, lost: new Promise(nothing), onuncapturederror: null, destroy: nothing,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
    queue: { ...mute('', 'submit', 'writeBuffer', 'writeTexture', 'copyExternalImageToTexture'), onSubmittedWorkDone: () => later(undefined, 4) },
    createBuffer: buffer, createTexture: texture, createSampler: (d) => mute(d?.label), createBindGroupLayout: (d) => mute(d.label), createPipelineLayout: (d) => mute(d.label), createBindGroup: (d) => mute(d.label),
    createShaderModule: (d) => ({ label: d.label ?? '', getCompilationInfo: async () => ({ messages: [] }) }),
    createRenderPipeline: pipeline, createComputePipeline: pipeline, createRenderPipelineAsync: (d) => later(pipeline(d)), createComputePipelineAsync: (d) => later(pipeline(d)),
    createCommandEncoder: encoder, createRenderBundleEncoder: (d) => ({ ...mute(d?.label, ...DRAWS), finish: () => mute('') }),
    createQuerySet: ({ label, type, count }) => ({ ...mute(label, 'destroy'), type, count }), pushErrorScope: nothing, popErrorScope: async () => null, importExternalTexture: () => ({}),
  };
  const adapter = { features: new Set(FEATURES), limits: LIMITS, info: INFO, isFallbackAdapter: false, requestDevice: () => later(device) };
  const gpu = { requestAdapter: () => later(adapter), getPreferredCanvasFormat: () => 'bgra8unorm', wgslLanguageFeatures: new Set(['readonly_and_readwrite_storage_textures', 'packed_4x8_integer_dot_product', 'unrestricted_pointer_parameters', 'pointer_composite_access']) };
  Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => gpu });
  for (const proto of [HTMLCanvasElement.prototype, globalThis.OffscreenCanvas?.prototype]) {
    if (proto === undefined) continue;
    const { getContext } = proto;
    const contexts = new WeakMap();
    proto.getContext = function get(kind, ...rest) {
      if (kind !== 'webgpu') return getContext.call(this, kind, ...rest);
      if (!contexts.has(this)) {
        let how = { format: 'bgra8unorm', usage: 16 };
        contexts.set(this, { canvas: this, configure: (d) => void (how = { ...how, ...d }), unconfigure: nothing, getConfiguration: () => how, getCurrentTexture: () => texture({ size: [this.width, this.height], format: how.format, usage: how.usage ?? 16 }) });
      }
      return contexts.get(this);
    };
  }
})();
